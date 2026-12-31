import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

export const PBKDF2_ITERATIONS = 100000;
export const MIN_PASSWORD_LENGTH = 6;
export const MAX_PASSWORD_LENGTH = 200;

export const BASE_SECURITY_HEADERS = {
    "x-content-type-options": "nosniff",
    "referrer-policy": "same-origin",
    "x-frame-options": "DENY"
};

export const PRINT_HTML_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data: https:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

export function withSecurityHeaders(headers = {}, { isHtml = false, csp = "" } = {}) {
    const merged = { ...BASE_SECURITY_HEADERS, ...headers };
    if (isHtml) {
        merged["content-security-policy"] = csp || PRINT_HTML_CSP;
    }
    return merged;
}

export async function hashPassword(password) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" }, key, 256);
    return `pbkdf2$${PBKDF2_ITERATIONS}$${btoa(String.fromCharCode(...salt))}$${btoa(String.fromCharCode(...new Uint8Array(bits)))}`;
}

export async function verifyPassword(password, stored) {
    if (typeof stored !== "string") return false;
    const [, iterations, salt64, hash64] = stored.split("$");
    if (!iterations || !salt64 || !hash64) return false;
    const iter = Number(iterations);
    if (!Number.isInteger(iter) || iter < 1 || iter > PBKDF2_ITERATIONS) {
        throw new Error(`Unsupported PBKDF2 iteration count: ${iterations}`);
    }
    const salt = Uint8Array.from(atob(salt64), (c) => c.charCodeAt(0));
    const expected = Buffer.from(atob(hash64), "binary");
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(String(password || "")), "PBKDF2", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations: iter, hash: "SHA-256" }, key, 256);
    const actual = Buffer.from(bits);
    return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export function validatePasswordStrength(password, fieldName = "密码") {
    const value = String(password || "");
    if (!value.trim()) return `${fieldName} 不能为空`;
    if (value.length < MIN_PASSWORD_LENGTH) return `${fieldName} 至少需要 ${MIN_PASSWORD_LENGTH} 个字符`;
    if (value.length > MAX_PASSWORD_LENGTH) return `${fieldName} 不能超过 ${MAX_PASSWORD_LENGTH} 个字符`;
    return null;
}

export function hashSessionToken(token) {
    return `sha256:${createHash("sha256").update(String(token || "")).digest("hex")}`;
}

function deriveEncryptionKey(env) {
    const raw = env?.DATA_ENCRYPTION_KEY || process.env.DATA_ENCRYPTION_KEY || "";
    if (!raw) return null;
    return createHash("sha256").update(String(raw)).digest();
}

export function encryptSecret(plaintext, env) {
    const text = String(plaintext || "");
    if (!text) return "";
    const key = deriveEncryptionKey(env);
    if (!key) return text;
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    const encrypted = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `enc:v1:${iv.toString("base64url")}:${tag.toString("base64url")}:${encrypted.toString("base64url")}`;
}

export function decryptSecret(stored, env) {
    const text = String(stored || "");
    if (!text || !text.startsWith("enc:v1:")) return text;
    const key = deriveEncryptionKey(env);
    if (!key) return "";
    try {
        const [, , ivB64, tagB64, dataB64] = text.split(":");
        const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(ivB64, "base64url"));
        decipher.setAuthTag(Buffer.from(tagB64, "base64url"));
        return Buffer.concat([decipher.update(Buffer.from(dataB64, "base64url")), decipher.final()]).toString("utf8");
    } catch {
        return "";
    }
}

function ipv4ToInt(ip) {
    const parts = ip.split(".").map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    return (((parts[0] << 24) >>> 0) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

function isPrivateIpv4(ip) {
    const num = ipv4ToInt(ip);
    if (num === null) return true;
    const a = (num >>> 24) & 255;
    const b = (num >>> 16) & 255;
    const c = (num >>> 8) & 255;
    if (a === 0) return true;                           // 0.0.0.0/8
    if (a === 10) return true;                          // 10.0.0.0/8
    if (a === 100 && b >= 64 && b <= 127) return true;  // 100.64.0.0/10 CGNAT
    if (a === 127) return true;                         // 127.0.0.0/8
    if (a === 169 && b === 254) return true;            // 169.254.0.0/16 link-local / metadata
    if (a === 172 && b >= 16 && b <= 31) return true;   // 172.16.0.0/12
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
    if (a === 192 && b === 168) return true;            // 192.168.0.0/16
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a >= 224) return true;                          // multicast & reserved/broadcast
    return false;
}

function expandIpv6(ip) {
    const lower = ip.toLowerCase();
    const zoneIndex = lower.indexOf("%");
    const clean = zoneIndex >= 0 ? lower.slice(0, zoneIndex) : lower;
    if (clean.includes(".")) {
        const lastColon = clean.lastIndexOf(":");
        const v4 = ipv4ToInt(clean.slice(lastColon + 1));
        if (v4 === null) return null;
        const hi = ((v4 >>> 16) & 0xffff).toString(16);
        const lo = (v4 & 0xffff).toString(16);
        return expandIpv6(`${clean.slice(0, lastColon)}:${hi}:${lo}`);
    }
    const halves = clean.split("::");
    if (halves.length > 2) return null;
    const left = halves[0] ? halves[0].split(":") : [];
    const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
    const missing = 8 - (left.length + right.length);
    if (missing < 0 || (halves.length === 1 && missing !== 0)) return null;
    const groups = [...left, ...Array(missing).fill("0"), ...right];
    if (groups.length !== 8) return null;
    const nums = groups.map((g) => parseInt(g, 16));
    if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 0xffff)) return null;
    return nums;
}

export function isPrivateIp(ip) {
    const cleaned = String(ip || "").trim().replace(/^\[|\]$/g, "");
    const version = isIP(cleaned);
    if (version === 4) return isPrivateIpv4(cleaned);
    if (version === 6) {
        const groups = expandIpv6(cleaned);
        if (!groups) return true;
        const isZeroPrefix = groups.slice(0, 6).every((g) => g === 0);
        // :: (unspecified) and ::1 (loopback)
        if (isZeroPrefix && groups[6] === 0 && (groups[7] === 0 || groups[7] === 1)) return true;
        // IPv4-mapped ::ffff:0:0/96 or IPv4-compatible ::/96
        if (groups.slice(0, 5).every((g) => g === 0) && (groups[5] === 0xffff || groups[5] === 0)) {
            const v4 = `${(groups[6] >>> 8) & 255}.${groups[6] & 255}.${(groups[7] >>> 8) & 255}.${groups[7] & 255}`;
            return isPrivateIpv4(v4);
        }
        // NAT64 well-known prefix 64:ff9b::/96
        if (groups[0] === 0x0064 && groups[1] === 0xff9b && groups.slice(2, 6).every((g) => g === 0)) {
            const v4 = `${(groups[6] >>> 8) & 255}.${groups[6] & 255}.${(groups[7] >>> 8) & 255}.${groups[7] & 255}`;
            return isPrivateIpv4(v4);
        }
        // fc00::/7 (Unique Local Address)
        if ((groups[0] & 0xfe00) === 0xfc00) return true;
        // fe80::/10 (Link-local) and fec0::/10 (deprecated site-local)
        if ((groups[0] & 0xffc0) === 0xfe80 || (groups[0] & 0xffc0) === 0xfec0) return true;
        // ff00::/8 (Multicast)
        if ((groups[0] & 0xff00) === 0xff00) return true;
        return false;
    }
    return true;
}

export function isPrivateUrl(urlString) {
    try {
        const url = new URL(urlString);
        if (url.protocol !== "https:" && url.protocol !== "http:") return true;
        if (url.username || url.password) return true;
        const rawHost = url.hostname.toLowerCase();
        const h = rawHost.replace(/^\[|\]$/g, "");
        if (!h || h === "localhost" || h.endsWith(".localhost")) return true;
        if (h.endsWith(".internal") || h.endsWith(".local") || h.endsWith(".arpa")) return true;
        if (h.includes("%")) return true;
        // Reject integer, hex, or octal IPv4 encodings
        if (/^\d+$/.test(h) || /^0x[0-9a-f]+$/i.test(h) || /^0\d+(\.|$)/.test(h)) return true;
        if (isIP(h)) return isPrivateIp(h);
        return false;
    } catch {
        return true;
    }
}

export async function assertPublicUrl(urlString, fieldName = "URL", env = null) {
    if (isPrivateUrl(urlString)) {
        throw new Error(`${fieldName} 不允许使用内网地址`);
    }
    if (env?.SKIP_DNS_SSRF_CHECK === "1" || process.env.VITEST) return;
    const url = new URL(urlString);
    const host = url.hostname.replace(/^\[|\]$/g, "");
    if (isIP(host)) return;
    let addresses;
    try {
        addresses = await lookup(host, { all: true, verbatim: true });
    } catch {
        throw new Error(`${fieldName} 域名无法解析`);
    }
    if (!addresses?.length || addresses.some((item) => isPrivateIp(item.address))) {
        throw new Error(`${fieldName} 解析到内网地址，已拒绝访问`);
    }
}

export function clientIpFromRequest(request, env) {
    const trustProxy = String(env?.TRUST_PROXY || process.env.TRUST_PROXY || "").toLowerCase() === "true" || env?.TRUST_PROXY === "1" || process.env.TRUST_PROXY === "1";
    if (trustProxy) {
        const forwarded = request.headers.get("cf-connecting-ip")
            || request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
        if (forwarded) return forwarded.slice(0, 100);
    }
    const direct = request.headers.get("x-kidtask-remote-addr")?.trim();
    return (direct || "unknown").slice(0, 100);
}

export function sanitizeSchedulePlanText(value) {
    return String(value || "")
        .slice(0, 10000)
        .replace(/<\s*(script|style|iframe|object|embed|svg|math)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, "")
        .replace(/<\s*br\s*\/?\s*>/gi, "\n")
        .replace(/<\s*\/\s*(p|div|li|h[1-6])\s*>/gi, "\n")
        .replace(/<[^>]+>/g, "")
        .replace(/&nbsp;/g, " ")
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/\r\n?/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim()
        .slice(0, 2000);
}
