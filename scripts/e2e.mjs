#!/usr/bin/env node
// End-to-end browser test with throwaway keys (dev only; needs `playwright` installed).
//   node scripts/e2e.mjs [--content path/to/content.json] [--pdf path/to/file.pdf] [--shots out/dir]
// Builds a temporary copy of the site + vault (dummy fixture by default), serves it on 127.0.0.1,
// and checks the locked view, rejected keys, unlock, scrubbing, reload, copy link, PDF bytes,
// theme, tooltip, CSP and console errors. Everything temporary is deleted at the end.
import { createServer } from "node:http";
import { mkdtemp, cp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, extname, normalize, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { ROOT } from "./lib.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const shots = arg("--shots");

const tmp = await mkdtemp(join(tmpdir(), "e2e-"));
const site = join(tmp, "site"), priv = join(tmp, "private");
const MIME = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".json": "application/json", ".woff2": "font/woff2", ".png": "image/png", ".svg": "image/svg+xml", ".bin": "application/octet-stream", ".txt": "text/plain" };
let server;
let n = 0;
const ok = (m) => { n++; console.log(`  ✓ ${m}`); };

try {
  for (const p of ["index.html", "404.html", "robots.txt", "css", "js", "fonts", "img"]) await cp(join(ROOT, p), join(site, p), { recursive: true });
  await mkdir(join(site, "data"), { recursive: true });
  await writeFile(join(site, "data", "stars.json"), JSON.stringify({ pokesage: 42, "cache-maxxing": 123, "lot-map": 1312 }));
  await cp(join(ROOT, "private.example"), priv, { recursive: true });
  if (arg("--content")) await cp(resolve(arg("--content")), join(priv, "content.json"));
  if (arg("--pdf")) await cp(resolve(arg("--pdf")), join(priv, "resume.pdf"));

  server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    let p = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, "");
    if (p.endsWith("/")) p += "index.html";
    try {
      const body = await readFile(join(site, p));
      res.writeHead(200, { "content-type": MIME[extname(p)] || "application/octet-stream" });
      res.end(body);
    } catch {
      res.writeHead(404, { "content-type": "text/html" });
      res.end(await readFile(join(site, "404.html")));
    }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}/`;

  const env = { ...process.env, PRIVATE_DIR: priv, VAULT_DIR: join(site, "vault"), SITE_URL: base };
  const keys = (...a) => execFileSync(process.execPath, [join(ROOT, "scripts", "keys.mjs"), ...a], { env, encoding: "utf8" });
  keys("setup", "--force");
  const secrets = JSON.parse(await readFile(join(priv, "secrets.json"), "utf8"));
  const content = JSON.parse(await readFile(join(priv, "content.json"), "utf8"));
  const link = (l) => `${base}?ref=${l}#k=${secrets.links[l].id}.${secrets.links[l].key}`;

  const browser = await chromium.launch();
  const errors = [];
  const newPage = async (ctxOpts = {}) => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: shots ? 2 : 1, colorScheme: "dark", acceptDownloads: true, ...ctxOpts });
    await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: base.slice(0, -1) });
    const page = await ctx.newPage();
    page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
    page.on("pageerror", (e) => errors.push(String(e)));
    return page;
  };

  // 1. Locked view
  let page = await newPage();
  await page.goto(base);
  await page.waitForLoadState("networkidle");
  assert.ok(await page.isVisible("#pokesage"));
  assert.ok(await page.isHidden("#unlocked"));
  const html = await page.content();
  for (const x of content.experience || []) assert.ok(!html.includes(x.org), "vault text must not be in the locked DOM");
  const psTop = await page.$eval("#pokesage", (e) => e.getBoundingClientRect().top);
  assert.ok(psTop < 900, `PokéSage should start above the fold (top=${psTop})`);
  ok(`locked view: public portfolio only, PokéSage above the fold (top ${Math.round(psTop)}px)`);
  if (shots) {
    await page.screenshot({ path: join(shots, "public-1440-dark.png"), fullPage: true });
    await page.click("#theme-toggle");
    await page.screenshot({ path: join(shots, "public-1440-light.png"), fullPage: true });
    await page.click("#theme-toggle");
  }

  // 2. Bad key
  await page.fill("#key-input", "nope.not-a-key");
  await page.click("#key-form button");
  await page.waitForFunction(() => /KEY REJECTED/.test(document.querySelector("#lock-status").textContent));
  const fakeKey = `${secrets.links.resume.id}.${"A".repeat(43)}`;
  await page.fill("#key-input", fakeKey);
  await page.click("#key-form button");
  await page.waitForFunction(() => /KEY REJECTED/.test(document.querySelector("#lock-status").textContent));
  ok("malformed and wrong keys → KEY REJECTED");

  // 3. Valid link (each channel)
  for (const label of Object.keys(secrets.links)) {
    page = await newPage();
    await page.goto(link(label));
    await page.waitForSelector("#unlocked:not([hidden])");
    assert.equal(new URL(page.url()).hash, "", "fragment must be scrubbed");
    assert.ok(await page.isHidden("#access"));
    assert.ok(await page.isVisible("#v-experience"));
    const stripY = await page.$eval("#unlocked", (e) => e.getBoundingClientRect().top);
    assert.ok(stripY < 400, "unlocked strip sits under the header");
    ok(`"${label}" link unlocks; key scrubbed from URL; strip under header`);
  }
  await page.reload();
  await page.waitForSelector("#unlocked:not([hidden])");
  ok("reload keeps the vault open (session only)");

  const order = await page.evaluate(() => ["other-work", "v-education", "v-experience", "v-skills", "v-save"].map((id) => document.getElementById(id).getBoundingClientRect().top));
  assert.ok(order.every((y, i) => i === 0 || y > order[i - 1]), `unlocked order: other work → education → experience → skills → save (${order})`);
  const tabOrder = await page.$$eval(".tabs a", (as) => as.map((a) => document.querySelector(a.getAttribute("href")).getBoundingClientRect().top));
  assert.ok(tabOrder.every((y, i) => i === 0 || y > tabOrder[i - 1]), "tabs are in page order");
  const nameLine = await page.$eval(".player-name", (e) => e.textContent);
  assert.ok(!/5m0k3/i.test(nameLine), `name line shows the name only (${nameLine})`);
  const statFont = await page.$eval(".stat-v", (e) => getComputedStyle(e).fontFamily);
  assert.match(statFont, /Plex Mono/);
  ok("unlocked order, tab order, name-only line, readable stat font");
  await page.click('.tabs a[href="#v-skills"]');
  await page.waitForTimeout(1500);
  const { skillsTop, stripH, atBottom } = await page.evaluate(() => ({
    skillsTop: document.querySelector("#v-skills").getBoundingClientRect().top,
    stripH: document.querySelector("#unlocked").offsetHeight,
    atBottom: Math.ceil(scrollY + innerHeight) >= document.documentElement.scrollHeight - 2,
  }));
  assert.ok(skillsTop >= stripH && (skillsTop < stripH + 80 || atBottom), `jump tab scrolls to section, clear of the strip (top=${skillsTop}, strip=${stripH})`);
  ok("jump tabs scroll to their sections");

  await page.click("#copy-link");
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  const p2 = await newPage();
  await p2.goto(copied);
  await p2.waitForSelector("#unlocked:not([hidden])");
  ok("COPY PRIVATE LINK produces a working link");

  const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#dl-resume")]);
  const got = await readFile(await dl.path());
  assert.deepEqual(got, await readFile(join(priv, "resume.pdf")));
  ok(`PDF download matches byte-for-byte (${dl.suggestedFilename()})`);

  // Tooltip: hover, focus, tap
  const tipVisible = () => page.$eval("#secnote-tip", (e) => getComputedStyle(e).visibility === "visible");
  await page.hover("#secnote-btn"); assert.ok(await tipVisible());
  await page.mouse.move(0, 0); await page.focus("#key-input").catch(() => {}); await page.keyboard.press("Tab");
  await page.focus("#secnote-btn"); await page.keyboard.press("Shift+Tab"); await page.keyboard.press("Tab"); assert.ok(await tipVisible());
  ok("footer tooltip opens on hover and keyboard focus");
  const tl = await page.$eval("#secnote-line", (e) => e.textContent);
  assert.match(tl, /Decrypted on your device/);

  // Theme persists
  const before = await page.$eval("html", (e) => e.dataset.theme);
  await page.click("#theme-toggle");
  await page.reload();
  await page.waitForSelector("#unlocked:not([hidden])");
  assert.equal(await page.$eval("html", (e) => e.dataset.theme), before === "dark" ? "light" : "dark");
  ok("theme choice persists");
  if (shots) {
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: join(shots, "unlocked-1440-light.png"), fullPage: true });
    await page.click("#theme-toggle");
    await page.screenshot({ path: join(shots, "unlocked-1440-dark.png"), fullPage: true });
  }

  // Mobile: pipeline stacks vertically, tap opens tooltip
  const mob = await newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await mob.goto(link("resume"));
  await mob.waitForSelector("#unlocked:not([hidden])");
  const dir = await mob.$eval(".pipe", (e) => getComputedStyle(e).flexDirection);
  assert.equal(dir, "column");
  const overflow = await mob.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(overflow <= 0, `no horizontal scroll on mobile (overflow ${overflow}px)`);
  if (process.env.DEBUG_SHOT) await mob.screenshot({ path: process.env.DEBUG_SHOT, fullPage: true });
  await mob.tap("#secnote-btn");
  assert.ok(await mob.$eval("#secnote-tip", (e) => getComputedStyle(e).visibility === "visible"));
  ok("390px: pipeline stacks vertically, no horizontal scroll, tooltip opens on tap");
  if (shots) {
    await mob.screenshot({ path: join(shots, "unlocked-390-dark.png"), fullPage: true });
    const mob2 = await newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await mob2.goto(base);
    await mob2.waitForLoadState("networkidle");
    await mob2.screenshot({ path: join(shots, "public-390-dark.png"), fullPage: true });
  }

  // Revoked link is rejected; the other still works
  keys("revoke", "linkedin");
  const p3 = await newPage();
  await p3.goto(link("linkedin"));
  await p3.waitForFunction(() => /KEY REJECTED/.test(document.querySelector("#lock-status").textContent));
  const s2 = JSON.parse(await readFile(join(priv, "secrets.json"), "utf8"));
  await p3.goto(`${base}?ref=resume#k=${s2.links.resume.id}.${s2.links.resume.key}`);
  await p3.waitForSelector("#unlocked:not([hidden])");
  ok("after revoke: linkedin link rejected, resume link still works");

  const csp = errors.filter((e) => /Content Security Policy|Refused to/i.test(e));
  assert.deepEqual(csp, [], `CSP violations: ${csp.join("\n")}`);
  const other = errors.filter((e) => !/Failed to load resource: the server responded with a status of 404/.test(e));
  assert.deepEqual(other, [], `console errors: ${other.join("\n")}`);
  ok("no CSP violations or console errors");

  await browser.close();
  console.log(`\n  ${n} browser checks passed.${shots ? ` Screenshots in ${shots}` : ""}\n`);
} finally {
  server?.close();
  await rm(tmp, { recursive: true, force: true });
}
