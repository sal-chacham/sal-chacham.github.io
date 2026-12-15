/* סל חכם: everything runs in the browser on the static files in data/. */
(() => {
"use strict";

// ------------------------------------------------------------------ state
const LS_KEY = "salchacham.v1";
const saved = (() => { try { return JSON.parse(localStorage.getItem(LS_KEY)) || {}; } catch { return {}; } })();
const S = {
  cities: saved.cities || [],
  chains: saved.chains || null,          // null = all chains
  basket: saved.basket || {},            // code -> qty
  baskets: saved.baskets || [],          // [{name, items, at}]
  club: saved.club || false,             // include club-only promotions
  splitKm: saved.splitKm ?? 3,
  mode: "single",
  cat: "all", sub: "", q: "", quick: "", sort: "pop", shown: 48,
  meta: null, stores: [], catalog: null, byCode: new Map(),
  priceFiles: new Map(), promoFiles: new Map(), loading: null,
};
const persist = () => localStorage.setItem(LS_KEY, JSON.stringify({
  cities: S.cities, chains: S.chains, basket: S.basket, baskets: S.baskets, club: S.club, splitKm: S.splitKm,
}));

// ------------------------------------------------------------------ helpers
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ils = v => v == null ? "—" : v.toFixed(2) + "₪";
const icon = id => `<svg viewBox="0 0 24 24"><use href="#i-${id}"/></svg>`;
const fmtDate = d => d ? d.split("-").reverse().join(".") : "";
const chainName = k => S.meta?.chains[k]?.name || k;
const chainColor = k => S.meta?.chains[k]?.color || "#888";
const chainDot = k => `<span class="dot" style="background:${chainColor(k)}"></span>`;
const basketCount = () => Object.keys(S.basket).length;
const basketUnits = () => Object.values(S.basket).reduce((a, b) => a + b, 0);
function toast(msg) {
  const t = $("#toast"); t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => t.hidden = true, 2600);
}
function km(a, b) {
  if (a.lat == null || b.lat == null) return null;
  const R = 6371, r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
async function getJSON(url) {
  const r = await fetch(url, { cache: "no-cache" });
  if (!r.ok) throw new Error(url + " " + r.status);
  return r.json();
}

// ------------------------------------------------------------------ data
async function loadBase() {
  const [meta, stores] = await Promise.all([getJSON("data/meta.json"), getJSON("data/stores.json")]);
  S.meta = meta; S.stores = stores;
  if (S.chains) S.chains = S.chains.filter(c => meta.chains[c]);
}
// product photos: the chain's own photo by barcode (Rami Levy's image server); a card without one keeps its category icon
const photoUrl = p => /^\d{8,14}$/.test(p.code) ? `https://img.rami-levy.co.il/product/${p.code}/small.jpg` : "";
async function loadCatalog() {
  if (S.catalog) return S.catalog;
  if (!loadCatalog.p) loadCatalog.p = getJSON("data/catalog.json").then(c => {
    S.catalog = c;
    c.products.forEach((r, i) => { r.i = i; S.byCode.set(r[0], r); });
    return c;
  });
  return loadCatalog.p;
}
// chain files often glue numbers to words ("קוטג5%מהדרין250גר"): add spaces for reading
const pretty = n => String(n || "").replace(/(\d)(?=[א-ת])/g, "$1 ").replace(/([א-ת])(?=\d)/g, "$1 ").replace(/\s+/g, " ").trim();
const P = r => ({ code: r[0], name: pretty(r[1]), brand: r[2], size: r[3], amount: r[4], base: r[5], cat: r[6], chains: r[7], weighted: r[8] });

function selectedStores() {
  const chains = S.chains;
  return S.stores.filter(s => (!S.cities.length || S.cities.includes(s.city)) && (!chains || chains.includes(s.c)));
}
async function loadPrices(stores, onProgress) {
  const need = [];
  for (const s of stores) {
    if (!S.priceFiles.has(s.p)) need.push(["p", s.p]);
    if (s.m && !S.promoFiles.has(s.m)) need.push(["m", s.m]);
  }
  const uniq = [...new Map(need.map(n => [n.join("/"), n])).values()];
  let done = 0; const total = uniq.length;
  onProgress?.(done, total);
  const queue = uniq.slice();
  async function worker() {
    while (queue.length) {
      const [kind, id] = queue.shift();
      try {
        const data = await getJSON(`data/${kind}/${id}.json`);
        (kind === "p" ? S.priceFiles : S.promoFiles).set(id, data);
      } catch (e) { console.warn(e); }
      done++; onProgress?.(done, total);
    }
  }
  await Promise.all(Array.from({ length: 6 }, worker));
}

// ------------------------------------------------------------------ pricing
// Cost of `n` units of one product in one store, with the best promotion that applies.
function promoCost(price, n, p) {
  const q = p.q || 1;
  switch (p.k) {
    case "pct": return n >= q ? n * price * (1 - p.v / 100) : null;
    case "plus": { const g = Math.floor(n / q); return g ? g * p.v * price + (n % q) * price : null; }
    case "bundle": { const g = Math.floor(n / q); return g ? g * p.v + (n % q) * price : null; }
    case "unit_or_bundle": {
      if (n < q) return null;
      if (p.v < price) return n * p.v;                       // promotional unit price
      if (q > 1) { const g = Math.floor(n / q); return g * p.v + (n % q) * price; } // q units for v
      return null;
    }
    default: return null;
  }
}
function promosFor(store, code) {
  const m = store.m && S.promoFiles.get(store.m);
  if (!m) return [];
  return (m.items[code] || []).map(id => ({ id, ...m.promos[id] })).filter(Boolean);
}
const usable = p => !p.x && (S.club || !p.c) && p.k !== "info";
function lineCost(store, code, n) {
  const prices = S.priceFiles.get(store.p);
  const price = prices?.[code];
  if (price == null) return null;
  let best = n * price, used = null;
  for (const p of promosFor(store, code)) {
    if (!usable(p)) continue;
    const c = promoCost(price, n, p);
    if (c != null && c < best - 0.004) { best = c; used = p; }
  }
  return { price, total: Math.round(best * 100) / 100, full: Math.round(n * price * 100) / 100, promo: used };
}
function basketAt(store) {
  const lines = []; let total = 0, full = 0, missing = 0;
  for (const [code, n] of Object.entries(S.basket)) {
    const l = lineCost(store, code, n);
    if (!l) { missing++; lines.push({ code, n, missing: true }); continue; }
    total += l.total; full += l.full; lines.push({ code, n, ...l });
  }
  return { store, lines, total: Math.round(total * 100) / 100, saved: Math.round((full - total) * 100) / 100, missing };
}

// ------------------------------------------------------------------ routing / chrome
const VIEWS = { home: renderHome, products: renderProducts, compare: renderCompare, branches: renderBranches };
function route() {
  const v = (location.hash.replace("#", "") || "home").split("?")[0];
  const view = VIEWS[v] ? v : "home";
  document.querySelectorAll("[data-view]").forEach(a => a.classList.toggle("active", a.dataset.view === view));
  VIEWS[view]();
  phoneBar();
  window.scrollTo({ top: 0 });
}
function updateChrome() {
  $("#basketCount").textContent = basketCount();
  const mb = $("#mnavCount"); if (mb) { mb.textContent = basketCount(); mb.hidden = !basketCount(); }
  phoneBar();
  const st = selectedStores();
  const chainsN = new Set(st.map(s => s.c)).size;
  $("#locLabel").textContent = S.cities.length
    ? `${S.cities.slice(0, 2).join(", ")}${S.cities.length > 2 ? ` +${S.cities.length - 2}` : ""} · ${chainsN} רשתות`
    : "ברחבי הארץ";
}
const main = () => $("#main");

// ------------------------------------------------------------------ home
function statusBanner() {
  const m = S.meta;
  if (!m) return "";
  const chains = Object.entries(m.chains);
  const ok = chains.filter(([, c]) => c.ok);
  const bad = chains.filter(([, c]) => !c.ok).map(([k]) => chainName(k));
  const upd = new Date(m.updated);
  const when = upd.toLocaleString("he-IL", { day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" });
  return `<div class="status ${bad.length ? "warn" : ""}">
    <div><b>מחירים לפי סניף, מעודכנים פעם ביום.</b>
    <p>עדכון אחרון: ${esc(when)} · ${m.stores.toLocaleString("he-IL")} סניפים מ-${ok.length} רשתות · ${m.products.toLocaleString("he-IL")} מוצרים${bad.length ? ` · אין נתונים היום מ: ${esc(bad.join(", "))}` : ""}</p></div>
    <a class="btn-link" href="#branches">מצב המחירים והמקורות ←</a></div>`;
}
function whereCard() {
  const st = selectedStores();
  const label = S.cities.length ? esc(S.cities.join(", ")) : "איפה נוח לכם לקנות?";
  const sub = S.cities.length ? `${new Set(st.map(s => s.c)).size} רשתות · ${st.length} סניפים באזור` : "בוחרים ערים ורשתות פעם אחת, ואפשר לשנות בהמשך";
  return `<div class="card where"><div class="where-t">${icon("pin")}<div><b>${label}</b><p>${sub}</p></div></div>
    <button class="btn btn-outline btn-sm" data-action="wizard">${icon("sliders")} ${S.cities.length ? "עריכת אזור ורשתות" : "בחירת אזור ורשתות"}</button></div>`;
}
function renderHome() {
  const list = S.baskets.length ? `<div class="basket-list">${S.baskets.map((b, i) => `
      <div class="saved"><div><b>${esc(b.name)}</b><div class="small muted">${Object.keys(b.items).length} מוצרים · נשמר ${esc(new Date(b.at).toLocaleDateString("he-IL"))}</div></div>
      <div class="saved-act"><button class="btn btn-primary btn-sm" data-action="open-basket" data-i="${i}">פתיחה והשוואה</button>
      <button class="btn-link" data-action="share-saved" data-i="${i}" aria-label="שיתוף הסל">${icon("link")}</button>
      <button class="btn-link muted" data-action="del-basket" data-i="${i}">${icon("trash")}</button></div></div>`).join("")}</div>`
    : `<div class="empty" style="margin-top:18px">${icon("basket")}<h3>הקנייה השבועית מתחילה כאן</h3><p>בנו סל, שמרו אותו בשם, ובפעם הבאה עדכנו רק את מה שהשתנה.</p></div>`;
  main().innerHTML = `
    <section class="hero">
      <h1>הסל שלך, במחיר משתלם</h1>
      <p class="sub">בונים רשימה פעם אחת, ומשווים את אותו הסל לפני כל קנייה.</p>
      <div class="hero-actions">
        <button class="btn btn-primary" data-action="start">בניית סל והשוואה ${icon("arrow")}</button>
        <a class="btn btn-outline" href="#compare">לסל הנוכחי (${basketCount()})</a>
      </div>
      <div class="note">ללא הרשמה · הסלים והמוצרים הקבועים נשמרים בדפדפן הזה</div>
    </section>
    <div class="steps">
      <div class="step"><span class="n">1</span><div><b>בוחרים איפה קונים</b><span>ערים ורשתות שמתאימות לכם</span></div></div>
      <div class="step"><span class="n">2</span><div><b>בונים סל מדויק</b><span>אותם מוצרים, אותן כמויות</span></div></div>
      <div class="step"><span class="n">3</span><div><b>משווים לפני שיוצאים</b><span>סופר אחד או פיצול לשניים קרובים</span></div></div>
    </div>
    ${statusBanner()}
    <div class="section">${whereCard()}</div>
    <div class="card section"><div class="card-head"><div><h2>הסלים שלי</h2><p>הרשימות נשמרות, המחירים נבדקים מחדש בכל השוואה.</p></div><span class="small muted">בדפדפן הזה · ללא הרשמה</span></div>${list}</div>`;
}

// ------------------------------------------------------------------ wizard
const W = { step: 1, cities: [], chains: null, q: "" };
function openWizard(step = 1) {
  W.step = step; W.cities = S.cities.slice(); W.chains = S.chains ? S.chains.slice() : null; W.q = "";
  $("#modal").hidden = false; drawWizard();
}
function closeModal() { $("#modal").hidden = true; $("#modalBody").className = "modal"; }
function cityCounts() {
  const m = new Map();
  for (const s of S.stores) if (s.city) m.set(s.city, (m.get(s.city) || 0) + 1);
  return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0], "he"));
}
function drawWizard() {
  const body = $("#modalBody"); body.className = "modal";
  const head = `<button class="close" data-action="close" aria-label="סגירה">✕</button>
    <div class="wsteps"><span class="${W.step === 1 ? "on" : ""}">1 · ערים</span><span class="${W.step === 2 ? "on" : ""}">2 · רשתות</span><span>3 · הקניות שלי</span></div>`;
  if (W.step === 1) {
    const q = W.q.trim();
    const rows = cityCounts().filter(([c]) => !q || c.includes(q));
    body.innerHTML = head + `<h2>באילו ערים קונים?</h2>
      <p class="lead">אפשר לבחור עיר אחת או כמה ערים סמוכות. מוצגות ערים שיש בהן סניפים במאגר.</p>
      <label class="lbl" for="cityQ">חיפוש עיר</label>
      <input class="input" id="cityQ" placeholder="שם עיר" value="${esc(W.q)}" autocomplete="off">
      <div class="chips">${W.cities.map(c => `<button class="chip" data-action="uncity" data-c="${esc(c)}">${esc(c)} ✕</button>`).join("")}</div>
      <div class="citylist">${rows.map(([c, n]) => `<label class="cityrow"><input type="checkbox" data-city="${esc(c)}" ${W.cities.includes(c) ? "checked" : ""}><b>${esc(c)}</b><span>${n} סניפים</span></label>`).join("") || `<div class="cityrow muted">לא נמצאה עיר</div>`}</div>
      <div class="wfoot"><span>${W.cities.length} ערים נבחרו</span><button class="btn btn-primary" data-action="wnext" ${W.cities.length ? "" : "disabled"}>לבחירת רשתות ←</button></div>`;
    const inp = $("#cityQ"); inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length);
  } else {
    const inArea = S.stores.filter(s => W.cities.includes(s.city));
    const counts = {}; inArea.forEach(s => counts[s.c] = (counts[s.c] || 0) + 1);
    const chains = Object.keys(S.meta.chains);
    const sel = W.chains || chains.filter(c => counts[c]);
    const total = inArea.filter(s => sel.includes(s.c)).length;
    body.innerHTML = head + `<button class="btn-link" data-action="wback">→ חזרה לבחירת ערים</button>
      <div class="small muted" style="margin-top:8px">${esc(W.cities.join(", "))}</div>
      <h2>אילו רשתות להשוות?</h2>
      <p class="lead">כל הסניפים של הרשתות שבחרתם בערים שסימנתם נכללים בבדיקה.</p>
      <div class="wlinks"><button class="btn-link" data-action="wall">בחירת כל הרשתות</button><button class="btn-link" data-action="wnone">ניקוי הבחירה</button></div>
      <div class="chaingrid">${chains.map(c => {
        const n = counts[c] || 0, on = n && sel.includes(c);
        return `<label class="chaincard ${on ? "on" : ""} ${n ? "" : "off"}"><input type="checkbox" data-chain="${c}" ${on ? "checked" : ""} ${n ? "" : "disabled"}>
          <div><b>${chainDot(c)} ${esc(chainName(c))}</b><span>${n ? `${n} סניפים באזור` : "אין סניפים באזור"}</span></div></label>`;
      }).join("")}</div>
      <div class="wfoot"><span>${sel.filter(c => counts[c]).length} רשתות · ${total} סניפים</span><button class="btn btn-primary" data-action="wdone" ${total ? "" : "disabled"}>מתחילים לקנות ←</button></div>`;
    W.chains = sel;
  }
}

// ------------------------------------------------------------------ products
let lastAvail = null;
function availability(stores) {
  // per product: min price, # stores, best promo across the selected stores
  const av = new Map();
  for (const s of stores) {
    const prices = S.priceFiles.get(s.p); if (!prices) continue;
    for (const code in prices) {
      const v = prices[code]; let a = av.get(code);
      if (!a) av.set(code, a = { min: v, minStore: s, n: 0, promoStores: 0 });
      a.n++; if (v < a.min) { a.min = v; a.minStore = s; }
    }
    const m = s.m && S.promoFiles.get(s.m);
    if (m) for (const code in m.items) { const a = av.get(code); if (a) a.promoStores++; }
  }
  return av;
}
// Short, uniform wording for a deal, whatever the chain wrote in its description.
function promoLabel(p) {
  if (p.k === "bundle") return p.q > 1 ? `${p.q} ב-${ils(p.v)}` : `במבצע ${ils(p.v)}`;
  if (p.k === "plus") return `${p.v}+${p.q - p.v}`;
  if (p.k === "pct") return `${p.v}% הנחה${p.q > 1 ? ` מ-${p.q} יח'` : ""}`;
  return p.t || "מבצע";
}
// For one product: per chain, the cheapest shelf price and the best deal in the selected branches.
function chainRows(code, stores) {
  const by = new Map();
  for (const s of stores) {
    const price = S.priceFiles.get(s.p)?.[code]; if (price == null) continue;
    let r = by.get(s.c);
    if (!r) by.set(s.c, r = { c: s.c, min: price, deal: null });
    if (price < r.min) r.min = price;
    for (const p of promosFor(s, code)) {
      if (p.k === "info" || p.x) continue;
      const q = p.q || 1, cost = promoCost(price, q, p);
      if (cost == null || cost / q >= price - 0.004) continue;
      const unit = cost / q;
      if (!r.deal || unit < r.deal.unit) r.deal = { unit, p, s };
    }
  }
  return [...by.values()].sort((a, b) => Math.min(a.min, a.deal?.unit ?? 1e9) - Math.min(b.min, b.deal?.unit ?? 1e9));
}
function chainTable(rows) {
  if (!rows.length) return "";
  const best = Math.min(...rows.map(r => Math.min(r.min, r.deal?.unit ?? 1e9)));
  return `<div class="ctab${rows.length > 3 ? " many" : ""}">${rows.map(r => {
    const eff = Math.min(r.min, r.deal?.unit ?? 1e9);
    return `<div class="crow ${Math.abs(eff - best) < 0.005 ? "win" : ""}"><span class="cn">${chainDot(r.c)}${esc(chainName(r.c))}</span>
      <span class="cp">${r.deal ? `<s>${ils(r.min)}</s>` : ils(r.min)}</span>
      ${r.deal ? `<span class="cd" title="${esc(r.deal.p.t)}">✧ ${esc(promoLabel(r.deal.p))}${r.deal.p.c ? " · מועדון" : ""}<b>${ils(r.deal.unit)} ליח'</b></span>` : ""}</div>`;
  }).join("")}${rows.length > 3 ? `<button class="ctab-more" data-action="ctab-more">עוד ${rows.length - 3} רשתות ▾</button>` : ""}</div>`;
}
function unitPrice(prod, price) {
  if (!prod.amount || !price) return "";
  const per = prod.base === "g" ? "100 גרם" : "100 מ\"ל";
  return `${(price / prod.amount * 100).toFixed(2)} ₪ ל-${per}`;
}
function productCard(r, av, stores) {
  const p = P(r), a = av.get(p.code), qty = S.basket[p.code] || 0;
  const cat = S.catalog.cats.find(c => c.id === p.cat);
  const rows = a ? chainRows(p.code, stores) : [];
  const bp = rows.some(r => r.deal);
  const ctrl = qty
    ? `<span class="stepper"><button data-action="dec" data-code="${esc(p.code)}" aria-label="פחות">−</button><span>${qty}</span><button data-action="inc" data-code="${esc(p.code)}" aria-label="עוד">+</button></span>`
    : `<button class="add" data-action="inc" data-code="${esc(p.code)}" aria-label="הוספה לסל">+</button>`;
  return `<article class="prod">${bp ? '<span class="badge">מבצע בסניף</span>' : ""}
    <div class="img${photoUrl(p) ? " ph" : ""}" aria-hidden="true">${photoUrl(p) ? `<img src="${esc(photoUrl(p))}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.parentNode.classList.remove('ph');this.replaceWith(document.createTextNode('${cat?.icon || "📦"}'))">` : (cat?.icon || "📦")}</div>
    <div class="brand">${esc(p.brand)}</div><div class="name">${esc(p.name)}</div><div class="size">${esc(p.size)}</div>
    ${a ? `<div class="from">הכי זול באזור${bp ? " (כולל מבצע)" : ""}</div><div class="price-row"><span class="price">${ils(Math.min(a.min, ...rows.map(r => r.deal?.unit ?? 1e9)))}</span>${ctrl}</div>
      <div class="unitp">${unitPrice(p, a.min)}</div>` : `<div class="price-row"><span class="na">לא נמכר בסניפים שבחרתם</span>${ctrl}</div>`}
    ${chainTable(rows)}
    ${a ? `<button class="report" data-action="detail" data-code="${esc(p.code)}">מחירים ב-${a.n} סניפים שנטענו ›</button>` : ""}
  </article>`;
}

// sub-categories: chips shown under each category, matched at a word start in the product name
const SUBS = {
  dairy: { "חלב": "חלב", "ביצים": "ביצים,ביצה", "גבינות צהובות": "צהובה,עמק,גאודה,מוצרלה,פרמזן,צ'דר,אמנטל,פרוסות גבינה", "קוטג' וגבינה לבנה": "קוטג',גבינה לבנה,לבנה,ריקוטה,שמנת לבישול,קממבר", "יוגורט ומעדנים": "יוגורט,מעדן,פודינג,דני,מילקי,אקטיביה,יופלה", "שמנת וחמאה": "שמנת,חמאה,מרגרינה", "משקאות חלב": "שוקו,משקה חלב,קפה קר,חלב סויה,משקה סויה,משקה שקדים,משקה שיבולת" },
  meat: { "עוף": "עוף,חזה,שוקיים,כרעיים,כנפיים,פרגית,פרגיות", "הודו": "הודו", "בקר": "בקר,אנטריקוט,סינטה,פילה,צלי,אסאדו,טחון,המבורגר", "כבש": "כבש,טלה", "דגים": "דג,דגים,סלמון,טונה,אמנון,דניס,לברק,בורי,מושט,פילה דג,קוד", "נקניקים ונקניקיות": "נקניק,נקניקיות,נקניקייה,פסטרמה,סלמי,קבנוס", "שניצל וקציצות": "שניצל,קציצות,נאגטס" },
  bread: { "לחם": "לחם,לחמניות,לחמנייה,באגט,בגט", "פיתות": "פיתה,פיתות,לאפה,טורטיה,טורטייה", "חלות": "חלה,חלות", "עוגות ועוגיות": "עוגה,עוגת,עוגיות,עוגייה,מאפה,רוגלך,קרואסון,בורקס", "פריכיות וקרקרים": "פריכיות,פריכית,קרקר,קרקרים,פתית,פתיתים" },
  salads: { "חומוס וטחינה": "חומוס,טחינה", "סלטים": "סלט,חציל,מטבוחה,כרוב,אבוקדו", "ממרחים": "ממרח,פסטו", "אוכל מוכן": "מוכן,קוגל,פשטידה,סושי" },
  frozen: { "ירקות קפואים": "ירקות,אפונה,שעועית,תירס,ברוקולי,כרובית,תרד,במיה", "צ'יפס ותפו\"א": "צ'יפס,תפו\"א,תפוחי אדמה,פירה", "בצקים ופיצות": "בצק,פיצה,מלאווח,ג'חנון,בורקס,פילו", "שניצל וקציצות": "שניצל,נאגטס,קציצות,המבורגר,טבעול", "גלידות וקינוחים": "גלידה,ארטיק,שלגון,קרטיב,סורבה,מגנום", "דגים ועוף קפואים": "דג,דגים,עוף,חזה,פילה" },
  pasta: { "פסטה": "פסטה,ספגטי,פנה,פוזילי,לזניה,אטריות,נודלס,מקרוני", "אורז": "אורז", "קטניות": "עדשים,חומוס יבש,שעועית,אפונה,גריסים,פול", "קוסקוס ובורגול": "קוסקוס,בורגול,פתיתים,קינואה,כוסמת" },
  cooking: { "שמן": "שמן", "תבלינים": "תבלין,פפריקה,כמון,כורכום,פלפל שחור,מלח,אבקת מרק,מרק", "רטבים": "רוטב,קטשופ,מיונז,חרדל,סויה,ויניגרט,חומץ", "שימורים": "שימורי,טונה,תירס,זיתים,מלפפונים,רסק,עגבניות מרוסקות", "אפייה": "קמח,סוכר,שמרים,אבקת אפייה,וניל,קקאו,סוכריות צבעוניות", "דבש וממרחים": "דבש,ריבה,ממרח,חמאת בוטנים,נוטלה,סילאן" },
  coffee: { "קפה": "קפה,נס,נמס,אספרסו,קפסולות,טורקי", "תה": "תה,חליטה,ויסוצקי", "דגני בוקר": "דגני,קורנפלקס,גרנולה,שיבולת,כריות,מוזלי,קוואקר", "סוכר וממתיקים": "סוכר,ממתיק,סוכרזית,סטיביה" },
  snacks: { "שוקולד": "שוקולד,פסק זמן,קליק,כיף כף,מקופלת,טוויקס,קינדר", "במבה וביסלי": "במבה,ביסלי,אפרופו,דוריטוס,צ'יפס,תפוצ'יפס,צ'יטוס", "עוגיות וופלים": "עוגיות,עוגייה,וופל,וופלים,בייגלה,קרקר", "סוכריות ומסטיקים": "סוכריות,סוכרייה,מסטיק,גומי,מרשמלו,טופי", "פיצוחים ופירות יבשים": "פיצוחים,גרעינים,בוטנים,שקדים,אגוזי,קשיו,פיסטוק,צימוקים,תמרים,משמש" },
  drinks: { "מים": "מים,סודה,נביעות,מי עדן", "שתייה קלה": "קולה,ספרייט,פאנטה,שוופס,פפסי,מוגז,תפוזינה,זירו", "מיצים": "מיץ,פריגת,פרי,נקטר,ספרינג", "תרכיזים": "תרכיז,פטל,סירופ", "משקאות אנרגיה": "אנרגיה,רד בול,XL,בלו" },
  wine: { "יין": "יין,קברנה,מרלו,שרדונה,רוזה,מוסקטו,סוביניון", "בירה": "בירה,גולדסטאר,קרלסברג,הייניקן,טובורג,מכבי,קורונה", "משקאות חריפים": "וודקה,ויסקי,ערק,רום,ליקר,ג'ין,טקילה,קוניאק" },
  baby: { "חיתולים": "חיתולים,חיתול,האגיס,פמפרס,טיטולים", "מטרנה ותמ\"ל": "מטרנה,סימילאק,נוטרילון,תמ\"ל,תמל", "מגבונים": "מגבונים,מגבון", "מזון תינוקות": "מחית,דייסה,גרבר" },
  cleaning: { "כביסה": "כביסה,מרכך,אריאל,פרסיל,סנו מקסימה,טייד,בד", "כלים": "כלים,פיירי,מדיח,טבליות,פיניש", "ניקוי הבית": "ניקוי,אקונומיקה,מסיר,אסלה,רצפה,חלונות,מנקה,סנו,ג'יט", "שקיות אשפה": "שקיות אשפה,שקית אשפה,שקיות", "מטליות וספוגים": "מטליות,מטלית,ספוג,ספוגים,סקוץ'" },
  paper: { "נייר טואלט": "נייר טואלט,טואלט", "מגבות נייר": "מגבות,מגבת נייר,נייר סופג", "ממחטות": "ממחטות,טישו", "חד פעמי": "חד פעמי,צלחות,כוסות,מזלגות,סכו\"ם,נייר כסף,נייר אפייה,ניילון נצמד" },
  pharm: { "שמפו ומרכך": "שמפו,מרכך שיער,מסכה לשיער,ג'ל לשיער", "סבון ותחליב רחצה": "סבון,תחליב רחצה,ג'ל רחצה", "היגיינת הפה": "משחת שיניים,מברשת שיניים,מי פה,קולגייט,סנסודין", "דאודורנט": "דאודורנט,אנטיפרספירנט,ספריי גוף", "גילוח": "גילוח,סכין,סכיני,ג'ילט", "קרמים": "קרם,תחליב גוף,ניוואה", "היגיינה נשית": "תחבושות,טמפונים,מגן תחתון,אולוויז" },
  home: { "כלי מטבח": "מחבת,סיר,קערה,צלחת,כוס,סכין,מגש", "אחסון": "קופסה,קופסת,קופסאות,שקיות הקפאה,צנצנת", "סוללות ונורות": "סוללות,סוללה,נורה,נורת", "נרות וגפרורים": "נר,נרות,גפרורים,מצית" },
  pets: { "אוכל לכלבים": "כלב,כלבים,דוג", "אוכל לחתולים": "חתול,חתולים,קאט,חול לחתולים" },
};
const _subRe = {};
function subRe(words) {
  return _subRe[words] || (_subRe[words] = new RegExp(`(?:^|[^א-ת])(?:[והבלמש]|וה|שה|מה|לה|בה)?(?:${words.split(",").map(w => w.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "i"));
}
function subChips(av) {
  const subs = SUBS[S.cat];
  if (!subs) return ["חלב", "ביצים", "לחם", "גבינה", "יוגורט", "פסטה", "אורז", "שמן", "קפה", "נייר טואלט"]
    .map(w => `<button data-action="quickq" data-q="${w}" class="${S.q === w ? "on" : ""}">${w}</button>`).join("");
  const base = filtered(av, true);
  return `<button data-action="sub" data-sub="" class="${!S.sub ? "on" : ""}">הכול</button>` + Object.entries(subs).map(([label, words]) => {
    const n = base.filter(r => subRe(words).test(r[1])).length;
    return n ? `<button data-action="sub" data-sub="${esc(label)}" class="${S.sub === label ? "on" : ""}">${esc(label)} <small>${n.toLocaleString("he-IL")}</small></button>` : "";
  }).join("");
}
// ------------------------------------------------------------------ product search: Hebrew-aware matching and ranking
const SEARCH_ABBR = {
  "גבינה": ["גב", "גבי"], "גבינת": ["גב"], "שוקולד": ["שוק", "שוקו"], "יחידות": ["יח"], "ליטר": ["ל", "ליט"],
  "גרם": ["ג", "גר"], "קילו": ["ק", "קג", "קילוגרם"], "מארז": ["מארז", "מאר"], "אורגני": ["אורג"], "בטעם": ["בט"],
  "תפוחי": ["תפו"], "תפוא": ["תפוחי"], "משקה": ["מש"], "מעדן": ["מע"], "טבעי": ["טבע"], "מוקפא": ["מוק", "קפוא"],
  "קפוא": ["מוקפא", "מוקפאים", "קפואים"], "פרוס": ["פרוסה", "פרוסות", "פרוס"], "חלבי": ["חלב"],
};
// a word the shopper types, and the words shops use for the same product
const SEARCH_SYN = {
  "קולה": ["קוקה", "קולה", "פפסי"], "טישו": ["טישו", "ממחטות", "ממחטה"], "ממחטות": ["טישו"],
  "נייר": ["נייר", "טואלט"], "סבון": ["סבון", "תחליב"], "שמפו": ["שמפו", "שמפ"], "מרכך": ["מרכך"],
  "חיתולים": ["חיתולים", "חיתול", "האגיס", "פמפרס", "טיטולים"], "חיתול": ["חיתולים", "האגיס", "פמפרס"],
  "מטרנה": ["מטרנה", "סימילאק", "נוטרילון"], "ציפס": ["ציפס", "צ'יפס", "תפוציפס"], "גלידה": ["גלידה", "גלידת", "ארטיק", "שלגון"],
  "נקניקיות": ["נקניקיות", "נקניקייה", "נקניקיה"], "שניצל": ["שניצל", "שניצלונים"], "פיתה": ["פיתה", "פיתות"],
  "יוגורט": ["יוגורט", "יופלה", "דנונה", "יוגו"], "מים": ["מים", "נביעות", "עדן"], "סודה": ["סודה", "מוגז"],
  "קפה": ["קפה", "נס", "נסקפה", "אספרסו", "טורקי"], "תה": ["תה", "חליטה", "ויסוצקי"], "קטשופ": ["קטשופ", "קטשאפ"],
  "מיונז": ["מיונז", "מיונית"], "אורז": ["אורז"], "פסטה": ["פסטה", "ספגטי", "פנה", "פוזילי", "מקרוני"],
  "חזה": ["חזה"], "עוף": ["עוף", "פרגית", "פרגיות", "שוקיים"], "בשר": ["בשר", "בקר", "טחון"], "דג": ["דג", "דגים", "סלמון", "אמנון", "טונה"],
  "אקונומיקה": ["אקונומיקה", "סנו"], "קורנפלקס": ["קורנפלקס", "פתיתי", "דגני"], "דגני": ["דגני", "קורנפלקס", "כריות"],
  "בירה": ["בירה", "גולדסטאר", "קרלסברג", "הייניקן", "טובורג"], "יין": ["יין", "יינות"],
  "לחמניות": ["לחמניות", "לחמניה", "לחמנייה"], "חתול": ["חתול", "חתולים", "קאט", "פריסקיז", "וויסקס"], "חתולים": ["חתול", "קאט", "פריסקיז", "וויסקס"],
  "כלב": ["כלב", "כלבים", "דוג", "פדיגרי"], "כלבים": ["כלב", "דוג", "פדיגרי"], "סויה": ["סויה"], "לחם": ["לחם", "לחמי"], "חלה": ["חלה", "חלות"],
};
const sNorm = t => (" " + String(t || "").toLowerCase()
  .replace(/['"`׳״]/g, "")
  .replace(/[.\-_/\\,+()*%:;!?&]/g, " ")
  .replace(/(\d)(?=[א-תa-z])/g, "$1 ").replace(/([א-תa-z])(?=\d)/g, "$1 ")
  .replace(/יי/g, "י").replace(/וו/g, "ו")
  .replace(/ך/g, "כ").replace(/ם/g, "מ").replace(/ן/g, "נ").replace(/ף/g, "פ").replace(/ץ/g, "צ")
  .replace(/\s+/g, " ") + " ");
// singular and plural, construct form, and the form without the final letter
function sForms(w) {
  const f = new Set([w]);
  const add = x => { if (x && x.length >= 2) f.add(x); };
  if (w.length >= 4 && /ימ$/.test(w)) { const b = w.slice(0, -2); if (b.length >= 3) add(b); add(b + "ה"); add(b + "ת"); add(b + "י"); }
  if (w.length >= 4 && /ות$/.test(w)) { const b = w.slice(0, -2); if (b.length >= 3) add(b); add(b + "ה"); add(b + "ת"); add(b + "ית"); }
  if (w.length >= 3 && /ה$/.test(w)) { const b = w.slice(0, -1); add(b + "ת"); add(b + "ות"); add(b + "ימ"); if (b.length >= 4) add(b); }
  if (w.length >= 3 && /ת$/.test(w)) { const b = w.slice(0, -1); add(b + "ה"); if (b.length >= 4) add(b); }
  if (w.length >= 3 && /י$/.test(w)) { const b = w.slice(0, -1); add(b + "ימ"); if (b.length >= 4) add(b); }
  return [...f];
}
const normMap = m => Object.fromEntries(Object.entries(m).map(([k, v]) => [sNorm(k).trim(), v]));
const SYN_N = normMap(SEARCH_SYN), ABBR_N = normMap(SEARCH_ABBR);
// words that describe rather than name a product: they help the ranking but are not required
const SOFT = new Set(["אוכל", "מזונ", "מזון", "של", "עמ", "עם", "טעמ", "בטעמ", "ל", "ב", "ו", "את", "עבור", "בשביל", "גדול", "קטנ"].map(w => sNorm(w).trim()));
function sTerms(q) {
  const words = sNorm(q).trim().split(" ").filter(Boolean);
  const hard = words.filter(w => !SOFT.has(w));
  return words.map(w => {
    const forms = sForms(w);
    // a typed prefix letter (לחתולים, והלחם): also try the word without it
    const bare = /^[והבלמש]/.test(w) && w.length >= 5 && !sVocab().has(w) ? w.slice(1) : "";
    if (bare) for (const x of sForms(bare)) if (!forms.includes(x)) forms.push(x);
    const syn = [...(SYN_N[w] || []), ...(bare && SYN_N[bare] || [])].map(x => sNorm(x).trim().split(" ")[0]);
    const abbr = (ABBR_N[w] || []).map(x => sNorm(x).trim());
    return { w, forms, syn, abbr, num: /^\d+$/.test(w), soft: hard.length > 0 && SOFT.has(w) };
  });
}
// every word that appears in a product name, to tell a typed prefix letter from a word that starts with that letter
function sVocab() {
  if (sVocab.v) return sVocab.v;
  const v = new Set();
  for (const r of S.catalog.products) for (const t of (r.__h || (r.__h = sNorm(r[1]))).trim().split(" ")) v.add(t);
  return (sVocab.v = v);
}
const PREF = ["", "ו", "ה", "ב", "ל", "מ", "ש", "וה", "וב", "ול", "ומ", "שה", "מה", "לה", "בה"];
// how well one typed word fits a product's words: 0 = not at all
function sScore(t, toks, hay) {
  let best = 0;
  for (const tok of toks) {
    for (const f of t.forms) {
      if (tok === f) { best = Math.max(best, 10); continue; }
      if (t.num) continue;
      if (tok.startsWith(f) && f.length >= 2) best = Math.max(best, f === t.w ? 7 : 6);
      else if (f.length >= 3) for (const p of PREF) if (p && tok.startsWith(p + f)) { best = Math.max(best, 5); break; }
    }
    for (const s of t.syn) if (tok.startsWith(s)) best = Math.max(best, 5);
    for (const a of t.abbr) if (tok === a) best = Math.max(best, 5);
  }
  if (!best && !t.num && t.w.length >= 3 && hay.includes(t.w)) best = 2;
  if (!best && t.num && hay.includes(" " + t.w)) best = 4;
  return best;
}
function searchRows(rows, q) {
  const terms = sTerms(q);
  if (!terms.length) return rows;
  const out = [];
  rows.forEach((r, i) => {
    const hay = r.__h || (r.__h = sNorm(r[1])), bhay = r.__b || (r.__b = sNorm(r[2]));
    if (terms.length === 1 && /^\d{5,}$/.test(terms[0].w)) { if (String(r[0]).includes(terms[0].w)) out.push([r, 100, i]); return; }
    const toks = hay.trim().split(" "), btoks = bhay.trim().split(" ");
    let total = 0;
    for (const t of terms) {
      const s = Math.max(sScore(t, toks, hay), sScore(t, btoks, bhay) * 0.8);
      if (!s && !t.soft) return;
      total += s;
    }
    const first = toks[0] || "";
    if (terms[0].forms.some(f => first === f || first.startsWith(f))) total += 6;
    if (terms.length > 1 && hay.includes(" " + terms.map(t => t.w).join(" "))) total += 5;
    total += Math.min(r[7].length, 8) * 0.6 - toks.length * 0.15;
    out.push([r, total, i]);
  });
  out.sort((a, b) => b[1] - a[1] || a[2] - b[2]);
  return out.map(x => x[0]);
}

function filtered(av, noSub) {
  const words = S.q.trim() ? [S.q.trim()] : [];
  let rows = S.catalog.products.filter(r => av.has(r[0]));
  // a search looks in every category, so a word typed while browsing one category still finds the product
  if (S.cat !== "all" && !words.length) rows = rows.filter(r => r[6] === S.cat);
  if (S.quick === "promo") rows = rows.filter(r => av.get(r[0]).promoStores);
  const sub = !words.length && SUBS[S.cat]?.[S.sub];
  if (sub && !noSub) rows = rows.filter(r => subRe(sub).test(r[1]));
  if (words.length) rows = searchRows(rows, S.q);
  if (S.sort === "price") rows = rows.slice().sort((a, b) => av.get(a[0]).min - av.get(b[0]).min);
  if (S.sort === "name") rows = rows.slice().sort((a, b) => a[1].localeCompare(b[1], "he"));
  return rows;
}
// ------------------------------------------------------------------ sharing a basket by link
function shareUrl(items, name) {
  const enc = Object.entries(items).map(([c, n]) => encodeURIComponent(c) + ":" + n).join(",");
  return `${location.origin}${location.pathname}#share=${enc}${name ? "&name=" + encodeURIComponent(name) : ""}`;
}
function shareText(items, name) {
  const lines = Object.entries(items).map(([c, n]) => `• ${pretty(S.byCode.get(c)?.[1] || c.replace(/^n:/, ""))}${n > 1 ? ` × ${n}` : ""}`);
  return `🛒 ${name || "רשימת קניות"} (${lines.length} מוצרים)\n${lines.join("\n")}\n\nלפתוח את הסל ולהשוות מחירים בסל חכם:\n${shareUrl(items, name)}`;
}
const waLink = (items, name) => "https://wa.me/?text=" + encodeURIComponent(shareText(items, name));
async function shareBasket(items, name) {
  if (!Object.keys(items).length) { toast("הסל ריק"); return; }
  const url = shareUrl(items, name);
  if (navigator.share && matchMedia("(pointer:coarse)").matches) {
    try { await navigator.share({ title: name || "הסל שלי", text: shareText(items, name).split("\n\n")[0], url }); return; } catch (e) { if (e.name === "AbortError") return; }
  }
  navigator.clipboard?.writeText(url).then(() => toast("הקישור לסל הועתק. אפשר להדביק אותו בכל צ'אט"), () => toast("לא הצלחנו להעתיק"));
}
// a shared link opens the basket; the basket that was here is kept under "הסלים שלי"
function receiveShare() {
  const m = location.hash.match(/^#share=([^&]*)(?:&name=(.*))?$/);
  if (!m) return false;
  const items = {};
  for (const part of m[1].split(",")) {
    const i = part.lastIndexOf(":"); if (i < 1) continue;
    const code = decodeURIComponent(part.slice(0, i)), n = Math.max(1, Math.min(99, parseInt(part.slice(i + 1)) || 1));
    items[code] = n;
  }
  const name = m[2] ? decodeURIComponent(m[2]) : "";
  if (Object.keys(items).length) {
    const same = JSON.stringify(items) === JSON.stringify(S.basket);
    if (basketCount() && !same) S.baskets.push({ name: `הסל הקודם (${new Date().toLocaleDateString("he-IL")})`, items: { ...S.basket }, at: Date.now() });
    S.basket = items;
    if (name && !S.baskets.some(b => b.name === name)) S.baskets.push({ name, items: { ...items }, at: Date.now() });
    persist();
    setTimeout(() => toast(`נטען סל ששותף איתך: ${Object.keys(items).length} מוצרים`), 300);
  }
  history.replaceState(null, "", location.pathname + "#compare");
  return true;
}
function basketPanel() {
  const items = Object.entries(S.basket);
  const body = items.length ? items.map(([code, n]) => {
    const r = S.byCode.get(code); const p = r ? P(r) : { name: code, size: "" };
    return `<div class="bitem"><button class="x" data-action="rm" data-code="${esc(code)}" aria-label="הסרה">✕</button>
      <span class="stepper"><button data-action="dec" data-code="${esc(code)}">−</button><span>${n}</span><button data-action="inc" data-code="${esc(code)}">+</button></span>
      <div class="t">${esc(p.name)}<small>${esc(p.size)}</small></div></div>`;
  }).join("") + `<div style="padding:10px 0"><button class="btn-link muted" data-action="clear">${icon("trash")} ריקון הסל</button></div>`
    : `<div class="basket-empty"><div class="circ">${icon("basket")}</div><h4>מה קונים השבוע?</h4><div class="small">הוסיפו מוצרים, ואנחנו נמצא איפה כדאי לקנות אותם.</div></div>`;
  return `<aside class="basket" id="basketPanel">
    <div class="basket-h"><h3>${icon("basket")} הסל שלי</h3><span class="pill">${basketUnits()} יחידות · ${items.length} סוגים</span></div>
    <div class="basket-items">${body}</div>
    <div class="basket-f">
      <a class="btn btn-primary" href="#compare" ${items.length ? "" : 'style="opacity:.55;pointer-events:none"'}>מצאו לי את הסל המשתלם ${icon("arrow")}</a>
      <div class="save"><input class="input" id="saveName" placeholder="שם לסל, למשל קנייה שבועית" style="padding:8px 12px"><button class="btn btn-outline btn-sm" data-action="save">שמירה</button></div>
      <div class="share-row">
        <a class="btn btn-wa btn-sm" ${items.length ? `href="${esc(waLink(S.basket))}" target="_blank" rel="noopener"` : 'aria-disabled="true"'}>${icon("wa")} וואטסאפ</a>
        <button class="btn btn-outline btn-sm" data-action="share">${icon("link")} קישור לסל</button>
      </div>
      <div class="row small muted">${icon("check")} הסל נשמר בדפדפן הזה</div>
    </div></aside>`;
}
function loadBox(done, total) {
  return `<div class="loadbox" id="loadBox"><div class="top"><div><b>טוענים את מחירי הסניפים</b><div class="small muted">קבצי המחירים והמבצעים של ${selectedStores().length} הסניפים שבחרתם.</div></div>
    <div class="big">${done} <small class="muted" style="font-size:14px">/ ${total}</small></div></div>
    <div class="bar"><i style="width:${total ? Math.round(done / total * 100) : 0}%"></i></div></div>`;
}
async function ensureLoaded() {
  if (!S.cities.length) return false;
  const stores = selectedStores();
  const missing = stores.some(s => !S.priceFiles.has(s.p) || (s.m && !S.promoFiles.has(s.m)));
  if (!missing && S.catalog) return true;
  const holder = $("#loadHolder");
  await Promise.all([loadCatalog(), loadPrices(stores, (d, t) => { const h = $("#loadHolder"); if (h) h.innerHTML = loadBox(d, t); })]);
  if (holder) holder.innerHTML = "";
  lastAvail = null;
  return true;
}
function needArea(title) {
  main().innerHTML = `<div class="section">${whereCard()}</div><div class="card section"><div class="empty">${icon("pin")}<h3>${title}</h3><p>בוחרים עיר ורשתות, ואז רואים מחירים ומבצעים של הסניפים שלכם.</p>
    <div style="margin-top:14px"><button class="btn btn-primary" data-action="wizard">בחירת אזור ורשתות</button></div></div></div>`;
}
async function renderProducts() {
  if (!S.cities.length) return needArea("קודם בוחרים איפה קונים");
  main().innerHTML = `<div class="section">${whereCard()}</div><div id="loadHolder"></div><div id="shopHolder"></div>`;
  await ensureLoaded();
  drawShop();
}
function phoneBar() {
  let bar = $("#phoneBar");
  const on = location.hash === "#products" && basketCount();
  if (!on) { bar?.remove(); return; }
  if (!bar) { bar = document.createElement("a"); bar.id = "phoneBar"; bar.className = "phone-bar"; bar.href = "#compare"; document.body.appendChild(bar); }
  bar.innerHTML = `<span class="pb-n">${icon("basket")}<b>${basketCount()}</b> מוצרים · ${basketUnits()} יחידות</span><span class="pb-go">מצאו לי את הסל המשתלם ${icon("arrow")}</span>`;
}
function drawShop() {
  phoneBar();
  const holder = $("#shopHolder"); if (!holder) return;
  const stores = selectedStores();
  const av = lastAvail || (lastAvail = availability(stores));
  const rows = filtered(av);
  const counts = {}; let all = 0;
  for (const r of S.catalog.products) if (av.has(r[0])) { counts[r[6]] = (counts[r[6]] || 0) + 1; all++; }
  const cats = [{ id: "all", name: "כל המוצרים", icon: "🛒" }, ...S.catalog.cats];
  const catName = cats.find(c => c.id === S.cat)?.name;
  holder.innerHTML = `<div class="shop">
    <nav class="cats" aria-label="קטגוריות"><h3>מה ברשימה שלך?</h3>${cats.map(c => `<button class="cat ${S.cat === c.id ? "active" : ""}" data-action="cat" data-cat="${c.id}"><span class="ic">${c.icon}</span>${esc(c.name)}<span class="n">${(c.id === "all" ? all : counts[c.id] || 0).toLocaleString("he-IL")}</span></button>`).join("")}</nav>
    <section>
      <div class="list-head"><div><div class="crumbs">בונים את הסל › ${S.q.trim() ? "חיפוש בכל הקטגוריות" : esc(catName)}</div><h2>מוסיפים מוצרים לסל</h2><p>חפשו מוצר ועדכנו כמות.</p></div><span class="pill">${rows.length.toLocaleString("he-IL")} מוצרים</span></div>
      <select class="input mobile-cats" data-action="catsel">${cats.map(c => `<option value="${c.id}" ${S.cat === c.id ? "selected" : ""}>${c.icon} ${esc(c.name)}</option>`).join("")}</select>
      <div class="searchbar"><div class="search">${icon("search")}<input class="input" id="q" placeholder="מה הסר בבית? חפשו מוצר, מותג או ברקוד" value="${esc(S.q)}" autocomplete="off"></div>
        <select class="input sortsel" id="sort"><option value="pop" ${S.sort === "pop" ? "selected" : ""}>נמכרים בהכי הרבה רשתות</option><option value="price" ${S.sort === "price" ? "selected" : ""}>מחיר נמוך</option><option value="name" ${S.sort === "name" ? "selected" : ""}>לפי שם</option></select></div>
      <div class="quick">${subChips(av)}<button data-action="quickpromo" class="${S.quick === "promo" ? "on" : ""}">✧ רק מבצעים</button></div>
      <div class="products">${rows.slice(0, S.shown).map(r => productCard(r, av, stores)).join("") || `<div class="empty" style="grid-column:1/-1">לא נמצאו מוצרים. נסו מילה אחרת.</div>`}</div>
      ${rows.length > S.shown ? `<div class="more"><button class="btn btn-outline" data-action="more">עוד מוצרים (${(rows.length - S.shown).toLocaleString("he-IL")})</button></div>` : ""}
    </section>
    ${basketPanel()}</div>`;
  const q = $("#q");
  q.addEventListener("input", () => { S.q = q.value; S.shown = 48; clearTimeout(drawShop.t); drawShop.t = setTimeout(() => { drawShop(); const n = $("#q"); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }, 250); });
  $("#sort").addEventListener("change", e => { S.sort = e.target.value; drawShop(); });
}
function refreshBasketUI() {
  updateChrome(); persist();
  const v = (location.hash.replace("#", "") || "home");
  if (v === "products") { const sy = scrollY; drawShop(); scrollTo(0, sy); }
  else if (v === "compare") drawCompare();
}

// ------------------------------------------------------------------ product detail (single-product comparison)
function openDetail(code) {
  const r = S.byCode.get(code); if (!r) return;
  const p = P(r);
  const rows = selectedStores().map(s => {
    const l = lineCost(s, code, 1); if (!l) return null;
    return { s, l, promos: promosFor(s, code) };
  }).filter(Boolean).sort((a, b) => a.l.price - b.l.price);
  $("#modalBody").className = "modal wide";
  $("#modalBody").innerHTML = `<button class="close" data-action="close" aria-label="סגירה">✕</button>
    <div class="small muted">${esc(p.brand)} · ברקוד ${esc(p.code)}</div><h2>${esc(p.name)}</h2><p class="lead">${esc(p.size)} · מחיר מדף לפי סניף, מהזול ליקר. מבצעים מופיעים מתחת למחיר.</p>
    <table class="pricetable">${rows.map(x => `<tr><td>${chainDot(x.s.c)} <b>${esc(chainName(x.s.c))}</b> · ${esc(x.s.n)}<div class="small muted">${esc(x.s.a)}${x.s.city ? ", " + esc(x.s.city) : ""} · מחירון ${fmtDate(x.s.d)}</div>
      ${x.promos.map(pr => `<div class="small" style="color:var(--green)">✧ ${pr.k !== "info" ? `<b>${esc(promoLabel(pr))}</b> · ` : ""}${esc(pr.t)}${pr.c ? " (מועדון)" : ""}${pr.e ? ` · עד ${fmtDate(pr.e)}` : ""}</div>`).join("")}</td>
      <td class="pp">${ils(x.l.price)}<div class="small muted" style="font-weight:400">${unitPrice(p, x.l.price)}</div></td></tr>`).join("")}</table>`;
  $("#modal").hidden = false;
}

// ------------------------------------------------------------------ compare
async function renderCompare() {
  if (!S.cities.length) return needArea("כדי להשוות, בוחרים קודם אזור ורשתות");
  main().innerHTML = `<div id="loadHolder"></div><div id="cmpHolder"></div>`;
  await ensureLoaded();
  drawCompare();
}
function resultCard(res, rank, bestTotal) {
  const s = res.store;
  const diff = rank > 1 && bestTotal != null ? res.total - bestTotal : 0;
  return `<div class="result ${rank === 1 ? "best" : ""}">
    <div class="result-h" data-action="toggle"><span class="rank">${rank}</span>
      <div class="who"><b>${chainDot(s.c)} ${esc(chainName(s.c))} · ${esc(s.n)} ${rank === 1 && !res.missing ? '<span class="tag-best">הכי משתלם</span>' : ""}${res.saved > 0 ? `<span class="tag-save">חוסכים ${ils(res.saved)} במבצעים</span>` : ""}</b>
      <span>${esc(s.a)}${s.city ? ", " + esc(s.city) : ""} · מחירון ${fmtDate(s.d)}</span>
      ${res.missing ? `<span class="miss">חסר כאן: ${esc(res.lines.filter(l => l.missing).map(l => pretty(S.byCode.get(l.code)?.[1] || l.code)).join(", "))}</span>` : ""}</div>
      <div class="tot"><b>${ils(res.total)}</b><span>${res.missing ? `בלי ${res.missing} מוצרים` : rank > 1 && diff > 0 ? `+${ils(diff)} מהזול` : "לכל הסל"}</span></div></div>
    <div class="lines" hidden>${linesHtml(res.lines)}</div></div>`;
}
function linesHtml(lines) {
  return lines.map(l => {
    const r = S.byCode.get(l.code); const name = r ? pretty(r[1]) : l.code;
    if (l.missing) return `<div class="line missing"><span>${esc(name)} × ${l.n}</span><span></span><span class="p">לא נמכר כאן</span></div>`;
    return `<div class="line"><span>${esc(name)} × ${l.n}${l.promo ? `<div class="pr">✧ ${esc(promoLabel(l.promo))} · ${esc(l.promo.t)}</div>` : ""}</span><span class="small muted">${ils(l.price)} ליח'</span>
      <span class="p">${l.promo ? `<s>${ils(l.full)}</s>` : ""}${ils(l.total)}</span></div>`;
  }).join("");
}
function computeSplits(results, maxKm) {
  const out = [];
  const full = results;
  for (let i = 0; i < full.length; i++) for (let j = i + 1; j < full.length; j++) {
    const A = full[i], B = full[j];
    if (A.store.c === B.store.c) continue;
    const d = km(A.store, B.store);
    const sameCity = A.store.city && A.store.city === B.store.city;
    if (d == null ? !sameCity : d > maxKm) continue;
    let total = 0, missing = 0; const a = [], b = [];
    for (let k = 0; k < A.lines.length; k++) {
      const la = A.lines[k], lb = B.lines[k];
      if (la.missing && lb.missing) { missing++; break; }
      if (lb.missing || (!la.missing && la.total <= lb.total)) { a.push(la); total += la.total; }
      else { b.push(lb); total += lb.total; }
    }
    if (missing || !a.length || !b.length) continue;
    out.push({ A, B, a, b, d, sameCity, total: Math.round(total * 100) / 100 });
  }
  return out.sort((x, y) => x.total - y.total);
}
function drawCompare() {
  const holder = $("#cmpHolder"); if (!holder) return;
  const n = basketCount();
  if (!n) {
    holder.innerHTML = `<div class="cmp"><div class="card"><div class="empty">${icon("basket")}<h3>הסל ריק</h3><p>מוסיפים מוצרים, ואז רואים איפה הכי זול.</p><div style="margin-top:14px"><a class="btn btn-primary" href="#products">למוצרים</a></div></div></div>${basketPanel()}</div>`;
    return;
  }
  const stores = selectedStores();
  const results = stores.map(basketAt);
  const fullRes = results.filter(r => !r.missing).sort((a, b) => a.total - b.total);
  const partial = results.filter(r => r.missing).sort((a, b) => a.missing - b.missing || a.total - b.total);
  const best = fullRes[0], worst = fullRes[fullRes.length - 1];
  // per chain, its best branch: fewest missing products first, then the lowest total
  const ranked = results.filter(r => r.lines.some(l => !l.missing))
    .sort((a, b) => a.missing - b.missing || a.total - b.total);
  const perChain = new Map();
  for (const r of ranked) if (!perChain.has(r.store.c)) perChain.set(r.store.c, r);
  let body = "";
  if (S.mode === "single") {
    const chainRows = [...perChain.values()];
    body = `<h3 style="margin-top:20px">הסניף הכי משתלם בכל רשת</h3>
      ${!best && chainRows.length ? `<div class="alert"><b>${icon("info")} אף סניף לא מוכר את כל המוצרים בסל</b>הסניפים מסודרים לפי כמה מוצרים חסרים בהם, ואז לפי מחיר. כדאי לנסות "פיצול ל-2 סניפים", או להחליף את המוצר החסר במוצר דומה.</div>` : ""}
      ${chainRows.map((r, i) => resultCard(r, i + 1, best?.total)).join("") || `<div class="alert"><b>${icon("info")} לא נמצאו מחירים לסל בסניפים שבחרתם</b></div>`}
      ${partial.length ? `<details class="result" style="padding:14px 18px"><summary><b>${partial.length} סניפים שחסרים בהם מוצרים</b> <span class="small muted">(הסכום בהם חלקי)</span></summary>${partial.slice(0, 30).map((r, i) => resultCard(r, fullRes.length + i + 1, null)).join("")}</details>` : ""}`;
  } else {
    const all = results.filter(r => r.lines.some(l => !l.missing));
    const allSplits = computeSplits(all, S.splitKm);
    // a split is only worth showing if it beats the cheapest single store by at least ₪1
    const splits = (best ? allSplits.filter(x => x.total <= best.total - 1) : allSplits).slice(0, 8);
    body = `<h3 style="margin-top:20px">פיצול לשני סניפים קרובים</h3>
      <p class="small muted">כל מוצר נקנה בסניף שבו הוא זול יותר. מוצגים זוגות סניפים מרשתות שונות במרחק עד ${S.splitKm} ק"מ זה מזה (או באותה עיר, אם אין כתובת מדויקת).</p>
      ${splits.length ? splits.map((s, i) => {
        const gain = best ? best.total - s.total : null;
        const sum = arr => ils(Math.round(arr.reduce((a, l) => a + l.total, 0) * 100) / 100);
        return `<div class="result ${i === 0 ? "best" : ""}"><div class="result-h" data-action="toggle"><span class="rank">${i + 1}</span>
          <div class="who"><b>${chainDot(s.A.store.c)} ${esc(chainName(s.A.store.c))} + ${chainDot(s.B.store.c)} ${esc(chainName(s.B.store.c))}
            ${gain > 0 ? `<span class="tag-save">חוסכים ${ils(gain)} לעומת סופר אחד</span>` : !best ? `<span class="tag-save">אין סופר אחד עם כל הסל</span>` : ""}</b>
            <span>${esc(s.A.store.n)} ו${esc(s.B.store.n)} · ${s.d != null ? `${s.d.toFixed(1)} ק"מ ביניהם` : "באותה עיר"}</span></div>
          <div class="tot"><b>${ils(s.total)}</b><span>לכל הסל</span></div></div>
          <div class="split-cols" hidden>
            <div class="split-col"><h4>${chainDot(s.A.store.c)} ${esc(chainName(s.A.store.c))} · ${esc(s.A.store.n)} · ${sum(s.a)}</h4>${linesHtml(s.a)}</div>
            <div class="split-col"><h4>${chainDot(s.B.store.c)} ${esc(chainName(s.B.store.c))} · ${esc(s.B.store.n)} · ${sum(s.b)}</h4>${linesHtml(s.b)}</div>
          </div></div>`;
      }).join("") : best && allSplits.length
        ? `<div class="alert"><b>${icon("info")} פיצול לא חוסך כאן</b>הכי משתלם לקנות את כל הסל ב${esc(chainName(best.store.c))} · ${esc(best.store.n)} (${ils(best.total)}). אף זוג סניפים קרובים לא זול יותר בשקל או יותר.</div>`
        : `<div class="alert"><b>${icon("info")} לא נמצא זוג סניפים קרובים שמכסה את כל הסל</b>נסו להגדיל את המרחק, או להוסיף ערים ורשתות.</div>`}`;
  }

  holder.innerHTML = `<div class="cmp"><section>
    <div class="small muted">הכסף שלך שווה יותר</div><h2 style="margin-top:4px">איפה הסל שלך משתלם?</h2>
    <p class="muted" style="margin:6px 0 0">משווים סל זהה בסופר אחד, או מחלקים בין שני סניפים קרובים.</p>
    <div class="tabs"><button class="tab ${S.mode === "single" ? "on" : ""}" data-action="mode" data-mode="single">${icon("store")} סופר אחד</button>
      <button class="tab ${S.mode === "split" ? "on" : ""}" data-action="mode" data-mode="split">${icon("split")} פיצול ל-2 סניפים</button></div>
    <div class="card"><div class="settings">
      <label class="check"><input type="checkbox" id="clubChk" ${S.club ? "checked" : ""}> לכלול מבצעי מועדון וכרטיס אשראי</label>
      ${S.mode === "split" ? `<div><label class="lbl" for="kmSel">מרחק מקסימלי בין הסניפים</label><select class="input" id="kmSel">${[1, 2, 3, 5, 10].map(k => `<option value="${k}" ${S.splitKm == k ? "selected" : ""}>${k} ק"מ</option>`).join("")}</select></div>` : ""}
    </div></div>
    <div class="card" style="margin-top:14px"><div class="card-head"><h3>התמונה המלאה של הסל</h3><span class="small muted">${n} סוגי מוצרים · ${basketUnits()} יחידות</span></div>
      <div class="stats">
        <div class="stat"><div class="l">סניפים עם כל הסל</div><div class="v">${fullRes.length} <small>מתוך ${stores.length}</small></div><div class="s">${partial.length} סניפים עם מוצרים חסרים</div></div>
        <div class="stat"><div class="l">הסל הכי זול</div><div class="v">${best ? ils(best.total) : "—"}</div><div class="s">${best ? esc(chainName(best.store.c) + " · " + best.store.n) : "אין סניף עם כל המוצרים"}</div></div>
        <div class="stat"><div class="l">הפער בין הזול ליקר</div><div class="v">${best && worst && worst !== best ? ils(worst.total - best.total) : "—"}</div><div class="s">${best && worst && worst !== best ? `${Math.round((worst.total / best.total - 1) * 100)}% יותר ביקר ביותר` : "צריך לפחות שני סניפים עם כל הסל"}</div></div>
      </div></div>
    ${body}
    <p class="foot-note">החישוב כולל מחירי מדף ומבצעים שתנאיהם פוענחו מקבצי הרשתות (כמות מינימלית, מחיר לכמות, אחוז הנחה). מבצעים שדורשים קופון או סכום קנייה מינימלי מוצגים אך לא מחושבים. מבצעי מועדון מחושבים רק אם סימנתם. מומלץ לוודא בקופה.</p>
  </section>${basketPanel()}</div>`;
  $("#clubChk").addEventListener("change", e => { S.club = e.target.checked; persist(); drawCompare(); });
  $("#kmSel")?.addEventListener("change", e => { S.splitKm = +e.target.value; persist(); drawCompare(); });
}

// ------------------------------------------------------------------ branches
function renderBranches() {
  const m = S.meta;
  const stores = S.cities.length ? selectedStores() : [];
  const groups = {};
  stores.forEach(s => (groups[s.c] ||= []).push(s));
  main().innerHTML = `<div class="section"><h2>סניפים ומרחק</h2><p class="muted">מצב הנתונים מכל רשת, והסניפים באזור שבחרתם.</p></div>
    <div class="card"><h3>מקורות וכיסוי</h3>
      <p class="small muted" style="margin:6px 0 0">כל רשת שיווק גדולה בישראל חייבת לפרסם כל יום קבצי מחירים ומבצעים לכל סניף (חוק קידום התחרות בענף המזון). האתר מוריד את הקבצים האלה פעם ביום, בבוקר.</p>
      <table class="coverage"><thead><tr><th>רשת</th><th>סניפים</th><th>תאריך מחירון</th><th>מצב</th></tr></thead><tbody>
      ${Object.entries(m.chains).map(([k, c]) => `<tr><td>${chainDot(k)} ${esc(c.name)}</td><td>${c.stores || 0}</td><td>${fmtDate(c.date) || "—"}</td><td>${c.ok ? '<span class="ok">✓ מעודכן</span>' : '<span class="bad">אין נתונים היום</span>'}</td></tr>`).join("")}
      </tbody></table>
      <p class="small muted" style="margin-top:12px">מגבלות: מוצרים מתאימים בין הרשתות לפי ברקוד, ולכן פירות, ירקות ומוצרים בשקילה (שלכל רשת קוד פנימי משלה) לא תמיד מושווים. קטגוריות המוצרים משוערות לפי שם המוצר. מיקום הסניפים לפי הכתובת שהרשת פרסמה, דרך OpenStreetMap.</p>
    </div>
    <div class="section">${whereCard()}</div>
    ${Object.entries(groups).map(([c, list]) => `<div class="chain-block"><div class="chain-h">${chainDot(c)}<h3>${esc(chainName(c))}</h3><span class="pill">${list.length} סניפים</span></div>
      ${list.map(s => `<div class="branch"><div><b>${esc(s.n)}</b><div class="small muted">${esc(s.a)}${s.city ? ", " + esc(s.city) : ""}</div></div>
        <div class="small muted" style="text-align:left">${s.np.toLocaleString("he-IL")} מוצרים · ${s.nm} מבצעים<br>מחירון ${fmtDate(s.d)}${s.lat != null ? ` · <a href="https://www.openstreetmap.org/?mlat=${s.lat}&mlon=${s.lon}#map=17/${s.lat}/${s.lon}" target="_blank" rel="noopener">מפה</a>` : ""}</div></div>`).join("")}</div>`).join("")}`;
}

// ------------------------------------------------------------------ events
document.addEventListener("click", e => {
  const el = e.target.closest("[data-action]"); if (!el) return;
  const a = el.dataset.action, code = el.dataset.code;
  switch (a) {
    case "start": S.cities.length ? (location.hash = "#products") : openWizard(1); break;
    case "wizard": openWizard(1); break;
    case "close": closeModal(); break;
    case "uncity": W.cities = W.cities.filter(c => c !== el.dataset.c); drawWizard(); break;
    case "wnext": W.step = 2; W.chains = null; drawWizard(); break;
    case "wback": W.step = 1; drawWizard(); break;
    case "wall": W.chains = Object.keys(S.meta.chains); drawWizard(); break;
    case "wnone": W.chains = []; drawWizard(); break;
    case "wdone":
      S.cities = W.cities; S.chains = W.chains; persist(); closeModal(); updateChrome(); lastAvail = null;
      if (location.hash === "#products") renderProducts(); else location.hash = "#products";
      break;
    case "inc": S.basket[code] = (S.basket[code] || 0) + 1; refreshBasketUI(); break;
    case "dec": if (S.basket[code] > 1) S.basket[code]--; else delete S.basket[code]; refreshBasketUI(); break;
    case "rm": delete S.basket[code]; refreshBasketUI(); break;
    case "clear": S.basket = {}; refreshBasketUI(); break;
    case "cat": S.cat = el.dataset.cat; S.sub = ""; S.shown = 48; drawShop(); break;
    case "sub": S.sub = el.dataset.sub; S.shown = 48; drawShop(); break;
    case "quickq": S.q = S.q === el.dataset.q ? "" : el.dataset.q; S.shown = 48; drawShop(); break;
    case "quickpromo": S.quick = S.quick === "promo" ? "" : "promo"; S.shown = 48; drawShop(); break;
    case "more": { const sy = scrollY; S.shown += 48; drawShop(); scrollTo(0, sy); break; }
    case "detail": openDetail(code); break;
    case "mode": S.mode = el.dataset.mode; drawCompare(); break;
    case "toggle": { const box = el.parentElement.querySelector(".lines,.split-cols"); if (box) box.hidden = !box.hidden; break; }
    case "save": {
      if (!basketCount()) { toast("הסל ריק"); break; }
      const name = ($("#saveName")?.value || "").trim() || `סל ${S.baskets.length + 1}`;
      const i = S.baskets.findIndex(b => b.name === name);
      const rec = { name, items: { ...S.basket }, at: Date.now() };
      if (i >= 0) S.baskets[i] = rec; else S.baskets.push(rec);
      persist(); toast(`הסל "${name}" נשמר`); break;
    }
    case "open-basket": S.basket = { ...S.baskets[+el.dataset.i].items }; persist(); updateChrome(); location.hash = "#compare"; break;
    case "del-basket": S.baskets.splice(+el.dataset.i, 1); persist(); renderHome(); break;
    case "ctab-more": { const t = el.closest(".ctab"); t.classList.add("open"); el.remove(); break; }
    case "share": shareBasket(S.basket, ($("#saveName")?.value || "").trim()); break;
    case "share-saved": { const b = S.baskets[+el.dataset.i]; shareBasket(b.items, b.name); break; }
    case "copy": {
      const text = Object.entries(S.basket).map(([c, n]) => `${pretty(S.byCode.get(c)?.[1] || c)} × ${n}`).join("\n");
      navigator.clipboard?.writeText(text).then(() => toast("הסל הועתק"), () => toast("לא הצלחנו להעתיק"));
      break;
    }
  }
});
document.addEventListener("change", e => {
  const t = e.target;
  if (t.dataset.city !== undefined) {
    const c = t.dataset.city;
    W.cities = t.checked ? [...new Set([...W.cities, c])] : W.cities.filter(x => x !== c);
    const scroll = $(".citylist")?.scrollTop; drawWizard(); const l = $(".citylist"); if (l) l.scrollTop = scroll;
  } else if (t.dataset.chain !== undefined) {
    W.chains = t.checked ? [...new Set([...(W.chains || []), t.dataset.chain])] : (W.chains || []).filter(x => x !== t.dataset.chain);
    drawWizard();
  } else if (t.dataset.action === "catsel") { S.cat = t.value; S.sub = ""; S.shown = 48; drawShop(); }
});
document.addEventListener("input", e => {
  if (e.target.id === "cityQ") { W.q = e.target.value; drawWizard(); }
});
$("#modal").addEventListener("click", e => { if (e.target.id === "modal") closeModal(); });
document.addEventListener("keydown", e => { if (e.key === "Escape" && !$("#modal").hidden) closeModal(); });
window.addEventListener("hashchange", () => { if (receiveShare()) { updateChrome(); loadCatalog().then(updateChrome); } route(); });

// ------------------------------------------------------------------ boot
(async function boot() {
  const mob = document.createElement("nav"); mob.className = "mobile-nav"; mob.setAttribute("aria-label", "ניווט");
  mob.innerHTML = `<a href="#home" data-view="home">${icon("home")}<span>הסלים שלי</span></a><a href="#products" data-view="products">${icon("search")}<span>מוצרים</span></a><a href="#compare" data-view="compare">${icon("basket")}<span>השוואה</span><i id="mnavCount" hidden></i></a><a href="#branches" data-view="branches">${icon("store")}<span>סניפים</span></a>`;
  document.body.appendChild(mob);
  main().innerHTML = `<div class="loadbox"><b>טוענים את הסניפים...</b></div>`;
  try { await loadBase(); }
  catch (e) {
    main().innerHTML = `<div class="alert" style="margin-top:30px"><b>${icon("info")} הנתונים עדיין לא זמינים</b>האיסוף היומי עוד לא רץ, או שהקבצים לא נטענו. נסו שוב בעוד כמה דקות.</div>`;
    return;
  }
  receiveShare();
  updateChrome();
  if (basketCount()) loadCatalog().then(() => { updateChrome(); if (location.hash === "#compare") route(); });
  route();
})();
})();
