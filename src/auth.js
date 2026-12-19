import crypto from "node:crypto";

export const COOKIE_NAME = "radar_session";
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

/** 常量时间比较两个字符串，避免通过响应耗时猜测密码 */
export function safeEqual(a, b) {
  const ha = crypto.createHash("sha256").update(String(a)).digest();
  const hb = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

/** 把访客 IP 变成不可逆的短指纹，仅用于限流计数 */
export function hashIp(ip, secret) {
  return crypto.createHmac("sha256", secret).update(String(ip)).digest("hex").slice(0, 32);
}

export function signSession(username, secret, ttlMs = SESSION_TTL_MS) {
  const payload = Buffer.from(
    JSON.stringify({ u: username, exp: Date.now() + ttlMs }),
  ).toString("base64url");
  const sig = crypto.createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function verifySession(token, secret) {
  if (typeof token !== "string") return null;
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return null;

  const payload = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = crypto.createHmac("sha256", secret).update(payload).digest("base64url");

  const left = Buffer.from(sig);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !crypto.timingSafeEqual(left, right)) return null;

  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!data || typeof data.u !== "string" || typeof data.exp !== "number") return null;
    if (data.exp <= Date.now()) return null;
    return data;
  } catch {
    return null;
  }
}

export function parseCookies(header) {
  const jar = {};
  if (!header) return jar;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key && !(key in jar)) jar[key] = value;
  }
  return jar;
}

export function buildSessionCookie(token, { secure = false, ttlMs = SESSION_TTL_MS } = {}) {
  const parts = [
    `${COOKIE_NAME}=${token}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    `Max-Age=${Math.floor(ttlMs / 1000)}`,
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export function clearSessionCookie() {
  return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`;
}
