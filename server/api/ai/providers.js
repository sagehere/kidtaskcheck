import { assertPublicUrl, isPrivateUrl } from "../lib/security.js";
import { Buffer } from "node:buffer";

export const AI_FETCH_TIMEOUT_MS = 120000;
export const AI_MAX_OUTPUT_LENGTH = 120;

export class AiProviderError extends Error {
    constructor(message, { status = 0, code = "AI_PROVIDER_ERROR", retryable = true, requestId = "", providerCode = "" } = {}) {
        super(message);
        this.name = "AiProviderError";
        this.status = status;
        this.code = code;
        this.retryable = retryable;
        this.requestId = requestId;
        this.providerCode = providerCode;
    }
}

function officialOpenAI(baseUrl) {
    try { return new URL(baseUrl).hostname === "api.openai.com"; } catch { return false; }
}

function apiBase(baseUrl) {
    const base = baseUrl.replace(/\/+$/, "");
    return officialOpenAI(base) && new URL(base).pathname === "/" ? `${base}/v1` : base;
}

function usesCompletionTokens(model) {
    return /^(o[134](-|$)|gpt-[56](\.|-|$))/i.test(String(model || "").trim());
}

function safeDetail(value, apiKey) {
    let text = String(value || "");
    if (apiKey) text = text.split(apiKey).join("[redacted]");
    return text.replace(/Bearer\s+\S+|sk-[A-Za-z0-9_-]+/gi, "[redacted]").replace(/[\r\n\t]+/g, " ").slice(0, 500);
}

async function responseError(resp, apiKey, label) {
    const data = await resp.json().catch(() => ({}));
    const providerCode = safeDetail(data?.error?.code, apiKey);
    const requestId = safeDetail(resp.headers.get("x-request-id"), apiKey);
    const detail = safeDetail(data?.error?.message, apiKey);
    return new AiProviderError(`${label} request failed with ${resp.status}${providerCode ? ` (${providerCode})` : ""}${detail ? `: ${detail}` : ""}${requestId ? ` [request_id: ${requestId}]` : ""}`, {
        status: resp.status, providerCode, requestId,
        code: resp.status === 429 ? "AI_RATE_LIMITED" : "AI_SERVICE_ERROR",
        retryable: resp.status === 429 || resp.status >= 500
    });
}

export function truncateAiOutput(text) {
    if (!text) return "";
    return text.length > AI_MAX_OUTPUT_LENGTH ? text.slice(0, AI_MAX_OUTPUT_LENGTH) + "…" : text;
}

export function stripAiThinking(text) {
    if (!text) return "";
    let value = String(text);
    value = value.replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, "");
    value = value.replace(/<think\b[^>]*>[\s\S]*$/gi, "");
    value = value.replace(/<\/think>/gi, "");
    return value;
}

export function detectProvider(baseUrl) {
    if (!baseUrl) return "openai";
    const url = baseUrl.toLowerCase();
    if (url.includes("anthropic.com")) return "anthropic";
    return "openai";
}

const PROVIDERS = {
    openai: {
        chatEndpoint: "/chat/completions",
        chatHeaders: (apiKey) => ({ "content-type": "application/json", authorization: `Bearer ${apiKey}` }),
        buildChatBody: (model, messages, maxTokens) => JSON.stringify({ model, messages, max_tokens: maxTokens }),
        parseChatResponse: (data) => data?.choices?.[0]?.message?.content || "",
    },
    anthropic: {
        chatEndpoint: "/v1/messages",
        chatHeaders: (apiKey) => ({ "content-type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" }),
        buildChatBody: (model, messages, maxTokens) => JSON.stringify({ model, messages, max_tokens: maxTokens }),
        parseChatResponse: (data) => data?.content?.[0]?.text || "",
    },
};

function providerOrOpenAI(provider) {
    return PROVIDERS[provider] || PROVIDERS.openai;
}

async function tryListModels(url, headers, apiKey) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), AI_FETCH_TIMEOUT_MS);
    try {
        const resp = await fetch(url, { headers, signal: controller.signal, redirect: "manual" });
        if (resp.status === 0 || resp.type === "opaqueredirect") {
            throw new AiProviderError("AI service redirects are not allowed", { code: "AI_SERVICE_ERROR", retryable: false });
        }
        if (!resp.ok) throw await responseError(resp, apiKey, "AI models");
        const body = await resp.json();
        let raw = [];
        if (Array.isArray(body.data)) raw = body.data;
        else if (Array.isArray(body.models)) raw = body.models;
        else if (Array.isArray(body)) raw = body;
        else throw new AiProviderError("AI response did not include a model list", { code: "AI_INVALID_RESPONSE", retryable: false });
        return raw
            .map((item) => (typeof item === "string" ? item : item?.id || item?.name || item?.model))
            .filter((v) => typeof v === "string" && v.trim())
            .map((v) => v.trim());
    }
    catch (error) {
        if (error instanceof AiProviderError) throw error;
        throw new AiProviderError(error?.name === "AbortError" ? "AI service request timed out" : "无法读取模型列表", { code: error?.name === "AbortError" ? "AI_TIMEOUT" : "AI_NETWORK_ERROR" });
    } finally {
        clearTimeout(timeoutId);
    }
}

export async function listModels(baseUrl, apiKey, env = null) {
    try {
        await assertPublicUrl(baseUrl, "AI Base URL", env);
    } catch (error) {
        throw new AiProviderError(error.message || "AI Base URL 不允许使用内网地址", { code: "AI_PRIVATE_URL", retryable: false });
    }
    const headers = { "content-type": "application/json" };
    if (apiKey) headers["authorization"] = `Bearer ${apiKey}`;
    const base = apiBase(baseUrl);
    const candidates = officialOpenAI(base) ? [`${base}/models`] : [`${base}/models`, `${base}/v1/models`];
    for (const url of candidates) {
        try {
            return await tryListModels(url, headers, apiKey);
        } catch (error) {
            if (error.status === 404 && url !== candidates.at(-1)) continue;
            throw error;
        }
    }
    return [];
}

async function checkPrivacy(env, config) {
    if (!config.parentId) return;
    const row = await env.DB.prepare("SELECT privacy_json FROM parent_ai_service_settings WHERE parent_id=?").bind(config.parentId).first();
    if (!row || (JSON.parse(row.privacy_json || "{}").version || "") !== (config.privacyVersion || ""))
        throw new AiProviderError("家庭隐私设置已变更，请重新生成", { code: "AI_PRIVACY_CHANGED", retryable: false });
}

export async function callParentAiService(env, prompt, config, options = {}) {
    const baseUrl = config?.baseUrl || "";
    const apiKey = config?.apiKey || "";
    const model = config?.model || "";
    const maxTokens = options?.maxTokens ?? 300;
    const noTruncate = !!options?.noTruncate;
    const throwOnError = !!options?.throwOnError;
    const maxEmptyRetries = options?.maxEmptyRetries ?? 3;
    if (!baseUrl || !apiKey || !model)
        return "";
    if (isPrivateUrl(baseUrl)) {
        if (throwOnError) throw new AiProviderError("AI Base URL 不允许使用内网地址", { code: "AI_PRIVATE_URL", retryable: false });
        return "";
    }
    try {
        await assertPublicUrl(baseUrl, "AI Base URL", env);
    } catch (error) {
        if (throwOnError) throw new AiProviderError(error.message, { code: "AI_PRIVATE_URL", retryable: false });
        return "";
    }
    const providerName = options?.provider || detectProvider(baseUrl);
    const provider = providerOrOpenAI(providerName);
    const official = officialOpenAI(baseUrl);
    const emptyRetries = official ? 0 : maxEmptyRetries;
    for (let attempt = 0; attempt <= emptyRetries; attempt++) {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), AI_FETCH_TIMEOUT_MS);
        try {
            const endpoint = `${apiBase(baseUrl)}${provider.chatEndpoint}`;
            const messages = [{ role: "user", content: prompt }];
            const reasoningModel = official && usesCompletionTokens(model);
            await checkPrivacy(env, config);
            const resp = await fetch(endpoint, {
                method: "POST",
                headers: provider.chatHeaders(apiKey),
                body: reasoningModel
                    ? JSON.stringify({ model, messages, max_completion_tokens: noTruncate ? 8192 : 4096, reasoning_effort: "low" })
                    : provider.buildChatBody(model, messages, maxTokens),
                signal: controller.signal,
                redirect: "manual",
            });
            if (resp.status === 0 || resp.type === "opaqueredirect") throw new AiProviderError("AI service redirects are not allowed", { retryable: false });
            if (!resp.ok) {
                throw await responseError(resp, apiKey, "AI service");
            }
            const data = await resp.json();
            await checkPrivacy(env, config);
            const choice = data?.choices?.[0];
            if (choice?.finish_reason === "length") throw new AiProviderError("AI 输出达到 token 上限，请缩短提示词或报告内容", { code: "AI_OUTPUT_LIMIT", retryable: false });
            if (choice?.message?.refusal || choice?.finish_reason === "content_filter") throw new AiProviderError("AI 拒绝生成本次内容", { code: "AI_REFUSAL", retryable: false });
            const text = stripAiThinking(provider.parseChatResponse(data));
            const cleaned = text.replace(/\s+/g, " ").trim().replace(/，+/g, "，").replace(/。+/g, "。");
            const result = noTruncate ? cleaned : truncateAiOutput(cleaned);
            if (result)
                return result;
            if (attempt < emptyRetries)
                await new Promise(r => setTimeout(r, 1000 * (attempt + 1)));
            else
                throw new AiProviderError("AI response did not include text", { code: "AI_EMPTY_RESPONSE", retryable: false });
        }
        catch (error) {
            if (throwOnError) {
                if (error instanceof AiProviderError) throw error;
                throw new AiProviderError(error?.name === "AbortError" ? "AI service request timed out" : "AI service request failed", {
                    code: error?.name === "AbortError" ? "AI_TIMEOUT" : "AI_NETWORK_ERROR",
                    retryable: true
                });
            }
            return "";
        } finally {
            clearTimeout(timeoutId);
        }
    }
    return "";
}

export async function callParentAiServiceForReport(env, prompt, config) {
    return callParentAiService(env, prompt, config, { maxTokens: 600, noTruncate: true });
}

function imageDataUrl(format, value) {
    const cleanFormat = ["png", "jpeg", "webp"].includes(format) ? format : "jpeg";
    return `data:image/${cleanFormat};base64,${value}`;
}

function parseImageResponse(data, format) {
    const first = Array.isArray(data?.data) ? data.data[0] : null;
    const raw = first?.url || first?.b64_json || data?.url || data?.b64_json || data?.choices?.[0]?.message?.content || "";
    const value = String(raw || "").trim();
    if (!value) return "";
    if (/^https?:\/\//i.test(value) || /^data:image\//i.test(value)) return value;
    const urlMatch = value.match(/https?:\/\/[^\s"'<>]+/i);
    if (urlMatch) return urlMatch[0];
    const base64Match = value.match(/(?:data:image\/[a-z]+;base64,)?([A-Za-z0-9+/=]{80,})/);
    if (base64Match) {
        if (value.startsWith("data:image/")) return value;
        return imageDataUrl(format, base64Match[1]);
    }
    return "";
}

export async function callParentImageService(env, prompt, config) {
    const baseUrl = config?.imageBaseUrl || "";
    const apiKey = config?.imageApiKey || "";
    const model = config?.imageModel || "gpt-image-2";
    const format = config?.imageFormat || "jpeg";
    if (!baseUrl || !apiKey || !model || !prompt) {
        throw new AiProviderError("Image AI config is incomplete", { code: "AI_CONFIG_INCOMPLETE", retryable: false });
    }
    try {
        await assertPublicUrl(baseUrl, "绘图 AI Base URL", env);
    } catch (error) {
        throw new AiProviderError(error.message || "Image AI base URL is not allowed", { code: "AI_PRIVATE_URL", retryable: false });
    }
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), AI_FETCH_TIMEOUT_MS);
    try {
        const official = officialOpenAI(baseUrl);
        const endpoint = `${apiBase(baseUrl)}/images/generations`;
        await checkPrivacy(env, config);
        const resp = await fetch(endpoint, {
            method: "POST",
            headers: {
                "content-type": "application/json",
                accept: "application/json",
                authorization: `Bearer ${apiKey}`
            },
            body: JSON.stringify({
                model,
                prompt,
                n: config?.imageN || 1,
                size: config?.imageSize || "1248x1760",
                quality: config?.imageQuality || "low",
                ...(official ? { output_format: format } : { format })
            }),
            signal: controller.signal,
            redirect: "manual",
        });
        if (resp.status === 0 || resp.type === "opaqueredirect") {
            throw new AiProviderError("Image AI redirects are not allowed", { status: resp.status, code: "AI_SERVICE_ERROR", retryable: false });
        }
        if (!resp.ok) {
            throw await responseError(resp, apiKey, "Image AI");
        }
        const data = await resp.json().catch(() => ({}));
        const imageUrl = parseImageResponse(data, format);
        const returnedFormat = data?.output_format;
        const mime = imageUrl.match(/^data:image\/([^;]+);/i)?.[1];
        const headerStart = imageUrl.indexOf(",") + 1;
        const bytes = mime ? Buffer.from(imageUrl.slice(headerStart, headerStart + 32), "base64") : null;
        const signatureFormat = bytes?.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ? "png"
            : bytes?.[0] === 255 && bytes?.[1] === 216 && bytes?.[2] === 255 ? "jpeg"
            : bytes?.toString("ascii", 0, 4) === "RIFF" && bytes?.toString("ascii", 8, 12) === "WEBP" ? "webp" : "";
        if (official && [returnedFormat, mime, signatureFormat].some((value) => value && value !== format)) {
            throw new AiProviderError("Image AI returned a different output format", { code: "AI_IMAGE_FORMAT_MISMATCH", retryable: false });
        }
        if (!imageUrl) {
            throw new AiProviderError("Image AI response did not include an image", { code: "AI_EMPTY_IMAGE", retryable: false });
        }
        return imageUrl;
    }
    catch (error) {
        if (error instanceof AiProviderError) throw error;
        throw new AiProviderError(error?.name === "AbortError" ? "Image AI request timed out" : "Image AI request failed", {
            code: error?.name === "AbortError" ? "AI_TIMEOUT" : "AI_NETWORK_ERROR",
            retryable: true
        });
    } finally {
        clearTimeout(timeoutId);
    }
}
