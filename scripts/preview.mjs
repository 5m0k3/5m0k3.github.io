#!/usr/bin/env node
// npm run preview   [-- --port 8080]
// Rebuilds the vault from private/ with your existing keys, serves the site on 127.0.0.1,
// and prints LOCAL versions of your private links. Edit private/content.json or index.html,
// then just reload the page: the vault is rebuilt on every request to the page.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { join, extname, normalize, sep } from "node:path";
import { ROOT, loadSecrets, buildVault } from "./lib.mjs";

const i = process.argv.indexOf("--port");
const port = i > 0 ? Number(process.argv[i + 1]) : 8080;
const MIME = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".json": "application/json", ".woff2": "font/woff2", ".png": "image/png", ".svg": "image/svg+xml", ".bin": "application/octet-stream", ".txt": "text/plain" };

const secrets = await loadSecrets();
await buildVault(secrets);

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  let p = normalize(decodeURIComponent(url.pathname));
  if (p.endsWith("/") || p.endsWith(sep)) p += "index.html";
  const file = join(ROOT, p);
  // Serve only the public site: never private/, scripts or dotfiles.
  if (!file.startsWith(ROOT + sep) || /[\\/](private|scripts|node_modules|\.[^\\/]+)([\\/]|$)/.test(p)) {
    res.writeHead(404).end();
    return;
  }
  try {
    if (p === `${sep}index.html` || p === "/index.html") await buildVault(await loadSecrets()); // pick up edits on reload
    const body = await readFile(file);
    res.writeHead(200, { "content-type": MIME[extname(file)] || "application/octet-stream", "cache-control": "no-store" });
    res.end(body);
  } catch {
    res.writeHead(404, { "content-type": "text/html" });
    res.end(await readFile(join(ROOT, "404.html")).catch(() => "404"));
  }
});

server.listen(port, "127.0.0.1", () => {
  const base = `http://127.0.0.1:${port}/`;
  console.log(`\n  Preview running at ${base}  (Ctrl+C to stop)\n`);
  console.log(`  Public view:   ${base}`);
  for (const [label, l] of Object.entries(secrets.links)) {
    console.log(`  ${(label + " link:").padEnd(14)} ${base}?ref=${label}#k=${l.id}.${l.key}`);
  }
  console.log("\n  Edit private/content.json or index.html, then reload the page.");
  console.log('  Happy with it?  npm run check && git add -A && git commit -m "edit text" && git push\n');
});
