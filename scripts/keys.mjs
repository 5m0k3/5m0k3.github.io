#!/usr/bin/env node
// npm run setup                       -> first run: data key + "resume" and "linkedin" links, build, print links
// npm run keys -- list                -> show links
// npm run keys -- add <label>         -> new link (e.g. a specific recruiter), same data key
// npm run keys -- revoke <label>      -> remove a link AND rotate the data key (re-encrypts everything)
// npm run keys -- rekey <label>       -> replace one link's key (old link stops working), rotates the data key
import { loadSecrets, saveSecrets, newDataKey, newLink, buildVault, writeLinks, die, paths } from "./lib.mjs";

const [cmd = "list", label] = process.argv.slice(2);

async function rebuild(s, note) {
  await saveSecrets(s);
  await buildVault(s);
  const lines = await writeLinks(s);
  if (note) console.log(`\n  ${note}`);
  console.log(`\n  Active links (also saved to ${paths.links}):\n`);
  for (const l of lines) console.log(`  ${l}`);
  console.log("\n  Next: git add vault && git commit -m \"vault: update\" && git push\n");
}

const s = await loadSecrets({ create: cmd === "setup" });

switch (cmd) {
  case "setup": {
    if (s.dek && !process.argv.includes("--force")) {
      await rebuild(s, "Already set up; rebuilt the vault with the existing keys.");
      break;
    }
    newDataKey(s);
    s.links = {};
    newLink(s, "resume");
    newLink(s, "linkedin");
    await rebuild(s, "Vault created. Back up the private/ folder (password manager or a PRIVATE repo).");
    break;
  }
  case "list":
    for (const [k, l] of Object.entries(s.links)) console.log(`  ${k.padEnd(12)} id=${l.id}  created ${l.created}`);
    break;
  case "add":
    if (!label) die("Usage: npm run keys -- add <label>");
    if (s.links[label]) die(`Link "${label}" already exists.`);
    newLink(s, label);
    await rebuild(s, `Added link "${label}".`);
    break;
  case "revoke":
    if (!s.links[label]) die(`No link named "${label}".`);
    delete s.links[label];
    newDataKey(s); // anyone who kept the old data key cannot read future versions
    await rebuild(s, `Revoked "${label}" and rotated the data key. Note: copies already downloaded, and old versions in git history, cannot be un-shared.`);
    break;
  case "rekey":
    if (!s.links[label]) die(`No link named "${label}".`);
    newLink(s, label);
    newDataKey(s);
    await rebuild(s, `New key for "${label}"; its old link no longer works.`);
    break;
  default:
    die(`Unknown command "${cmd}". Use: list | add <label> | revoke <label> | rekey <label>`);
}
