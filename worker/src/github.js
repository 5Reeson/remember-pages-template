const TOKEN_URL = "https://github.com/login/oauth/access_token";
const USER_AGENT = "remember-pages-auth";

function usableSecret(value) {
  return typeof value === "string" && value.length >= 10 && value.length <= 500 && !/\s/.test(value);
}

function optionalSeconds(value) {
  if (value == null || value === "") return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > 60 * 60 * 24 * 400) return null;
  return Math.floor(number);
}

export function publicToken(payload) {
  if (!payload || typeof payload !== "object" || !usableSecret(payload.access_token)) {
    const error = new Error(typeof payload?.error === "string" ? payload.error : "token_exchange_failed");
    throw error;
  }
  return {
    access_token: payload.access_token,
    token_type: "bearer",
    expires_in: optionalSeconds(payload.expires_in),
    refresh_token: usableSecret(payload.refresh_token) ? payload.refresh_token : null,
    refresh_token_expires_in: optionalSeconds(payload.refresh_token_expires_in),
  };
}

async function postToken(fetchImpl, params) {
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value != null) body.set(key, String(value));
  const response = await fetchImpl(TOKEN_URL, {
    method: "POST",
    redirect: "error",
    headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded", "User-Agent": USER_AGENT },
    body,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.error) {
    const error = new Error(/^[a-z0-9_]+$/.test(payload.error || "") ? payload.error : "token_exchange_failed");
    throw error;
  }
  return publicToken(payload);
}

export function exchangeCode(fetchImpl, { clientId, clientSecret, code, redirectUri, codeVerifier }) {
  return postToken(fetchImpl, {
    client_id: clientId,
    client_secret: clientSecret,
    code,
    redirect_uri: redirectUri,
    code_verifier: codeVerifier,
  });
}

export function refreshAccessToken(fetchImpl, { clientId, clientSecret, refreshToken }) {
  return postToken(fetchImpl, {
    client_id: clientId,
    client_secret: clientSecret,
    grant_type: "refresh_token",
    refresh_token: refreshToken,
  });
}

export function appManifest(origin) {
  return {
    name: "Remember Pages",
    description: "可选的记得 Pages 登录。仅在用户选择的私有仓库上申请 Contents 读写。此应用的服务器不读取提醒文件。",
    url: origin,
    redirect_url: `${origin}/setup/callback`,
    callback_urls: [`${origin}/callback`],
    hook_attributes: { url: `${origin}/webhook`, active: false },
    public: true,
    default_events: [],
    default_permissions: { contents: "write" },
    request_oauth_on_install: false,
    setup_on_update: false,
  };
}

export async function convertManifest(fetchImpl, code) {
  if (!/^[A-Za-z0-9_-]+$/.test(code || "")) throw new Error("invalid_manifest_code");
  const response = await fetchImpl(`https://api.github.com/app-manifests/${code}/conversions`, {
    method: "POST",
    redirect: "error",
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": USER_AGENT,
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !usableSecret(payload.client_id) || !usableSecret(payload.client_secret)) throw new Error("manifest_incomplete");
  return {
    id: payload.id,
    slug: typeof payload.slug === "string" ? payload.slug : "",
    name: typeof payload.name === "string" ? payload.name : "",
    html_url: typeof payload.html_url === "string" ? payload.html_url : "",
    client_id: payload.client_id,
    client_secret: payload.client_secret,
    webhook_secret: typeof payload.webhook_secret === "string" ? payload.webhook_secret : "",
    pem: typeof payload.pem === "string" ? payload.pem : "",
  };
}
