// Removes phone numbers from a PDF for real (text deleted, not covered), plus tel: links.
import * as mupdf from "mupdf";

// A run of digits/separators on one line, kept only if it has 10–15 digits (skips years, dates like "2019 - 2023").
const CANDIDATE = /[+(]?\d[\d \t().-]{8,}\d/g;
const digits = (s) => s.replace(/\D/g, "").length;

export function findPhones(text) {
  return [...text.matchAll(CANDIDATE)].map((m) => m[0]).filter((s) => digits(s) >= 10 && digits(s) <= 15);
}

const pageText = (page) => { const st = page.toStructuredText(); const t = st.asText(); st.destroy(); return t; };
const isPhoneLink = (uri = "") => /^tel:/i.test(uri) || findPhones(decodeURIComponent(uri)).length > 0;

// Returns { pdf: Uint8Array, removed: string[] }. Throws if a number is still readable afterwards.
export function stripPhones(buf) {
  const doc = mupdf.Document.openDocument(buf, "application/pdf").asPDF();
  const removed = [];
  for (let i = 0; i < doc.countPages(); i++) {
    const page = doc.loadPage(i);
    for (const link of page.getLinks()) if (isPhoneLink(link.getURI())) { removed.push(link.getURI()); page.deleteLink(link); }
    let marked = false;
    for (const phone of new Set(findPhones(pageText(page)))) {
      const quads = page.search(phone).flat();
      if (!quads.length) continue; // verified below
      const a = page.createAnnotation("Redact");
      a.setQuadPoints(quads);
      a.update();
      removed.push(phone);
      marked = true;
    }
    if (marked) page.applyRedactions(false); // white space, no black box
    page.destroy();
  }
  // Drop the phone from document metadata too, if present.
  for (const key of ["info:Title", "info:Subject", "info:Keywords", "info:Author"]) {
    const v = doc.getMetaData(key);
    if (v && findPhones(v).length) { doc.setMetaData(key, ""); removed.push(`${key} metadata`); }
  }
  const pdf = doc.saveToBuffer("garbage=4,compress").asUint8Array().slice(); // full rewrite: no old objects kept
  doc.destroy();

  const left = check(pdf);
  if (left.length) throw new Error(`Phone number still readable after stripping (${left.length} found). Remove it by hand.`);
  return { pdf, removed };
}

// Phone numbers and tel: links still present in a PDF.
export function check(buf) {
  const doc = mupdf.Document.openDocument(buf, "application/pdf");
  const found = [];
  for (let i = 0; i < doc.countPages(); i++) {
    const page = doc.loadPage(i);
    found.push(...findPhones(pageText(page)));
    found.push(...page.getLinks().map((l) => l.getURI()).filter(isPhoneLink));
    page.destroy();
  }
  doc.destroy();
  return found;
}
