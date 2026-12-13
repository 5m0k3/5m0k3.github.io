#!/usr/bin/env node
// Leak scanner for the public repo. Runs as `npm run check` and as the git pre-commit hook.
// It never contains personal data itself: names/employers to block are read from
// private/content.json ("leakTerms", name, email, orgs, schools) and from $LEAK_TERMS.
import { readFile } from "node:fs/promises";
import { existsSync, readdirSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, relative, extname } from "node:path";
import { ROOT, paths } from "./lib.mjs";

const staged = process.argv.includes("--staged");
const TEXT = new Set([".html", ".css", ".js", ".mjs", ".json", ".md", ".txt", ".yml", ".yaml", ".xml", ".svg", ""]);

function listFiles() {
  try {
    const args = staged ? ["diff", "--cached", "--name-only", "--diff-filter=ACMR"] : ["ls-files", "--cached", "--others", "--exclude-standard"];
    return execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).split("\n").filter(Boolean);
  } catch {
    const out = [];
    const walk = (d) => {
      for (const n of readdirSync(d)) {
        if ([".git", "node_modules", "private"].includes(n)) continue;
        const p = join(d, n);
        statSync(p).isDirectory() ? walk(p) : out.push(relative(ROOT, p));
      }
    };
    walk(ROOT);
    return out;
  }
}

async function leakTerms() {
  const terms = new Set((process.env.LEAK_TERMS || "").split(",").map((t) => t.trim()).filter(Boolean));
  if (existsSync(paths.content)) {
    const c = JSON.parse(await readFile(paths.content, "utf8"));
    const add = (t) => typeof t === "string" && t.trim().length >= 3 && terms.add(t.trim());
    [c.fullName, c.displayName, c.contact?.email, c.contact?.linkedin].forEach(add);
    (c.leakTerms || []).forEach(add);
    (c.experience || []).forEach((e) => add(e.org));
    (c.education || []).forEach((e) => add(e.school));
  }
  return [...terms];
}

const problems = [];
const flag = (file, why) => problems.push(`${file}: ${why}`);
const terms = await leakTerms();
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const EMAIL_OK = /(@users\.noreply\.github\.com|@example\.(com|org)|@anthropic\.com)$/i;
const PHONE = /\+\d{1,3}[\s-]*\(?\d{2,5}\)?[\s-]?\d{3,5}[\s-]?\d{3,5}/;
const LINK_KEY = /k=[A-Za-z0-9_-]{6,32}\.[A-Za-z0-9_-]{43}/;

// The commit's author line is public too: it must be the handle + GitHub noreply address.
if (staged) {
  let ident = "";
  try { ident = execFileSync("git", ["var", "GIT_AUTHOR_IDENT"], { cwd: ROOT, encoding: "utf8" }); } catch {}
  const m = ident.match(/^(.*) <([^>]*)>/);
  if (m) {
    const [, name, email] = m;
    if (!/@users\.noreply\.github\.com$/i.test(email)) flag("git author", `email "${email.replace(/^(.{2}).*@/, "$1…@")}" is not your GitHub noreply address (see private/GUIDE.md → Security checklist)`);
    for (const t of terms) if (name.toLowerCase().includes(t.toLowerCase())) flag("git author", `name contains a private term ("${t.slice(0, 2)}…")`);
  }
}

for (const f of listFiles()) {
  const abs = join(ROOT, f);
  if (!existsSync(abs)) continue;
  if (f.startsWith("private/") || f === "private") { flag(f, "files under private/ must never be committed"); continue; }
  const buf = await readFile(abs);
  if (extname(f).toLowerCase() === ".bundle" || /^# v[23] git bundle/.test(buf.subarray(0, 20).toString())) {
    flag(f, "a git bundle (a full copy of the repo); don't commit it");
    continue;
  }
  if (buf.subarray(0, 5).toString() === "%PDF-" || extname(f).toLowerCase() === ".pdf") {
    if (!f.startsWith("private.example/")) flag(f, "a PDF in the public repo (the resume belongs in private/, encrypted into vault/resume.bin)");
    continue;
  }
  if (f.startsWith("vault/") && f.endsWith(".bin")) {
    if (buf.subarray(0, 3).toString() !== "5MK") flag(f, "vault file is not ciphertext");
    continue;
  }
  if (!TEXT.has(extname(f).toLowerCase()) || f.startsWith("vault/")) continue;
  const text = buf.toString("utf8");
  for (const m of text.matchAll(EMAIL)) if (!EMAIL_OK.test(m[0])) flag(f, `email address "${m[0].replace(/^(.{2}).*@/, "$1…@")}"`);
  if (PHONE.test(text)) flag(f, "looks like a phone number");
  if (LINK_KEY.test(text)) flag(f, "contains a private link key");
  if (!f.startsWith("private.example/")) {
    const low = text.toLowerCase();
    for (const t of terms) if (low.includes(t.toLowerCase())) flag(f, `contains a private term ("${t.slice(0, 2)}…", ${t.length} chars)`);
  }
}

if (problems.length) {
  console.error("\n  ✗ Leak check failed:\n");
  for (const p of problems) console.error(`    - ${p}`);
  console.error("\n  Nothing was committed. Fix the files above (or move them to private/).\n");
  process.exit(1);
}
console.log(`  ✓ Leak check passed (${terms.length} private terms${terms.length ? "" : " — add private/content.json to check names"}).`);
