#!/usr/bin/env node
// npm run update-resume -- path/to/new_resume.pdf
// Strips phone numbers, copies the PDF into private/, sets "last updated" to today, re-encrypts. Existing links keep working.
import { readFile } from "node:fs/promises";
import { stripPhones } from "./strip-phone.mjs";
import { loadSecrets, saveSecrets, buildVault, writePrivate, paths, today, die } from "./lib.mjs";

const src = process.argv[2];
if (!src) die("Usage: npm run update-resume -- path/to/resume.pdf");
const original = await readFile(src).catch(() => die(`Cannot read ${src}`));
if (original.subarray(0, 5).toString() !== "%PDF-") die(`${src} is not a PDF`);

// Strip phone numbers (text and tel: links) before anything is encrypted. Fails closed if one survives.
const { pdf, removed } = stripPhones(original);
console.log(removed.length ? `  ✓ Removed phone number(s): ${removed.length} item(s)` : "  ✓ No phone number found");

const s = await loadSecrets();
await writePrivate(paths.resume, pdf);
s.resumeUpdated = today();
await saveSecrets(s);
await buildVault(s);
console.log(`\n  Resume updated (last updated ${s.resumeUpdated}). Existing links keep working.`);
console.log('  Next: git add vault && git commit -m "resume: update" && git push\n');
