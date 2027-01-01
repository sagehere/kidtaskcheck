const DEFAULT_TIMEOUT_MS = 30_000;

interface ApiEnvelope<T> {
  data?: T;
  error?: { message?: string; code?: string };
}

function buildSignal(userSignal?: AbortSignal | null, timeoutMs = DEFAULT_TIMEOUT_MS): AbortSignal | undefined {
  if (typeof AbortSignal === "undefined" || typeof AbortSignal.timeout !== "function") {
    return userSignal || undefined;
  }
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!userSignal) return timeoutSignal;
  if (typeof AbortSignal.any === "function") {
    return AbortSignal.any([userSignal, timeoutSignal]);
  }
  return userSignal;
}

export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.method && options.method !== "GET" && options.method !== "HEAD") {
    headers["content-type"] = "application/json";
  }
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      credentials: "same-origin",
      cache: "no-store",
      ...options,
      signal: buildSignal(options.signal),
      headers: { ...headers, ...((options.headers as Record<string, string>) || {}) }
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "TimeoutError") {
      throw new Error("请求超时，请检查网络后重试");
    }
    throw err;
  }
  let payload: ApiEnvelope<T> | null = null;
  try {
    payload = (await response.json()) as ApiEnvelope<T>;
  } catch {
    payload = null;
  }
  if (response.status === 401 && path !== "/auth/login") {
    window.dispatchEvent(new CustomEvent("app:unauthorized"));
    throw new Error("登录已过期");
  }
  if (!response.ok) throw new Error(payload?.error?.message || `请求失败（HTTP ${response.status}）`);
  if (!payload || typeof payload !== "object" || !("data" in payload)) {
    throw new Error("服务器返回了无效响应，请检查服务或反向代理配置");
  }
  return payload.data as T;
}
