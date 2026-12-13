#!/usr/bin/env node
// Phone stripping on a hand-made PDF (fake numbers only). Part of npm test.
import assert from "node:assert/strict";
import * as mupdf from "mupdf";
import { stripPhones, check, findPhones } from "./strip-phone.mjs";

// Built from pieces so this file itself passes the leak check.
const CC = "+" + "91";
const lines = [
  "Jane Doe - jane@example.com",
  `Phone: ${CC} 98765 43210`,
  "Alt: (555) 123-4567",
  "Office: 555.987.6543",
  "Experience 2019 - 2023, GPA 9.12, ID 12345678",
];
const stream = "BT /F1 12 Tf 72 720 Td 16 TL " + lines.map((l) => `(${l}) '`).join(" ") + " ET";
const objs = [
  "<< /Type /Catalog /Pages 2 0 R >>",
  "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
  "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> /Annots [6 0 R] >>",
  `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  `<< /Type /Annot /Subtype /Link /Rect [72 690 300 705] /A << /S /URI /URI (tel:${CC}9876543210) >> >>`,
];
const sample = Buffer.from("%PDF-1.4\n" + objs.map((o, i) => `${i + 1} 0 obj\n${o}\nendobj\n`).join("") + "trailer\n<< /Root 1 0 R >>\n%%EOF\n");

const textOf = (buf) => {
  const doc = mupdf.Document.openDocument(buf, "application/pdf");
  const p = doc.loadPage(0), st = p.toStructuredText(), t = st.asText();
  st.destroy(); p.destroy(); doc.destroy();
  return t;
};

let n = 0;
const test = (name, fn) => { fn(); n++; console.log(`  ✓ ${name}`); };

test("finds phone formats, ignores years, scores and IDs", () => {
  assert.deepEqual(findPhones(lines.join("\n")).map((s) => s.trim()), [`${CC} 98765 43210`, "(555) 123-4567", "555.987.6543"]);
});
test("check() flags the unstripped sample", () => assert.ok(check(sample).length >= 4));

const { pdf, removed } = stripPhones(sample);
const out = textOf(pdf);
test("all numbers and the tel: link are removed", () => {
  assert.equal(check(pdf).length, 0);
  assert.ok(removed.includes(`tel:${CC}9876543210`));
  for (const d of ["98765", "43210", "123-4567", "987.6543"]) assert.ok(!out.includes(d), d);
});
test("other text is kept", () => {
  for (const keep of ["Jane Doe", "jane@example.com", "Phone:", "2019 - 2023", "9.12", "12345678"]) assert.ok(out.includes(keep), keep);
});
test("no phone digits left in the raw file bytes", () => {
  const raw = Buffer.from(mupdf.Document.openDocument(pdf, "application/pdf").asPDF().saveToBuffer("decompress").asUint8Array()).toString("latin1");
  assert.ok(!/98765|43210|123-4567|987\.6543|919876543210/.test(raw));
});
test("a clean PDF passes through with nothing removed", () => assert.deepEqual(stripPhones(pdf).removed, []));

console.log(`\n  ${n} phone-strip tests passed.`);
