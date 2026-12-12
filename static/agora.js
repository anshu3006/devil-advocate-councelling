/* AGORA — interface script */
"use strict";

const PRIORITIES = ["money", "growth", "stability", "wellbeing"];
const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
const finePointer = matchMedia("(pointer: fine)").matches;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const isMac = /Mac|iPhone|iPad/.test(navigator.platform);

/* =========================================================
   Agents: sigils and tints
   ========================================================= */
const EXPERT_SIGILS = ["Α", "Β", "Γ", "Ε", "Ζ"];
const EXPERT_HUES = ["#9fb7ff", "#8de0c0", "#f2c879", "#7fd6e6", "#e6e6ea"];
function agentKind(a) {
  if (a.kind) return a.kind;
  if (/devil/i.test(a.name)) return "devil";
  if (/future/i.test(a.name)) return "future";
  return "expert";
}
function decoratePanel(list) {
  let e = 0;
  return list.map(a => {
    const kind = agentKind(a);
    if (kind === "devil") return { ...a, kind, sigil: "Δ", hue: "#ff9b9b" };
    if (kind === "future") return { ...a, kind, sigil: "Ω", hue: "#c9a3ff" };
    const i = e++;
    return { ...a, kind, sigil: EXPERT_SIGILS[i % 5], hue: EXPERT_HUES[i % 5] };
  });
}
function sigil(agent, size) {
  const s = el("span", "sigil" + (size ? " sigil-" + size : ""));
  s.style.setProperty("--hue", agent.hue || "#e6e6ea");
  s.appendChild(el("span", null, agent.sigil || "?"));
  return s;
}
const ICON = {
  arrow: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>',
  play: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.5v13l11-6.5z"/></svg>',
  page: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="4" y="4" width="16" height="16" rx="4"/><path d="M8 10h8M8 14h5"/></svg>',
  bolt: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M13 3 5 14h6l-1 7 8-11h-6z"/></svg>',
};

/* =========================================================
   Router: four pages, smooth transitions
   ========================================================= */
const PAGES = ["home", "council", "method", "archive"];
function routeFromHash() {
  const r = location.hash.replace(/^#\/?/, "").split(/[?/]/)[0];
  return PAGES.includes(r) ? r : "home";
}
function applyRoute(route) {
  document.querySelectorAll(".page").forEach(p => p.classList.toggle("active", p.dataset.page === route));
  document.body.dataset.current = route;
  document.querySelectorAll("[data-route]").forEach(a => a.classList.toggle("active", a.dataset.route === route && a.closest(".nav-links")));
  moveIndicator();
  window.scrollTo({ top: 0, behavior: "instant" });
  observeReveals();
  if (route === "archive") loadArchive();
  document.title = route === "home" ? "AGORA — a council that argues before you decide" : `AGORA — ${route[0].toUpperCase() + route.slice(1)}`;
}
function transition(fn) {
  if (document.startViewTransition && !reduceMotion) {
    const vt = document.startViewTransition(fn);
    for (const p of [vt.ready, vt.finished, vt.updateCallbackDone]) p.catch(() => {});  // a newer transition may replace this one
  } else fn();
}
function navigate(route) {
  closeMenu(); closePalette();
  if (routeFromHash() === route) { window.scrollTo({ top: 0, behavior: "smooth" }); return; }
  history.pushState(null, "", "#/" + route);
  transition(() => applyRoute(route));
}
window.addEventListener("popstate", () => transition(() => applyRoute(routeFromHash())));
document.addEventListener("click", e => {
  const a = e.target.closest("a[data-route], button[data-route]");
  if (a) { e.preventDefault(); navigate(a.dataset.route); return; }
  const act = e.target.closest("[data-action]");
  if (act && act.dataset.action === "demo") { e.preventDefault(); startReplayFromAnywhere("demo"); }
});

/* Sliding nav indicator that follows hover */
const navLinks = $("navLinks"), indicator = $("navIndicator");
function placeIndicator(link) {
  if (!link) { indicator.style.opacity = 0; return; }
  indicator.style.opacity = 1;
  indicator.style.width = link.offsetWidth + "px";
  indicator.style.transform = `translateX(${link.offsetLeft - 4}px)`;
}
function moveIndicator() { placeIndicator(navLinks.querySelector("a.active")); }
navLinks.addEventListener("mouseover", e => { const a = e.target.closest("a"); if (a) placeIndicator(a); });
navLinks.addEventListener("mouseleave", moveIndicator);
window.addEventListener("resize", moveIndicator);

/* Mobile menu */
function closeMenu() { document.body.classList.remove("menu-open"); $("menuOverlay").setAttribute("aria-hidden", "true"); }
$("burger").addEventListener("click", () => {
  const open = !document.body.classList.contains("menu-open");
  document.body.classList.toggle("menu-open", open);
  $("menuOverlay").setAttribute("aria-hidden", String(!open));
});

/* Scroll state for the nav */
let lastY = 0;
window.addEventListener("scroll", () => {
  const y = window.scrollY;
  document.body.classList.toggle("scrolled", y > 30);
  lastY = y;
  checkFollow();
}, { passive: true });

/* =========================================================
   Dark / light theme, revealed as a circle from the switch
   ========================================================= */
const currentTheme = () => document.documentElement.dataset.theme === "light" ? "light" : "dark";
function syncThemeLabels() {
  const next = currentTheme() === "light" ? "Dark mode" : "Light mode";
  $("themeLabel").textContent = next;
  $("themeBtn").setAttribute("aria-label", "Switch to " + next.toLowerCase());
}
function setTheme(theme, x, y) {
  const apply = () => {
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem("agora-theme", theme); } catch (e) {}
    syncThemeLabels();
  };
  if (!document.startViewTransition || reduceMotion) { apply(); return; }
  const root = document.documentElement;
  root.classList.add("theme-vt");
  const vt = document.startViewTransition(apply);
  vt.ready.then(() => {
    const r = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
    root.animate({ clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${r}px at ${x}px ${y}px)`] },
      { duration: 700, easing: "cubic-bezier(0.65, 0, 0.35, 1)", pseudoElement: "::view-transition-new(root)" });
  }).catch(() => {});
  vt.finished.catch(() => {}).finally(() => root.classList.remove("theme-vt"));
}
function toggleTheme(e) {
  const b = (e && e.currentTarget && e.currentTarget.getBoundingClientRect) ? e.currentTarget.getBoundingClientRect() : null;
  const x = b ? b.left + b.width / 2 : innerWidth - 60, y = b ? b.top + b.height / 2 : 40;
  setTheme(currentTheme() === "light" ? "dark" : "light", x, y);
}
$("themeBtn").addEventListener("click", toggleTheme);
$("themeBtnMobile").addEventListener("click", toggleTheme);
syncThemeLabels();
// Follow the system setting, unless the user has picked a theme here
matchMedia("(prefers-color-scheme: light)").addEventListener("change", ev => {
  let saved = null; try { saved = localStorage.getItem("agora-theme"); } catch (e) {}
  if (!saved) { document.documentElement.dataset.theme = ev.matches ? "light" : "dark"; syncThemeLabels(); }
});

/* =========================================================
   Command palette (Ctrl/Cmd + K)
   ========================================================= */
$("kbdHint").textContent = isMac ? "⌘ K" : "Ctrl K";
const EXAMPLES = [...document.querySelectorAll("[data-ex]")].map(b => ({ label: b.textContent.trim(), text: b.dataset.ex }));
function paletteItems() {
  return [
    { group: "Pages", label: "Home", hint: "01", icon: ICON.page, run: () => navigate("home") },
    { group: "Pages", label: "Council", hint: "02", icon: ICON.page, run: () => navigate("council") },
    { group: "Pages", label: "Method", hint: "03", icon: ICON.page, run: () => navigate("method") },
    { group: "Pages", label: "Archive", hint: "04", icon: ICON.page, run: () => navigate("archive") },
    { group: "Actions", label: "Replay the saved demo", hint: "no models", icon: ICON.play, run: () => startReplayFromAnywhere("demo") },
    { group: "Actions", label: currentTheme() === "light" ? "Switch to dark mode" : "Switch to light mode", hint: "theme", icon: ICON.page, run: () => setTheme(currentTheme() === "light" ? "dark" : "light", innerWidth / 2, innerHeight / 3) },
    ...EXAMPLES.map(x => ({ group: "Start a debate", label: x.label, hint: "fills the dilemma", icon: ICON.bolt, run: () => { navigate("council"); if (!busy()) { $("dilemma").value = x.text; setTimeout(() => $("dilemma").focus(), 300); } } })),
  ];
}
let palSel = 0, palShown = [];
function renderPalette() {
  const q = $("paletteInput").value.trim().toLowerCase();
  palShown = paletteItems().filter(i => !q || (i.label + " " + i.group).toLowerCase().includes(q));
  palSel = Math.min(palSel, Math.max(palShown.length - 1, 0));
  const list = $("paletteList"); list.textContent = "";
  if (!palShown.length) { list.appendChild(el("div", "palette-empty", "Nothing matches that.")); return; }
  let group = "";
  palShown.forEach((it, i) => {
    if (it.group !== group) { group = it.group; list.appendChild(el("div", "palette-group", group)); }
    const b = el("button", "palette-item" + (i === palSel ? " sel" : ""));
    const ico = el("span", "ico"); ico.innerHTML = it.icon;
    b.append(ico, document.createTextNode(it.label), el("small", null, it.hint || ""));
    b.addEventListener("mouseenter", () => { palSel = i; markPal(); });
    b.addEventListener("click", () => { closePalette(); it.run(); });
    list.appendChild(b);
  });
}
function markPal() { $("paletteList").querySelectorAll(".palette-item").forEach((b, i) => b.classList.toggle("sel", i === palSel)); }
function openPalette() { $("paletteScrim").classList.add("open"); $("paletteInput").value = ""; palSel = 0; renderPalette(); setTimeout(() => $("paletteInput").focus(), 40); }
function closePalette() { $("paletteScrim").classList.remove("open"); }
$("openPalette").addEventListener("click", openPalette);
$("paletteScrim").addEventListener("click", e => { if (e.target === $("paletteScrim")) closePalette(); });
$("paletteInput").addEventListener("input", () => { palSel = 0; renderPalette(); });
$("paletteInput").addEventListener("keydown", e => {
  if (e.key === "ArrowDown") { e.preventDefault(); palSel = Math.min(palSel + 1, palShown.length - 1); markPal(); }
  else if (e.key === "ArrowUp") { e.preventDefault(); palSel = Math.max(palSel - 1, 0); markPal(); }
  else if (e.key === "Enter" && palShown[palSel]) { e.preventDefault(); const it = palShown[palSel]; closePalette(); it.run(); }
});
document.addEventListener("keydown", e => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); $("paletteScrim").classList.contains("open") ? closePalette() : openPalette(); }
  else if (e.key === "Escape") { closePalette(); closeMenu(); }
});

/* =========================================================
   Motion: reveals, spotlight, cursor glow, magnetic buttons
   ========================================================= */
const revealObs = "IntersectionObserver" in window ? new IntersectionObserver(entries => {
  for (const en of entries) if (en.isIntersecting) { en.target.classList.add("in"); revealObs.unobserve(en.target); onReveal(en.target); }
}, { threshold: 0.14, rootMargin: "0px 0px -6% 0px" }) : null;
function observeReveals() {
  document.querySelectorAll(".page.active [data-reveal]:not(.in), footer [data-reveal]:not(.in)").forEach(n => {
    if (revealObs && !reduceMotion) revealObs.observe(n); else { n.classList.add("in"); onReveal(n); }
  });
}
function onReveal(node) {
  node.querySelectorAll("[data-count]").forEach(countUp);
  if (node.matches("[data-count]")) countUp(node);
}
function countUp(n) {
  const target = +n.dataset.count; if (!target) { n.textContent = "0"; return; }
  const t0 = performance.now(), dur = 1400;
  const step = t => { const p = Math.min((t - t0) / dur, 1); n.textContent = Math.round(target * (1 - Math.pow(1 - p, 3))); if (p < 1) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}

if (finePointer && !reduceMotion) {
  const glow = $("cursorGlow");
  let tx = -999, ty = -999, cx = -999, cy = -999;
  document.addEventListener("pointermove", e => {
    tx = e.clientX; ty = e.clientY;
    const card = e.target.closest(".spot");
    if (card) { const r = card.getBoundingClientRect(); card.style.setProperty("--mx", (e.clientX - r.left) + "px"); card.style.setProperty("--my", (e.clientY - r.top) + "px"); }
  }, { passive: true });
  const loop = () => {
    cx += (tx - cx) * 0.12; cy += (ty - cy) * 0.12;
    glow.style.setProperty("--cx", cx + "px"); glow.style.setProperty("--cy", cy + "px");
    requestAnimationFrame(loop);
  };
  loop();

  document.addEventListener("pointermove", e => {
    const m = e.target.closest(".magnetic");
    document.querySelectorAll(".magnetic.pull").forEach(b => { if (b !== m) { b.classList.remove("pull"); b.style.transform = ""; } });
    if (!m || m.disabled) return;
    const r = m.getBoundingClientRect();
    const dx = (e.clientX - (r.left + r.width / 2)) / r.width, dy = (e.clientY - (r.top + r.height / 2)) / r.height;
    m.classList.add("pull");
    m.style.transform = `translate(${dx * 8}px, ${dy * 6}px)`;
  }, { passive: true });
}

/* =========================================================
   HOME
   ========================================================= */
// Orbiting council
(function buildOrbit() {
  const orbit = $("orbit");
  const seats = decoratePanel([{ name: "a" }, { name: "b" }, { name: "c" }, { name: "Devil" }, { name: "d" }, { name: "Future" }, { name: "e" }]);
  seats.forEach((a, i) => {
    const s = el("div", "seat3d");
    s.style.setProperty("--a", (i * 360 / seats.length) + "deg");
    const face = el("div", "face");
    face.style.animationDelay = "0s";
    face.appendChild(sigil(a));
    s.appendChild(face);
    orbit.appendChild(s);
  });
})();

// Parallax tilt on the hero scene
if (finePointer && !reduceMotion) {
  const tilt = $("sceneTilt");
  let rx = 0, ry = 0, trx = 0, try_ = 0;
  window.addEventListener("pointermove", e => {
    trx = ((e.clientY / innerHeight) - 0.5) * -10;
    try_ = ((e.clientX / innerWidth) - 0.5) * 14;
  }, { passive: true });
  (function loop() {
    rx += (trx - rx) * 0.06; ry += (try_ - ry) * 0.06;
    tilt.style.setProperty("--rx", rx.toFixed(2) + "deg"); tilt.style.setProperty("--ry", ry.toFixed(2) + "deg");
    requestAnimationFrame(loop);
  })();
}

// Marquee
(function buildMarquee() {
  const items = [["Gemini", "Google"], ["GPT-OSS 120B", "on Groq"], ["Nemotron Ultra", "NVIDIA, on OpenRouter"], ["Qwen", "local, on this laptop"],
    ["Devil’s Advocate", "always seated"], ["Future-You", "+5 years"], ["Stance tracker", "held · shifted · caved"], ["Crux finder", "1–2 questions"]];
  const track = $("marquee");
  for (let r = 0; r < 2; r++) items.forEach(([a, b]) => {
    const it = el("div", "marquee-item");
    it.append(el("span", "sep"), document.createTextNode(a), el("small", null, b));
    if (r) it.setAttribute("aria-hidden", "true");
    track.appendChild(it);
  });
})();

// Cycling claim tags
(function cycleTags() {
  const claims = [
    ["EVIDENCE", "GATE scores stay valid for three years."], ["OPINION", "A startup teaches more than a big firm."],
    ["ASSUMPTION", "You’ll have energy after a 9-hour shift."], ["OPINION", "Family support matters more than salary."],
    ["ASSUMPTION", "The placement will be in core ECE."], ["EVIDENCE", "PSUs recruit through GATE scores."]];
  let k = 0;
  const rows = () => $("tagstack").querySelectorAll(".tagrow");
  setInterval(() => {
    if (document.hidden || routeFromHash() !== "home") return;
    const list = rows(), row = list[k % list.length], c = claims[(k + 3) % claims.length];
    row.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateX(-10px)" }], { duration: 300, easing: "ease-in" }).onfinish = () => {
      row.firstChild.className = "tag " + c[0]; row.firstChild.textContent = c[0][0] + c[0].slice(1).toLowerCase();
      row.lastChild.textContent = c[1];
      row.animate([{ opacity: 0, transform: "translateX(10px)" }, { opacity: 1, transform: "none" }], { duration: 500, easing: "cubic-bezier(.22,1,.36,1)" });
    };
    k++;
  }, 2200);
})();

// Cycling crux questions
(function cycleCrux() {
  const qs = ["Can you give ten focused hours a week to study?", "Would you regret not trying, five years from now?", "Is the offer in the field you actually want?", "Can your family carry one more year without your salary?"];
  const box = $("cruxcycle");
  let cur = el("p", null, qs[0]); box.appendChild(cur);
  let i = 0;
  setInterval(() => {
    if (document.hidden || routeFromHash() !== "home") return;
    i = (i + 1) % qs.length;
    const next = el("p", "pre", qs[i]); box.appendChild(next);
    const old = cur; cur = next;
    requestAnimationFrame(() => requestAnimationFrame(() => { old.classList.add("out"); next.classList.remove("pre"); }));
    setTimeout(() => old.remove(), 1000);
  }, 3200);
})();

// Compare switch
(function compare() {
  const sw = $("cmpSwitch"), knob = $("cmpKnob");
  const set = pane => {
    sw.querySelectorAll("button").forEach(b => b.classList.toggle("on", b.dataset.pane === pane));
    document.querySelectorAll(".compare-pane").forEach(p => p.classList.toggle("off", p.dataset.pane !== pane));
    const on = sw.querySelector("button.on");
    knob.style.width = on.offsetWidth + "px";
    knob.style.transform = `translateX(${on.offsetLeft - 5}px)`;
  };
  sw.addEventListener("click", e => { const b = e.target.closest("button"); if (b) set(b.dataset.pane); });
  requestAnimationFrame(() => set("agora"));
  window.addEventListener("resize", () => set(sw.querySelector("button.on").dataset.pane));
  new MutationObserver(() => set(sw.querySelector("button.on").dataset.pane)).observe(document.body, { attributes: true, attributeFilter: ["data-current"] });
})();

// Tilted number tiles drift with scroll
(function tilesScroll() {
  const t = $("tiles3d"); if (!t || reduceMotion) return;
  window.addEventListener("scroll", () => {
    const r = t.getBoundingClientRect();
    if (r.bottom < 0 || r.top > innerHeight) return;
    t.style.setProperty("--scroll", ((r.top - innerHeight / 2) * -0.12).toFixed(1) + "px");
  }, { passive: true });
})();

// FAQ
(function faq() {
  const items = [
    ["Isn’t this just ChatGPT with roles?", "ChatGPT can perform a debate: one model writes every character and knows how it ends. AGORA runs one. Each agent is a separate call on its own model family, the Devil’s Advocate can’t be talked out of its role, and the result is a disagreement map and a crux, not a verdict."],
    ["Does AGORA tell me what to do?", "No. It shows where experts agree, where they truly split, and the one or two questions only you can answer. The decision stays yours."],
    ["What stops the agents just agreeing with me?", "Agents are told never to change position because you want them to, only when an argument convinces them. After the debate, the stance tracker shows who held, who was persuaded and who caved."],
    ["Can I trust the fact-checker?", "It labels each key claim as evidence, opinion or assumption, and treats invented anecdotes or unsourced numbers as assumptions. Every evidence claim is then checked against AGORA’s saved source library, the web and Wikipedia, and marked as supported, contradicted or unverified, with a link to the source."],
    ["What about medical, legal or money questions?", "AGORA flags them and asks you to consult a qualified professional. It can help you think the question through, never replace that advice."],
  ];
  const list = $("faqList");
  items.forEach(([q, a], i) => {
    const item = el("div", "faq-item" + (i === 0 ? " open" : ""));
    const btn = el("button", "faq-q"); btn.append(el("span", null, q), el("span", "plus"));
    btn.setAttribute("aria-expanded", String(i === 0));
    const ans = el("div", "faq-a"), inner = el("div"); inner.appendChild(el("p", null, a)); ans.appendChild(inner);
    btn.addEventListener("click", () => {
      const open = !item.classList.contains("open");
      list.querySelectorAll(".faq-item.open").forEach(o => { o.classList.remove("open"); o.querySelector(".faq-q").setAttribute("aria-expanded", "false"); });
      item.classList.toggle("open", open); btn.setAttribute("aria-expanded", String(open));
    });
    item.append(btn, ans); list.appendChild(item);
  });
})();

/* =========================================================
   METHOD
   ========================================================= */
(function method() {
  const steps = [
    ["Ask", "Describe your dilemma and set what matters to you. Medical, legal and financial questions get a consult-a-professional notice.", "sliders"],
    ["Assemble", "AGORA seats 2 to 5 experts chosen for your dilemma, plus a Devil’s Advocate and a Future-You.", "seats"],
    ["Argue", "Two rounds, streamed live. In round two every agent must rebut the strongest opposing claim. Interject any time.", "argue"],
    ["Map", "Claims are labelled, evidence is checked against sources, stances are audited, and the splits are drawn as a map of who stands where.", "tags"],
    ["Advise", "A brief weighted by your priorities, ending in the crux: the question only you can answer.", "crux"],
  ];
  const wrap = $("steps");
  steps.forEach(([name, text, viz], i) => {
    const s = el("article", "glass spot step"); s.setAttribute("data-reveal", ""); s.style.setProperty("--d", (i * 0.05) + "s");
    const num = el("div", "step-num chrome-text", String(i + 1).padStart(2, "0"));
    const body = el("div"); body.append(el("h3", null, name), el("p", null, text));
    const v = el("div", "step-viz");
    if (viz === "sliders") {
      const m = el("div", "mini-slider");
      [["money", 60], ["growth", 85], ["stability", 40], ["wellbeing", 70]].forEach(([k, val]) => { const r = el("div"); r.append(el("span", null, k)); const i2 = el("i"); i2.style.setProperty("--v", val + "%"); r.appendChild(i2); m.appendChild(r); });
      v.appendChild(m);
    } else if (viz === "seats") {
      decoratePanel([{ name: "a" }, { name: "b" }, { name: "c" }, { name: "Devil" }, { name: "Future" }]).forEach(a => v.appendChild(sigil(a, "sm")));
    } else if (viz === "argue") {
      const d = decoratePanel([{ name: "a" }, { name: "Devil" }]);
      v.append(sigil(d[0], "sm"), el("span", "mono", "⟷"), sigil(d[1], "sm"));
      v.style.gap = "18px"; v.lastChild.style.color = "var(--dim)";
    } else if (viz === "tags") {
      v.style.flexWrap = "wrap";
      ["EVIDENCE", "OPINION", "ASSUMPTION", "HELD", "CAVED"].forEach(t => v.appendChild(el("span", "tag " + t, t[0] + t.slice(1).toLowerCase())));
    } else {
      const p = el("p", null, "Can you give ten focused hours a week to study?");
      p.style.cssText = "margin:0;font-size:18px;font-weight:600;letter-spacing:-.01em;color:var(--ink);text-align:center";
      v.appendChild(p);
    }
    s.append(num, body, v); wrap.appendChild(s);
  });

  const seats = [
    [{ name: "x", sigil: "Α", hue: "#9fb7ff" }, "First expert", "Opens the case for one side.", "Gemini · backup Flash-Lite"],
    [{ name: "x", sigil: "Β", hue: "#8de0c0" }, "Other experts", "Bring the viewpoints the first one misses.", "GPT-OSS 120B on Groq"],
    [{ name: "Devil", sigil: "Δ", hue: "#ff9b9b" }, "Devil’s Advocate", "Attacks the majority, never shares their model.", "Nemotron Ultra on OpenRouter"],
    [{ name: "Future", sigil: "Ω", hue: "#c9a3ff" }, "Future-You", "Argues as you, five years from now.", "Gemini · backup Flash-Lite"],
  ];
  seats.forEach(([a, h, p, m], i) => {
    const c = el("article", "glass spot seat-card"); c.setAttribute("data-reveal", ""); c.style.setProperty("--d", (i * 0.06) + "s");
    c.append(sigil(a), el("h4", null, h), el("p", null, p), el("div", "model", m));
    $("seating").appendChild(c);
  });

  const pr = [
    ['<path d="M5 12h14"/><path d="M12 5v14" opacity=".25"/>', "No verdicts", "AGORA never picks for you. The brief ends with a question, not an answer."],
    ['<circle cx="12" cy="12" r="8"/><path d="M12 8v5l3 2"/>', "No invented proof", "Agents may not invent people, stories or exact statistics; unsourced claims are labelled assumptions."],
    ['<path d="M12 3 4 7v5c0 5 3.5 8 8 9 4.5-1 8-4 8-9V7z"/>', "No replacing professionals", "Health, legal and money questions carry a clear notice to consult a qualified person."],
  ];
  pr.forEach(([svg, h, p], i) => {
    const c = el("article", "glass spot principle"); c.setAttribute("data-reveal", ""); c.style.setProperty("--d", (i * 0.06) + "s");
    const ic = el("div", "line-ico"); ic.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${svg}</svg>`;
    c.append(ic, el("h4", null, h), el("p", null, p));
    $("principles").appendChild(c);
  });
})();

/* =========================================================
   ARCHIVE
   ========================================================= */
function formatWhen(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return iso;
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short" }) + " · " + d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}
async function loadArchive() {
  const grid = $("archiveGrid");
  let items = [];
  try { items = await fetch("/api/replays").then(r => r.ok ? r.json() : []); } catch (e) { items = []; }
  grid.textContent = "";
  if (!items.length) { grid.appendChild(el("div", "glass empty", "No debates yet. Convene the council and finished debates will appear here.")); return; }
  items.forEach((it, i) => {
    const c = el("article", "glass spot arch-card"); c.setAttribute("data-reveal", ""); c.style.setProperty("--d", Math.min(i * 0.05, 0.4) + "s");
    const top = el("div", "arch-top"); top.appendChild(el("span", null, formatWhen(it.saved_at)));
    if (it.id === "demo") top.appendChild(el("span", "demo-badge", "DEMO"));
    else if (it.partial) top.appendChild(el("span", "tag ASSUMPTION", "Partial"));
    const foot = el("div", "arch-foot"); foot.appendChild(el("span", "mono", "Replay · no models"));
    const play = el("span", "play"); play.innerHTML = ICON.play; foot.appendChild(play);
    c.append(top, el("h4", null, it.dilemma), foot);
    c.addEventListener("click", () => startReplayFromAnywhere(it.id));
    grid.appendChild(c);
  });
  observeReveals();
}

/* =========================================================
   COUNCIL: the debate
   ========================================================= */
let ws = null, panel = [], brief = null, round = 0, liveText = null, replaying = false, interjected = false, running = false;
let turnEls = {};
const busy = () => running || replaying;

/* Sliders (two synced sets: in the ask card and in the brief) */
function buildSliders(container, prefix) {
  for (const p of PRIORITIES) {
    const row = el("div", "slider-row");
    const lab = el("label", null, p); lab.htmlFor = prefix + p;
    const out = el("output", null, "5"); out.id = prefix + "o_" + p;
    const input = el("input"); input.type = "range"; input.min = 0; input.max = 10; input.value = 5; input.id = prefix + p;
    input.style.setProperty("--v", "50%");
    input.addEventListener("input", () => setWeight(p, +input.value));
    row.append(lab, out, input); container.appendChild(row);
  }
}
buildSliders($("sliders"), "p_");
buildSliders($("sliders2"), "q_");
function setWeight(p, v) {
  for (const pre of ["p_", "q_"]) {
    const i = $(pre + p); i.value = v; i.style.setProperty("--v", (v * 10) + "%");
    $(pre + "o_" + p).textContent = v;
  }
  renderOptions(); updateSummary();
}
const weights = () => Object.fromEntries(PRIORITIES.map(p => [p, +$("p_" + p).value]));

document.querySelectorAll(".chip[data-ex]").forEach(b => b.addEventListener("click", () => { if (!busy()) { $("dilemma").value = b.dataset.ex; $("dilemma").focus(); } }));
$("dilemma").addEventListener("keydown", e => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); $("go").click(); } });

function updateSummary() {
  $("askSummary").textContent = $("dilemma").value;
  const w = weights();
  $("askWeights").textContent = PRIORITIES.map(p => `${p} ${w[p]}`).join(" · ");
}
function collapseAsk(on) { $("askCard").classList.toggle("collapsed", on); updateSummary(); }

function setStage(s) {
  const shown = s === "factcheck" || s === "stance" || s === "sources" ? "argue" : s;
  const order = ["ask", "assemble", "argue", "map", "done"];
  const at = order.indexOf(shown);
  document.querySelectorAll("#stages div").forEach((d, i) => { d.className = i === at && s !== "done" ? "on" : i <= at ? "past" : ""; });
  const msg = {
    assemble: "Seating experts suited to your dilemma…",
    factcheck: "The fact-checker is labelling the key claims…",
    sources: "Checking evidence claims against sources…",
    stance: "Checking who held their ground and who gave way…",
    map: "Mapping agreements, splits and the crux…",
    done: "",
  };
  if (s in msg) setStatus(msg[s]);
  if (s === "done") { setSpeaking(-1); }
}
const setStatus = t => { $("status").textContent = t; };
function showError(message) {
  $("error").textContent = message; $("error").classList.remove("hidden");
  setStatus(""); running = false; $("go").disabled = false;
}

/* Chamber: seats arranged on an arc */
function renderChamber() {
  const arc = $("arc");
  arc.querySelectorAll(".seatpos").forEach(n => n.remove());
  const n = panel.length;
  $("chamberCount").textContent = `${n} seats · ${new Set(panel.map(a => a.model).filter(Boolean)).size || 1} model families`;
  const wide = arc.clientWidth > 640;
  panel.forEach((a, i) => {
    const t = n === 1 ? 0.5 : i / (n - 1);
    const ang = Math.PI * (0.92 - 0.84 * t);
    const x = 50 + Math.cos(ang) * (wide ? 42 : 40);
    const y = (wide ? 80 : 76) - Math.sin(ang) * (wide ? 64 : 58);
    const s = el("div", "seatpos");
    s.style.left = x + "%"; s.style.top = y + "%";
    s.dataset.idx = i;
    s.append(sigil(a), el("b", null, a.name), el("small", null, a.model || ""));
    arc.appendChild(s);
    setTimeout(() => s.classList.add("in"), 120 + i * 110);
  });
  $("chamber").classList.remove("hidden");
}
function setSpeaking(idx) {
  document.querySelectorAll(".seatpos").forEach(s => s.classList.toggle("speaking", +s.dataset.idx === idx));
  const pod = $("podium");
  if (idx < 0) { pod.classList.add("idle"); $("podiumWho").textContent = "—"; return; }
  pod.classList.remove("idle"); $("podiumWho").textContent = panel[idx].name;
}
window.addEventListener("resize", () => { if (panel.length && !$("chamber").classList.contains("hidden")) { renderChamber(); document.querySelectorAll(".seatpos").forEach(s => s.classList.add("in")); } });

/* The page never scrolls by itself. The reader can choose to follow the debate with the button,
   and any scroll of their own hands control straight back to them. */
let follow = false, briefPending = false;
function checkFollow() {
  const btn = $("jumpLive");
  if (routeFromHash() !== "council") { btn.classList.remove("show"); return; }
  if (briefPending) { btn.textContent = "Brief ready ↓"; btn.classList.add("show"); return; }
  btn.textContent = "Follow live ↓";
  btn.classList.toggle("show", busy() && !follow && panel.length > 0);
}
const stopFollowing = () => { if (follow) { follow = false; checkFollow(); } };
window.addEventListener("wheel", stopFollowing, { passive: true });
window.addEventListener("touchmove", stopFollowing, { passive: true });
window.addEventListener("keydown", e => { if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(e.key)) stopFollowing(); });
$("jumpLive").addEventListener("click", () => {
  if (briefPending) {
    briefPending = false;
    $("brief").scrollIntoView({ behavior: "smooth", block: "start" });
  } else { follow = true; scrollToLive(true); }
  checkFollow();
});
function scrollToLive(force) {
  if (!force && (!follow || routeFromHash() !== "council")) return;
  const target = $("status");
  const y = target.getBoundingClientRect().top + window.scrollY - window.innerHeight + 200;
  if (y > window.scrollY || force) window.scrollTo({ top: y, behavior: "smooth" });
}

/* Start a live debate */
$("go").addEventListener("click", () => {
  if (busy()) return;
  const dilemma = $("dilemma").value.trim();
  if (!dilemma) { showError("Please enter a dilemma first."); $("dilemma").focus(); return; }
  $("error").classList.add("hidden");
  running = true; follow = false; briefPending = false;
  $("go").disabled = true; $("dilemma").readOnly = true;
  collapseAsk(true);
  ws = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/ws");
  ws.onopen = () => ws.send(JSON.stringify({ dilemma, priorities: weights() }));
  ws.onmessage = e => handle(JSON.parse(e.data));
  ws.onerror = () => showError("Connection to the AGORA server failed.");
  ws.onclose = () => { if (running) { running = false; $("interjectBox").classList.remove("show"); } };
});

function sendInterjection() {
  const text = $("interjectText").value.trim();
  if (!text || !ws || ws.readyState !== 1) return;
  ws.send(JSON.stringify({ type: "interject", text }));
  $("interjectText").value = "";
  setStatus("Your interjection will be heard before the next speaker.");
}
$("interjectBtn").addEventListener("click", sendInterjection);
$("interjectText").addEventListener("keydown", e => { if (e.key === "Enter") sendInterjection(); });

function agentIndexByName(name) {
  const n = (name || "").toLowerCase();
  return panel.findIndex(a => a.name.toLowerCase() === n || n.includes(a.name.toLowerCase()));
}

function handle(m) {
  switch (m.type) {
    case "safety":
      if (m.areas && m.areas.length) {
        $("safety").textContent = "This looks like a " + m.areas.join(" / ") + " question. AGORA can help you think it through, but please consult a qualified professional before acting.";
        $("safety").classList.remove("hidden");
      }
      break;
    case "stage":
      setStage(m.stage);
      if (m.stage === "done") { $("interjectBox").classList.remove("show"); running = false; checkFollow(); }
      break;
    case "panel":
      panel = decoratePanel(m.panel);
      renderChamber();
      if (!replaying) $("interjectBox").classList.add("show");
      checkFollow();
      break;
    case "round": {
      round = m.round;
      const d = el("div", "round-div");
      d.append(el("span", null, "Round " + m.round), el("em", null, m.round === 1 ? "Opening positions" : "Cross-examination"));
      $("debate").appendChild(d);
      break;
    }
    case "turn_start": {
      const a = panel[m.agent];
      const t = el("article", "glass turn spot");
      const head = el("div", "turn-head"), who = el("div", "who");
      who.append(el("b", null, a.name), el("small", null, [a.model, "round " + (m.round || round)].filter(Boolean).join(" · ")));
      head.append(sigil(a, "sm"), who, el("span", "vslot"));
      liveText = el("p", "text live");
      t.append(head, liveText, el("div", "claims"));
      $("debate").appendChild(t);
      turnEls[(m.round || round) + ":" + m.agent] = t;
      setSpeaking(m.agent);
      setStatus(a.name + " is speaking…");
      scrollToLive();
      break;
    }
    case "token": if (liveText) { liveText.textContent += m.text; scrollToLive(); } break;
    case "turn_end": if (liveText) liveText.classList.remove("live"); setStatus(""); break;
    case "interjection": {
      interjected = true;
      const t = el("article", "glass turn user");
      const head = el("div", "turn-head"), who = el("div", "who");
      who.append(el("b", null, "You"), el("small", null, "interjection"));
      head.append(sigil({ sigil: "✱", hue: "#ffffff" }, "sm"), who);
      t.append(head, el("p", "text", m.text));
      $("debate").appendChild(t);
      scrollToLive();
      break;
    }
    case "claims":
      for (const c of m.claims || []) {
        const target = turnEls[m.round + ":" + agentIndexByName(c.speaker)];
        if (!target) continue;
        const row = el("div", "claim");
        row.dataset.claim = c.claim;
        row.append(el("span", "tag " + c.label, c.label[0] + c.label.slice(1).toLowerCase()), el("span", null, c.claim), el("em", null, c.why));
        target.querySelector(".claims").appendChild(row);
        if (c.check) addCheck(row, c.check);
      }
      break;
    case "sources":
      for (const c of m.claims || []) {
        if (!c.check) continue;
        const target = turnEls[m.round + ":" + agentIndexByName(c.speaker)];
        const row = target && [...target.querySelectorAll(".claim")].find(r => r.dataset.claim === c.claim);
        if (row && !row.querySelector(".check")) addCheck(row, c.check);
      }
      break;
    case "stances": renderStances(m.stances || []); break;
    case "brief":
      brief = m.brief;
      $("crux").textContent = "";
      brief.crux_questions.forEach(q => $("crux").appendChild(el("p", null, q.replace(/^[^:?]{1,40}:\s*/, ""))));
      $("agree").textContent = "";
      brief.agreements.forEach(a => $("agree").appendChild(el("li", null, a)));
      renderMap();
      $("printDilemma").textContent = $("dilemma").value;
      renderOptions();
      $("brief").classList.remove("hidden");
      if (!replaying) $("pin").classList.remove("hidden");
      if (follow) setTimeout(() => { if (routeFromHash() === "council") $("brief").scrollIntoView({ behavior: "smooth", block: "start" }); }, 250);
      else briefPending = true;
      checkFollow();
      break;
    case "notice": setStatus(m.message); break;
    case "error": showError(m.message); break;
  }
}

const savedOn = iso => {
  const d = new Date(iso);
  return isNaN(d) ? "" : ", saved " + d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
};

/* Source verdict under an EVIDENCE claim */
function addCheck(row, check) {
  const labels = { SUPPORTED: "Source agrees", CONTRADICTED: "Source disagrees", UNVERIFIED: "No supporting source" };
  const line = el("div", "check " + (check.verdict || "UNVERIFIED"));
  line.appendChild(el("span", "check-verdict", labels[check.verdict] || labels.UNVERIFIED));
  if (check.note) line.appendChild(el("span", "check-note", check.note));
  if (check.source && /^https:\/\//.test(check.source.url || "")) {
    const a = el("a", "check-link", (check.source.title || "Source") + (check.via === "web" ? " · web" : check.via === "library" ? " · saved library" + savedOn(check.saved_at) : check.via ? " · " + check.via : ""));
    a.href = check.source.url; a.target = "_blank"; a.rel = "noopener noreferrer";
    line.appendChild(a);
  }
  row.appendChild(line);
}

/* Stance tracker */
function renderStances(stances) {
  const count = v => stances.filter(x => x.verdict === v).length;
  const card = el("section", "glass stances");
  card.appendChild(el("h3", null, "Did the council hold its ground?"));
  const parts = [`${count("HELD")} of ${stances.length} held their position`];
  if (count("SHIFTED")) parts.push(`${count("SHIFTED")} changed their mind for a stated reason`);
  parts.push(count("CAVED") ? `${count("CAVED")} gave way without a reason` : "none gave way without a reason");
  card.appendChild(el("p", "stance-sum", parts.join(" · ") + (interjected ? ", after your interjection." : ".")));
  for (const x of stances) {
    const idx = panel.findIndex(a => a.name === x.agent);
    const a = panel[idx] || { name: x.agent, sigil: "?", hue: "#fff" };
    const row = el("div", "stance-row");
    const who = el("div", "who"); who.append(sigil(a, "xs"), document.createTextNode(a.name));
    const badge = el("div"); badge.appendChild(el("span", "tag " + x.verdict, x.verdict[0] + x.verdict.slice(1).toLowerCase()));
    const path = el("div", "path", x.verdict === "HELD" ? x.final : `${x.opening} → ${x.final}`);
    path.appendChild(el("i", null, x.reason));
    row.append(who, badge, path);
    card.appendChild(row);
    const last = turnEls[round + ":" + idx];
    if (last) last.querySelector(".vslot").replaceChildren(el("span", "tag " + x.verdict, x.verdict[0] + x.verdict.slice(1).toLowerCase()));
    const seat = document.querySelector(`.seatpos[data-idx="${idx}"]`);
    if (seat) { seat.querySelector(".vchip")?.remove(); const v = el("span", "tag vchip " + x.verdict, x.verdict[0] + x.verdict.slice(1).toLowerCase()); seat.appendChild(v); }
  }
  $("debate").appendChild(card);
  scrollToLive();
}

/* Disagreement map */
function svgEl(tag, attrs) {
  const e = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  return e;
}
function readSide(side) {
  let names = [], position = "";
  if (typeof side === "string") {
    const cut = side.indexOf(":");
    const head = cut > 0 && cut < 90 ? side.slice(0, cut) : side;
    position = cut > 0 && cut < 90 ? side.slice(cut + 1).trim() : side;
    names = [head];
  } else if (side) { position = side.position || ""; names = side.agents || []; }
  const text = names.join(" | ").toLowerCase();
  const agents = panel.map((a, i) => text.includes(a.name.toLowerCase()) ? i : -1).filter(i => i >= 0);
  return { agents, position };
}
function mapBox(x, y, w, h, cls, label, text) {
  const fo = svgEl("foreignObject", { x, y, width: w, height: h });
  const box = el("div", "mapbox " + cls);
  if (label) box.appendChild(el("b", null, label));
  box.appendChild(document.createTextNode(text));
  box.title = text; fo.appendChild(box);
  return fo;
}
function renderMap() {
  const W = 800, CH = 380, rows = brief.disagreements.length;
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${rows * CH}`, role: "img", "aria-label": "Map of where the council splits" });
  const defs = svgEl("defs", {});
  const g = svgEl("linearGradient", { id: "tileg", x1: 0, y1: 0, x2: 0, y2: 1 });
  g.append(svgEl("stop", { offset: 0, "stop-color": "#3a3a40" }), svgEl("stop", { offset: 1, "stop-color": "#0c0c0e" }));
  defs.appendChild(g); svg.appendChild(defs);
  brief.disagreements.forEach((d, r) => {
    const top = r * CH;
    const a = readSide(d.side_a), b = readSide(d.side_b);
    b.agents = b.agents.filter(i => !a.agents.includes(i));
    const neither = panel.map((_, i) => i).filter(i => !a.agents.includes(i) && !b.agents.includes(i));
    for (const cx of [195, 605]) svg.appendChild(svgEl("path", { d: `M400 ${top + 66} C400 ${top + 92}, ${cx} ${top + 78}, ${cx} ${top + 104}`, fill: "none", style: "stroke: rgb(var(--fg) / 0.25)", "stroke-width": 1.5 }));
    svg.appendChild(mapBox(220, top + 6, 360, 60, "issue", null, d.issue));
    svg.appendChild(mapBox(20, top + 104, 350, 128, "side", "Side A", a.position));
    svg.appendChild(mapBox(430, top + 104, 350, 128, "side", "Side B", b.position));
    const vs = svgEl("text", { x: 400, y: top + 174, "text-anchor": "middle", "font-family": "ui-monospace, monospace", "font-size": 12, "font-weight": 700, style: "fill: rgb(var(--fg) / 0.35)" });
    vs.textContent = "VS"; svg.appendChild(vs);
    const row = [...a.agents.map(i => [i, "a"]), ...neither.map(i => [i, null]), ...b.agents.map(i => [i, "b"])];
    const slot = 720 / Math.max(row.length, 1), stagger = slot < 115;
    row.forEach(([idx, side], n) => {
      const ag = panel[idx], x = 40 + slot * (n + 0.5), y = top + 292, linked = side !== null;
      if (linked) {
        const members = side === "a" ? a.agents : b.agents, k = members.indexOf(idx);
        const x2 = (side === "a" ? 45 : 455) + (k + 0.5) * (300 / members.length);
        svg.appendChild(svgEl("path", { d: `M${x} ${y - 22} C${x} ${y - 48}, ${x2} ${top + 262}, ${x2} ${top + 232}`, fill: "none", stroke: ag.hue, "stroke-width": 1.8, opacity: 0.85 }));
      }
      svg.appendChild(svgEl("rect", { x: x - 22, y: y - 22, width: 44, height: 44, rx: 13, fill: linked ? "url(#tileg)" : "transparent", stroke: linked ? "rgba(255,255,255,0.3)" : ag.hue, "stroke-width": linked ? 1 : 1.4, "stroke-dasharray": linked ? "" : "4 3" }));
      const t = svgEl("text", { x, y: y + 7, "text-anchor": "middle", "font-family": "Cambria, Georgia, serif", "font-size": 20, "font-weight": 600, fill: ag.hue });
      t.textContent = ag.sigil;
      const name = svgEl("text", { x, y: y + (stagger && n % 2 ? 58 : 40), "text-anchor": "middle", "font-family": "system-ui, sans-serif", "font-size": 11.5, style: "fill: var(--ink-2)" });
      name.textContent = ag.name;
      svg.append(t, name);
    });
  });
  $("mapGraph").replaceChildren(svg);
}

function renderOptions() {
  if (!brief) return;
  const w = weights();
  const total = PRIORITIES.reduce((s, p) => s + w[p], 0) || 1;
  const box = $("options");
  const scored = brief.options.map(o => ({ ...o, fit: PRIORITIES.reduce((s, p) => s + ((o.scores || {})[p] || 0) * w[p], 0) / total })).sort((x, y) => y.fit - x.fit);
  // Reuse rows so the bars animate when sliders move
  const existing = new Map([...box.children].map(c => [c.dataset.name, c]));
  scored.forEach(o => {
    let d = existing.get(o.name);
    if (!d) {
      d = el("div", "opt"); d.dataset.name = o.name;
      const row = el("div", "row"); row.append(el("span", null, o.name), el("span"));
      const bar = el("div", "bar"); bar.appendChild(el("div"));
      d.append(row, bar, el("small", null, "Biggest risk: " + o.risk));
    }
    d.querySelector(".row span:last-child").textContent = o.fit.toFixed(1) + " / 10";
    box.appendChild(d);
    requestAnimationFrame(() => { d.querySelector(".bar div").style.width = (o.fit * 10) + "%"; });
  });
}

$("pdf").addEventListener("click", () => {
  const w = weights();
  $("printPriorities").textContent = "Priorities: " + PRIORITIES.map(p => `${p} ${w[p]}/10`).join(", ");
  window.print();
});
$("pin").addEventListener("click", async () => {
  const resp = await fetch("/api/replay/pin", { method: "POST" });
  $("pin").textContent = resp.ok ? "Saved as the demo replay" : "Could not save this run";
  $("pin").disabled = true;
});

/* Reset for a new dilemma, without reloading */
function resetCouncil() {
  if (ws) { try { ws.close(); } catch (e) {} ws = null; }
  running = false; replaying = false; panel = []; brief = null; round = 0; liveText = null; interjected = false; turnEls = {};
  ["debate", "crux", "agree", "options", "mapGraph"].forEach(id => $(id).textContent = "");
  ["brief", "chamber", "recorded", "safety", "error", "pin"].forEach(id => $(id).classList.add("hidden"));
  $("pin").disabled = false; $("pin").textContent = "Save this run as the demo replay";
  follow = false; briefPending = false;
  $("interjectBox").classList.remove("show"); $("jumpLive").classList.remove("show");
  $("go").disabled = false; $("dilemma").readOnly = false;
  collapseAsk(false); setStage("ask"); setStatus(""); setSpeaking(-1);
  window.scrollTo({ top: 0, behavior: "smooth" });
  setTimeout(() => $("dilemma").focus(), 400);
}
$("resetBtn").addEventListener("click", resetCouncil);
$("reset2").addEventListener("click", resetCouncil);

/* Replays */
const PAUSE = { token: 34, stage: 450, panel: 1100, round: 700, turn_start: 420, turn_end: 450, interjection: 900, claims: 800, stances: 900, brief: 900 };
fetch("/api/replay").then(r => { if (r.ok) $("replay").classList.remove("hidden"); }).catch(() => {});
$("replay").addEventListener("click", () => playReplay("demo"));

async function startReplayFromAnywhere(id) {
  if (busy()) { navigate("council"); return; }
  if (routeFromHash() !== "council") { navigate("council"); await sleep(450); }
  if (panel.length || brief) resetCouncil();
  await sleep(150);
  playReplay(id);
}
async function playReplay(id) {
  if (busy()) return;
  const resp = await fetch("/api/replays/" + encodeURIComponent(id));
  if (!resp.ok) { showError("That recorded debate could not be found."); return; }
  const rec = await resp.json();
  replaying = true; follow = false; briefPending = false;
  $("error").classList.add("hidden");
  $("go").disabled = true;
  $("dilemma").value = rec.dilemma; $("dilemma").readOnly = true;
  for (const p of PRIORITIES) if (rec.priorities && rec.priorities[p] != null) setWeight(p, +rec.priorities[p]);
  collapseAsk(true);
  $("recorded").classList.remove("hidden");
  for (const ev of rec.events) {
    if (!replaying) return;  // reset while playing
    await sleep(PAUSE[ev.type] || 200);
    if (!replaying) return;
    handle(ev);
  }
  replaying = false; checkFollow();
}

/* =========================================================
   Boot
   ========================================================= */
applyRoute(routeFromHash());
requestAnimationFrame(moveIndicator);
