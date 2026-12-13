#!/usr/bin/env node
// npm run analytics -- <goatcounter-code>   turn on cookie-free GoatCounter counting
// npm run analytics -- off                  turn it off
// Edits index.html: the <meta name="gc"> code and the CSP img-src for that one host.
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ROOT, die } from "./lib.mjs";

const arg = process.argv[2];
if (!arg) die("Usage: npm run analytics -- <your-goatcounter-code> | off");
const code = arg === "off" ? "" : arg.toLowerCase();
if (code && !/^[a-z0-9-]{2,40}$/.test(code)) die("A GoatCounter code is letters, digits and dashes (the part before .goatcounter.com).");

const file = join(ROOT, "index.html");
let html = await readFile(file, "utf8");
html = html.replace(/<meta name="gc" content="[^"]*">/, `<meta name="gc" content="${code}">`);
html = html.replace(/img-src 'self' data:[^;]*;/, `img-src 'self' data:${code ? ` https://${code}.goatcounter.com` : ""};`);
await writeFile(file, html);
console.log(code ? `\n  ✓ Counting with ${code}.goatcounter.com (path + ?ref= only; never the #key).\n` : "\n  ✓ Analytics off.\n");
