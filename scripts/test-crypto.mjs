#!/usr/bin/env node
// npm test: crypto + key-rotation tests (dummy keys only).
import assert from "node:assert/strict";
import { mkdtemp, cp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { seal, open, randomBytes, b64u, parseLinkKey, unwrapDataKey, wrapDataKey, VaultError } from "../js/crypto.js";
import { ROOT } from "./lib.mjs";

let n = 0;
const test = async (name, fn) => { await fn(); n++; console.log(`  ✓ ${name}`); };
const rejects = (p) => assert.rejects(p, VaultError);
const k1 = randomBytes(32), k2 = randomBytes(32);
const msg = new TextEncoder().encode("hello vault ✓");

await test("round-trip", async () => {
  const b = await seal(k1, msg, { role: "content", id: "d1" });
  assert.deepEqual(await open(k1, b, { role: "content", id: "d1" }), msg);
});
await test("fresh salt + nonce every time", async () => {
  const a = await seal(k1, msg, { role: "content", id: "d1" });
  const b = await seal(k1, msg, { role: "content", id: "d1" });
  assert.notDeepEqual(a.slice(8, 52), b.slice(8, 52));
});
await test("wrong key rejected", async () => rejects(open(k2, await seal(k1, msg, { role: "content", id: "d1" }), { role: "content", id: "d1" })));
await test("role swap rejected (content ↔ resume)", async () => rejects(open(k1, await seal(k1, msg, { role: "resume", id: "d1" }), { role: "content", id: "d1" })));
await test("id swap rejected (old data-key epoch)", async () => rejects(open(k1, await seal(k1, msg, { role: "content", id: "d1" }), { role: "content", id: "d2" })));
await test("tampered ciphertext rejected", async () => {
  const b = await seal(k1, msg, { role: "content", id: "d1" });
  b[b.length - 1] ^= 1;
  await rejects(open(k1, b, { role: "content", id: "d1" }));
});
await test("tampered header (salt) rejected by commitment", async () => {
  const b = await seal(k1, msg, { role: "content", id: "d1" });
  b[10] ^= 1;
  await rejects(open(k1, b, { role: "content", id: "d1" }));
});
await test("tampered commitment tag rejected", async () => {
  const b = await seal(k1, msg, { role: "content", id: "d1" });
  b[6 + 2 + 32 + 12 + 3] ^= 1;
  await rejects(open(k1, b, { role: "content", id: "d1" }));
});
await test("truncated / foreign data rejected", async () => {
  await rejects(open(k1, new Uint8Array(10), { role: "content", id: "d1" }));
  await rejects(open(k1, new TextEncoder().encode("%PDF-1.7 not a vault file at all, sorry ..........................................."), { role: "content", id: "d1" }));
});
await test("link parsing", async () => {
  const key = b64u(randomBytes(32));
  for (const s of [`abcDEF12.${key}`, `#k=abcDEF12.${key}`, `https://5m0k3.github.io/?ref=resume#k=abcDEF12.${key}`]) {
    const p = parseLinkKey(s);
    assert.equal(p.id, "abcDEF12");
    assert.equal(p.key.length, 32);
  }
  assert.equal(parseLinkKey("hello"), null);
  assert.equal(parseLinkKey(`abcDEF12.${key.slice(1)}`), null);
});
await test("keyring wrap/unwrap bound to link id", async () => {
  const dek = randomBytes(32);
  const ring = { v: 2, dek: "E1", entries: { a1b2c3d4: await wrapDataKey(dek, "E1", "a1b2c3d4", k1) } };
  assert.deepEqual(await unwrapDataKey(ring, "a1b2c3d4", k1), dek);
  await rejects(unwrapDataKey(ring, "a1b2c3d4", k2));
  ring.entries.zzzzzzzz = ring.entries.a1b2c3d4; // moved entry
  await rejects(unwrapDataKey(ring, "zzzzzzzz", k1));
  await rejects(unwrapDataKey(ring, "__proto__", k1));
});

// End-to-end with the scripts against the dummy fixture, in a temp copy.
await test("setup → revoke rotates data key; revoked link + old keyring can't read new vault", async () => {
  const tmp = await mkdtemp(join(tmpdir(), "vault-test-"));
  try {
    await cp(join(ROOT, "private.example"), join(tmp, "private"), { recursive: true });
    const env = { ...process.env, PRIVATE_DIR: join(tmp, "private"), VAULT_DIR: join(tmp, "vault") };
    const run = (...a) => execFileSync(process.execPath, [join(ROOT, "scripts", "keys.mjs"), ...a], { env, encoding: "utf8" });
    run("setup", "--force");
    const s1 = JSON.parse(await readFile(join(tmp, "private", "secrets.json"), "utf8"));
    const ring1 = JSON.parse(await readFile(join(tmp, "vault", "keyring.json"), "utf8"));
    const li = s1.links.linkedin;
    const { unb64u } = await import("../js/crypto.js");
    const oldDek = await unwrapDataKey(ring1, li.id, unb64u(li.key));

    run("revoke", "linkedin");
    const s2 = JSON.parse(await readFile(join(tmp, "private", "secrets.json"), "utf8"));
    const ring2 = JSON.parse(await readFile(join(tmp, "vault", "keyring.json"), "utf8"));
    const content2 = new Uint8Array(await readFile(join(tmp, "vault", "content.bin")));
    assert.ok(!s2.links.linkedin);
    assert.notEqual(s2.dekId, s1.dekId);
    await rejects(unwrapDataKey(ring2, li.id, unb64u(li.key)));                 // revoked link: gone
    await rejects(open(oldDek, content2, { role: "content", id: s2.dekId }));    // old data key: useless
    const r = s2.links.resume;                                                   // remaining link: works
    const dek2 = await unwrapDataKey(ring2, r.id, unb64u(r.key));
    const c = JSON.parse(new TextDecoder().decode(await open(dek2, content2, { role: "content", id: s2.dekId })));
    assert.equal(typeof c.summary, "string");
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

console.log(`\n  ${n} tests passed.\n`);
