import { afterEach, describe, expect, it, vi } from "vitest";
import { callParentAiService, callParentAiServiceForReport, callParentImageService, listModels, AI_FETCH_TIMEOUT_MS } from "../server/api/ai/providers.js";

const config = { baseUrl: "https://api.openai.com", apiKey: "sk-private-test", model: "gpt-6.1-terra" };
const imageConfig = { imageBaseUrl: config.baseUrl, imageApiKey: config.apiKey, imageModel: "gpt-image-2.5-sunburst", imageFormat: "jpeg" };
function respond(data: unknown, status = 200) {
  const mock = vi.fn(async () => new Response(JSON.stringify(data), { status, headers: { "x-request-id": "req-test" } }));
  vi.stubGlobal("fetch", mock);
  return mock;
}
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("official OpenAI provider compatibility", () => {
  it.each([false, true])("uses Terra's token budget (report=%s)", async (report) => {
    const mock = respond({ choices: [{ message: { content: "有效评语" }, finish_reason: "stop" }] });
    const result = report ? await callParentAiServiceForReport({}, "prompt", { ...config, baseUrl: "https://api.openai.com/v1/" }) : await callParentAiService({}, "prompt", config);
    expect(result).toBe("有效评语");
    const [url, init] = mock.mock.calls[0] as any;
    expect(url).toBe("https://api.openai.com/v1/chat/completions");
    const body = JSON.parse(init.body);
    expect(body).toMatchObject({ model: config.model, max_completion_tokens: report ? 8192 : 4096, reasoning_effort: "low" });
    expect(body).not.toHaveProperty("max_tokens");
  });
  it.each([
    [{ choices: [{ message: { content: "partial" }, finish_reason: "length" }] }, "AI_OUTPUT_LIMIT"],
    [{ choices: [{ message: { refusal: "no" } }] }, "AI_REFUSAL"],
    [{ choices: [{ message: { content: "" }, finish_reason: "content_filter" }] }, "AI_REFUSAL"],
    [{ choices: [] }, "AI_EMPTY_RESPONSE"]
  ])("rejects unsuccessful content without retrying", async (data, code) => {
    const mock = respond(data);
    await expect(callParentAiService({}, "prompt", config, { throwOnError: true })).rejects.toMatchObject({ code, retryable: false });
    expect(mock).toHaveBeenCalledOnce();
  });
  it.each([[401, false], [400, false], [429, true], [503, true]])("preserves safe diagnostics for HTTP %s", async (status, retryable) => {
    respond({ error: { code: "invalid_api_key", message: `Incorrect key ${config.apiKey} Bearer secret ${"x".repeat(900)}` } }, status as number);
    const error = await callParentAiService({}, "prompt", config, { throwOnError: true }).catch((e: any) => e);
    expect(error).toMatchObject({ status, retryable, providerCode: "invalid_api_key", requestId: "req-test" });
    expect(error.message).not.toContain(config.apiKey);
    expect(error.message).not.toContain("Bearer secret");
    expect(error.message.length).toBeLessThan(700);
  });
  it("handles non-JSON errors without exposing their body", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("private proxy page", { status: 502 })));
    await expect(callParentAiService({}, "prompt", config, { throwOnError: true })).rejects.toMatchObject({ status: 502, retryable: true });
  });
  it("times out requests", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn((_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    })));
    const assertion = expect(callParentAiService({}, "prompt", config, { throwOnError: true })).rejects.toMatchObject({ code: "AI_TIMEOUT", retryable: true });
    await vi.advanceTimersByTimeAsync(AI_FETCH_TIMEOUT_MS);
    await assertion;
  });
  it("keeps third-party chat parameters even for an OpenAI-like hostname", async () => {
    const mock = respond({ choices: [{ message: { content: "ok" } }] });
    await callParentAiService({}, "prompt", { ...config, baseUrl: "https://api.openai.com.example.org/v1" });
    expect(JSON.parse((mock.mock.calls[0] as any)[1].body)).toMatchObject({ max_tokens: 300 });
  });
  it.each([true, false])("sends the appropriate image format parameter (official=%s)", async (official) => {
    const mock = respond({ data: [{ b64_json: "a".repeat(100) }], output_format: "jpeg" });
    const result = await callParentImageService({}, "prompt", { ...imageConfig, imageBaseUrl: official ? config.baseUrl : "https://image.example.com/v1" });
    expect(result).toMatch(/^data:image\/jpeg;base64,/);
    const body = JSON.parse((mock.mock.calls[0] as any)[1].body);
    expect(body[official ? "output_format" : "format"]).toBe("jpeg");
    expect(body).not.toHaveProperty(official ? "format" : "output_format");
  });
  it("rejects an image format mismatch", async () => {
    respond({ data: [{ b64_json: "a".repeat(100) }], output_format: "png" });
    await expect(callParentImageService({}, "prompt", imageConfig)).rejects.toMatchObject({ code: "AI_IMAGE_FORMAT_MISMATCH", retryable: false });
  });
  it("detects PNG bytes mislabeled as the requested JPEG", async () => {
    respond({ data: [{ b64_json: "iVBORw0KGgo" + "A".repeat(100) }] });
    await expect(callParentImageService({}, "prompt", imageConfig)).rejects.toMatchObject({ code: "AI_IMAGE_FORMAT_MISMATCH" });
  });
  it("rejects a malformed successful model response", async () => {
    respond({ message: "not a model list" });
    await expect(listModels(config.baseUrl, config.apiKey)).rejects.toMatchObject({ code: "AI_INVALID_RESPONSE" });
  });
  it("reports image authentication failures without retrying", async () => {
    const mock = respond({ error: { message: `Incorrect key ${config.apiKey}`, code: "invalid_api_key" } }, 401);
    await expect(callParentImageService({}, "prompt", imageConfig)).rejects.toMatchObject({ status: 401, retryable: false, requestId: "req-test" });
    expect(mock).toHaveBeenCalledOnce();
  });
  it("does not treat failed model access as an empty successful list", async () => {
    const mock = respond({ error: { message: "invalid key" } }, 401);
    await expect(listModels(config.baseUrl, config.apiKey)).rejects.toMatchObject({ status: 401 });
    expect(mock).toHaveBeenCalledOnce();
  });
  it("accepts a successful empty model list", async () => {
    const mock = respond({ data: [] });
    expect(await listModels(config.baseUrl, config.apiKey)).toEqual([]);
    expect((mock.mock.calls[0] as any)[0]).toBe("https://api.openai.com/v1/models");
  });
});
