// Shared helpers for the local vault scripts. Node 18+; mupdf (npm install) only for the resume phone check.
import { readFile, writeFile, mkdir, chmod, rename } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { seal, b64u, unb64u, randomBytes, wrapDataKey } from "../js/crypto.js";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// PRIVATE_DIR / VAULT_DIR let tests point at private.example and a temp folder.
export const PRIVATE = resolve(process.env.PRIVATE_DIR || join(ROOT, "private"));
export const VAULT = resolve(process.env.VAULT_DIR || join(ROOT, "vault"));
export const SITE_URL = (process.env.SITE_URL || "https://5m0k3.github.io/").replace(/\/?$/, "/");

export const paths = {
  content: join(PRIVATE, "content.json"),
  resume: join(PRIVATE, "resume.pdf"),
  secrets: join(PRIVATE, "secrets.json"),
  links: join(PRIVATE, "links.txt"),
};

export function die(msg) {
  console.error(`\n  ✗ ${msg}\n`);
  process.exit(1);
}

export function today() {
  return new Date().toISOString().slice(0, 10);
}

export async function writePrivate(file, data) {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await writeFile(tmp, data, { mode: 0o600 });
  await rename(tmp, file);
  await chmod(file, 0o600).catch(() => {});
}

export async function loadSecrets({ create = false } = {}) {
  if (existsSync(paths.secrets)) return JSON.parse(await readFile(paths.secrets, "utf8"));
  if (!create) die(`No ${paths.secrets} yet. Run: npm run setup`);
  return { v: 2, dek: null, dekId: null, links: {}, resumeUpdated: null };
}

export async function saveSecrets(s) {
  await writePrivate(paths.secrets, JSON.stringify(s, null, 2) + "\n");
}

export function newId() {
  return b64u(randomBytes(6)); // 8 chars, opaque
}

export function newDataKey(s) {
  s.dek = b64u(randomBytes(32));
  s.dekId = newId();
}

export function newLink(s, label) {
  if (!/^[a-z0-9-]{1,24}$/.test(label)) die("Link labels are lowercase letters, digits and dashes (e.g. resume, linkedin, acme-recruiter).");
  s.links[label] = { id: newId(), key: b64u(randomBytes(32)), created: today() };
}

export function linkUrl(label, link) {
  return `${SITE_URL}?ref=${encodeURIComponent(label)}#k=${link.id}.${link.key}`;
}

/** Encrypt content.json + resume.pdf and write vault/{keyring.json,content.bin,resume.bin}. */
export async function buildVault(s) {
  if (!existsSync(paths.content)) die(`Missing ${paths.content}`);
  if (!s.dek) die("No data key. Run: npm run setup");
  const dek = unb64u(s.dek);

  const content = JSON.parse(await readFile(paths.content, "utf8"));
  const hasResume = existsSync(paths.resume);
  const pdf = hasResume ? await readFile(paths.resume) : null;
  // Checked before anything is written, so a bad PDF never leaves a half-built vault.
  if (pdf && (await import("./strip-phone.mjs")).check(pdf).length)
    die(`${paths.resume} contains a phone number. Strip it with: npm run update-resume -- ${paths.resume}`);
  content._meta = {
    resumeUpdated: hasResume ? s.resumeUpdated || today() : null,
    built: today(),
  };
  const contentBytes = new TextEncoder().encode(JSON.stringify(content));

  const entries = {};
  for (const [, link] of Object.entries(s.links)) {
    entries[link.id] = await wrapDataKey(dek, s.dekId, link.id, unb64u(link.key));
  }
  // Shuffle entry order so the file order says nothing about which link is which.
  const shuffled = Object.fromEntries(Object.entries(entries).sort(() => Math.random() - 0.5));

  await mkdir(VAULT, { recursive: true });
  await writeFile(join(VAULT, "content.bin"), await seal(dek, contentBytes, { role: "content", id: s.dekId }));
  if (hasResume) {
    await writeFile(join(VAULT, "resume.bin"), await seal(dek, pdf, { role: "resume", id: s.dekId }));
  }
  await writeFile(join(VAULT, "keyring.json"), JSON.stringify({ v: 2, dek: s.dekId, entries: shuffled }) + "\n");
  return { links: Object.keys(s.links), hasResume };
}

export async function writeLinks(s) {
  const lines = [
    "# Private links. Each one opens the vault. Keep this file private.",
    "# Revoke one with: npm run keys -- revoke <label>",
    "",
    ...Object.entries(s.links).map(([label, l]) => `${label.padEnd(12)} ${linkUrl(label, l)}`),
    "",
  ];
  await writePrivate(paths.links, lines.join("\n"));
  return lines.slice(3, -1);
}
