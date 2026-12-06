export const storageKey = "reminder-pages-connection-v1";
export const authOriginKey = "reminder-pages-auth-origin-v1";
export const pendingKey = "reminder-pages-auth-pending-v1";

// Optional prefill for a Pages deployment. Empty means the field stays blank and the user types a Worker origin.
export const suggestedAuthOrigin = "";

const FLOW = /^[A-Za-z0-9_-]{16,128}$/;
const HANDOFF = /^[A-Za-z0-9_-]{20,200}$/;

export function normalizeAuthOrigin(value) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 300) return "";
  let url;
  try { url = new URL(trimmed); } catch { return ""; }
  if (url.username || url.password) return "";
  const local = url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1");
  if (url.protocol !== "https:" && !local) return "";
  const origin = url.origin;
  if (!/^https?:\/\/[A-Za-z0-9.-]+(?::[0-9]+)?$/.test(origin)) return "";
  return origin;
}

function hashParams(hash) {
  return new URLSearchParams(String(hash || "").replace(/^#/, ""));
}

export function parseAuthHash(hash) {
  const params = hashParams(hash);
  const code = params.get("remember_auth") || "";
  const flow = params.get("flow") || "";
  if (!HANDOFF.test(code) || !FLOW.test(flow)) return null;
  return { code, flow };
}

export function parseAuthError(hash) {
  const error = hashParams(hash).get("remember_auth_error") || "";
  return /^[a-z0-9_]{1,40}$/.test(error) ? error : "";
}

export function parseFlow(hash) {
  const flow = hashParams(hash).get("flow") || "";
  return FLOW.test(flow) ? flow : "";
}

export function createFlow() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

export function patRecord(repo, token) {
  return { repo, token };
}

export function githubRecord({ repo, token, authOrigin, expiresIn, refreshToken, refreshExpiresIn, now = Date.now() }) {
  const record = { repo, token, auth: "github", authOrigin };
  if (Number.isFinite(expiresIn)) record.expiresAt = now + expiresIn * 1000;
  if (typeof refreshToken === "string" && refreshToken) record.refreshToken = refreshToken;
  if (Number.isFinite(refreshExpiresIn)) record.refreshExpiresAt = now + refreshExpiresIn * 1000;
  return record;
}

export function sessionFromTokenResponse(base, body, now = Date.now()) {
  if (!body || typeof body.access_token !== "string" || body.access_token.length < 10) throw new Error("登录服务没有返回访问令牌。");
  return githubRecord({
    repo: base.repo,
    token: body.access_token,
    authOrigin: base.authOrigin,
    expiresIn: typeof body.expires_in === "number" ? body.expires_in : Number.NaN,
    refreshToken: typeof body.refresh_token === "string" ? body.refresh_token : "",
    refreshExpiresIn: typeof body.refresh_token_expires_in === "number" ? body.refresh_token_expires_in : Number.NaN,
    now,
  });
}

export function shouldRefresh(record, now = Date.now()) {
  if (!record || record.auth !== "github") return false;
  if (typeof record.refreshToken !== "string" || !record.refreshToken) return false;
  if (typeof record.expiresAt !== "number" || typeof record.authOrigin !== "string" || !record.authOrigin) return false;
  return record.expiresAt - now <= 2 * 60 * 1000;
}

export function accessTokenStillValid(record, now = Date.now()) {
  if (!record || record.auth !== "github" || typeof record.expiresAt !== "number") return true;
  return record.expiresAt - now > 15 * 1000;
}

export function pagesReturnTo(href) {
  const url = new URL(href);
  url.hash = "";
  return url.toString();
}

export function loginUrl(authOrigin, returnTo, flow) {
  const url = new URL("/login", normalizeAuthOrigin(authOrigin));
  url.searchParams.set("return_to", returnTo);
  url.searchParams.set("flow", flow);
  return url.toString();
}

export function exchangeRequest(authOrigin, code) {
  return {
    url: new URL("/exchange", normalizeAuthOrigin(authOrigin)).toString(),
    init: {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ code }),
    },
  };
}

export function refreshRequest(record) {
  return {
    url: new URL("/refresh", normalizeAuthOrigin(record.authOrigin)).toString(),
    init: {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: record.refreshToken }),
    },
  };
}
