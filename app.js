/* Bank Protect — manual tracking for PhonePe / Paytm payments across banks, a bank schedule,
   statement upload and "use this bank" suggestions. Everything stays on the phone (localStorage). */
(function () {
  "use strict";
  const A = window.Android || null; // native bridge (absent in a plain browser)
  const KEY = "bp1";
  const DAY = 864e5;
  const $ = s => document.querySelector(s);
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const inr = v => "₹" + Math.round(Math.max(0, v)).toLocaleString("en-IN");
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const sod = t => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const dkey = t => { const d = new Date(t); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
  const addDays = (t, n) => { const d = new Date(sod(t)); d.setDate(d.getDate() + n); return d.getTime(); };
  const monthStart = off => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(1); d.setMonth(d.getMonth() + off); return d.getTime(); };
  const fmt = (t, o) => new Date(t).toLocaleDateString("en-IN", o);
  const timeOf = t => new Date(t).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });

  // ---------------- State ----------------
  const BANK_COLORS = { "Kotak": "#1c3f94", "Airtel Payments Bank": "#d7191f", "Jio Payments Bank": "#e39a1c", "SBI": "#2c74d6",
    "HDFC": "#004c8f", "ICICI": "#b02a30", "Axis": "#97144d", "Indian Bank": "#1a4fa0", "Canara": "#0091d5", "Paytm Payments Bank": "#00b9f1" };
  const SHORT = { "Airtel Payments Bank": "Airtel", "Jio Payments Bank": "Jio", "Paytm Payments Bank": "Paytm Bank" };
  const short = n => SHORT[n] || n;
  const initials = n => { const w = short(n).split(/\s+/); return (w.length > 1 ? w[0][0] + w[1][0] : short(n).slice(0, 2)).toUpperCase(); };

  function defaults() {
    const today = sod(Date.now());
    return {
      banks: [],
      txns: [],
      accounts: {},
      schedule: { mode: "rotate", order: [], anchor: today, anchorIdx: 0, weekly: {}, overrides: {} },
      settings: { lang: "ta", theme: "claude", budget: 20000, geminiKey: "", reminder: { on: false, time: "08:00" } },
      advice: { text: "", time: 0, err: "" },
      migrated: false,
      setupDone: false
    };
  }
  let S;
  try {
    const raw = localStorage.getItem(KEY), saved = JSON.parse(raw || "{}");
    S = Object.assign(defaults(), saved);
    if (raw && !("setupDone" in saved)) S.setupDone = true; // people who used the app before this version
  } catch (e) { S = defaults(); }
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) {} syncPlan(); };
  const T = (ta, en) => S.settings.lang === "en" ? en : ta;

  const bankNames = () => S.banks.map(b => b.name);
  const bankOf = n => S.banks.find(b => b.name === n);
  const colorOf = n => (bankOf(n) && bankOf(n).color) || BANK_COLORS[n] || "#6b7280";
  const av = (n, cls) => `<div class="av ${cls || ""}" style="background:${colorOf(n)}">${esc(initials(n || "?"))}</div>`;

  // ---------------- Schedule ----------------
  function bankForDay(t) {
    const names = bankNames();
    if (!names.length) return "";
    const k = dkey(t), sc = S.schedule;
    if (sc.overrides[k] && names.includes(sc.overrides[k])) return sc.overrides[k];
    if (sc.mode === "weekly") { const w = sc.weekly[new Date(t).getDay()]; if (w && names.includes(w)) return w; }
    const order = (sc.order || []).filter(n => names.includes(n));
    names.forEach(n => { if (!order.includes(n)) order.push(n); });
    const diff = Math.round((sod(t) - sod(sc.anchor || Date.now())) / DAY);
    return order[(((sc.anchorIdx || 0) + diff) % order.length + order.length) % order.length];
  }
  function setToday(bank) {
    const sc = S.schedule, today = sod(Date.now());
    sc.overrides[dkey(today)] = bank;
    if (sc.mode === "rotate") { const order = sc.order.filter(n => bankNames().includes(n)); const i = order.indexOf(bank); if (i >= 0) { sc.order = order; sc.anchor = today; sc.anchorIdx = i; } }
    save();
  }

  // ---------------- Numbers ----------------
  function stats(off = 0) {
    const ms = monthStart(off), me = monthStart(off + 1), today = sod(Date.now());
    const paidTo = new Set(S.txns.filter(t => t.type === "out" && t.party).map(t => t.party.toLowerCase()));
    const B = {};
    bankNames().forEach(n => B[n] = { name: n, todayOut: 0, todayCnt: 0, monthIn: 0, monthOut: 0, strangers: new Set(), limit: (bankOf(n) || {}).limit || 5000 });
    const R = { in: 0, out: 0, todayOut: 0, txns: [], banks: B, strangers: new Set(), other: {} };
    for (const t of S.txns) {
      const b = B[t.bank];
      if (t.type === "out" && t.time >= today && t.time < today + DAY) { R.todayOut += t.amount; if (b) { b.todayOut += t.amount; b.todayCnt++; } }
      if (t.time < ms || t.time >= me) continue;
      R.txns.push(t);
      const p = (t.party || "").toLowerCase();
      if (t.type === "in") { R.in += t.amount; if (p && !paidTo.has(p)) { R.strangers.add(p); if (b) b.strangers.add(p); } }
      else R.out += t.amount;
      if (b) { if (t.type === "in") b.monthIn += t.amount; else b.monthOut += t.amount; }
      else if (t.bank) { const o = R.other[t.bank] = R.other[t.bank] || [0, 0]; o[t.type === "in" ? 1 : 0] += t.amount; }
    }
    R.txns.sort((a, b) => b.time - a.time);
    return R;
  }

  /** Which bank to pay from now. amount is optional. */
  function suggest(st, amount) {
    amount = amount || 0;
    const today = bankForDay(Date.now());
    const list = Object.values(st.banks).map(b => {
      const left = b.limit - b.todayOut;
      let score = 0;
      if (b.name === today) score += 100;
      if (left >= amount && left > 0) score += 50; else score -= 200;
      if (b.todayCnt >= 18 || b.todayOut + amount > 100000) score -= 500; // UPI daily limits
      score += Math.min(left, 20000) / 1000;
      score -= b.monthOut / 10000;
      return { b, left, score };
    }).sort((x, y) => y.score - x.score);
    const best = list[0];
    if (!best) return null;
    const why = [];
    if (best.b.name === today) why.push(T("Innaikku schedule-la " + short(today) + " thaan", "Today's schedule says " + short(today)));
    else if (today && st.banks[today]) why.push(T(short(today) + " innaikku limit mudinjuchu, athanaala " + short(best.b.name), short(today) + " is at today's limit, so " + short(best.b.name)));
    if (best.left > 0) why.push(T("Innaikku innum " + inr(best.left - amount) + " anuppalaam", inr(best.left - amount) + " left to send today"));
    why.push(T("Intha maasam " + inr(best.b.monthOut) + " anuppiyachu", inr(best.b.monthOut) + " sent this month"));
    const nxt = [bankForDay(addDays(Date.now(), 1)), bankForDay(addDays(Date.now(), 2))];
    return { bank: best.b.name, ok: best.left >= amount && best.left > 0, why, next: nxt };
  }

  function alerts(st) {
    const out = [];
    Object.values(st.banks).forEach(b => {
      if (b.todayOut > b.limit) out.push(["bad", T(short(b.name) + " limit thaandiyachu", short(b.name) + " limit crossed"), T("Innaikku " + inr(b.todayOut) + " / limit " + inr(b.limit) + ". Vera bank use pannunga.", inr(b.todayOut) + " today, limit " + inr(b.limit) + ". Use another bank.")]);
      if (b.strangers.size > 15) out.push(["bad", T(short(b.name) + ": freeze risk", short(b.name) + ": freeze risk"), T("Intha maasam " + b.strangers.size + " theriyaatha aalunga panam anuppirukkaanga. Niraiya per-kitta irunthu chinna amount varrathu thaan account freeze aaga mukkiya kaaranam. Intha bank-la periya balance vachukkaatheenga.", b.strangers.size + " unknown people sent money to this bank this month. Many small credits from strangers is the main reason accounts get frozen. Don't keep a big balance here.")]);
      else if (b.strangers.size > 5) out.push(["warn", T(short(b.name) + ": kavanam", short(b.name) + ": caution"), T(b.strangers.size + " theriyaatha senders intha maasam.", b.strangers.size + " unknown senders this month.")]);
    });
    if (S.settings.budget > 0 && st.out > S.settings.budget) out.push(["warn", T("Maasa budget thaandiyachu", "Monthly budget crossed"), T(inr(st.out) + " selavu, budget " + inr(S.settings.budget), inr(st.out) + " spent, budget " + inr(S.settings.budget))]);
    return out;
  }

  // ---------------- UI shell ----------------
  const ICON = {
    home: '<path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
    cal: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
    more: '<circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/>',
    left: '<path d="m15 18-6-6 6-6"/>', right: '<path d="m9 18 6-6-6-6"/>', up: '<path d="m18 15-6-6-6 6"/>', down: '<path d="m6 9 6 6 6-6"/>',
    spark: '<path d="M12 3l1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2z"/>',
    upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12"/>',
    shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/>',
    trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/>',
    bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.94 1.94 0 0 0 3.4 0"/>'
  };
  const icon = (n, extra) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" ${extra || ""}>${ICON[n]}</svg>`;

  let tab = "home", histOff = 0, histFilter = "all", draft = null;
  const TABS = [["home", "home", "Home"], ["sched", "cal", "Schedule"], ["add", "plus", "Add"], ["hist", "list", "History"], ["more", "more", "More"]];

  function applyTheme() {
    document.documentElement.dataset.theme = S.settings.theme;
    const bg = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim();
    if (A && A.setBars) A.setBars(bg, S.settings.theme !== "dark");
  }

  function render() {
    applyTheme();
    if (!S.setupDone) { renderSetup(); return; }
    $("#tabs").style.display = "";
    const titles = { home: "Bank Protect", sched: "Schedule", add: T("Puthu payment", "New payment"), hist: "History", more: T("Innum", "More") };
    $("#title").textContent = titles[tab];
    const v = { home, sched, add, hist, more }[tab]();
    $("#view").innerHTML = `<div class="view">${v}</div>`;
    $("#tabs").innerHTML = TABS.map(([k, ic, label]) => `<button data-tab="${k}" class="${k === tab ? "on" : ""} ${k === "add" ? "add" : ""}" aria-label="${label}">${icon(ic)}<span>${k === "add" ? "" : label}</span></button>`).join("");
    requestAnimationFrame(() => document.querySelectorAll(".meter i[data-w]").forEach(i => i.style.width = i.dataset.w + "%"));
    bindView();
  }
  function go(t) { tab = t; $("main").scrollTop = 0; render(); }

  // ---------------- First-time setup (a new phone, eg. a family member's) ----------------
  const COMMON = ["SBI", "Indian Bank", "IOB", "Canara", "Kotak", "HDFC", "ICICI", "Axis", "KVB", "TMB", "City Union", "Bank of Baroda",
    "Union Bank", "PNB", "Bank of India", "Federal", "IDFC First", "India Post Bank", "Airtel Payments Bank", "Jio Payments Bank", "Paytm Payments Bank"];
  let setupPick = null, setupLimit = 5000;
  function renderSetup() {
    if (!setupPick) setupPick = S.banks.map(b => b.name);
    $("#title").textContent = "Bank Protect";
    $("#tabs").style.display = "none";
    const all = [...new Set(COMMON.concat(setupPick))];
    $("#view").innerHTML = `<div class="view">
      <section class="hero"><div class="big" style="font-size:28px">${T("Vanakkam! Unga banks ethu?", "Welcome! Which banks do you use?")}</div>
        <div class="sub sm" style="margin-top:6px">${T("PhonePe / Paytm-la pay panna use pannura banks-a thodunga. Thodura order-la thaan ovvoru naalum bank maarum. Appuram maathikalaam.", "Tap the banks you pay from with PhonePe or Paytm. Days rotate in the order you tap them. You can change this later.")}</div></section>
      <section class="card stack">
        <div class="seg">${[["ta", "Tanglish"], ["en", "English"]].map(([k, l]) => `<button data-slang="${k}" class="${S.settings.lang === k ? "on" : ""}">${l}</button>`).join("")}</div>
        <div class="chips">${all.map(n => { const i = setupPick.indexOf(n); return `<button class="chip ${i >= 0 ? "on" : ""}" data-sb="${esc(n)}"><span class="dot" style="background:${colorOf(n)}"></span>${esc(short(n))}${i >= 0 ? ` <span class="badge pri">${i + 1}</span>` : ""}</button>`; }).join("")}</div>
        <div class="row"><input class="input" id="sNew" placeholder="${T("Vera bank peru", "Other bank name")}" style="flex:1"><button class="btn" id="sAdd">${icon("plus")}</button></div>
        <div class="field"><label>${T("Oru bank-la oru naalaikku evlo anuppalaam? (₹)", "Daily send limit per bank (₹)")}</label><input class="input num" id="sLim" inputmode="numeric" value="${setupLimit}"></div>
        <button class="btn pri block" id="sGo" ${setupPick.length ? "" : "disabled style=opacity:.5"}>${setupPick.length ? T(setupPick.length + " banks-oda start pannu", "Start with " + setupPick.length + " bank(s)") : T("Kammi-a oru bank select pannunga", "Pick at least one bank")}</button>
      </section></div>`;
    const on = (sel, ev, fn) => document.querySelectorAll(sel).forEach(e => e.addEventListener(ev, fn));
    on("[data-slang]", "click", e => { S.settings.lang = e.currentTarget.dataset.slang; renderSetup(); });
    on("[data-sb]", "click", e => { const n = e.currentTarget.dataset.sb, i = setupPick.indexOf(n); if (i >= 0) setupPick.splice(i, 1); else setupPick.push(n); renderSetup(); });
    on("#sAdd", "click", () => { const v = $("#sNew").value.trim(); if (!v) return; const n = Statement.canon(v) || v; if (!setupPick.includes(n)) setupPick.push(n); renderSetup(); });
    on("#sLim", "input", e => setupLimit = parseFloat(e.target.value) || 0);
    on("#sGo", "click", () => {
      if (!setupPick.length) return;
      const lim = setupLimit > 0 ? setupLimit : 5000;
      S.banks = setupPick.map(n => ({ name: n, color: BANK_COLORS[n] || ["#1c3f94", "#d7191f", "#e39a1c", "#2c74d6", "#3f7d58", "#7c3aed", "#0f766e"][setupPick.indexOf(n) % 7], limit: lim }));
      S.schedule = { mode: "rotate", order: setupPick.slice(), anchor: sod(Date.now()), anchorIdx: 0, weekly: {}, overrides: {} };
      S.setupDone = true;
      setupPick = null;
      save();
      tab = "home";
      render();
      toast(T("Ready! Innaikku " + short(S.banks[0].name) + " use pannunga.", "Ready! Use " + short(S.banks[0].name) + " today."));
    });
  }

  function meter(pct, cls) { return `<div class="meter"><i class="${cls || ""}" data-w="${Math.max(0, Math.min(100, pct)).toFixed(1)}"></i></div>`; }

  // ---------------- Home ----------------
  function home() {
    const st = stats(0);
    const sg = suggest(st, 0);
    const now = Date.now();
    const tb = st.banks[bankForDay(now)];
    let h = "";
    if (!S.banks.length) return `<div class="card empty">${T("Banks illa. More → Banks-la add pannunga.", "No banks yet. Add them in More → Banks.")}</div>`;
    h += `<section class="hero">
      <div class="row between"><span class="k">${T("Ippo pay panna", "Pay now with")}</span><span class="badge pri">${icon("shield", 'style="width:13px;height:13px"')} ${fmt(now, { weekday: "short", day: "numeric", month: "short" })}</span></div>
      <div class="row" style="margin-top:10px">${av(sg.bank)}<div><div class="big" id="sgBank">${esc(T(short(sg.bank) + " use pannunga", "Use " + short(sg.bank)))}</div></div></div>
      <div class="why" id="sgWhy">${sg.why.map(w => `<div>${esc(w)}</div>`).join("")}</div>
      <div class="row" style="margin-top:14px;gap:8px">
        <input id="sgAmt" class="input" inputmode="numeric" placeholder="${T("Evlo pay pannanum? ₹ (optional)", "Amount ₹ (optional)")}" style="flex:1">
      </div>
      <div class="sm sub" style="margin-top:10px">${T("Naalaikku", "Tomorrow")}: ${esc(short(sg.next[0]))} · ${T("Naalanaikku", "Day after")}: ${esc(short(sg.next[1]))}</div>
    </section>`;
    if (tb) {
      const pct = tb.limit ? tb.todayOut / tb.limit * 100 : 0;
      h += `<section class="card"><div class="row between"><h2>${T("Innaikku", "Today")} · ${esc(short(tb.name))}</h2><span class="badge ${pct > 100 ? "bad" : pct > 80 ? "warn" : "ok"}">${pct > 100 ? T("Limit thaandiyachu", "Over limit") : T("Limit kulla", "Within limit")}</span></div>
        <div class="row" style="align-items:baseline;gap:6px;margin-top:6px"><span class="serif num" style="font-size:30px">${inr(tb.todayOut)}</span><span class="sub">/ ${inr(tb.limit)}</span></div>
        ${meter(pct, pct > 100 ? "bad" : pct > 80 ? "warn" : "ok")}
        <div class="sm ${tb.todayOut >= tb.limit ? "" : "sub"}">${tb.todayOut >= tb.limit ? T("Innaikku limit mudinjuchu. Naalaikku " + short(bankForDay(addDays(now, 1))) + ".", "Limit reached. Tomorrow: " + short(bankForDay(addDays(now, 1))) + ".") : T("Innum " + inr(tb.limit - tb.todayOut) + " anuppalaam · " + tb.todayCnt + " payment(s)", inr(tb.limit - tb.todayOut) + " left · " + tb.todayCnt + " payments")}</div>
      </section>`;
    }
    // Month
    h += `<section class="card"><div class="row between"><h2>${fmt(monthStart(0), { month: "long" })}</h2><span class="sub sm">${fmt(monthStart(0), { day: "numeric", month: "short" })} – ${fmt(now, { day: "numeric", month: "short" })}</span></div>
      <div class="grid2" style="margin:8px 0 4px"><div class="stat"><div class="label">${T("Anuppinathu", "Sent")}</div><div class="value num">${inr(st.out)}</div></div>
      <div class="stat"><div class="label">${T("Vanthathu", "Received")}</div><div class="value num" style="color:var(--ok)">${inr(st.in)}</div></div></div>
      <hr>${Object.values(st.banks).map(b => `<div class="item">${av(b.name)}<div class="main"><div class="t">${esc(short(b.name))}</div><div class="xs sub">${T("Innaikku", "Today")} ${inr(b.todayOut)} / ${inr(b.limit)}</div></div>
        <div style="text-align:right"><div class="num amt-out">−${inr(b.monthOut)}</div><div class="num amt-in xs">+${inr(b.monthIn)}</div></div></div>`).join("")}
      ${Object.entries(st.other).map(([n, v]) => `<div class="xs sub" style="margin-top:6px">${esc(short(n))} (${T("list-la illa", "not in your list")}): −${inr(v[0])} / +${inr(v[1])}</div>`).join("")}
    </section>`;
    const al = alerts(st);
    if (al.length) h += `<section class="card stack"><h2>${T("Bank safety", "Bank safety")}</h2>${al.map(a => `<div class="alert ${a[0]}"><div><b>${esc(a[1])}</b>${esc(a[2])}</div></div>`).join("")}</section>`;
    // Gemini
    h += `<section class="card"><div class="row between"><h2>${T("Gemini suggestion", "Gemini suggestion")}</h2>${icon("spark", 'style="width:20px;height:20px;color:var(--primary)"')}</div>
      ${S.settings.geminiKey ? `<div class="ai" id="ai">${esc(S.advice.text || T("Keezha button-a thodunga.", "Tap the button below."))}</div>
        ${S.advice.err ? `<div class="alert bad sm" style="margin-top:8px">${esc(S.advice.err)}</div>` : ""}
        ${S.advice.time ? `<div class="xs sub" style="margin-top:6px">${fmt(S.advice.time, { day: "numeric", month: "short" })}, ${timeOf(S.advice.time)}</div>` : ""}
        <button class="btn block" id="askAi" style="margin-top:10px">${icon("spark")} ${T("Gemini-kitta kelu", "Ask Gemini")}</button>`
      : `<div class="sub sm">${T("More → Gemini API key podunga (free, aistudio.google.com). Appo Gemini unga banks-a paathu plan sollum.", "Add a free Gemini API key in More (aistudio.google.com) and Gemini will plan your banks.")}</div>`}
    </section>`;
    return h;
  }

  // ---------------- Add / edit ----------------
  function blankDraft() {
    const sg = suggest(stats(0), 0);
    return { id: "", type: "out", amount: "", bank: sg ? sg.bank : bankNames()[0], app: "PhonePe", party: "", note: "", when: "" };
  }
  function add() {
    if (!draft) draft = blankDraft();
    const d = draft;
    const whenVal = d.when || toLocalInput(Date.now());
    return `<section class="card stack">
      <div class="seg"><button data-type="out" class="${d.type === "out" ? "on" : ""}">${T("Anuppinen", "Sent")}</button><button data-type="in" class="${d.type === "in" ? "on" : ""}">${T("Vanthathu", "Received")}</button></div>
      <input id="fAmt" class="amount num" inputmode="decimal" placeholder="₹0" value="${esc(d.amount)}">
      <div class="field"><label>${T("Entha bank?", "Which bank?")}</label><div class="chips" id="fBank">${bankNames().map(n => `<button class="chip ${n === d.bank ? "on" : ""}" data-bank="${esc(n)}"><span class="dot" style="background:${colorOf(n)}"></span>${esc(short(n))}</button>`).join("")}</div>
        <div class="xs sub" id="fHint"></div></div>
      <div class="field"><label>${T("Entha app?", "Which app?")}</label><div class="chips" id="fApp">${["PhonePe", "Paytm", "GPay", "Other"].map(a => `<button class="chip ${a === d.app ? "on" : ""}" data-app="${a}">${a}</button>`).join("")}</div></div>
      <div class="field"><label>${d.type === "out" ? T("Yaarukku?", "To whom?") : T("Yaarkitta irunthu?", "From whom?")}</label><input id="fParty" class="input" value="${esc(d.party)}" placeholder="${T("Peru / kadai (optional)", "Name / shop (optional)")}"></div>
      <div class="grid2"><div class="field"><label>${T("Eppo?", "When?")}</label><input id="fWhen" type="datetime-local" class="input" value="${esc(whenVal)}"></div>
        <div class="field"><label>${T("Note", "Note")}</label><input id="fNote" class="input" value="${esc(d.note)}"></div></div>
      <button class="btn pri block" id="fSave">${d.id ? T("Maathu", "Update") : T("Save pannu", "Save")}</button>
      ${d.id ? `<button class="btn danger block" id="fDel">${icon("trash")} ${T("Delete", "Delete")}</button>` : ""}
    </section>`;
  }
  function toLocalInput(t) { const d = new Date(t); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); }
  function addHint() {
    const el = $("#fHint"); if (!el || !draft) return;
    const st = stats(0), b = st.banks[draft.bank], amt = parseFloat(draft.amount) || 0;
    if (!b || draft.type !== "out") { el.textContent = ""; return; }
    const left = b.limit - b.todayOut - amt;
    const today = bankForDay(Date.now());
    el.innerHTML = (draft.bank !== today ? `<span style="color:var(--warn)">${esc(T("Innaikku schedule bank " + short(today) + ". ", "Today's bank is " + short(today) + ". "))}</span>` : "")
      + esc(left >= 0 ? T("Ithukku appuram innaikku " + inr(left) + " meethi", inr(left) + " left today after this") : T("Ithu " + short(draft.bank) + " limit-a " + inr(-left) + " thaandum", "This crosses " + short(draft.bank) + "'s limit by " + inr(-left)));
  }
  function saveDraft() {
    const amt = parseFloat(String(draft.amount).replace(/,/g, ""));
    if (!(amt > 0)) { toast(T("Amount podunga", "Enter an amount")); return; }
    const t = { id: draft.id || "m-" + uid(), type: draft.type, amount: amt, bank: draft.bank, app: draft.app, party: draft.party.trim(), note: draft.note.trim(),
      time: draft.when ? new Date(draft.when).getTime() : Date.now(), source: "manual" };
    const i = S.txns.findIndex(x => x.id === t.id);
    if (i >= 0) S.txns[i] = Object.assign(S.txns[i], t); else S.txns.push(t);
    save();
    const st = stats(0), b = st.banks[t.bank];
    const sg = suggest(st, 0);
    draft = null;
    toast(t.type === "out" && b ? T(short(t.bank) + ": innaikku " + inr(b.todayOut) + " / " + inr(b.limit) + ". Adutha payment: " + short(sg.bank), short(t.bank) + ": " + inr(b.todayOut) + " / " + inr(b.limit) + " today. Next payment: " + short(sg.bank)) : T("Save aachu", "Saved"));
    go("home");
  }

  // ---------------- History ----------------
  function hist() {
    const st = stats(histOff);
    let list = st.txns;
    if (histFilter === "out" || histFilter === "in") list = list.filter(t => t.type === histFilter);
    else if (histFilter !== "all") list = list.filter(t => t.bank === histFilter);
    let h = `<section class="card"><div class="row between"><button class="icon-btn" id="hPrev">${icon("left")}</button>
      <h2 style="margin:0">${fmt(monthStart(histOff), { month: "long", year: "numeric" })}</h2>
      <button class="icon-btn" id="hNext" ${histOff >= 0 ? "disabled style=opacity:.3" : ""}>${icon("right")}</button></div>
      <div class="grid2" style="margin-top:12px"><div class="stat"><div class="label">${T("Anuppinathu", "Sent")}</div><div class="value num">${inr(st.out)}</div></div>
      <div class="stat"><div class="label">${T("Vanthathu", "Received")}</div><div class="value num" style="color:var(--ok)">${inr(st.in)}</div></div></div></section>
      <div class="chips">${[["all", T("Ellam", "All")], ["out", T("Pochu", "Sent")], ["in", T("Vanthathu", "Received")]].concat(bankNames().map(n => [n, short(n)])).map(([k, l]) => `<button class="chip ${histFilter === k ? "on" : ""}" data-f="${esc(k)}">${esc(l)}</button>`).join("")}</div>`;
    if (!list.length) return h + `<div class="card empty">${T("Transactions illa. + thottu add pannunga, illa More → statement upload.", "No transactions. Tap + to add, or upload a statement in More.")}</div>`;
    let day = null, buf = "";
    const flush = () => { if (buf) h += `<section class="card" style="padding:4px 16px">${buf}</section>`; buf = ""; };
    for (const t of list) {
      const dk = dkey(t.time);
      if (dk !== day) {
        flush(); day = dk;
        const dayOut = list.filter(x => dkey(x.time) === dk && x.type === "out");
        const dOut = dayOut.reduce((s, x) => s + x.amount, 0);
        const used = [...new Set(dayOut.map(x => short(x.bank)).filter(Boolean))].join(", ");
        h += `<div class="row between xs sub" style="padding:6px 4px 0"><b>${fmt(t.time, { weekday: "short", day: "numeric", month: "short" })}</b><span>${dOut ? "−" + inr(dOut) + (used ? " · " + esc(used) : "") : ""}</span></div>`;
      }
      buf += `<div class="item" data-edit="${esc(t.id)}">${av(t.bank || "?", "sm")}<div class="main"><div class="t">${esc(t.party || (t.type === "in" ? T("Panam vanthathu", "Money received") : "Payment"))}</div>
        <div class="xs sub">${timeOf(t.time)} · ${esc(short(t.bank) || T("Bank illa", "No bank"))} · ${esc(t.app || "")}${t.source === "statement" ? " · " + T("statement", "statement") : ""}</div></div>
        <div class="num ${t.type === "in" ? "amt-in" : "amt-out"}">${t.type === "in" ? "+" : "−"}${inr(t.amount)}</div></div>`;
    }
    flush();
    return h;
  }

  // ---------------- Schedule ----------------
  function sched() {
    const sc = S.schedule, now = Date.now();
    const days = Array.from({ length: 14 }, (_, i) => addDays(now, i));
    const order = sc.order.filter(n => bankNames().includes(n)).concat(bankNames().filter(n => !sc.order.includes(n)));
    let h = `<section class="card"><h2>${T("Adutha 2 vaaram", "Next 2 weeks")}</h2><div class="sub sm" style="margin-bottom:10px">${T("Oru naal thottu bank-a maathalaam.", "Tap a day to change its bank.")}</div>
      <div class="stack">${[days.slice(0, 7), days.slice(7)].map(w => `<div class="days">${w.map(t => { const b = bankForDay(t); return `<button class="day ${dkey(t) === dkey(now) ? "today" : ""}" data-day="${t}"><div class="w">${fmt(t, { weekday: "short" })}</div><div class="d">${new Date(t).getDate()}</div><div class="b" style="background:${colorOf(b)}">${esc(initials(b))}</div></button>`; }).join("")}</div>`).join("")}</div></section>
    <section class="card stack"><h2>${T("Eppadi maaranum?", "How banks rotate")}</h2>
      <div class="seg"><button data-mode="rotate" class="${sc.mode === "rotate" ? "on" : ""}">${T("Daily maathu", "Rotate daily")}</button><button data-mode="weekly" class="${sc.mode === "weekly" ? "on" : ""}">${T("Vaara schedule", "Weekly plan")}</button></div>`;
    if (sc.mode === "rotate") {
      h += `<div class="sub sm">${T("Intha order-la ovvoru naalum adutha bank:", "One bank per day, in this order:")}</div>` + order.map((n, i) => `<div class="item">${av(n, "sm")}<div class="main t">${i + 1}. ${esc(short(n))}</div>
        <button class="icon-btn" data-mv="${i}" data-dir="-1" ${i === 0 ? "disabled style=opacity:.3" : ""}>${icon("up")}</button><button class="icon-btn" data-mv="${i}" data-dir="1" ${i === order.length - 1 ? "disabled style=opacity:.3" : ""}>${icon("down")}</button></div>`).join("");
    } else {
      const wd = [T("Nyaayiru", "Sun"), T("Thingal", "Mon"), T("Sevvaai", "Tue"), T("Budhan", "Wed"), T("Viyaazhan", "Thu"), T("Velli", "Fri"), T("Sani", "Sat")];
      h += wd.map((w, i) => `<div class="row between"><span>${w}</span><select class="input" style="width:60%" data-wk="${i}">${bankNames().map(n => `<option ${(sc.weekly[i] || bankForDay(nextDow(i))) === n ? "selected" : ""}>${esc(n)}</option>`).join("")}</select></div>`).join("");
    }
    h += `</section><section class="card stack"><h2>${T("Daily limit (bank-ku)", "Daily limit per bank")}</h2>
      ${S.banks.map((b, i) => `<div class="row">${av(b.name, "sm")}<span style="flex:1">${esc(short(b.name))}</span><input class="input num" style="width:130px;text-align:right" inputmode="numeric" data-lim="${i}" value="${b.limit}"></div>`).join("")}
      <div class="xs sub">${T("UPI-la oru naalaikku ₹1 lakh, ~20 payments thaan (NPCI). Unga bank kammiya vachirukkalaam.", "UPI allows ₹1 lakh and ~20 payments a day (NPCI); your bank may set less.")}</div></section>
    <section class="card stack"><div class="row between"><h2>${T("Kaalai reminder", "Morning reminder")}</h2>
      <button class="btn ${S.settings.reminder.on ? "pri" : ""}" id="remOn">${icon("bell")} ${S.settings.reminder.on ? "ON" : "OFF"}</button></div>
      <div class="sub sm">${T("Ovvoru naalum intha time-ku 'Innaikku Kotak use pannunga, limit ₹5,000'-nu notification varum. App background-la odaathu.", "Each day at this time: 'Today use Kotak, limit ₹5,000'. The app doesn't run in the background.")}</div>
      <input type="time" class="input" id="remTime" value="${esc(S.settings.reminder.time)}"></section>`;
    return h;
  }
  function nextDow(i) { let t = sod(Date.now()); while (new Date(t).getDay() !== i) t = addDays(t, 1); return t; }

  // ---------------- More ----------------
  function more() {
    const s = S.settings;
    return `<section class="card stack"><h2>${T("Statement upload", "Upload statement")}</h2>
      <div class="sub sm">${T("PhonePe / Paytm statement PDF podunga. Ella transactions-um bank-oda serum. Already irukkurathu thirumba serathu.", "Add a PhonePe or Paytm statement PDF. Every payment is added with its bank; ones already saved are not added twice.")}</div>
      <label class="btn pri block">${icon("upload")} ${T("PDF select pannu", "Choose PDF")}<input type="file" id="pdf" accept="application/pdf" hidden></label></section>
    <section class="card stack"><h2>${T("Screenshot / photo upload", "Screenshot / photo upload")}</h2>
      <div class="sub sm">${T("PhonePe, Paytm, GPay history illa bank SMS screenshot podunga. Gemini athai padichu transactions-a edukkum; import pannura munnaadi neenga check pannalaam.", "Add screenshots of PhonePe, Paytm or GPay history, or bank SMS. Gemini reads them; you check the list before importing.")}</div>
      ${!(A && A.apk && A.apk() >= 2) && A ? `<div class="alert warn sm">${T("Photo select panna puthu APK (v12) venum.", "Picking photos needs the new APK (v12).")}</div>` : ""}
      ${S.settings.geminiKey ? `<label class="btn block">${icon("upload")} ${T("Photos select pannu", "Choose photos")}<input type="file" id="imgs" accept="image/*" multiple hidden></label>`
        : `<div class="alert sm">${T("Ithukku Gemini API key venum (keezha podunga).", "This needs a Gemini API key (below).")}</div>`}</section>
    <section class="card stack"><h2>Banks</h2>
      ${S.banks.map((b, i) => `<div class="item">${av(b.name)}<div class="main t">${esc(b.name)}</div><input type="color" value="${b.color}" data-col="${i}" style="width:38px;height:38px;border:0;background:none"><button class="icon-btn" data-rm="${i}">${icon("trash")}</button></div>`).join("")}
      <div class="row"><input class="input" id="newBank" placeholder="${T("Puthu bank peru", "New bank name")}" style="flex:1"><button class="btn" id="addBank">${icon("plus")}</button></div></section>
    <section class="card stack"><h2>${T("Statement account numbers", "Statement account numbers")}</h2>
      <div class="sub sm">${T("Statement-la account kadaisi 4 number → bank", "Last 4 digits in statements → bank")}</div>
      ${Object.entries(S.accounts).map(([k, v]) => `<div class="row"><span class="num" style="width:70px">••${esc(k)}</span><select class="input" data-acc="${esc(k)}">${[...new Set(bankNames().concat([v, "SBI"]))].map(n => `<option ${n === v ? "selected" : ""}>${esc(n)}</option>`).join("")}</select></div>`).join("")}</section>
    <section class="card stack"><h2>${T("Theme & language", "Theme & language")}</h2>
      <div class="seg">${[["claude", "Claude"], ["light", "Light"], ["dark", "Dark"]].map(([k, l]) => `<button data-th="${k}" class="${s.theme === k ? "on" : ""}">${l}</button>`).join("")}</div>
      <div class="seg">${[["ta", "Tanglish"], ["en", "English"]].map(([k, l]) => `<button data-lang="${k}" class="${s.lang === k ? "on" : ""}">${l}</button>`).join("")}</div>
      <div class="field"><label>${T("Maasa budget ₹", "Monthly budget ₹")}</label><input class="input num" id="budget" inputmode="numeric" value="${s.budget}"></div></section>
    <section class="card stack"><h2>Gemini API key</h2>
      <div class="sub sm">${T("aistudio.google.com → Get API key (free). Bank peru, totals mattum Gemini-ku pogum; aal peru pogaathu.", "aistudio.google.com → Get API key (free). Only bank names and totals are sent, never people's names.")}</div>
      <input class="input" id="gKey" type="password" placeholder="AIza…" value="${esc(s.geminiKey)}"><button class="btn" id="gSave">${T("Save", "Save")}</button></section>
    <section class="card stack"><h2>Backup</h2>
      <div class="grid2"><button class="btn" id="exp">${T("Copy backup", "Copy backup")}</button><button class="btn" id="imp">${T("Backup paste", "Paste backup")}</button></div>
      <button class="btn danger" id="wipe">${T("Ella data-vum delete", "Delete all data")}</button></section>
    <div class="xs sub" style="text-align:center">Bank Protect · v${A && A.version ? A.version() : "web"} · ${T("data unga phone-la mattum", "data stays on your phone")}</div>`;
  }

  // ---------------- Screenshot import (Gemini reads the picture) ----------------
  function shrink(src) {
    return new Promise((ok, bad) => {
      const im = new Image();
      im.onload = () => {
        const k = Math.min(1, 1600 / Math.max(im.width, im.height));
        const c = document.createElement("canvas");
        c.width = Math.round(im.width * k); c.height = Math.round(im.height * k);
        c.getContext("2d").drawImage(im, 0, 0, c.width, c.height);
        ok(c.toDataURL("image/jpeg", 0.85).split(",")[1]);
      };
      im.onerror = () => bad(new Error("image"));
      im.src = src;
    });
  }
  const fileUrl = f => new Promise(ok => { const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(f); });

  async function readShot(b64) {
    const today = new Date();
    const banks = bankNames().concat(["SBI"]).filter((v, i, a) => a.indexOf(v) === i);
    const prompt = `Today is ${dkey(today.getTime())} (${today.toDateString()}). This is a screenshot from a UPI payments app (PhonePe, Paytm, GPay) or bank SMS.
List every COMPLETED transaction you can see. Skip failed, pending or declined ones, offers and ads.
For each give: date "YYYY-MM-DD" (turn "Yesterday", "2 hours ago", "05 Dec" into a real date using today), time "HH:MM" 24h or "" if not shown,
type "out" for paid/sent/debited or "in" for received/credited, amount as a number, party (the name shown), app ("PhonePe","Paytm","GPay" or "Bank SMS"),
bank: the account used, only if shown by text or logo. Choose from: ${banks.join(", ")}. Logo hints: Kotak = navy blue infinity mark; Airtel Payments Bank = red logo;
Jio Payments Bank = yellow/orange "Jio" circle; SBI = bright blue circle with keyhole. Use "" if unsure.
Answer with a JSON array only, like [{"date":"2026-12-08","time":"20:14","type":"in","amount":100,"party":"Ravi","app":"PhonePe","bank":"Kotak"}].`;
    const body = JSON.stringify({ contents: [{ role: "user", parts: [{ inline_data: { mime_type: "image/jpeg", data: b64 } }, { text: prompt }] }],
      generationConfig: { temperature: 0, responseMimeType: "application/json" } });
    const hdr = { "content-type": "application/json", "x-goog-api-key": S.settings.geminiKey };
    let last = "";
    for (const m of ["gemini-flash-latest", "gemini-flash-lite-latest"]) {
      const r = await httpRetry("https://generativelanguage.googleapis.com/v1beta/models/" + m + ":generateContent", hdr, body);
      if (r.code === 404) { last = "model " + m; continue; }
      let j = {}; try { j = JSON.parse(r.text); } catch (e) {}
      if (r.code !== 200) throw new Error("Gemini " + r.code + ": " + ((j.error && j.error.message) || r.text.slice(0, 160)));
      const c = (j.candidates || [])[0];
      const txt = c && c.content ? (c.content.parts || []).filter(p => !p.thought).map(p => p.text || "").join("") : "";
      const arr = JSON.parse(txt.replace(/^```json|```$/g, "").trim() || "[]");
      return Array.isArray(arr) ? arr : [];
    }
    throw new Error("Gemini: " + last);
  }

  async function importImages(urls) {
    if (!S.settings.geminiKey) { toast(T("Muthalla More-la Gemini key podunga", "Add a Gemini key in More first")); go("more"); return; }
    const items = [];
    for (let i = 0; i < urls.length; i++) {
      toast(T("Photo " + (i + 1) + "/" + urls.length + " padikkiren…", "Reading photo " + (i + 1) + "/" + urls.length + "…"));
      try {
        const rows = await readShot(await shrink(urls[i]));
        rows.forEach(x => {
          const amount = parseFloat(String(x.amount).replace(/[^0-9.]/g, ""));
          const d = /^\d{4}-\d{2}-\d{2}$/.test(x.date || "") ? x.date : dkey(Date.now());
          const tm = /^\d{1,2}:\d{2}$/.test(x.time || "") ? x.time : "";
          if (!(amount > 0) || (x.type !== "in" && x.type !== "out")) return;
          const time = new Date(d + "T" + (tm ? tm.padStart(5, "0") : "12:00") + ":00").getTime();
          let bank = Statement.canon(x.bank || "") || (bankNames().includes(x.bank) ? x.bank : "");
          items.push({ id: "img-" + d + (tm || "") + "-" + x.type + "-" + amount + "-" + String(x.party || "").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 12),
            time, exact: !!tm, type: x.type, amount, party: String(x.party || "").trim(), bank, app: ["PhonePe", "Paytm", "GPay"].includes(x.app) ? x.app : "Other", source: "photo" });
        });
      } catch (e) { toast(String(e.message || e)); return; }
    }
    // the same payment in several screenshots: keep one
    const seen = new Set(), uniq = items.filter(t => !seen.has(t.id) && seen.add(t.id));
    previewPhotos(uniq);
  }

  /**
   * Which photo items are already saved (statement, earlier photo or by hand)?
   * PhonePe can show a different name than the statement, so items are matched by
   * type + amount + day; a matching name or close time is preferred, and each saved entry is used once.
   */
  function markDuplicates(list) {
    const norm = s => (s || "").toLowerCase().replace(/[^a-z0-9]/g, "").replace(/^(bankaccount|account)?x*/, "");
    const used = new Set();
    const score = (x, t) => (norm(x.party) && norm(t.party) && norm(x.party).slice(0, 5) === norm(t.party).slice(0, 5) ? 2 : 0)
      + (t.exact && x.exact && Math.abs(x.time - t.time) < 20 * 60000 ? 2 : 0);
    const out = new Map();
    // best matches first
    const pairs = [];
    list.forEach((t, i) => S.txns.forEach(x => {
      if (x.id === t.id) pairs.push([i, x, 9]);
      else if (x.type === t.type && Math.abs(x.amount - t.amount) < .5 && dkey(x.time) === dkey(t.time)) pairs.push([i, x, score(x, t)]);
    }));
    pairs.sort((a, b) => b[2] - a[2]);
    for (const [i, x] of pairs) { if (out.has(i) || used.has(x.id)) continue; out.set(i, x); used.add(x.id); }
    return list.map((t, i) => out.has(i));
  }

  function previewPhotos(list) {
    if (!list.length) { toast(T("Photo-la transactions kidaikkala", "No transactions found in the photos")); return; }
    const dupFlags = markDuplicates(list);
    const rows = list.map((t, i) => ({ t, dup: dupFlags[i] }));
    const opts = n => bankNames().concat(["SBI"]).filter((v, i, a) => a.indexOf(v) === i).map(b => `<option ${b === n ? "selected" : ""}>${esc(b)}</option>`).join("");
    sheet(`<h3>${T("Photo-la kidaichathu", "Found in photos")}</h3>
      <div class="sub sm">${rows.length} ${T("transactions", "transactions")} · ${rows.filter(r => r.dup).length} ${T("already irukku (tick illa)", "already saved (unticked)")}</div>
      <div class="stack" style="margin-top:10px">${rows.map((r, i) => `<div class="card" style="padding:10px 12px">
        <div class="row"><input type="checkbox" data-inc="${i}" ${r.dup ? "" : "checked"} style="width:20px;height:20px">
          <div style="flex:1"><div class="t">${esc(r.t.party || (r.t.type === "in" ? T("Vanthathu", "Received") : "Payment"))}</div>
          <div class="xs sub">${fmt(r.t.time, { day: "numeric", month: "short" })}${r.t.exact ? ", " + timeOf(r.t.time) : ""} · ${esc(r.t.app)}${r.dup ? " · " + T("already irukku", "already saved") : ""}</div></div>
          <div class="num ${r.t.type === "in" ? "amt-in" : "amt-out"}">${r.t.type === "in" ? "+" : "−"}${inr(r.t.amount)}</div></div>
        <select class="input" data-pb="${i}" style="margin-top:8px">${r.t.bank ? "" : `<option value="">${T("Bank theriyala → andha naal bank", "Bank unknown → that day's bank")}</option>`}${opts(r.t.bank)}</select></div>`).join("")}</div>
      <div class="alert sm" style="margin-top:10px">${T("Gemini thappa padichirukkalaam. Amount, bank sari-a-nu paathuttu import pannunga.", "Gemini can misread. Check amounts and banks before importing.")}</div>
      <button class="btn pri block" id="phImp" style="margin-top:12px">${T("Tick pannathai import pannu", "Import ticked")}</button>`);
    $("#phImp").onclick = () => {
      let n = 0;
      rows.forEach((r, i) => {
        if (!document.querySelector(`[data-inc="${i}"]`).checked) return;
        const b = document.querySelector(`[data-pb="${i}"]`).value;
        r.t.bank = b || bankForDay(r.t.time);
        if (S.txns.some(x => x.id === r.t.id)) r.t.id += "-" + uid();
        S.txns.push(r.t); n++;
      });
      save(); closeSheet(); toast(T(n + " transactions serthutten", n + " transactions added")); go("home");
    };
  }
  window.importImageUrls = urls => { go("more"); importImages(urls); };

  // ---------------- Statement import ----------------
  async function importPdf(file) {
    toast(T("PDF padikkiren…", "Reading PDF…"));
    try {
      const pdfjs = window.pdfjsLib;
      const text = await Statement.pdfLines(pdfjs, new Uint8Array(await file.arrayBuffer()));
      const r = Statement.parse(text, S.accounts);
      if (!r.list.length) { toast(T("Intha PDF-la transactions kidaikkala", "No transactions found in this PDF")); return; }
      previewImport(r);
    } catch (e) { toast(T("PDF padikka mudiyala: ", "Couldn't read PDF: ") + e.message); }
  }
  function previewImport(r) {
    const unknown = [...new Set(r.list.filter(t => t.last4 && !S.accounts[t.last4]).map(t => t.last4))];
    const ids = new Set(S.txns.map(t => t.id));
    const fresh = r.list.filter(t => !ids.has(t.id));
    // manual entries that the statement now covers (same day, type, amount, app)
    const dupes = S.txns.filter(m => m.source !== "statement" && fresh.some(t => t.type === m.type && Math.abs(t.amount - m.amount) < .5 && dkey(t.time) === dkey(m.time) && (m.app === r.app || m.source === "old")));
    const out = fresh.filter(t => t.type === "out").reduce((s, t) => s + t.amount, 0), inn = fresh.filter(t => t.type === "in").reduce((s, t) => s + t.amount, 0);
    const by = {};
    fresh.forEach(t => { const k = t.bank || (t.last4 ? "••" + t.last4 : T("Bank theriyala", "Unknown bank")); by[k] = by[k] || [0, 0]; by[k][t.type === "in" ? 1 : 0] += t.amount; });
    sheet(`<h3>${esc(r.app)} statement</h3>
      <div class="sub sm">${r.list.length} ${T("transactions kidaichuthu", "transactions found")} · ${fresh.length} ${T("puthusu", "new")} · ${r.list.length - fresh.length} ${T("already irukku", "already saved")}</div>
      <div class="grid2" style="margin:12px 0"><div class="stat"><div class="label">${T("Anuppinathu", "Sent")}</div><div class="value num">${inr(out)}</div></div><div class="stat"><div class="label">${T("Vanthathu", "Received")}</div><div class="value num" style="color:var(--ok)">${inr(inn)}</div></div></div>
      ${Object.entries(by).map(([k, v]) => `<div class="item">${av(k, "sm")}<div class="main t">${esc(short(k))}</div><div class="num xs">−${inr(v[0])} / +${inr(v[1])}</div></div>`).join("")}
      ${unknown.length ? `<hr><div class="sm"><b>${T("Intha accounts entha bank?", "Which bank are these accounts?")}</b></div>${unknown.map(k => `<div class="row" style="margin-top:8px"><span class="num" style="width:70px">••${k}</span><select class="input" data-unk="${k}">${bankNames().concat(["SBI", T("Vera", "Other")]).map(n => `<option>${esc(n)}</option>`).join("")}</select></div>`).join("")}` : ""}
      ${dupes.length ? `<div class="alert warn sm" style="margin-top:12px">${dupes.length} ${T("manual entries statement-la already irukku, avanga replace aagum.", "manual entries are in the statement and will be replaced.")}</div>` : ""}
      ${r.app !== "PhonePe" ? `<div class="alert sm" style="margin-top:12px">${T("Paytm statement format-a ippo thaan kathukkuren. Totals sariyaa-nu paathuttu import pannunga; thappa irunthaa andha PDF-a enakku anuppunga.", "Paytm statements are read on a best-effort basis. Check the totals before importing.")}</div>` : ""}
      <button class="btn pri block" id="doImp" style="margin-top:14px">${T("Import pannu", "Import")}</button>`);
    $("#doImp").onclick = () => {
      document.querySelectorAll("[data-unk]").forEach(s => { if (bankNames().includes(s.value) || s.value === "SBI") S.accounts[s.dataset.unk] = s.value; });
      fresh.forEach(t => { if (!t.bank && t.last4 && S.accounts[t.last4]) t.bank = S.accounts[t.last4]; if (!t.bank) t.bank = bankForDay(t.time); });
      const drop = new Set(dupes.map(d => d.id));
      S.txns = S.txns.filter(t => !drop.has(t.id)).concat(fresh);
      save(); closeSheet(); toast(T(fresh.length + " transactions serthutten", fresh.length + " transactions added")); go("home");
    };
  }

  // ---------------- Gemini ----------------
  function http(url, headers, body) {
    return new Promise((res, rej) => {
      if (A && A.http) {
        const id = uid();
        window.__cbs = window.__cbs || {};
        window.__cbs[id] = (code, text) => { delete window.__cbs[id]; res({ code, text }); };
        A.http(id, url, JSON.stringify(headers || {}), body == null ? "" : body);
      } else fetch(url, { method: body == null ? "GET" : "POST", headers, body }).then(r => r.text().then(text => res({ code: r.status, text }))).catch(rej);
    });
  }
  // Mobile connections drop (app minimised, network switch): try again a couple of times
  async function httpRetry(url, headers, body) {
    let r;
    for (let i = 0; i < 3; i++) {
      r = await http(url, headers, body);
      if (r.code !== 0 && r.code !== 503 && r.code !== 502) return r;
      await new Promise(ok => setTimeout(ok, 1500 * (i + 1)));
    }
    return r;
  }
  window.__cb = (id, code, text) => window.__cbs && window.__cbs[id] && window.__cbs[id](code, text);

  function aiSummary() {
    const st = stats(0), now = Date.now();
    let s = `Today: ${fmt(now, { weekday: "long", day: "numeric", month: "short", year: "numeric" })}\n`;
    s += `This month: sent ${inr(st.out)}, received ${inr(st.in)}; monthly budget ${inr(S.settings.budget)}\n`;
    s += `Bank schedule: today ${bankForDay(now)}, tomorrow ${bankForDay(addDays(now, 1))}, day after ${bankForDay(addDays(now, 2))}\n`;
    s += `Unknown people who sent money this month: ${st.strangers.size}\nBanks:\n`;
    Object.values(st.banks).forEach(b => { s += `- ${b.name}: today sent ${inr(b.todayOut)} of daily limit ${inr(b.limit)} in ${b.todayCnt} payments; this month sent ${inr(b.monthOut)}, received ${inr(b.monthIn)}; unknown senders ${b.strangers.size}\n`; });
    const week = st.txns.filter(t => t.time > now - 7 * DAY), per = {};
    week.forEach(t => { const k = fmt(t.time, { day: "numeric", month: "short" }) + " " + (t.bank || "?") + " (" + (t.app || "") + ")"; per[k] = per[k] || [0, 0]; per[k][t.type === "in" ? 1 : 0] += t.amount; });
    if (week.length) s += "Last 7 days (day bank app: sent/received):\n" + Object.entries(per).map(([k, v]) => `- ${k}: ${inr(v[0])}/${inr(v[1])}`).join("\n");
    return s;
  }
  async function askAi() {
    const key = S.settings.geminiKey;
    if (!key) return;
    const btn = $("#askAi"); if (btn) { btn.disabled = true; btn.innerHTML = icon("spark") + " " + T("Gemini yosikkuthu… app-layae irunga", "Gemini is thinking… stay in the app"); }
    const sys = "You help an Indian UPI user who pays with PhonePe and Paytm and rotates between banks, one bank per day, each with a daily send limit. "
      + "From the numbers: say which bank to use now and how much more they can send from it today, which bank is next, whether any bank is used much more than others this month, "
      + "and one safety point only if the numbers show a risk (many small credits from unknown people can get an account frozen; UPI allows ₹1 lakh and about 20 payments a day). "
      + "Use only the numbers given. At most 5 short lines starting with '•', no heading. "
      + (S.settings.lang === "en" ? "Write in simple English." : "Write in Tanglish (Tamil in English letters), simple and friendly.");
    const body = JSON.stringify({ systemInstruction: { parts: [{ text: sys }] }, contents: [{ role: "user", parts: [{ text: aiSummary() }] }], generationConfig: { temperature: 0.3 } });
    const base = "https://generativelanguage.googleapis.com/v1beta/models/";
    const hdr = { "content-type": "application/json", "x-goog-api-key": key };
    let models = ["gemini-flash-lite-latest", "gemini-flash-latest"], err = ""; // lite first: answers faster
    try {
      for (let pass = 0; pass < 2; pass++) {
        for (const m of models) {
          const r = await httpRetry(base + m + ":generateContent", hdr, body);
          if (r.code === 404) { err = "model " + m + " not found"; continue; }
          if (r.code === 0) { err = T("Internet connection cut aayiduchu (" + r.text + "). Pathil varra varai app-layae irunga, network check panni thirumba try pannunga.", "The connection dropped (" + r.text + "). Stay in the app until the answer comes, check your network and try again."); break; }
          if (r.code === 429) { err = T("Gemini free limit mudinjuchu. Konja neram kazhichu try pannunga.", "Gemini's free limit is used up for now. Try again later."); break; }
          let j = {}; try { j = JSON.parse(r.text); } catch (e) {}
          if (r.code !== 200) { err = "Gemini " + r.code + ": " + ((j.error && j.error.message) || r.text.slice(0, 200)); break; }
          const c = (j.candidates || [])[0];
          const text = c && c.content && (c.content.parts || []).filter(p => !p.thought).map(p => p.text || "").join("").trim();
          if (!text) { err = "Gemini: empty answer (" + (c ? c.finishReason : "no candidates") + ")"; break; }
          S.advice = { text, time: Date.now(), err: "" }; save(); if (tab === "home") render(); return;
        }
        if (pass === 0 && /not found/.test(err)) {
          const r = await http(base.replace("/models/", "/models?pageSize=200"), { "x-goog-api-key": key }, null);
          try { models = (JSON.parse(r.text).models || []).filter(m => (m.supportedGenerationMethods || []).includes("generateContent") && /flash/.test(m.name) && !/image|tts|live|audio/.test(m.name)).map(m => m.name.replace("models/", "")).sort().reverse().slice(0, 3); } catch (e) { models = []; }
          if (!models.length) break;
        } else break;
      }
    } catch (e) { err = String(e.message || e); }
    S.advice.err = err || "Gemini error"; save(); if (tab === "home") render();
  }

  // ---------------- Sheet / toast ----------------
  function sheet(html) {
    closeSheet();
    $("#toast").classList.remove("show");
    const sc = document.createElement("div"); sc.className = "scrim"; sc.onclick = closeSheet;
    const sh = document.createElement("div"); sh.className = "sheet"; sh.innerHTML = `<div class="grab"></div>${html}`;
    document.body.append(sc, sh);
    requestAnimationFrame(() => { sc.classList.add("show"); sh.classList.add("show"); });
  }
  function closeSheet() {
    document.querySelectorAll(".scrim,.sheet").forEach(e => { e.classList.remove("show"); setTimeout(() => e.remove(), 280); });
  }
  let tt;
  function toast(m) { const t = $("#toast"); t.textContent = m; t.classList.add("show"); clearTimeout(tt); tt = setTimeout(() => t.classList.remove("show"), 2600); }

  // ---------------- Events ----------------
  function bindView() {
    const on = (sel, ev, fn) => document.querySelectorAll(sel).forEach(e => e.addEventListener(ev, fn));
    // Home
    on("#sgAmt", "input", e => {
      const a = parseFloat(e.target.value) || 0, sg = suggest(stats(0), a);
      $("#sgBank").textContent = sg.ok ? T(short(sg.bank) + " use pannunga", "Use " + short(sg.bank)) : T("Entha bank-layum limit illa", "No bank has room today");
      $("#sgWhy").innerHTML = sg.why.map(w => `<div>${esc(w)}</div>`).join("");
    });
    on("#askAi", "click", askAi);
    // Add
    on("[data-type]", "click", e => { draft.type = e.currentTarget.dataset.type; render(); });
    on("#fAmt", "input", e => { draft.amount = e.target.value; addHint(); });
    on("[data-bank]", "click", e => { draft.bank = e.currentTarget.dataset.bank; document.querySelectorAll("[data-bank]").forEach(b => b.classList.toggle("on", b === e.currentTarget)); addHint(); });
    on("[data-app]", "click", e => { draft.app = e.currentTarget.dataset.app; document.querySelectorAll("[data-app]").forEach(b => b.classList.toggle("on", b === e.currentTarget)); });
    on("#fParty", "input", e => draft.party = e.target.value);
    on("#fNote", "input", e => draft.note = e.target.value);
    on("#fWhen", "input", e => draft.when = e.target.value);
    on("#fSave", "click", saveDraft);
    on("#fDel", "click", () => { S.txns = S.txns.filter(t => t.id !== draft.id); draft = null; save(); toast(T("Delete aachu", "Deleted")); go("hist"); });
    if (tab === "add") addHint();
    // History
    on("#hPrev", "click", () => { histOff--; render(); });
    on("#hNext", "click", () => { if (histOff < 0) { histOff++; render(); } });
    on("[data-f]", "click", e => { histFilter = e.currentTarget.dataset.f; render(); });
    on("[data-edit]", "click", e => {
      const t = S.txns.find(x => x.id === e.currentTarget.dataset.edit); if (!t) return;
      draft = { id: t.id, type: t.type, amount: String(t.amount), bank: t.bank, app: t.app || "Other", party: t.party || "", note: t.note || "", when: toLocalInput(t.time) };
      go("add");
    });
    // Schedule
    on("[data-day]", "click", e => {
      const t = +e.currentTarget.dataset.day;
      sheet(`<h3>${fmt(t, { weekday: "long", day: "numeric", month: "short" })}</h3><div class="stack">${bankNames().map(n => `<button class="chip ${bankForDay(t) === n ? "on" : ""}" data-pick="${esc(n)}"><span class="dot" style="background:${colorOf(n)}"></span>${esc(short(n))}</button>`).join("")}
        ${S.schedule.overrides[dkey(t)] ? `<button class="btn ghost" data-pick="">${T("Schedule-padi vidu", "Back to schedule")}</button>` : ""}</div>`);
      document.querySelectorAll("[data-pick]").forEach(b => b.onclick = () => {
        const n = b.dataset.pick;
        if (dkey(t) === dkey(Date.now()) && n) setToday(n); else { if (n) S.schedule.overrides[dkey(t)] = n; else delete S.schedule.overrides[dkey(t)]; save(); }
        closeSheet(); render();
      });
    });
    on("[data-mode]", "click", e => { S.schedule.mode = e.currentTarget.dataset.mode; save(); render(); });
    on("[data-mv]", "click", e => {
      const i = +e.currentTarget.dataset.mv, d = +e.currentTarget.dataset.dir;
      const o = S.schedule.order.filter(n => bankNames().includes(n)).concat(bankNames().filter(n => !S.schedule.order.includes(n)));
      const today = bankForDay(Date.now());
      [o[i], o[i + d]] = [o[i + d], o[i]];
      S.schedule.order = o; S.schedule.anchor = sod(Date.now()); S.schedule.anchorIdx = Math.max(0, o.indexOf(today));
      save(); render();
    });
    on("[data-wk]", "change", e => { S.schedule.weekly[e.target.dataset.wk] = e.target.value; save(); });
    on("[data-lim]", "change", e => { const v = parseFloat(e.target.value); if (v >= 0) { S.banks[+e.target.dataset.lim].limit = v; save(); toast(T("Limit save aachu", "Limit saved")); } });
    on("#remOn", "click", () => { S.settings.reminder.on = !S.settings.reminder.on; save(); armReminder(); render(); });
    on("#remTime", "change", e => { S.settings.reminder.time = e.target.value || "08:00"; save(); armReminder(); toast(T("Reminder " + S.settings.reminder.time + "-ku", "Reminder at " + S.settings.reminder.time)); });
    // More
    on("#pdf", "change", e => { const f = e.target.files[0]; if (f) importPdf(f); e.target.value = ""; });
    on("#imgs", "change", async e => { const fs = [...e.target.files]; e.target.value = ""; if (fs.length) importImages(await Promise.all(fs.map(fileUrl))); });
    on("[data-col]", "change", e => { S.banks[+e.target.dataset.col].color = e.target.value; save(); render(); });
    on("[data-rm]", "click", e => {
      const b = S.banks[+e.currentTarget.dataset.rm];
      sheet(`<h3>${esc(short(b.name))} ${T("remove pannavaa?", "remove?")}</h3><div class="sub sm">${T("Ithoda transactions History-la irukkum.", "Its transactions stay in History.")}</div><button class="btn danger block" id="rmYes" style="margin-top:14px">Remove</button>`);
      $("#rmYes").onclick = () => { S.banks = S.banks.filter(x => x !== b); save(); closeSheet(); render(); };
    });
    on("#addBank", "click", () => {
      const n = $("#newBank").value.trim(); if (!n) return;
      const name = Statement.canon(n) || n;
      if (!bankOf(name)) { S.banks.push({ name, color: BANK_COLORS[name] || "#6b7280", limit: 5000 }); S.schedule.order.push(name); save(); render(); }
    });
    on("[data-acc]", "change", e => { S.accounts[e.target.dataset.acc] = e.target.value; save(); });
    on("[data-th]", "click", e => { S.settings.theme = e.currentTarget.dataset.th; save(); render(); });
    on("[data-lang]", "click", e => { S.settings.lang = e.currentTarget.dataset.lang; save(); render(); });
    on("#budget", "change", e => { S.settings.budget = parseFloat(e.target.value) || 0; save(); });
    on("#gSave", "click", () => { S.settings.geminiKey = $("#gKey").value.trim(); S.advice = { text: "", time: 0, err: "" }; save(); toast(T("Key save aachu", "Key saved")); });
    on("#exp", "click", () => { const j = JSON.stringify(S); if (A && A.copy) A.copy(j); else navigator.clipboard && navigator.clipboard.writeText(j); toast(T("Backup copy aachu", "Backup copied")); });
    on("#imp", "click", () => {
      sheet(`<h3>${T("Backup paste pannunga", "Paste backup")}</h3><textarea class="input" id="impTxt"></textarea><button class="btn pri block" id="impGo" style="margin-top:10px">Restore</button>`);
      $("#impGo").onclick = () => { try { S = Object.assign(defaults(), JSON.parse($("#impTxt").value)); save(); closeSheet(); toast("OK"); go("home"); } catch (e) { toast(T("Backup sari illa", "Invalid backup")); } };
    });
    on("#wipe", "click", () => {
      sheet(`<h3>${T("Ella data-vum delete pannavaa?", "Delete all data?")}</h3><button class="btn danger block" id="wipeYes">Delete</button>`);
      $("#wipeYes").onclick = () => { S = Object.assign(defaults(), { migrated: true }); save(); closeSheet(); tab = "home"; render(); };
    });
  }

  // ---------------- Native: reminder plan, back button ----------------
  function syncPlan() {
    if (!A || !A.savePlan) return;
    const days = Array.from({ length: 30 }, (_, i) => { const t = addDays(Date.now(), i), b = bankForDay(t); return { d: dkey(t), bank: short(b), limit: (bankOf(b) || {}).limit || 0 }; });
    A.savePlan(JSON.stringify({ lang: S.settings.lang, days }));
  }
  function armReminder() {
    if (!A || !A.setReminder) return;
    const [hh, mm] = (S.settings.reminder.time || "08:00").split(":").map(Number);
    A.setReminder(!!S.settings.reminder.on, hh || 8, mm || 0);
  }
  window.onBack = () => {
    if (document.querySelector(".sheet")) { closeSheet(); return true; }
    if (tab !== "home") { if (tab === "add") draft = null; go("home"); return true; }
    return false;
  };

  document.addEventListener("click", e => {
    const b = e.target.closest("[data-tab]");
    if (!b) return;
    if (b.dataset.tab === "add" && tab !== "add") draft = null;
    go(b.dataset.tab);
  });
  // Bring over what the previous version of the app had already saved (statement data etc.)
  function migrate() {
  if (S.migrated || !A || !A.legacy) return;
  {
    try {
      const old = JSON.parse(A.legacy() || "{}");
      (old.txns || []).forEach(o => {
        if (!o.amt) return;
        // statement entries keep their transaction id, so uploading the same statement again adds nothing
        const sid = String(o.id || "");
        S.txns.push({ id: sid.startsWith("st-") ? "pp-" + sid.slice(3) : "old-" + (sid || uid()), time: o.time, type: o.cr ? "in" : "out", amount: o.amt, bank: o.bank || "",
          app: "PhonePe", party: o.party || "", note: "", source: o.src === "stmt" ? "statement" : "old" });
      });
      (old.limits ? Object.entries(old.limits) : []).forEach(([b, v]) => { const k = S.banks.find(x => x.name === b); if (k && v > 0) k.limit = v; });
    } catch (e) {}
    S.migrated = true;
    save();
  }
  }
  migrate();
  // Tell the person once when the screens were updated in the background
  try {
    const ver = A && A.version ? A.version() : 0, seen = +(localStorage.getItem("bp_seen_v") || 0);
    if (ver && seen && ver > seen) setTimeout(() => toast(T("Update aayiduchu: v" + ver, "Updated to v" + ver)), 800);
    if (ver) localStorage.setItem("bp_seen_v", String(ver));
  } catch (e) {}
  // A newer version of these screens was downloaded: use it now if nothing is open, else on next start
  window.onUpdateReady = v => {
    toast(T("Puthu update ready (v" + v + ")", "Update ready (v" + v + ")"));
    if (tab === "home" && !document.querySelector(".sheet")) setTimeout(() => location.reload(), 1500);
  };
  if (window.pdfjsLib) window.pdfjsLib.GlobalWorkerOptions.workerSrc = "lib/pdf.worker.min.js";
  // A PDF shared/opened with the app from Files, WhatsApp or PhonePe
  window.importPdfBase64 = (b64, name) => {
    const bin = atob(b64), u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    go("more");
    importPdf(new Blob([u], { type: "application/pdf" }));
  };
  render();
  syncPlan();
})();
