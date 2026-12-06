const GITHUB_PAGES_HOST = /^(?:[a-z0-9]|[a-z0-9][a-z0-9-]{0,61}[a-z0-9])\.github\.io$/;

export function originAllowed(url, env = {}) {
  const configured = String(env.RETURN_TO_ORIGINS || "").split(",").map((item) => item.trim()).filter(Boolean);
  if (configured.includes(url.origin)) return true;
  const local = env.ALLOW_LOCAL_RETURN === "true" && url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1");
  if (local) return true;
  if (configured.length) return false;
  return url.protocol === "https:" && url.port === "" && GITHUB_PAGES_HOST.test(url.hostname);
}

export function validateReturnTo(value, env = {}) {
  if (typeof value !== "string" || value.length === 0 || value.length > 2000) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.username || url.password || (url.protocol !== "https:" && url.protocol !== "http:")) return null;
  url.hash = "";
  if (!originAllowed(url, env)) return null;
  return url;
}

export function pageOriginAllowed(origin, env = {}) {
  if (typeof origin !== "string" || !origin) return false;
  try { return originAllowed(new URL(origin), env); } catch { return false; }
}

export function randomToken(size) {
  const bytes = crypto.getRandomValues(new Uint8Array(size));
  return base64url(bytes);
}

export function base64url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

export function bytesFromBase64url(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("invalid_encoding");
  const pad = value.length % 4 === 0 ? "" : "=".repeat(4 - (value.length % 4));
  const binary = atob(value.replaceAll("-", "+").replaceAll("_", "/") + pad);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

async function keyedDigest(label, secret) {
  return crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${label}:${secret}`));
}

async function sameSecret(left, right) {
  const encoder = new TextEncoder();
  const [first, second] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(String(left))),
    crypto.subtle.digest("SHA-256", encoder.encode(String(right))),
  ]);
  const actual = new Uint8Array(first);
  const expected = new Uint8Array(second);
  if (typeof crypto.subtle.timingSafeEqual === "function") return crypto.subtle.timingSafeEqual(actual, expected);
  let diff = 0;
  for (let index = 0; index < actual.length; index += 1) diff |= actual[index] ^ expected[index];
  return diff === 0;
}

async function hmac(secret, value) {
  const key = await crypto.subtle.importKey("raw", await keyedDigest("hmac", secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
}

export async function signState(payload, secret) {
  const body = base64url(new TextEncoder().encode(JSON.stringify(payload)));
  const signature = base64url(new Uint8Array(await hmac(secret, body)));
  return `${body}.${signature}`;
}

export async function verifyState(state, secret) {
  if (typeof state !== "string" || state.length > 6000) return null;
  const dot = state.lastIndexOf(".");
  if (dot <= 0) return null;
  const body = state.slice(0, dot);
  const signature = state.slice(dot + 1);
  const expected = base64url(new Uint8Array(await hmac(secret, body)));
  if (!await sameSecret(signature, expected)) return null;
  try {
    return JSON.parse(new TextDecoder().decode(bytesFromBase64url(body)));
  } catch {
    return null;
  }
}

export async function openState(state, secret, env, purpose) {
  const payload = await verifyState(state, secret);
  if (!payload || payload.purpose !== purpose || !Number.isFinite(payload.exp) || payload.exp < Math.floor(Date.now() / 1000)) return null;
  if (purpose !== "login") return payload;
  const returnTo = validateReturnTo(payload.returnTo, env);
  if (!returnTo || returnTo.href !== payload.returnTo) return null;
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(payload.flow || "") || !/^[A-Za-z0-9_-]{16,128}$/.test(payload.nonce || "")) return null;
  return payload;
}

async function aesKey(secret) {
  return crypto.subtle.importKey("raw", await keyedDigest("aes", secret), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export async function seal(value, secret) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(secret), new TextEncoder().encode(JSON.stringify(value)));
  return JSON.stringify({ iv: base64url(iv), c: base64url(new Uint8Array(cipher)) });
}

export async function unseal(payload, secret) {
  const wrapped = JSON.parse(payload);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytesFromBase64url(wrapped.iv) }, await aesKey(secret), bytesFromBase64url(wrapped.c));
  return JSON.parse(new TextDecoder().decode(plain));
}

export async function createPkce() {
  const verifier = randomToken(32);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: base64url(new Uint8Array(digest)) };
}
