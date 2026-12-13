#!/usr/bin/env node
// npm run build: re-encrypt private/content.json (+ resume.pdf) into vault/ with the existing keys,
// and refresh the public star counts in data/stars.json.
import { writeFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { loadSecrets, buildVault, ROOT } from "./lib.mjs";

const REPOS = { pokesage: "5m0k3/pokesage", "cache-maxxing": "5m0k3/cache-maxxing", "lot-map": "alexeyw/lot-map" };

export async function refreshStars() {
  const out = {};
  for (const [key, repo] of Object.entries(REPOS)) {
    try {
      const r = await fetch(`https://api.github.com/repos/${repo}`, { headers: { Accept: "application/vnd.github+json" } });
      if (!r.ok) throw new Error(String(r.status));
      out[key] = (await r.json()).stargazers_count;
    } catch (e) {
      console.warn(`  ! stars for ${repo} not refreshed (${e.message}); keeping the page's fallback`);
    }
  }
  if (Object.keys(out).length) {
    await mkdir(join(ROOT, "data"), { recursive: true });
    await writeFile(join(ROOT, "data", "stars.json"), JSON.stringify(out) + "\n");
  }
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1] || "")).href) {
  const s = await loadSecrets();
  const { hasResume } = await buildVault(s);
  if (!process.argv.includes("--no-stars")) await refreshStars();
  console.log(`\n  Vault rebuilt${hasResume ? " (content + resume PDF)" : " (content only: no private/resume.pdf)"}. Existing links still work.\n`);
}
