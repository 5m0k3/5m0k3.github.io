// Vault crypto, format "5MK v2" (key-committing AEAD built only from WebCrypto).
// Runs unchanged in browsers and in Node 18+ (globalThis.crypto).
//
// blob = header || commitTag(32) || AES-256-GCM(ciphertext || gcmTag(16))
// header = "5MK" | version(1) | role(1) | idLen(1) | id | salt(32) | nonce(12)
//
// encKey, commitKey = HKDF-SHA-256(masterKey, salt, info = "5m0k3/v2/enc" | "5m0k3/v2/commit")
// commitTag         = HMAC-SHA-256(commitKey, header)  -> checked with subtle.verify before decrypting
// AES-GCM AAD       = header || commitTag

const subtle = globalThis.crypto.subtle;
const enc = new TextEncoder();
const MAGIC = [0x35, 0x4d, 0x4b]; // "5MK"
export const VERSION = 2;
export const ROLES = Object.freeze({ content: 1, resume: 2, wrap: 3 });
const SALT_LEN = 32, NONCE_LEN = 12, TAG_LEN = 32;

export class VaultError extends Error {}

export function randomBytes(n) {
  const b = new Uint8Array(n);
  globalThis.crypto.getRandomValues(b);
  return b;
}

export function b64u(bytes) {
  let s = "";
  for (const x of bytes) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function unb64u(str) {
  if (typeof str !== "string" || !/^[A-Za-z0-9_-]*$/.test(str)) throw new VaultError("bad encoding");
  const s = str.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(s + "=".repeat((4 - (s.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function deriveKeys(master, salt) {
  if (!(master instanceof Uint8Array) || master.length !== 32) throw new VaultError("key must be 32 bytes");
  const ikm = await subtle.importKey("raw", master, "HKDF", false, ["deriveKey"]);
  const hk = (info) => ({ name: "HKDF", hash: "SHA-256", salt, info: enc.encode(info) });
  const encKey = await subtle.deriveKey(hk("5m0k3/v2/enc"), ikm, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const commitKey = await subtle.deriveKey(hk("5m0k3/v2/commit"), ikm, { name: "HMAC", hash: "SHA-256", length: 256 }, false, ["sign", "verify"]);
  return { encKey, commitKey };
}

function buildHeader(role, id, salt, nonce) {
  const idBytes = enc.encode(id || "");
  if (idBytes.length > 255) throw new VaultError("id too long");
  const h = new Uint8Array(6 + idBytes.length + SALT_LEN + NONCE_LEN);
  h.set(MAGIC, 0);
  h[3] = VERSION;
  h[4] = role;
  h[5] = idBytes.length;
  h.set(idBytes, 6);
  h.set(salt, 6 + idBytes.length);
  h.set(nonce, 6 + idBytes.length + SALT_LEN);
  return h;
}

function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

function roleCode(role) {
  const r = ROLES[role];
  if (!r) throw new VaultError("unknown role");
  return r;
}

/** Encrypt `plaintext` (Uint8Array) under a 32-byte master key, bound to (role, id). */
export async function seal(master, plaintext, { role, id = "" }) {
  const salt = randomBytes(SALT_LEN), nonce = randomBytes(NONCE_LEN);
  const header = buildHeader(roleCode(role), id, salt, nonce);
  const { encKey, commitKey } = await deriveKeys(master, salt);
  const tag = new Uint8Array(await subtle.sign("HMAC", commitKey, header));
  const ct = new Uint8Array(await subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData: concat(header, tag), tagLength: 128 }, encKey, plaintext));
  return concat(header, tag, ct);
}

/** Decrypt a blob. Throws VaultError on any mismatch; never returns unauthenticated data. */
export async function open(master, blob, { role, id = "" }) {
  if (!(blob instanceof Uint8Array) || blob.length < 6) throw new VaultError("truncated");
  if (blob[0] !== MAGIC[0] || blob[1] !== MAGIC[1] || blob[2] !== MAGIC[2]) throw new VaultError("not a vault file");
  if (blob[3] !== VERSION) throw new VaultError("unsupported version");
  if (blob[4] !== roleCode(role)) throw new VaultError("wrong role");
  const idLen = blob[5];
  const hLen = 6 + idLen + SALT_LEN + NONCE_LEN;
  if (blob.length < hLen + TAG_LEN + 16) throw new VaultError("truncated");
  const idBytes = blob.subarray(6, 6 + idLen);
  const want = enc.encode(id || "");
  if (idBytes.length !== want.length || idBytes.some((b, i) => b !== want[i])) throw new VaultError("wrong id");
  const header = blob.slice(0, hLen);
  const salt = header.slice(6 + idLen, 6 + idLen + SALT_LEN);
  const nonce = header.slice(6 + idLen + SALT_LEN, hLen);
  const tag = blob.slice(hLen, hLen + TAG_LEN);
  const ct = blob.slice(hLen + TAG_LEN);
  const { encKey, commitKey } = await deriveKeys(master, salt);
  const ok = await subtle.verify("HMAC", commitKey, tag, header);
  if (!ok) throw new VaultError("key rejected");
  try {
    return new Uint8Array(await subtle.decrypt({ name: "AES-GCM", iv: nonce, additionalData: concat(header, tag), tagLength: 128 }, encKey, ct));
  } catch {
    throw new VaultError("key rejected");
  }
}

/** Parse "#k=<id>.<key>", "<id>.<key>" or a full link. Returns {id, key} or null. */
export function parseLinkKey(input) {
  if (typeof input !== "string") return null;
  const m = input.trim().match(/(?:^|[#&?]k=|^)([A-Za-z0-9_-]{6,32})\.([A-Za-z0-9_-]{43})\s*$/);
  if (!m) return null;
  try {
    const key = unb64u(m[2]);
    return key.length === 32 ? { id: m[1], key } : null;
  } catch {
    return null;
  }
}

/** Unwrap the data key with a link key, using a parsed keyring.json object. */
export async function unwrapDataKey(keyring, linkId, linkKey) {
  if (!keyring || keyring.v !== VERSION || typeof keyring.entries !== "object") throw new VaultError("bad keyring");
  const entry = Object.prototype.hasOwnProperty.call(keyring.entries, linkId) ? keyring.entries[linkId] : null;
  if (typeof entry !== "string") throw new VaultError("key rejected");
  const dek = await open(linkKey, unb64u(entry), { role: "wrap", id: `${linkId}:${keyring.dek}` });
  if (dek.length !== 32) throw new VaultError("bad data key");
  return dek;
}

export async function wrapDataKey(dek, dekId, linkId, linkKey) {
  return b64u(await seal(linkKey, dek, { role: "wrap", id: `${linkId}:${dekId}` }));
}
