// Browser checks against a sandbox Stash (see sandbox.mjs): node test.mjs <port> [label]
// Drives headless Chrome, scrolling with the mouse wheel like a person would, and writes
// .sandbox/report-<label>.json. ONLY=<regex> runs matching checks; TRACE=1 prints the plugin trace.
import { chromium } from "playwright-core";
import { mkdirSync, writeFileSync } from "node:fs";

const port = process.argv[2];
const label = process.argv[3] || port;
const base = `http://127.0.0.1:${port}`;
const report = { label, base, version: null, results: [], errors: [] };

async function gql(query, variables = {}) {
  const r = await fetch(`${base}/graphql`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ query, variables }) });
  const j = await r.json();
  if (j.errors) throw new Error(JSON.stringify(j.errors));
  return j.data;
}
report.version = (await gql("{ version { version hash } }")).version;

// installed Chrome by default; BROWSER_CHANNEL="" uses Playwright's own Chromium (npx playwright install chromium)
const channel = process.env.BROWSER_CHANNEL ?? "chrome";
const browser = await chromium.launch(channel ? { channel, headless: true } : { headless: true });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const page = await ctx.newPage();
let currentTest = "setup";
page.on("pageerror", (e) => report.errors.push({ test: currentTest, kind: "pageerror", text: String(e.stack || e).slice(0, 600) }));
page.on("console", (m) => {
  if (m.type() === "error" || (m.type() === "warning" && m.text().includes("InfiniteScroll"))) {
    report.errors.push({ test: currentTest, kind: m.type(), text: m.text().slice(0, 400), at: m.location().url });
  }
});
if (process.env.TRACE) {
  page.on("console", (m) => { if (/^\[InfiniteScroll\]/.test(m.text())) console.log("   trace:", m.text().split("\n")[0].slice(0, 160)); });
  await page.addInitScript(() => { Object.defineProperty(window, "InfiniteScrollDebug", { configurable: true, set(v) { v.trace = true; Object.defineProperty(window, "InfiniteScrollDebug", { value: v, writable: true }); } }); });
  await page.addInitScript(() => { for (const k of ["pushState", "replaceState"]) { const o = history[k].bind(history); history[k] = (s, t, u) => { console.debug("[InfiniteScroll] url", k[0], s && s.key, String(u).slice(String(u).indexOf("?"))); return o(s, t, u); }; } });
}
// keep videos silent and paused unless a test needs them
await page.addInitScript(() => {
  document.addEventListener("play", (e) => { e.target.muted = true; }, true);
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const state = () => page.evaluate(() => {
  const d = window.InfiniteScrollDebug;
  const r = d && [...d.activeLists][0];
  return { loaded: !!d, active: !!r, name: r && r.name, mode: r && r.mode, items: r ? r.itemCount : 0, total: r ? r.st.count : null, p: new URLSearchParams(location.search).get("p"), y: Math.round(scrollY) };
});

async function dismissModals() {
  for (let i = 0; i < 3; i++) {
    const closed = await page.evaluate(() => {
      const m = document.querySelector(".modal.show");
      if (!m) return false;
      const b = [...m.querySelectorAll("button")].find((x) => /close|ok|dismiss|got it/i.test(x.textContent));
      if (b) { b.click(); return true; }
      return false;
    });
    if (!closed) return;
    await sleep(400);
  }
}

async function open(path) {
  await page.goto(base + path, { waitUntil: "domcontentloaded" });
  await dismissModals();
  for (let i = 0; i < 60; i++) {
    const s = await state();
    if (s.active && s.items > 0) break;
    await sleep(150);
  }
  await sleep(500);
  await dismissModals();
}

// the element that actually scrolls the list (window or an inner box)
async function scrollTarget() {
  return page.evaluate(() => {
    const c = document.querySelector(".isc-list");
    const first = c && (c.querySelector("tbody > tr, .wall-item, .search-item, [data-isc-item], .grid-card, .card"));
    let el = first ? first.parentElement : null;
    while (el && el !== document.body) {
      const oy = getComputedStyle(el).overflowY;
      if ((oy === "auto" || oy === "scroll") && el.scrollHeight > el.clientHeight + 1) {
        const r = el.getBoundingClientRect();
        return { inner: true, x: r.left + r.width / 2, y: r.top + Math.min(r.height / 2, 300), cls: el.className.toString().slice(0, 40) };
      }
      el = el.parentElement;
    }
    return { inner: false, x: 640, y: 500 };
  });
}

async function wheelToEnd(maxSteps = 80) {
  const t = await scrollTarget();
  await page.mouse.move(t.x, t.y);
  let s = await state();
  for (let i = 0; i < maxSteps && s.items < s.total; i++) {
    await page.mouse.wheel(0, 700);
    await sleep(120);
    s = await state();
  }
  // let the last batch settle, then a few more turns to the very bottom
  for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, 1500); await sleep(150); }
  await sleep(800);
  return { target: t, ...(await state()) };
}

const headerCheck = () => page.evaluate(() => {
  const tb = document.querySelector(".item-list-container .filtered-list-toolbar");
  if (!tb) return { toolbar: false };
  const b = tb.getBoundingClientRect();
  const ctl = [...tb.querySelectorAll("button, input")].filter((x) => x.getBoundingClientRect().width > 0);
  const blocked = ctl.filter((x) => {
    const r = x.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !(hit && (x.contains(hit) || hit.contains(x) || tb.contains(hit)));
  }).map((x) => (x.title || x.className || x.tagName).toString().slice(0, 30));
  const nav = document.querySelector(".top-nav, .navbar.fixed-top");
  const dh = document.querySelector(".sticky.detail-header");
  return { toolbar: true, top: Math.round(b.top), navBottom: nav ? Math.round(nav.getBoundingClientRect().bottom) : null, detailHeaderBottom: dh ? Math.round(dh.getBoundingClientRect().bottom) : null, onScreen: b.bottom > 0 && b.top < innerHeight, controls: ctl.length, blocked };
});

const dupCheck = () => page.evaluate(() => {
  const c = document.querySelector(".isc-list");
  if (!c) return null;
  const links = [...c.querySelectorAll("a[href]")].map((a) => a.getAttribute("href").split("?")[0]).filter((h) => /^\/(scenes|images|galleries|performers|studios|tags|groups)\/\d+$/.test(h));
  // each card links to its own item, often more than once; count per card container instead
  const cards = [...c.querySelectorAll(".grid-card, .wall-item, tbody > tr")];
  const own = cards.map((el) => { const a = el.querySelector("a[href]"); return a && a.getAttribute("href").split("?")[0]; }).filter(Boolean);
  const seen = new Set(); const dups = [];
  for (const h of own) { if (seen.has(h)) dups.push(h); seen.add(h); }
  return { rendered: cards.length, placeholders: c.querySelectorAll(".isc-ph").length, dups: dups.slice(0, 5) };
});

async function test(name, fn) {
  if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) return;
  currentTest = name;
  const t0 = Date.now();
  const res = { name, ok: true, notes: [] };
  try {
    await fn(res);
  } catch (e) {
    res.ok = false;
    res.notes.push("threw: " + String(e && e.message || e).slice(0, 300));
  }
  res.ms = Date.now() - t0;
  report.results.push(res);
  console.log(`${res.ok ? "PASS" : "FAIL"} ${name} ${res.notes.join(" | ")}`);
}
const check = (res, cond, msg) => { if (!cond) { res.ok = false; res.notes.push(msg); } };

const gal = (await gql("{ findGalleries(filter:{per_page:-1}) { galleries { id image_count } } }")).findGalleries.galleries.sort((a, b) => b.image_count - a.image_count)[0];

// 1. every list kind loads everything, in order, with the header usable
const routes = ["/scenes", "/images", "/galleries", "/performers", "/studios", "/tags", "/groups", "/scenes/markers",
  "/studios/1/scenes", "/studios/1/images", "/studios/1/galleries", "/performers/1/scenes", "/performers/1/images", "/performers/1/galleries",
  "/tags/1/scenes", "/tags/1/images", "/groups/1/scenes", `/galleries/${gal.id}`];
for (const path of routes) {
  await test(`list ${path}`, async (res) => {
    await open(path);
    const s0 = await state();
    check(res, s0.active, "plugin not active on this list");
    if (!s0.active) return;
    const end = await wheelToEnd();
    res.data = { list: s0.name, first: s0.items, total: s0.total, final: end.items, p: end.p, scroller: end.target.inner ? end.target.cls : "window" };
    check(res, end.items === end.total, `loaded ${end.items} of ${end.total}`);
    const d = await dupCheck();
    res.data.dom = d;
    check(res, d && d.dups.length === 0, `duplicate cards: ${d && d.dups}`);
    const sentinel = await page.evaluate(() => (document.querySelector(".isc-sentinel") || {}).textContent || "");
    if (end.total > 14) check(res, /End of results/.test(sentinel), `no end marker (${sentinel})`);
    if (end.y > 300 || end.target.inner) {
      const hdr = await headerCheck();
      res.data.header = hdr;
      check(res, hdr.toolbar && hdr.onScreen, "toolbar scrolled away");
      check(res, hdr.blocked.length === 0, `toolbar controls covered: ${hdr.blocked}`);
      if (hdr.detailHeaderBottom) check(res, hdr.top >= hdr.detailHeaderBottom - 1, `toolbar under the detail name bar (${hdr.top} < ${hdr.detailHeaderBottom})`);
      if (end.total > 28) check(res, end.p && Number(end.p) > 1, `address bar page not updated (p=${end.p})`);
    }
  });
}

// 2. other views
for (const [disp, name] of [[1, "list view"], [2, "wall view"], [3, "tagger view"]]) {
  await test(`scenes ${name}`, async (res) => {
    await open(`/scenes?disp=${disp}`);
    const s0 = await state();
    check(res, s0.active && s0.mode === disp, `not active in ${name} (mode ${s0.mode})`);
    if (!s0.active) return;
    const end = await wheelToEnd();
    res.data = { first: s0.items, final: end.items, total: end.total, scroller: end.target.inner ? end.target.cls : "window" };
    check(res, end.items === end.total, `loaded ${end.items} of ${end.total}`);
    const d = await dupCheck();
    check(res, !d || d.dups.length === 0, `duplicates: ${d && d.dups}`);
  });
}

// 3. back from a scene returns to the same place
await test("back from a scene keeps position", async (res) => {
  await open("/scenes?sortby=title&sortdir=asc");
  await wheelToEnd();
  await page.evaluate(() => window.scrollTo(0, 1600));
  await sleep(800);
  const before = await page.evaluate(() => {
    const card = [...document.querySelectorAll(".scene-card")].find((x) => { const b = x.getBoundingClientRect(); return b.top > 250 && b.bottom < innerHeight - 50; });
    const a = card && card.querySelector("a[href*='/scenes/']");
    // measure the first link with that address, the same one measured after
    const first = a && document.querySelector(`.scene-card a[href="${a.getAttribute("href")}"]`);
    return a && { href: a.getAttribute("href"), top: Math.round(first.getBoundingClientRect().top), y: Math.round(scrollY) };
  });
  const s1 = await state();
  await page.click(`.scene-card a[href="${before.href}"]`);
  await page.waitForURL(/\/scenes\/\d+/);
  await sleep(1500);
  await page.goBack();
  await sleep(2500);
  const after = await page.evaluate((href) => { const a = document.querySelector(`.scene-card a[href="${href}"]`); return { top: a ? Math.round(a.getBoundingClientRect().top) : null, y: Math.round(scrollY) }; }, before.href);
  const s2 = await state();
  res.data = { before, after, itemsBefore: s1.items, itemsAfter: s2.items };
  check(res, s2.items === s1.items, `items went from ${s1.items} to ${s2.items}`);
  check(res, after.top !== null && Math.abs(after.top - before.top) < 60, `clicked card moved from ${before.top} to ${after.top}`);
});

// 3b. Stash empties its cache when a scan finishes and fetches one page again: the list must not shrink to
// that page (which leaves the view at the top) while the plugin fetches the rest again
const scanAndWait = async () => {
  // Stash tells the page a moment after the job ends, sometimes seconds later: wait for the reset itself,
  // or it lands in the middle of whatever comes next
  await page.evaluate(() => {
    window.__resets = 0;
    if (window.__resetHook) return;
    window.__resetHook = true;
    window.PluginApi.utils.StashService.getClient().onResetStore(async () => { window.__resets++; });
  });
  await gql("mutation { metadataScan(input: {}) }");
  let resets = 0;
  for (let i = 0; i < 200 && !resets; i++) {
    await sleep(100);
    resets = await page.evaluate(() => window.__resets);
  }
  if (!resets) throw new Error("the scan didn't make Stash reset its cache within 20 s");
  await sleep(1500);
};
// where the view is: the page's scroll position plus that of a list that scrolls inside its own box
const position = () => page.evaluate(() => {
  let inner = 0;
  for (const el of document.querySelectorAll(".isc-list *")) {
    if (el.scrollTop > 0 && el.scrollHeight > el.clientHeight + 1) inner = Math.max(inner, el.scrollTop);
  }
  return Math.round(scrollY + inner);
});
const watchLowest = () => page.evaluate(() => {
  window.__low = Infinity;
  if (window.__lowFn) return;
  window.__lowFn = (e) => {
    const t = e.target;
    const y = t === document || t === document.documentElement ? scrollY : t.scrollTop;
    window.__low = Math.min(window.__low, y);
  };
  document.addEventListener("scroll", window.__lowFn, { capture: true, passive: true });
});
for (const [what, path] of [
  ["scenes grid", "/scenes?sortby=title&sortdir=asc"],
  ["scenes list", "/scenes?sortby=title&sortdir=asc&disp=1"],
  ["scenes wall", "/scenes?sortby=title&sortdir=asc&disp=2"],
  ["scenes tagger", "/scenes?sortby=title&sortdir=asc&disp=3"],
  ["images grid", "/images?sortby=path&sortdir=asc"],
]) {
  await test(`a scan finishing keeps the position: ${what}`, async (res) => {
    await open(path);
    const t = await scrollTarget();
    await page.mouse.move(t.x, t.y);
    // part of the way down, with more left to load
    for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, 500); await sleep(150); }
    await sleep(1200);
    const s1 = await state();
    const y1 = await position();
    await watchLowest();
    await scanAndWait();
    const s2 = await state();
    const y2 = await position();
    const low = await page.evaluate(() => window.__low);
    res.data = { y1, y2, low, itemsBefore: s1.items, itemsAfter: s2.items, total: s1.total };
    check(res, y1 > 500, `only scrolled to ${y1}`);
    check(res, s1.items > 14, `only ${s1.items} items loaded before the scan`);
    check(res, Math.abs(y2 - y1) < 5, `view moved from ${y1} to ${y2}`);
    check(res, low === null || low === Infinity || low > y1 - 5, `view was at ${low} on the way (from ${y1})`);
    check(res, s2.items === s1.items, `items went from ${s1.items} to ${s2.items}`);
    // and it's the real list again: the rest still loads
    const end = await wheelToEnd();
    res.data.final = end.items;
    if (end.items !== end.total) {
      res.data.stuck = await page.evaluate(() => {
        const r = [...window.InfiniteScrollDebug.activeLists][0];
        const s = r.st;
        return { first: s.first, last: s.last, run: [s.run.first, s.run.last, s.run.length], refreshing: s.refreshing, error: String(s.error || ""), inflight: [...s.inflight], landed: s.landed.length, count: s.count, shown: r.itemCount };
      });
    }
    check(res, end.items === end.total, `afterwards loaded ${end.items} of ${end.total} ${JSON.stringify(res.data.stuck || "")}`);
    const dups = await dupCheck();
    check(res, dups && dups.dups.length === 0, `duplicates afterwards: ${dups && dups.dups}`);
  });
}

// 3b2. the cache is emptied while a batch is on its way: Apollo fails that request, and the list has to fetch
// the missing pages again once the retry time has passed (it used to stay one batch long for good)
await test("a cache reset while a batch is loading recovers", async (res) => {
  await open("/images?sortby=path&sortdir=asc");
  await page.mouse.move(640, 500);
  for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, 500); await sleep(150); }
  await sleep(1200);
  const s1 = await state();
  let slow = true;
  const hold = async (route) => { if (slow) await sleep(700); route.continue().catch(() => {}); };
  await page.route("**/graphql", hold);
  try {
    for (let i = 0; i < 4; i++) { await page.mouse.wheel(0, 700); await sleep(60); }
    await sleep(150);
    const loading = await page.evaluate(() => [...window.InfiniteScrollDebug.activeLists][0].st.inflight.size);
    const y1 = await position();
    await watchLowest();
    await page.evaluate(() => { window.PluginApi.utils.StashService.getClient().resetStore().catch(() => {}); });
    slow = false;
    let least = s1.items;
    for (let i = 0; i < 80; i++) { await sleep(100); least = Math.min(least, (await state()).items); }
    const low = await page.evaluate(() => window.__low);
    const end = await wheelToEnd();
    res.data = { itemsBefore: s1.items, loading, y1, low, least, final: end.items, total: end.total };
    check(res, loading > 0, "no batch was loading when the cache was reset");
    check(res, least >= s1.items, `the list shrank to ${least} items (from ${s1.items})`);
    check(res, low === null || low === Infinity || low > y1 - 100, `view was at ${low} on the way (from ${y1})`);
    check(res, end.items === end.total, `afterwards loaded ${end.items} of ${end.total}`);
  } finally {
    await page.unroute("**/graphql", hold);
  }
});

// 3c. the same while the list isn't on screen: back from a scene after a scan finished there
await test("back from a scene after a scan keeps position", async (res) => {
  await open("/scenes?sortby=title&sortdir=asc");
  await wheelToEnd();
  await page.evaluate(() => window.scrollTo(0, 1600));
  await sleep(800);
  const before = await page.evaluate(() => {
    const card = [...document.querySelectorAll(".scene-card")].find((x) => { const b = x.getBoundingClientRect(); return b.top > 250 && b.bottom < innerHeight - 50; });
    const a = card && card.querySelector("a[href*='/scenes/']");
    const first = a && document.querySelector(`.scene-card a[href="${a.getAttribute("href")}"]`);
    return a && { href: a.getAttribute("href"), top: Math.round(first.getBoundingClientRect().top), y: Math.round(scrollY) };
  });
  const s1 = await state();
  await page.click(`.scene-card a[href="${before.href}"]`);
  await page.waitForURL(/\/scenes\/\d+/);
  await sleep(1000);
  await scanAndWait();
  await page.goBack();
  await sleep(3000);
  const after = await page.evaluate((href) => { const a = document.querySelector(`.scene-card a[href="${href}"]`); return { top: a ? Math.round(a.getBoundingClientRect().top) : null, y: Math.round(scrollY) }; }, before.href);
  const s2 = await state();
  res.data = { before, after, itemsBefore: s1.items, itemsAfter: s2.items };
  check(res, s2.items === s1.items, `items went from ${s1.items} to ${s2.items}`);
  check(res, after.top !== null && Math.abs(after.top - before.top) < 60, `clicked card moved from ${before.top} to ${after.top}`);
});

// 4. opening a link to a later page offers the earlier ones
await test("link to page 4 loads earlier on demand", async (res) => {
  await open("/scenes?sortby=title&sortdir=asc&p=4");
  const s0 = await state();
  const btn = await page.$(".isc-top button");
  check(res, !!btn, "no Load earlier results button");
  const firstBefore = await page.evaluate(() => { const a = document.querySelector(".scene-card a[href*='/scenes/']"); return a && a.getAttribute("href"); });
  if (btn) {
    const topBefore = await page.evaluate((h) => document.querySelector(`.scene-card a[href="${h}"]`).getBoundingClientRect().top, firstBefore);
    await btn.click();
    await sleep(1500);
    const s1 = await state();
    const topAfter = await page.evaluate((h) => { const a = document.querySelector(`.scene-card a[href="${h}"]`); return a && a.getBoundingClientRect().top; }, firstBefore);
    res.data = { before: s0.items, after: s1.items, topBefore: Math.round(topBefore), topAfter: topAfter && Math.round(topAfter) };
    check(res, s1.items > s0.items, "earlier page didn't load");
    check(res, topAfter !== null && Math.abs(topAfter - topBefore) < 60, `view jumped (${Math.round(topBefore)} -> ${topAfter && Math.round(topAfter)})`);
  }
});

// 5. select all covers every loaded item
await test("select all selects every loaded item", async (res) => {
  await open("/scenes?sortby=title&sortdir=asc");
  await wheelToEnd();
  const s = await state();
  await page.evaluate(() => window.scrollTo(0, 0));
  await sleep(300);
  // tick one card, then use the selection bar's "select all"
  await page.evaluate(() => { const c = document.querySelector(".scene-card .card-check"); c && c.click(); });
  await sleep(500);
  const clicked = await page.evaluate(() => {
    const b = [...document.querySelectorAll(".selected-items-info button, .filtered-list-toolbar button")].find((x) => /select all/i.test(x.title || x.getAttribute("aria-label") || x.textContent));
    if (b) { b.click(); return true; }
    return false;
  });
  await sleep(800);
  const info = await page.evaluate(() => (document.querySelector(".selected-items-info") || {}).innerText || "");
  const n = Number((info.match(/\d+/) || [0])[0]);
  res.data = { clicked, info, loaded: s.items };
  check(res, clicked, "select all button not found");
  check(res, n === s.items, `selected ${n} of ${s.items}`);
  await page.evaluate(() => { const b = document.querySelector(".selected-items-info button"); b && b.click(); });
});

// 6. changing the sort starts a fresh list from the top
await test("sort change starts fresh", async (res) => {
  await open("/scenes?sortby=title&sortdir=asc");
  await wheelToEnd();
  const before = await state();
  await page.evaluate(() => window.scrollTo(0, 0));
  await sleep(300);
  // click Stash's own sort-direction button like a person would
  const dirBtn = await page.$(".filtered-list-toolbar button[title*='Ascending' i], .filtered-list-toolbar button[title*='Descending' i], .sort-by-select .btn-secondary:not(.dropdown-toggle)");
  check(res, !!dirBtn, "sort direction button not found");
  if (dirBtn) await dirBtn.click();
  await sleep(2000);
  const after = await state();
  const first = await page.evaluate(() => (document.querySelector(".scene-card .card-section-title, .scene-card a .TruncatedText") || {}).textContent);
  res.data = { before: before.items, after: after.items, first, url: page.url().replace(base, "") };
  check(res, after.items < before.items, "list not restarted");
  check(res, /90/.test(first || ""), `first card should be the last title (${first})`);
});

// 7. image lightbox steps past the loaded images
await test("lightbox loads more images", async (res) => {
  await open("/images?sortby=path&sortdir=asc");
  const s0 = await state();
  await page.click(".image-card a, .image-card .image-card-preview");
  await sleep(1500);
  const lb = await page.$(".Lightbox");
  check(res, !!lb, "lightbox did not open");
  if (!lb) return;
  const counterText = () => page.evaluate(() => (document.querySelector(".Lightbox-header-indicator, .Lightbox-indicator") || {}).textContent || "");
  // step like a person: wait for each slide before the next key
  for (let i = 0; i < s0.items + 10; i++) {
    await page.keyboard.press("ArrowRight");
    await sleep(250);
    const m = /(\d+)\s*\/\s*(\d+)/.exec(await counterText());
    if (m && Number(m[1]) > s0.items + 2) break;
  }
  await sleep(1500);
  const s1 = await state();
  const counter = await page.evaluate(() => (document.querySelector(".Lightbox-header-indicator, .Lightbox-indicator") || {}).textContent);
  res.data = { before: s0.items, after: s1.items, counter };
  check(res, s1.items > s0.items, "stepping to the end didn't load more");
  await page.keyboard.press("Escape");
});

// 8. off-screen grid cards become placeholders, and come back
await test("off-screen cards are swapped and restored", async (res) => {
  await page.setViewportSize({ width: 1280, height: 500 });
  await open("/images?sortby=path&sortdir=asc");
  await wheelToEnd();
  const d1 = await dupCheck();
  await page.evaluate(() => window.scrollTo(0, 0));
  for (let i = 0; i < 5; i++) { await page.mouse.wheel(0, -500); await sleep(150); }
  await sleep(1000);
  const visibleOk = await page.evaluate(() => {
    const ph = [...document.querySelectorAll(".isc-ph")].filter((p) => { const r = p.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; });
    return ph.length;
  });
  res.data = { atBottom: d1, placeholdersOnScreenAtTop: visibleOk };
  check(res, d1 && d1.placeholders > 0, "no placeholders after scrolling far");
  check(res, visibleOk === 0, `${visibleOk} placeholders still on screen after scrolling back`);
  await page.setViewportSize({ width: 1280, height: 800 });
});

// 8b. Drawn cards sit out the list update a new batch causes and catch up
// later, so their click handlers are briefly a batch behind; a click must
// still act on the list as it is now. Shift-click is the handler that reads it.
await test("shift-click right after loading selects the range", async (res) => {
  await open("/scenes?sortby=title&sortdir=asc");
  const t = await scrollTarget();
  await page.mouse.move(t.x, t.y);
  await page.evaluate(() => { const c = document.querySelector(".scene-card .card-check"); c && c.click(); });
  await sleep(400);
  for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, 500); await sleep(80); }
  const target = await page.evaluate(() => {
    const all = [...document.querySelectorAll(".isc-list [data-isc-item]")];
    for (let i = all.length - 1; i >= 0; i--) {
      const box = all[i].querySelector(".card-check");
      if (!box) continue;
      const r = box.getBoundingClientRect();
      if (r.top > 300 && r.bottom < innerHeight - 20) return { index: i, x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }
    return null;
  });
  check(res, !!target, "no card to shift-click");
  if (target) {
    await page.keyboard.down("Shift");
    await page.mouse.click(target.x, target.y);
    await page.keyboard.up("Shift");
    await sleep(600);
    const info = await page.evaluate(() => (document.querySelector(".selected-items-info") || {}).innerText || "");
    const n = Number((info.match(/\d+/) || [0])[0]);
    res.data = { target, info };
    check(res, n === target.index + 1, `selected ${n}, expected ${target.index + 1}`);
  }
  await page.evaluate(() => { const b = document.querySelector(".selected-items-info button"); b && b.click(); });
});

// 8c. The cards of a new batch start as empty boxes the size of their
// neighbours and are drawn a few per frame: none may be left empty on screen,
// and the boxes must be the size of the list's cards.
for (const path of ["/performers?sortby=name&sortdir=asc", "/scenes?sortby=title&sortdir=asc", "/images?sortby=path&sortdir=asc"]) await test(`new cards start as placeholders and get drawn ${path.split("?")[0]}`, async (res) => {
  await open(path);
  const t = await scrollTarget();
  await page.mouse.move(t.x, t.y);
  let sizes = null;
  for (let i = 0; i < 12; i++) {
    await page.mouse.wheel(0, 700);
    await sleep(60);
    sizes = sizes || (await page.evaluate(() => {
      const box = document.querySelector(".isc-list .isc-ph");
      const card = document.querySelector(".isc-list [data-isc-item]:not(.isc-ph)");
      if (!box || !card) return null;
      const a = box.getBoundingClientRect(), b = card.getBoundingClientRect();
      return { box: [Math.round(a.width), Math.round(a.height)], card: [Math.round(b.width), Math.round(b.height)] };
    }));
  }
  await sleep(1500);
  const left = await page.evaluate(() => [...document.querySelectorAll(".isc-ph")].filter((p) => { const r = p.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; }).length);
  res.data = { sizes, emptyOnScreen: left };
  check(res, left === 0, `${left} cards still empty on screen after a pause`);
  // (cards of one list can differ a little in height: a row of counts or not)
  check(res, !sizes || (Math.abs(sizes.box[0] - sizes.card[0]) <= 1 && Math.abs(sizes.box[1] - sizes.card[1]) <= sizes.card[1] * 0.2), `placeholder ${sizes && sizes.box} but card ${sizes && sizes.card}`);
});

// 8c2. Grids are centred by default, as in Stash. With "Keep cards in their
// columns" on, a long grid is left-aligned, so a part-filled last row keeps
// the columns above it; a list that fits on one row (a filter with a few
// results) stays centred either way.
const gridCards = () => page.evaluate(() => {
  const row = document.querySelector(".isc-list .row.justify-content-center");
  const r = row && row.getBoundingClientRect();
  const cs = [...document.querySelectorAll(".isc-list [data-isc-item]")].map((c) => c.getBoundingClientRect());
  return { row: r && [r.left, r.right], cards: cs.map((c) => [Math.round(c.left), Math.round(c.right), Math.round(c.top)]) };
});
// the first of these lists whose last row is part-filled at this width
async function longGrid() {
  let g;
  for (const path of ["/scenes?sortby=title&sortdir=asc", "/groups?sortby=name&sortdir=asc", "/tags?sortby=name&sortdir=asc"]) {
    await open(path);
    await wheelToEnd();
    const all = await gridCards();
    const tops = [...new Set(all.cards.map((c) => c[2]))].sort((a, b) => a - b);
    const first = all.cards.filter((c) => c[2] === tops[0]);
    const last = all.cards.filter((c) => c[2] === tops[tops.length - 1]);
    g = { path, row: all.row, rows: tops.length, first, last };
    if (tops.length > 1 && last.length < first.length) break;
  }
  return g;
}
// "Performer 4" as a phrase matches Performer 4 and Performer 40
async function shortGrid() {
  await open(`/performers?sortby=name&sortdir=asc&q=${encodeURIComponent('"Performer 4"')}`);
  await sleep(500);
  const g = await gridCards();
  return { row: g.row, rows: new Set(g.cards.map((c) => c[2])).size, cards: g.cards };
}
const gaps = (row, cards) => cards.length ? [Math.round(cards[0][0] - row[0]), Math.round(row[1] - cards[cards.length - 1][1])] : [0, 0];
const centred = ([l, r]) => Math.abs(l - r) <= 2;

for (const leftAlign of [false, true]) await test(`grids ${leftAlign ? "keep their columns with the setting on" : "are centred by default"}, a one-row list stays centred`, async (res) => {
  await gql(`mutation($i: Map!) { configurePlugin(plugin_id: "InfiniteScroll", input: $i) }`, { i: { leftAlignGrids: leftAlign } });
  try {
    const long = await longGrid();
    check(res, long.rows > 1 && long.last.length < long.first.length, `want a part-filled last row: ${long.first.length} / ${long.last.length} cards`);
    const lastGaps = gaps(long.row, long.last);
    if (leftAlign) {
      const cols = long.first.map((c) => c[0]);
      check(res, long.last.every((c) => cols.some((x) => Math.abs(c[0] - x) <= 1)), `last row ${long.last.map((c) => c[0])} off the columns ${cols}`);
    } else {
      check(res, centred(lastGaps), `last row not centred: ${lastGaps[0]}px left, ${lastGaps[1]}px right`);
    }
    const short = await shortGrid();
    const shortGaps = gaps(short.row, short.cards);
    res.data = { path: long.path, rows: long.rows, firstRow: long.first.length, lastRow: long.last.length, lastGaps, short: short.cards.length, shortGaps };
    check(res, short.cards.length >= 1 && short.cards.length < long.first.length && short.rows === 1, `want one short row, got ${short.cards.length} cards on ${short.rows} rows`);
    check(res, centred(shortGaps), `one-row list not centred: ${shortGaps[0]}px left, ${shortGaps[1]}px right`);
  } finally {
    await gql(`mutation($i: Map!) { configurePlugin(plugin_id: "InfiniteScroll", input: $i) }`, { i: { leftAlignGrids: false } });
  }
});

// 8d. Card pictures that are slow to arrive (a slow disk, thumbnails still to
// be made) must not use up the browser's connections: they load a few at a
// time, and loading more items goes on meanwhile.
await test("slow pictures load a few at a time and loading goes on", async (res) => {
  const thumb = /\/image\/\d+\/thumbnail/;
  const pending = new Set();
  let most = 0;
  const onRequest = (r) => { if (thumb.test(r.url())) { pending.add(r); most = Math.max(most, pending.size); } };
  const onDone = (r) => pending.delete(r);
  page.on("request", onRequest);
  page.on("requestfinished", onDone);
  page.on("requestfailed", onDone);
  await page.route(thumb, async (route) => { await sleep(1200); route.continue().catch(() => {}); });
  try {
    await open("/images?sortby=path&sortdir=asc");
    const t0 = Date.now();
    const s = await wheelToEnd();
    res.data = { most, items: s.items, total: s.total, ms: Date.now() - t0 };
    check(res, s.items === s.total, `loaded ${s.items} of ${s.total} with slow pictures`);
    check(res, most > 0 && most <= 4, `${most} pictures loading at once`);
  } finally {
    await page.unroute(thumb);
    page.off("request", onRequest);
    page.off("requestfinished", onDone);
    page.off("requestfailed", onDone);
  }
});

// 9. back-to-top button
await test("back to top", async (res) => {
  await open("/images?sortby=path&sortdir=asc");
  await wheelToEnd();
  const shown = await page.evaluate(() => !document.querySelector(".isc-to-top").classList.contains("isc-hidden"));
  check(res, shown, "button not shown after scrolling");
  if (shown) { await page.click(".isc-to-top"); await sleep(1200); }
  const y = await page.evaluate(() => scrollY);
  check(res, y < 5, `not at top after click (y=${y})`);
});

// 10. narrow (phone-sized) window
await test("phone width", async (res) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await open("/scenes?sortby=title&sortdir=asc");
  const end = await wheelToEnd(150);
  res.data = { final: end.items, total: end.total };
  check(res, end.items === end.total, `loaded ${end.items} of ${end.total}`);
  const hdr = await headerCheck();
  res.data.header = hdr;
  check(res, hdr.onScreen, "toolbar scrolled away");
  await page.setViewportSize({ width: 1280, height: 800 });
});

// 11. settings: switching it off for Grid view gives normal pages back
await test("setting: disable in Grid view", async (res) => {
  await gql(`mutation { configurePlugin(plugin_id: "InfiniteScroll", input: { disableGrid: true }) }`);
  try {
    await open("/scenes?sortby=title&sortdir=asc");
    await sleep(1000);
    const s = await state();
    const pager = await page.evaluate(() => !!document.querySelector(".pagination-footer-container .pagination, .pagination-footer .pagination"));
    res.data = { active: s.active, footerPager: pager };
    check(res, !s.active, "still active with disableGrid on");
    check(res, pager, "Stash's normal page buttons missing");
  } finally {
    await gql(`mutation { configurePlugin(plugin_id: "InfiniteScroll", input: { disableGrid: false }) }`);
  }
});

// 11b. settings: the load-ahead distance, in percent of a screen and as saved by older versions (in screens)
await test("setting: load-ahead distance", async (res) => {
  const atRest = async (input) => {
    await gql(`mutation($i: Map!) { configurePlugin(plugin_id: "InfiniteScroll", input: $i) }`, { i: input });
    await open("/images?sortby=path&sortdir=asc");
    let s = await state();
    for (let i = 0, same = 0; i < 40 && same < 5; i++) {
      await sleep(200);
      const n = await state();
      same = n.items === s.items ? same + 1 : 0;
      s = n;
    }
    return s.items;
  };
  try {
    const normal = await atRest({});
    const percent = await atRest({ prefetchPercent: 600 });
    const screens = await atRest({ prefetchScreens: 6 });
    const both = await atRest({ prefetchPercent: 150, prefetchScreens: 6 });
    res.data = { normal, percent, screens, both };
    check(res, percent > normal, `600% loaded ${percent} at rest, no more than the default's ${normal}`);
    check(res, screens === percent, `6 screens (old setting) loaded ${screens}, 600% loaded ${percent}`);
    check(res, both === normal, `the percent setting didn't win over the old one (${both}, default ${normal})`);
  } finally {
    await gql(`mutation { configurePlugin(plugin_id: "InfiniteScroll", input: { disableGrid: false }) }`);
  }
});

// 12. hover previews still play inside the infinite list
await test("hover preview plays", async (res) => {
  await open("/scenes?sortby=title&sortdir=asc");
  await wheelToEnd();
  await page.evaluate(() => window.scrollTo(0, 900));
  await sleep(1200);
  const box = await page.evaluate(() => {
    const c = [...document.querySelectorAll(".scene-card")].find((x) => { const b = x.getBoundingClientRect(); return b.top > 200 && b.bottom < innerHeight; });
    const t = c && c.querySelector(".scene-card-preview, .thumbnail-section");
    const b = t && t.getBoundingClientRect();
    return b && { x: b.left + b.width / 2, y: b.top + b.height / 2 };
  });
  check(res, !!box, "no card to hover");
  if (!box) return;
  await page.mouse.move(box.x, box.y);
  await sleep(2500);
  const v = await page.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x, y);
    const card = el && el.closest(".scene-card");
    const vid = card && card.querySelector("video");
    return vid ? { paused: vid.paused, t: vid.currentTime, src: !!vid.currentSrc } : null;
  }, box);
  res.data = v;
  check(res, v && !v.paused && v.t > 0, `preview not playing (${JSON.stringify(v)})`);
  await page.mouse.move(5, 5);
});

// 13. reloading mid-list comes back to the same place
await test("reload keeps position", async (res) => {
  await open("/scenes?sortby=title&sortdir=asc");
  await wheelToEnd();
  await page.evaluate(() => window.scrollTo(0, 2200));
  await sleep(1200);
  const before = await page.evaluate(() => {
    const card = [...document.querySelectorAll(".scene-card")].find((x) => { const b = x.getBoundingClientRect(); return b.top > 150; });
    const a = card.querySelector("a[href*='/scenes/']");
    return { href: a.getAttribute("href"), top: Math.round(document.querySelector(`.scene-card a[href="${a.getAttribute("href")}"]`).getBoundingClientRect().top), url: location.search };
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  await sleep(3500);
  const after = await page.evaluate((h) => { const a = document.querySelector(`.scene-card a[href="${h}"]`); return { top: a ? Math.round(a.getBoundingClientRect().top) : null, url: location.search, earlier: !!document.querySelector(".isc-top button") }; }, before.href);
  res.data = { before, after };
  check(res, after.url === before.url, `address changed ${before.url} -> ${after.url}`);
  check(res, after.top !== null && Math.abs(after.top - before.top) < 60, `card moved ${before.top} -> ${after.top}`);
});

currentTest = "done";
await browser.close();
report.passed = report.results.filter((r) => r.ok).length;
report.failed = report.results.filter((r) => !r.ok).length;
const outDir = new URL("./.sandbox/", import.meta.url);
mkdirSync(outDir, { recursive: true });
writeFileSync(new URL(`report-${label}.json`, outDir), JSON.stringify(report, null, 2));
process.exitCode = report.failed ? 1 : 0;
console.log(`\n${label} (${report.version.version}): ${report.passed} passed, ${report.failed} failed, ${report.errors.length} console errors`);
