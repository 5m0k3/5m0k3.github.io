// 5m0k3 portfolio: public interactions + vault unlock. All vault data is rendered with
// textContent / DOM nodes only (never innerHTML).
import { open, parseLinkKey, unwrapDataKey, VaultError } from "./crypto.js";

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const SS_KEY = "vk", SS_REF = "vref";

/* ---------------- small DOM helper ---------------- */
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "text") el.textContent = v;
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const k of kids.flat()) if (k != null && k !== false) el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  return el;
}
/** "a **b** c" -> [text, <strong>, text]; everything else stays plain text. */
function rich(s) {
  return String(s ?? "").split(/\*\*(.+?)\*\*/g).map((part, i) => (i % 2 ? h("strong", { text: part }) : document.createTextNode(part)));
}
const safeUrl = (u) => (typeof u === "string" && /^(https:\/\/|mailto:)/i.test(u) ? u : null);

/* ---------------- theme ---------------- */
function initTheme() {
  const btn = $("#theme-toggle");
  const sync = () => {
    const light = document.documentElement.dataset.theme === "light";
    btn.textContent = light ? "LIGHT: ON" : "LIGHT: OFF";
    btn.setAttribute("aria-pressed", String(light));
    $('meta[name="theme-color"]').setAttribute("content", light ? "#C7D69B" : "#0E1A12");
  };
  btn.addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem("theme", next); } catch {}
    sync();
  });
  sync();
}

/* ---------------- bars, stars, nav ---------------- */
function fillBars(root = document) {
  const bars = $$(".b-f[data-v]", root);
  const set = (el) => el.style.setProperty("width", `${Math.max(0, Math.min(100, parseFloat(el.dataset.v) || 0))}%`);
  if (reduced || !("IntersectionObserver" in window)) return bars.forEach(set);
  const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { set(e.target); io.unobserve(e.target); } }), { threshold: 0.4 });
  bars.forEach((b) => io.observe(b));
}

async function loadStars() {
  try {
    const r = await fetch("data/stars.json", { cache: "no-cache" });
    if (!r.ok) return;
    const stars = await r.json();
    for (const el of $$("[data-stars]")) {
      const n = stars[el.dataset.stars];
      if (Number.isFinite(n) && n > 0) {
        el.textContent = `★ ${n >= 1000 ? (n / 1000).toFixed(1).replace(/\.0$/, "") + "K" : n}`;
        el.hidden = false;
      }
    }
  } catch {}
}

function sections() {
  return $$("main > section, .hud").filter((s) => !s.hidden);
}

function initNav() {
  const links = $$("#menu a");
  if ("IntersectionObserver" in window) {
    const io = new IntersectionObserver((es) => {
      for (const e of es) if (e.isIntersecting) {
        links.forEach((a) => a.setAttribute("aria-current", String(a.getAttribute("href") === `#${e.target.id}`)));
      }
    }, { rootMargin: "-40% 0px -55% 0px" });
    ["projects", "other-work", "access", "v-save"].forEach((id) => { const el = document.getElementById(id); if (el) io.observe(el); });
  }
  document.addEventListener("keydown", (ev) => {
    if (ev.defaultPrevented || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || "")) return;
    const k = ev.key.toLowerCase();
    if (k !== "j" && k !== "k") return;
    const list = sections();
    const y = window.scrollY + 24;
    let idx = list.findIndex((s) => s.getBoundingClientRect().top + window.scrollY > y);
    if (idx === -1) idx = list.length;
    const target = k === "j" ? list[idx] : list[Math.max(0, idx - 2)];
    if (target) { ev.preventDefault(); target.scrollIntoView({ behavior: reduced ? "auto" : "smooth" }); }
  });
}

/* ---------------- footer security note (hover, focus, tap) ---------------- */
function initSecNote() {
  const btn = $("#secnote-btn");
  btn.addEventListener("click", () => btn.setAttribute("aria-expanded", String(btn.getAttribute("aria-expanded") !== "true")));
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") btn.setAttribute("aria-expanded", "false"); });
  document.addEventListener("click", (e) => { if (!btn.contains(e.target)) btn.setAttribute("aria-expanded", "false"); });
}

/* ---------------- analytics (off unless <meta name="gc"> has a code) ---------------- */
function count() {
  const code = $('meta[name="gc"]')?.content?.trim();
  if (!code || !/^[a-z0-9-]{2,40}$/.test(code)) return;
  if (navigator.doNotTrack === "1" || navigator.globalPrivacyControl) return;
  const ref = new URLSearchParams(location.search).get("ref");
  const q = ref && /^[a-z0-9-]{1,24}$/.test(ref) ? `?ref=${ref}` : "";
  // Only the path and ?ref= are sent. Never the #fragment (which holds the key).
  const img = new Image();
  img.referrerPolicy = "no-referrer";
  img.src = `https://${code}.goatcounter.com/count?p=${encodeURIComponent(location.pathname)}&q=${encodeURIComponent(q)}&rnd=${Math.random().toString(36).slice(2)}`;
}

/* ---------------- vault ---------------- */
const state = { dek: null, dekId: null, link: null, content: null };

function setStatus(msg) { $("#lock-status").textContent = msg; }

function takeKeyFromUrl() {
  const m = location.hash.match(/(?:^#|&)k=([^&]+)/);
  if (!m) return null;
  const raw = m[1];
  // Scrub the key from the address bar (and history entry) right away.
  history.replaceState(null, "", location.pathname + location.search);
  return raw;
}

async function fetchBytes(url) {
  const r = await fetch(url, { cache: "no-cache" });
  if (r.status === 404) throw Object.assign(new Error("missing"), { missing: true });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
}

async function unlock(raw, { quiet = false } = {}) {
  const link = parseLinkKey(raw);
  if (!link) { if (!quiet) setStatus("KEY REJECTED · that doesn't look like a private link"); return false; }
  if (!quiet) setStatus("READING CARTRIDGE…");
  try {
    let ring;
    try {
      ring = JSON.parse(new TextDecoder().decode(await fetchBytes("vault/keyring.json")));
    } catch (e) {
      if (e.missing) { setStatus("VAULT NOT SET UP YET · check back soon"); return false; }
      throw e;
    }
    const dek = await unwrapDataKey(ring, link.id, link.key);
    const blob = await fetchBytes("vault/content.bin");
    const content = JSON.parse(new TextDecoder().decode(await open(dek, blob, { role: "content", id: ring.dek })));
    Object.assign(state, { dek, dekId: ring.dek, link: raw.match(/([A-Za-z0-9_-]{6,32}\.[A-Za-z0-9_-]{43})\s*$/)[1], content });
    try { sessionStorage.setItem(SS_KEY, state.link); } catch {}
    renderVault(content);
    setStatus("");
    return true;
  } catch (e) {
    try { sessionStorage.removeItem(SS_KEY); } catch {}
    setStatus(e instanceof VaultError ? "KEY REJECTED · this link may have been replaced; ask me for a new one" : "COULDN'T LOAD · check your connection and try again");
    return false;
  }
}

function section(id, plain, game, ...body) {
  const s = document.getElementById(id);
  s.replaceChildren(h("h2", { class: "vh" }, plain, " ", h("span", { class: "h-game", text: `// ${game}` })), ...body.flat());
  s.hidden = false;
  if (!reduced) s.classList.add("boot");
  return s;
}

function renderVault(c) {
  const name = c.showRealName && c.displayName ? c.displayName : null;

  // Summary + stats right under the header
  section("v-summary", "PLAYER", "STATS",
    h("div", { class: "player panel" },
      h("p", { class: "player-name", text: name || "5m0k3" }),
      h("p", { class: "lvl", text: [c.level ? `LV ${c.level}` : null, c.headline].filter(Boolean).join(" · ") }),
      h("p", { class: "sum" }, rich(c.summary)),
      h("div", { class: "stats" }, (c.stats || []).map((s) => h("div", { class: "stat" }, h("span", { class: "stat-v", text: s.value }), h("span", { class: "stat-l" }, rich(s.label)))))
    ));

  section("v-experience", "EXPERIENCE", "QUEST LOG",
    h("ol", { class: "quest", "aria-label": "Experience, most recent first" }, (c.experience || []).map((x) =>
      h("li", { class: "q-item panel" },
        h("div", { class: "q-head" },
          h("div", {}, h("h3", { class: "q-org", text: x.org }), h("p", { class: "q-role", text: x.role })),
          h("span", { class: "q-when", text: [x.start, x.end].filter(Boolean).join(" – ") })),
        (x.groups || []).map((g) => h("div", { class: "q-group" },
          g.title ? h("h4", {}, g.title, g.subtitle ? h("span", { text: ` · ${g.subtitle}` }) : null) : null,
          h("ul", {}, (g.bullets || []).map((b) => h("li", {}, rich(b))))))
      ))));

  for (const [proj, bullets] of Object.entries(c.projectExtras || {})) {
    const slot = $(`[data-vault-slot="${CSS.escape(proj)}"]`);
    if (!slot || !bullets?.length) continue;
    slot.replaceChildren(h("h4", { text: "FROM THE RESUME" }), h("ul", {}, bullets.map((b) => h("li", {}, rich(b)))));
    slot.hidden = false;
  }

  section("v-skills", "SKILLS", "INVENTORY",
    h("div", { class: "inv" }, (c.skills || []).map((g) =>
      h("div", { class: "inv-box panel" }, h("h3", { class: "inv-h", text: g.group }), h("ul", { class: "slots" }, (g.items || []).map((i) => h("li", { text: i })))))));

  section("v-education", "EDUCATION", "ORIGIN",
    (c.education || []).map((e) => h("div", { class: "edu panel" },
      h("h3", { text: e.school }),
      h("p", {}, e.degree, " ", h("span", { class: "q-when", text: `· ${[e.start, e.end].filter(Boolean).join(" – ")}` })),
      e.notes?.length ? h("ul", {}, e.notes.map((n) => h("li", {}, rich(n)))) : null)));

  const updated = c._meta?.resumeUpdated;
  const ct = c.contact || {};
  const dl = h("button", { class: "btn big", type: "button", id: "dl-resume", disabled: !updated }, "DOWNLOAD RESUME (PDF)");
  dl.addEventListener("click", () => downloadResume(c.resumeFileName || "5m0k3_resume.pdf", dl));
  section("v-save", "SAVE FILE", "RESUME",
    h("div", { class: "save panel" },
      h("div", {},
        h("h3", { class: "save-h", text: "RESUME · PDF" }),
        h("p", { class: "meta", text: updated ? `last updated ${updated}` : "PDF not uploaded yet" }),
        h("ul", { class: "contact" },
          safeUrl(ct.email ? `mailto:${ct.email}` : null) ? h("li", {}, h("a", { href: `mailto:${ct.email}`, text: ct.email })) : null,
          safeUrl(ct.linkedin) ? h("li", {}, h("a", { href: ct.linkedin, rel: "noopener noreferrer", text: "LinkedIn" })) : null,
          safeUrl(ct.github) ? h("li", {}, h("a", { href: ct.github, rel: "noopener noreferrer", text: "GitHub" })) : null)),
      dl,
      h("p", { class: "meta", id: "dl-msg", role: "status", "aria-live": "polite" })));

  // Chrome: unlocked strip, menu, lock strip, footer note
  $("#unlocked").hidden = false;
  // Keep jump targets clear of the sticky strip.
  const pad = () => document.documentElement.style.setProperty("scroll-padding-top", `${$("#unlocked").offsetHeight + 16}px`);
  pad();
  addEventListener("resize", pad);
  $("#access").hidden = true;
  const ma = $("#menu-access");
  ma.textContent = "RESUME";
  ma.setAttribute("href", "#v-save");
  $("#secnote-line").textContent = "Decrypted on your device · AES-256";
  $("#secnote-text").textContent = "Decrypted locally in your browser; nothing was sent anywhere. This is a private link from my resume: feel free to share it with your hiring team, please don't post it publicly.";
  $(".lock-ico.small")?.classList.add("open");
  fillBars($("#pokesage"));
}

async function downloadResume(fileName, btn) {
  const msg = $("#dl-msg");
  btn.disabled = true;
  msg.textContent = "DECRYPTING…";
  try {
    const pdf = await open(state.dek, await fetchBytes("vault/resume.bin"), { role: "resume", id: state.dekId });
    const url = URL.createObjectURL(new Blob([pdf], { type: "application/pdf" }));
    const a = h("a", { href: url, download: fileName.replace(/[^\w.-]/g, "_") });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    msg.textContent = "SAVED ✓";
  } catch (e) {
    msg.textContent = e.missing ? "PDF NOT UPLOADED YET" : "COULDN'T DECRYPT THE PDF";
  } finally {
    btn.disabled = false;
  }
}

function initVaultUi() {
  $("#key-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const input = $("#key-input");
    const ok = await unlock(input.value);
    if (ok) {
      input.value = "";
      $("#unlocked").scrollIntoView({ behavior: reduced ? "auto" : "smooth" });
    }
  });
  $("#copy-link").addEventListener("click", async () => {
    let ref = null;
    try { ref = sessionStorage.getItem(SS_REF); } catch {}
    const url = `${location.origin}${location.pathname}${ref ? `?ref=${ref}` : ""}#k=${state.link}`;
    try {
      await navigator.clipboard.writeText(url);
      $("#copy-msg").textContent = "Copied. Share it with your hiring team; please don't post it publicly.";
    } catch {
      $("#copy-msg").textContent = "Couldn't copy automatically. Use the link from the resume instead.";
    }
  });
  $("#lock-again").addEventListener("click", () => {
    try { sessionStorage.removeItem(SS_KEY); } catch {}
    location.reload();
  });
}

async function main() {
  initTheme();
  initNav();
  initSecNote();
  initVaultUi();
  fillBars();
  loadStars();

  const ref = new URLSearchParams(location.search).get("ref");
  if (ref && /^[a-z0-9-]{1,24}$/.test(ref)) try { sessionStorage.setItem(SS_REF, ref); } catch {}

  const fromUrl = takeKeyFromUrl();
  let fromSession = null;
  try { fromSession = sessionStorage.getItem(SS_KEY); } catch {}
  count();
  if (fromUrl) await unlock(fromUrl);
  else if (fromSession) await unlock(fromSession, { quiet: true });
}

main();
