import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { JSDOM } from "jsdom";

const source = (name) => fs.readFileSync(new URL(`../apps/desktop/src/${name}`, import.meta.url), "utf8");
const tokens = source("tokens.css");
const style = source("style.css");
const app = source("app.js");
const html = source("index.html").replace("</head>", `<style>${tokens}</style></head>`);
const script = [
  source("gallery-timeline-layout.js").replace(/export /g, ""),
  source("photo-zoom.js").replace(/export /g, ""),
  source("file-icons.js").replace(/export /g, ""),
  source("music-library.js").replace(/export /g, ""),
  source("favorite-order.js").replace(/export /g, ""),
  source("clock-time.js").replace(/export /g, ""),
  source("notice-contract.js").replace(/export /g, ""),
  app
    .replace(/\r?\n/g, "\r\n")
    .replace(/^import[\s\S]*?notice-contract\.js";\r?\n/, "")
    .replace(/import \{ fileIcon \} from "\.\/file-icons\.js";\r?\n/, ""),
].join("\n");

async function until(check) {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("UI did not reach expected state");
}
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const base = { selected: 1, sync: { state: "synced", lastCompleted: new Date().toISOString() }, conflicts: 0, files: 20, bytes: 2048 };

async function boot(t, { reduced = false, lucide = false, answers = {}, asyncClose = false, volumes = [{ ...base, id: "documents", name: "documents" }, { ...base, id: "notes", name: "notes" }, { ...base, id: "photos", name: "photos" }] } = {}) {
  const dom = new JSDOM(html, { runScripts: "outside-only", url: "http://tauri.localhost" });
  const w = dom.window;
  const pending = new Set();
  const ui = { w, polls: [], calls: [] };
  t.after(async () => {
    do {
      await Promise.allSettled([...pending]);
      await wait(30);
    } while (pending.size);
    dom.window.close();
  });
  w.setInterval = (callback, ms) => {
    if (ms === 5000) ui.polls.push(callback);
    return 0;
  };
  w.matchMedia = (query) => ({ matches: reduced && query.includes("reduce"), addEventListener() {}, removeEventListener() {} });
  w.HTMLElement.prototype.scrollIntoView = function () {};
  w.HTMLElement.prototype.getBoundingClientRect = function () {
    const index = this.parentElement ? [...this.parentElement.children].indexOf(this) : 0;
    return { top: index * 50, bottom: index * 50 + 50, left: 0, right: 100, width: 100, height: 50, x: 0, y: index * 50 };
  };
  const animations = [];
  w.Element.prototype.animate = function (frames, options) {
    let resolve;
    const animation = {
      element: this,
      frames,
      options: typeof options === "number" ? { duration: options } : options,
      playState: "running",
      reversed: false,
      finished: new Promise((done) => (resolve = done)),
      finish() {
        if (this.playState !== "running") return;
        this.playState = "finished";
        resolve(this);
      },
      cancel() {
        this.playState = "idle";
      },
      reverse() {
        this.reversed = !this.reversed;
      },
    };
    animations.push(animation);
    return animation;
  };
  w.document.getAnimations = () => animations.filter((animation) => animation.playState === "running");
  ui.running = (element) => animations.filter((animation) => animation.element === element && animation.playState === "running");
  ui.finishAll = async () => {
    for (const animation of animations) animation.finish();
    await wait(0);
  };
  ui.settled = (check) => () => {
    for (const animation of animations) animation.finish();
    return check();
  };
  w.HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  w.HTMLDialogElement.prototype.close = function () {
    if (!this.hasAttribute("open")) return;
    this.removeAttribute("open");
    if (asyncClose) setTimeout(() => this.dispatchEvent(new w.Event("close")));
    else this.dispatchEvent(new w.Event("close"));
  };
  const status = { id: "hub", name: "Casa", role: "hub", phase: "idle", hub: "", root: "/srv/arca", volumes };
  ui.status = status;
  w.__TAURI__ = {
    core: {
      invoke: (command, args) => {
        const request = (async () => {
          if (command === "bootstrap") return { setup: false, status };
          if (command !== "api") return {};
          ui.calls.push(`${args.method} ${args.route}`);
          if (args.route === "/v1/status") return status;
          for (const [prefix, answer] of Object.entries(answers)) if (args.route.startsWith(prefix)) return answer(args);
          if (args.route === "/v1/favorites") return { favorites: [] };
          if (args.route.startsWith("/v1/browse")) return { entries: [], next: null };
          if (args.route === "/v1/machines") return { machines: [] };
          return {};
        })();
        pending.add(request);
        request.then(() => pending.delete(request), () => pending.delete(request));
        return request;
      },
    },
    event: { listen: async () => () => {}, emit: async () => {} },
  };
  if (lucide) w.eval(source("vendor/lucide.js"));
  w.eval(`(async()=>{${script}\nwindow.noticeStore = noticeStore;})()`);
  ui.$ = (selector) => w.document.querySelector(selector);
  ui.$$ = (selector) => [...w.document.querySelectorAll(selector)];
  ui.idle = () => w.document.body.getAttribute("aria-busy") !== "true";
  ui.key = (key, init = {}, target = w.document.activeElement || w.document.body) =>
    target.dispatchEvent(new w.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
  await until(() => ui.$(".folder-card") && ui.idle());
  return ui;
}
async function folderPage(ui) {
  ui.$('.folder-card[data-id="documents"]').click();
  await until(() => ui.$(".heading-actions .folder-actions-menu") && ui.idle());
  return ui.$(".heading-actions .folder-actions-menu");
}

const EXIT_EASE = "cubic-bezier(0.4,0,0.6,1)";
const curve = (options) => options.easing.replace(/\s/g, "");

test("exits leave on their own curve while entries and the photo Info entry keep theirs", () => {
  assert.match(tokens, /--motion-exit-ease: cubic-bezier\(0\.4, 0, 0\.6, 1\);/);
  assert.match(app, /const animation = element\.animate\(frames, \{ duration, easing: motionExitEase\(\), fill: "forwards" \}\);/);
  assert.match(app, /duration: motionDuration\(open \? "--motion-enter" : "--motion-exit"\),\s*easing: open \? motionEase\(\) : motionExitEase\(\),/);
});

test("check draw tokens collapse under reduced motion", () => {
  assert.match(tokens, /--motion-check-draw: 300ms;\s*--motion-check-settle: 220ms;\s*--motion-check-ease: cubic-bezier\(0\.34, 1\.35, 0\.64, 1\);\s*--motion-check-scale: 1\.04;/);
  const reduced = tokens.slice(tokens.indexOf("@media (prefers-reduced-motion: reduce)"));
  assert.match(reduced, /--motion-check-draw: 0ms;\s*--motion-check-settle: 0ms;\s*--motion-check-scale: 1;/);
});

const visible = (ui) => Object.defineProperty(ui.w.document, "hidden", { configurable: true, value: false });
const poll = async (ui) => {
  for (const each of ui.polls) await each();
};

test("the sidebar heading draws its tick and settles once when it turns Up to date, never at first sight or on a refresh already Up to date", async (t) => {
  const ui = await boot(t, { lucide: true });
  visible(ui);
  assert.equal(ui.$("#connection").textContent, "Checking sync");
  assert.equal(ui.running(ui.$("#connection svg")).length, 0);
  ui.status.lastSync = new Date().toISOString();
  await poll(ui);
  assert.equal(ui.$("#connection").textContent, "Up to date");
  const glyph = ui.$("#connection > svg");
  const tick = glyph.querySelector(":scope > path");
  assert.equal(glyph.querySelector("circle") !== null, true, "the circle is whole from the first frame");
  const [draw] = ui.running(tick);
  assert.equal(tick.getAttribute("pathLength"), "1");
  assert.deepEqual(JSON.parse(JSON.stringify(draw.frames)).map((frame) => frame.strokeDashoffset), [1, 0]);
  assert.equal(draw.options.duration, 300);
  const [settle] = ui.running(glyph);
  assert.equal(settle.options.duration, 220);
  assert.equal(settle.options.delay, 300, "the settle follows the draw");
  assert.deepEqual([...settle.frames.map((frame) => frame.transform)], ["scale(1)", "scale(1.04)", "scale(1)"]);
  assert.equal(settle.frames[0].easing.replace(/\s/g, ""), "cubic-bezier(0.34,1.35,0.64,1)");
  assert.ok(settle.frames.every((frame) => Object.keys(frame).every((key) => ["transform", "easing", "offset"].includes(key))), "only transform animates");
  await ui.finishAll();
  await poll(ui);
  assert.equal(ui.$("#connection").textContent, "Up to date");
  assert.equal(ui.running(ui.$("#connection > svg")).length + ui.running(ui.$("#connection > svg > path")).length, 0, "a refresh that was already Up to date stays still");
});

test("an open folder's Status draws its check when it turns Up to date, not when the folder opens already synced", async (t) => {
  const syncing = { ...base, sync: { state: "syncing" } };
  const ui = await boot(t, { lucide: true, volumes: [{ ...syncing, id: "documents", name: "documents" }, { ...base, id: "notes", name: "notes" }] });
  visible(ui);
  await folderPage(ui);
  await wait(40);
  assert.ok(!ui.$("#content .stat-status").classList.contains("ok"));
  ui.status.volumes[0].sync = { state: "synced", lastCompleted: new Date().toISOString() };
  await poll(ui);
  await until(() => ui.$("#content .stat-status.ok > svg > path") && ui.running(ui.$("#content .stat-status.ok > svg > path")).length);
  assert.equal(ui.running(ui.$("#content .stat-status > svg > path"))[0].options.duration, 300);
  await ui.finishAll();
  ui.$('.detail-head [data-action="back-folders"]').click();
  await until(() => ui.$('.folder-card[data-id="notes"]') && ui.idle());
  await wait(40);
  ui.$('.folder-card[data-id="notes"]').click();
  await until(() => ui.$("#content .stat-status.ok > svg") && ui.idle());
  await wait(40);
  assert.equal(ui.running(ui.$("#content .stat-status > svg > path")).length, 0, "opening a folder that is already synced draws nothing");
});

test("with reduced motion Up to date shows the final check at once", async (t) => {
  const ui = await boot(t, { lucide: true, reduced: true });
  visible(ui);
  ui.status.lastSync = new Date().toISOString();
  await poll(ui);
  assert.equal(ui.$("#connection").textContent, "Up to date");
  assert.equal(ui.running(ui.$("#connection > svg")).length + ui.running(ui.$("#connection > svg > path")).length, 0);
});

test("a gallery before its first photo shows a day line and two rows of skeleton tiles, and the busy grid returns only under loaded photos", async (t) => {
  const pages = [];
  const page = () => {
    let resolve;
    const promise = new Promise((done) => (resolve = done));
    pages.push({ promise, resolve });
    return promise;
  };
  t.after(() => pages.forEach((entry) => entry.resolve({ items: [], next: null })));
  const ui = await boot(t, {
    volumes: [{ ...base, id: "documents", name: "documents" }, { ...base, id: "photos", name: "photos", gallery: true }],
    answers: {
      "/v1/gallery/": () => ({}),
      "/v1/gallery?": () => page(),
    },
  });
  ui.$('.folder-card[data-id="photos"]').click();
  await until(() => ui.$("#photo-gallery") && pages.length);
  const skeleton = ui.$("#photo-gallery .photo-days > .photo-skeleton");
  assert.ok(skeleton, "the skeleton holds the gallery's place");
  assert.equal(skeleton.getAttribute("role"), "status");
  assert.equal(skeleton.getAttribute("aria-label"), "Loading gallery");
  assert.equal(skeleton.getAttribute("aria-busy"), "true");
  assert.ok(skeleton.matches(".photo-day") && skeleton.querySelector(":scope > h2 > .scaffold-line"), "a day heading line");
  assert.ok(skeleton.querySelectorAll(".photo-flow > .photo-thumb").length >= 8, "empty tiles on the photo flow");
  assert.equal(ui.$("#photo-gallery .busy-grid"), null, "no lone busy grid before the first photo");
  assert.equal(ui.$(".photo-more").hasAttribute("aria-label"), false);
  pages[0].resolve({ items: [{ path: "a.jpg", hash: "h-a", date: "2024-05-01T10:00:00Z", kind: "image", cursor: "c1", width: 4, height: 3 }], next: "c1" });
  await until(() => ui.$(".photo-thumb[data-photo]"));
  assert.equal(ui.$(".photo-skeleton"), null, "the first photos replace the skeleton");
  await until(() => pages.length > 1);
  assert.ok(ui.$(".photo-more .busy-grid"), "the next page still loads under the busy grid");
  assert.equal(ui.$(".photo-more").getAttribute("aria-label"), "Loading photos");
  assert.match(style, /\.scaffold-line::after,\s*\.scaffold-mark::after,\s*\.photo-skeleton \.photo-thumb::after \{[^}]*background: linear-gradient\(90deg, transparent, var\(--skeleton-sheen\), transparent\);[^}]*transform: translateX\(-100%\);[^}]*animation: skeleton-sweep var\(--skeleton-sweep\) ease-in-out infinite;/);
  assert.match(style, /@keyframes skeleton-sweep \{\s*to \{\s*transform: translateX\(100%\);\s*\}\s*\}/, "the band moves by transform only");
  assert.match(style, /@media \(prefers-reduced-motion: reduce\) \{\s*\.scaffold-line::after,\s*\.scaffold-mark::after,\s*\.photo-skeleton \.photo-thumb::after \{\s*display: none;/, "reduced motion leaves the skeleton still");
  assert.match(tokens, /--skeleton-sweep: 1600ms;/);
  assert.match(tokens, /:root \{[\s\S]*--skeleton-sheen: color-mix\(in srgb, var\(--ink\) 6%, transparent\);[\s\S]*\[data-theme="dark"\] \{[\s\S]*--skeleton-sheen: color-mix\(in srgb, var\(--ink\) 7%, transparent\);/);
});

const galleryVolumes = [{ ...base, id: "documents", name: "documents" }, { ...base, id: "photos", name: "photos", gallery: true }];
const emptyText = (ui) => ui.$("#photo-gallery .photo-days")?.textContent || "";

test("returning to a gallery with no photos shows No photos yet instead of the skeleton", async (t) => {
  const ui = await boot(t, { volumes: galleryVolumes, answers: { "/v1/gallery/": () => ({}), "/v1/gallery?": () => ({ items: [], next: null }) } });
  ui.$('.folder-card[data-id="photos"]').click();
  await until(() => /No photos yet/.test(emptyText(ui)) && ui.idle());
  const reads = ui.calls.filter((call) => call.includes("/v1/gallery?")).length;
  ui.$('[data-action="gallery-mode"]').click();
  await until(() => !ui.$("#photo-gallery") && ui.idle());
  ui.$('[data-action="gallery-mode"]').click();
  await until(() => ui.$("#photo-gallery") && ui.idle());
  await wait(40);
  assert.equal(ui.$(".photo-skeleton"), null, "no Loading gallery status is left behind");
  assert.match(emptyText(ui), /No photos yet/);
  assert.equal(ui.calls.filter((call) => call.includes("/v1/gallery?")).length, reads, "a finished saved view reads nothing again");
});

test("returning to a gallery whose photos were all deleted shows No photos yet", async (t) => {
  const item = { path: "a.jpg", hash: "h-a", date: "2024-05-01T10:00:00Z", kind: "image", cursor: "c1", width: 4, height: 3 };
  const ui = await boot(t, { volumes: galleryVolumes, answers: { "/v1/gallery/": () => ({}), "/v1/gallery?": () => ({ items: [item], next: null }) } });
  ui.$('.folder-card[data-id="photos"]').click();
  await until(() => ui.$(".photo-thumb[data-photo]") && ui.idle());
  ui.$('[data-action="gallery-mode"]').click();
  await until(() => !ui.$("#photo-gallery") && ui.idle());
  item.deleted = true;
  ui.$('[data-action="gallery-mode"]').click();
  await until(() => ui.$("#photo-gallery") && ui.idle());
  await wait(40);
  assert.equal(ui.$(".photo-skeleton"), null);
  assert.match(emptyText(ui), /No photos yet/);
});

test("a gallery refresh that finds every photo gone shows No photos yet", async (t) => {
  let items = [{ path: "a.jpg", hash: "h-a", date: "2024-05-01T10:00:00Z", kind: "image", cursor: "c1", width: 4, height: 3 }];
  const ui = await boot(t, { volumes: galleryVolumes, answers: { "/v1/gallery/": () => ({}), "/v1/gallery?": () => ({ items, next: null }) } });
  visible(ui);
  ui.$('.folder-card[data-id="photos"]').click();
  await until(() => ui.$(".photo-thumb[data-photo]") && ui.idle());
  items = [];
  ui.w.document.dispatchEvent(new ui.w.Event("visibilitychange"));
  await until(() => !ui.$(".photo-thumb[data-photo]"));
  await wait(40);
  assert.match(emptyText(ui), /No photos yet/);
});

test("scrolling the gallery while its skeleton is up skips the skeleton section", async (t) => {
  const pages = [];
  t.after(() => pages.forEach((resolve) => resolve({ items: [], next: null })));
  const ui = await boot(t, { volumes: galleryVolumes, answers: { "/v1/gallery/": () => ({}), "/v1/gallery?": () => new Promise((resolve) => pages.push(resolve)) } });
  const errors = [];
  ui.w.addEventListener("error", (event) => errors.push(event.error));
  ui.$('.folder-card[data-id="photos"]').click();
  await until(() => ui.$("#photo-gallery .photo-skeleton") && pages.length);
  ui.$("#photo-gallery .photo-skeleton").getBoundingClientRect = () => ({ top: 0, bottom: 10000, left: 0, right: 100, width: 100, height: 10000 });
  ui.$("#photo-gallery").closest(".page").dispatchEvent(new ui.w.Event("scroll"));
  assert.deepEqual(errors, []);
  assert.ok(ui.$("#photo-gallery .photo-skeleton"));
  assert.equal(ui.$(".photo-skeleton > h2").getAttribute("aria-hidden"), "true", "the skeleton's day line is no empty heading");
});

test("a repeated sidebar update keeps the drawing tick node", async (t) => {
  const ui = await boot(t, { lucide: true });
  visible(ui);
  ui.status.lastSync = new Date().toISOString();
  await poll(ui);
  const glyph = ui.$("#connection > svg");
  assert.equal(ui.running(glyph).length, 1);
  const changes = [];
  const rewrites = new ui.w.MutationObserver((records) => changes.push(...records.map((record) => record.type)));
  rewrites.observe(ui.$("#connection"), { childList: true, attributes: true });
  ui.$('nav [data-view="devices"]').click();
  await until(() => ui.idle());
  await poll(ui);
  changes.push(...rewrites.takeRecords().map((record) => record.type));
  assert.deepEqual(changes, [], "an unchanged label, icon and tone rewrite nothing");
  assert.equal(ui.$("#connection > svg"), glyph, "the same svg keeps drawing");
  assert.equal(ui.running(glyph).length, 1);
});

test("a folder page re-rendered during its check draw keeps the drawing svg and does not replay it", async (t) => {
  const syncing = { ...base, sync: { state: "syncing" } };
  const ui = await boot(t, { lucide: true, volumes: [{ ...syncing, id: "documents", name: "documents" }] });
  visible(ui);
  await folderPage(ui);
  await wait(40);
  ui.status.volumes[0].sync = { state: "synced", lastCompleted: new Date().toISOString() };
  await poll(ui);
  await until(() => ui.$("#content .stat-status.ok > svg > path") && ui.running(ui.$("#content .stat-status.ok > svg > path")).length);
  const glyph = ui.$("#content .stat-status > svg");
  const strong = glyph.parentElement;
  const draws = () => ui.$$("#content .stat-status svg, #content .stat-status svg > path").flatMap((el) => ui.running(el));
  ui.status.volumes[0].files = 21;
  await poll(ui);
  await until(() => !strong.isConnected);
  await wait(40);
  assert.equal(ui.$("#content .stat-status > svg"), glyph, "the drawing svg moves into the new Status");
  assert.equal(draws().length, 2, "the draw and settle continue, none replayed");
});

test("the tooltip separates its label from the key chip and the active Search row lifts its ↵ chip", async (t) => {
  const ui = await boot(t);
  const button = ui.w.document.createElement("button");
  button.dataset.tooltip = "Info";
  button.setAttribute("aria-keyshortcuts", "Meta+i Control+i");
  ui.w.document.body.append(button);
  button.dispatchEvent(new ui.w.MouseEvent("pointerover", { bubbles: true }));
  await until(() => ui.$(".tooltip"));
  assert.equal(ui.$(".tooltip").textContent, "Info Ctrl I");
  assert.match(style, /\.pal-active \.pal-go \.key \{[^}]*background: var\(--surface\);/);
  assert.match(style, /\.pal-active \{\s*background: var\(--press\);/);
});

test("motion tokens add the fast exit and the tooltip hold, collapse under reduced motion and leave no notice duration", () => {
  assert.match(tokens, /--motion-exit-fast:\s*80ms;/);
  assert.match(tokens, /--motion-hint-delay:\s*400ms;/);
  assert.doesNotMatch(tokens, /--notice-duration/);
  const reduced = tokens.slice(tokens.indexOf("@media (prefers-reduced-motion: reduce)"));
  for (const name of ["exit-fast", "fast", "enter", "exit"]) assert.match(reduced, new RegExp(`--motion-${name}:\\s*0ms;`));
  assert.doesNotMatch(tokens, /--motion-route-/);
  const values = (name) => [...tokens.matchAll(new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`, "g"))].map((match) => match[1]);
  assert.equal(values("press").length, 2, "light and dark");
  assert.equal(values("hover").length, 2);
  values("press").forEach((press, index) => assert.notEqual(press, values("hover")[index], "press is not hover"));
});

test("a press fills one step past hover at once and releases over the fast token", () => {
  for (const selector of [".secondary:active:not(:disabled)", ".folder-card:active", ".menu-items button:active:not(:disabled)"])
    assert.match(style, new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[^{]*\\{\\s*background: var\\(--press\\);\\s*transition-duration: 0ms;`));
  assert.doesNotMatch(style, /:active[^{]*\{\s*background: var\(--(hover|track)\);/, "no press reuses a hover fill");
});

test("no animation carries a literal duration or distance and menus grow from their trigger", () => {
  assert.doesNotMatch(app, /duration:\s*\d/);
  assert.doesNotMatch(app, /cubic-bezier|translate[XY]?\([^)]*\d+px/);
  assert.doesNotMatch(style, /animation(-duration|-delay)?:[^;]*\d(ms|s)\b/);
  assert.match(style, /@keyframes menu-enter \{\s*from \{\s*opacity: 0;\s*transform: translateY\(calc\(var\(--motion-distance\) \/ -2\)\);/);
  assert.match(style, /@keyframes menu-enter-up \{\s*from \{\s*opacity: 0;\s*transform: translateY\(calc\(var\(--motion-distance\) \/ 2\)\);/);
  assert.match(style, /\.sleep-menu \.menu-items \{\s*animation-name: menu-enter-up;/);
  assert.match(style, /@keyframes palette-enter \{\s*from \{\s*opacity: 0;\s*transform: translateY\(calc\(var\(--motion-distance\) \* -1\)\) scale\(var\(--motion-dialog-scale\)\);/);
  assert.doesNotMatch(style, /dialog\.palette\[open\] \{[^}]*animation-duration/, "the palette enters with the dialog role");
  assert.match(style, /\.tooltip \{[^}]*animation: label-in var\(--motion-fast\) var\(--motion-ease\);/);
});

test("a ⋯ menu leaves over 80 ms inert, reopening reverses it, arrows move between items and Escape closes it from anywhere", async (t) => {
  const ui = await boot(t);
  const menu = await folderPage(ui);
  const summary = menu.querySelector("summary");
  const panel = menu.querySelector(".menu-items");
  summary.click();
  assert.equal(menu.open, true);
  assert.equal(panel.getAttribute("role"), "menu");
  assert.ok([...panel.querySelectorAll("button")].every((item) => item.getAttribute("role") === "menuitem"));
  summary.click();
  assert.equal(menu.open, true, "it stays drawn while it leaves");
  assert.equal(panel.inert, true);
  const [exit] = ui.running(panel);
  assert.equal(exit.options.duration, 80);
  assert.equal(curve(exit.options), EXIT_EASE, "a popover leaves on the exit curve");
  assert.deepEqual(JSON.parse(JSON.stringify(exit.frames)), [{ opacity: 1 }, { opacity: 0 }]);
  summary.click();
  assert.equal(exit.reversed, true, "reopening during the exit reverses it");
  assert.equal(panel.inert, false);
  assert.equal(menu.open, true);
  await ui.finishAll();
  assert.equal(menu.open, true, "a reversed exit never closes the menu");
  const items = [...panel.querySelectorAll("button")];
  items[0].focus();
  ui.key("ArrowDown");
  assert.equal(ui.w.document.activeElement, items[1]);
  ui.key("ArrowUp");
  ui.key("ArrowUp");
  assert.equal(ui.w.document.activeElement, items.at(-1));
  ui.w.document.activeElement.blur();
  ui.key("Escape", {}, ui.w.document.body);
  assert.equal(ui.w.document.activeElement, summary, "focus returns to the ⋯ even when the click never focused it");
  assert.equal(ui.running(panel)[0].options.duration, 80);
  await ui.finishAll();
  assert.equal(menu.open, false);
});

test("a dialog leaves over 140 ms with its backdrop, inert, and returns focus to the ⋯ that opened it", async (t) => {
  const ui = await boot(t);
  const menu = await folderPage(ui);
  menu.querySelector("summary").click();
  menu.querySelector('[data-action="rename-share"]').click();
  await until(() => ui.$("#dialog").open && ui.idle());
  await ui.finishAll();
  assert.equal(menu.open, false);
  const dialog = ui.$("#dialog");
  ui.$("#cancel-dialog").click();
  assert.equal(dialog.open, true, "the dialog stays while it leaves");
  assert.equal(dialog.inert, true);
  const exits = ui.running(dialog);
  const body = exits.find((animation) => !animation.options.pseudoElement);
  assert.equal(body.options.duration, 140);
  assert.equal(curve(body.options), EXIT_EASE);
  assert.deepEqual(JSON.parse(JSON.stringify(body.frames)), [{ opacity: 1, transform: "none" }, { opacity: 0, transform: "scale(0.985)" }]);
  const backdrop = exits.find((animation) => animation.options.pseudoElement === "::backdrop");
  assert.equal(backdrop.options.duration, 140);
  assert.equal(curve(backdrop.options), EXIT_EASE, "the backdrop fades on the same exit curve");
  await ui.finishAll();
  assert.equal(dialog.open, false);
  assert.equal(ui.w.document.activeElement, menu.querySelector("summary"));
});

test("the reused dialog finishes a pending exit before new content is drawn", async (t) => {
  const ui = await boot(t);
  const menu = await folderPage(ui);
  menu.querySelector("summary").click();
  menu.querySelector('[data-action="rename-share"]').click();
  await until(() => ui.$("#dialog").open && ui.idle());
  ui.$("#cancel-dialog").click();
  const exit = ui.running(ui.$("#dialog"))[0];
  menu.querySelector("summary").click();
  menu.querySelector('[data-action="edit-ignore"]').click();
  await until(() => exit.playState !== "running" && ui.$("#dialog").open && /arcaignore/.test(ui.$("#dialog").textContent) && ui.idle());
  assert.equal(ui.$("#dialog").inert, false);
});

test("the tooltip holds 400 ms, fades out over 80 ms, shows at once when warm and is cut by a press", async (t) => {
  const ui = await boot(t);
  const menu = await folderPage(ui);
  const summary = menu.querySelector("summary");
  const star = ui.$(".heading-actions .favorite-star");
  summary.dispatchEvent(new ui.w.MouseEvent("pointerover", { bubbles: true }));
  await wait(250);
  assert.equal(ui.$(".tooltip"), null, "the hold is 400 ms");
  await until(() => ui.$(".tooltip"));
  assert.equal(ui.$(".tooltip").textContent, "Folder actions", "an icon-only control's tooltip is its label");
  const tip = ui.$(".tooltip");
  summary.dispatchEvent(new ui.w.MouseEvent("pointerout", { bubbles: true, relatedTarget: ui.w.document.body }));
  assert.ok(tip.isConnected, "it fades instead of vanishing");
  assert.equal(ui.running(tip)[0].options.duration, 80);
  star.dispatchEvent(new ui.w.MouseEvent("pointerover", { bubbles: true }));
  await wait(30);
  assert.equal([...ui.$$(".tooltip")].at(-1).textContent, "Add to Favorites", "a second tooltip within 800 ms skips the hold");
  ui.w.document.dispatchEvent(new ui.w.MouseEvent("pointerdown", { bubbles: true }));
  assert.equal(ui.$$(".tooltip").filter((el) => el.textContent === "Add to Favorites").length, 0, "a press cuts it at once");
  await ui.finishAll();
  assert.equal(ui.$(".tooltip"), null);
});

test("a dismissed notice falls and fades for 140 ms before it leaves, and the box hides only after", async (t) => {
  const ui = await boot(t, { answers: { "/v1/sync": () => Promise.reject(new Error("Sync failed")) } });
  ui.key("r", { metaKey: true }, ui.w.document.body);
  await until(() => ui.$("#notice .notice-card"));
  const card = ui.$("#notice .notice-card");
  card.querySelector(".notice-close").click();
  assert.ok(card.isConnected);
  assert.equal(card.inert, true);
  assert.equal(ui.$("#notice").hidden, false);
  const [exit] = ui.running(card);
  assert.equal(exit.options.duration, 140);
  assert.deepEqual(JSON.parse(JSON.stringify(exit.frames)), [{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateY(8px)" }]);
  await ui.finishAll();
  assert.equal(card.isConnected, false);
  assert.equal(ui.$("#notice").hidden, true);
});

test("pressing a notice anywhere but its controls dismisses it through the × exit; its action, Details, Copy and a selection keep it", async (t) => {
  const ui = await boot(t);
  await until(() => ui.w.noticeStore);
  const store = ui.w.noticeStore;
  const ids = () => [...store.all()].map((item) => item.id);
  const click = (element) => element.dispatchEvent(new ui.w.MouseEvent("click", { bubbles: true, cancelable: true }));
  let copied = "";
  Object.defineProperty(ui.w.navigator, "clipboard", { value: { writeText: async (value) => (copied = value) } });

  store.push({ id: "pill", kind: "info", title: "Saved" });
  const pill = ui.$('[data-notice-id="pill"]');
  assert.ok(pill.classList.contains("notice-pill"));
  click(pill.querySelector("strong"));
  assert.deepEqual(ids(), [], "a pill leaves at once instead of waiting for its timer");
  assert.equal(pill.inert, true);
  const [exit] = ui.running(pill);
  assert.equal(exit.options.duration, 140, "the same fall and fade as ×");
  await ui.finishAll();
  assert.equal(pill.isConnected, false);

  store.push({ id: "undo", kind: "info", title: "Moved", action: "refresh", actionLabel: "Retry now" });
  const before = ui.calls.length;
  click(ui.$('[data-notice-id="undo"] [data-action="refresh"]'));
  await until(() => ui.calls.slice(before).includes("GET /v1/status") && ui.idle());
  assert.deepEqual(ids(), ["undo"], "its action runs without the press dismissing it");
  click(ui.$('[data-notice-id="undo"]'));
  assert.deepEqual(ids(), [], "the card's own padding dismisses");
  await ui.finishAll();

  store.push({ id: "error", kind: "error", title: "Hub Casa unreachable", body: "Your edits are saved locally.", details: "GET /v1/catalog\nE_TIMEOUT" });
  const card = ui.$('[data-notice-id="error"]');
  const details = card.querySelector("details");
  click(details.querySelector("summary span"));
  details.open = true;
  click(card.querySelector('[data-action="copy-notice"]'));
  await until(() => copied);
  click(card.querySelector("pre"));
  assert.deepEqual(ids(), ["error"], "Details, Copy and the trace keep it");
  ui.w.getSelection().selectAllChildren(card.querySelector(".notice-content p"));
  click(card.querySelector(".notice-content p"));
  assert.deepEqual(ids(), ["error"], "a click that ends a selection keeps it");
  const inDialog = ui.$("#dialog-error");
  inDialog.innerHTML = card.outerHTML.replace('data-notice-id="error"', 'data-notice-id="dialog-error"');
  inDialog.hidden = false;
  ui.w.getSelection().removeAllRanges();
  click(inDialog.querySelector(".notice-content p"));
  assert.equal(inDialog.hidden, false, "a stray click in a dialog keeps the only explanation of its failed submit");
  click(inDialog.querySelector(".notice-close"));
  assert.equal(inDialog.hidden, true, "its × still closes it");
  ui.w.getSelection().selectAllChildren(ui.$(".folder-card"));
  assert.equal(card.getAttribute("role"), "alert", "the card stays an alert, not one button");
  assert.ok(card.querySelector('.notice-close[aria-label="Dismiss notification"]'));
  click(card.querySelector(".notice-content p"));
  assert.deepEqual(ids(), [], "a selection elsewhere, kept by user-select: none, does not stop the dismissal");
  assert.equal(card.inert, true);
  await ui.finishAll();
  assert.equal(ui.$("#notice").hidden, true);
});

test("a removed folder fades before the rows below rise", async (t) => {
  const ui = await boot(t);
  const before = ui.$$(".folder-card").map((card) => card.dataset.id);
  assert.deepEqual(before, ["documents", "notes", "photos"]);
  await wait(50);
  ui.status.volumes = ui.status.volumes.filter((v) => v.id !== "notes");
  for (const poll of ui.polls) await poll();
  await until(() => ui.$$(".folder-card:not(.row-leaving)").length === 2 && ui.$(".row-leaving") && ui.idle());
  const ghost = ui.$(".row-leaving");
  assert.equal(ghost.dataset.id, "notes");
  assert.equal(ghost.inert, true);
  assert.equal(ui.running(ghost).at(-1).options.duration, 140);
  assert.equal(curve(ui.running(ghost).at(-1).options), EXIT_EASE, "a leaving row fades on the exit curve");
  assert.deepEqual(JSON.parse(JSON.stringify(ui.running(ghost).at(-1).frames)), [{ opacity: 1 }, { opacity: 0 }]);
  const follower = ui.$('.folder-card[data-id="photos"]:not(.row-leaving)');
  const rise = ui.running(follower).at(-1);
  assert.equal(rise.options.duration, 280, "the rows below wait for the fade, then rise");
  assert.equal(curve(rise.options), "cubic-bezier(0.2,0.8,0.2,1)", "closing the gap keeps the change curve");
  assert.deepEqual([...rise.frames.map((frame) => frame.transform)], ["translate(0px, 50px)", "translate(0px, 50px)", "none"]);
  await ui.finishAll();
  assert.equal(ui.$(".row-leaving"), null);
});

test("with reduced motion every surface leaves at once", async (t) => {
  const ui = await boot(t, { reduced: true });
  const menu = await folderPage(ui);
  menu.querySelector("summary").click();
  menu.querySelector("summary").click();
  assert.equal(menu.open, false);
  menu.querySelector("summary").click();
  menu.querySelector('[data-action="rename-share"]').click();
  await until(() => ui.$("#dialog").open && ui.idle());
  ui.$("#cancel-dialog").click();
  assert.equal(ui.$("#dialog").open, false);
});

test("⌘K leaves with the dialog role on Escape and reopening during the exit reverses it", async (t) => {
  const ui = await boot(t);
  ui.key("k", { metaKey: true }, ui.w.document.body);
  await until(() => ui.$("#palette")?.open);
  const dialog = ui.$("#palette");
  const cancel = new ui.w.Event("cancel", { cancelable: true });
  dialog.dispatchEvent(cancel);
  assert.equal(cancel.defaultPrevented, true);
  assert.equal(dialog.open, true);
  assert.equal(dialog.inert, true);
  const exit = ui.running(dialog).find((animation) => !animation.options.pseudoElement);
  assert.equal(exit.options.duration, 140);
  ui.key("k", { metaKey: true }, ui.w.document.body);
  assert.equal(exit.reversed, true);
  assert.equal(dialog.inert, false);
  await ui.finishAll();
  assert.equal(dialog.open, true);
  assert.equal(ui.w.document.activeElement, dialog.querySelector(".pal-input"));
});

test("every shortcut in Search and Quick Look is one key chip with the platform's modifier only", async (t) => {
  const ui = await boot(t);
  ui.key("k", { metaKey: true }, ui.w.document.body);
  await until(() => ui.$("#palette")?.open);
  const chips = (selector) => ui.$$(`${selector} kbd.key`).map((chip) => chip.textContent);
  assert.deepEqual(chips("#palette .pal-field"), ["esc"]);
  assert.deepEqual(chips("#palette .pal-foot"), ["↑", "↓", "↵", "Ctrl ↵", "esc"], "off Apple the modifier reads Ctrl, in the same chip as its key");
  assert.equal(ui.$$("#palette .tag").length, 0, "no palette hint is a tag any more");
  assert.equal(ui.$(".palette-open .palette-key").tagName, "KBD");
  assert.equal(ui.$(".palette-open .palette-key").textContent, "Ctrl K");
  assert.match(app, /<div class="ql-foot"><span class="ql-hint">\$\{keyChip\("←"\)\}\$\{keyChip\("→"\)\}Previous and next<\/span><span class="ql-hint">\$\{keyChip\("Space"\)\}Close<\/span>/);
  assert.match(style, /\nkbd\.key \{[^}]*min-width: var\(--key-size\);[^}]*height: var\(--key-size\);[^}]*padding: 0 var\(--space-1\);[^}]*border-radius: var\(--key-radius\);[^}]*background: var\(--press\);[^}]*box-shadow: inset 0 -1px 0 var\(--line\);[^}]*color: var\(--soft\);/);
  assert.match(style, /\n\.tooltip kbd\.key \{[^}]*background: color-mix\(in srgb, var\(--surface\) 16%, transparent\);[^}]*box-shadow: none;[^}]*color: var\(--surface\);/);
  assert.doesNotMatch(style, /dialog\.palette \.tag|\.tray-menu kbd \{/, "the old key looks are gone");
  assert.match(tokens, /--key-size: 20px;\s*--key-radius: 4px;/);
});

test("a tooltip names its control in text and appends the platform's shortcut chip from aria-keyshortcuts", async (t) => {
  const ui = await boot(t);
  const button = ui.w.document.createElement("button");
  button.className = "icon-button";
  button.dataset.tooltip = "Info";
  button.setAttribute("aria-label", "Photo information");
  button.setAttribute("aria-keyshortcuts", "Meta+i Control+i");
  ui.w.document.body.append(button);
  button.dispatchEvent(new ui.w.MouseEvent("pointerover", { bubbles: true }));
  await until(() => ui.$(".tooltip"));
  const tip = ui.$(".tooltip");
  assert.equal(tip.firstChild.nodeType, 3, "the description starts as plain text");
  assert.equal(tip.firstChild.textContent, "Info");
  assert.equal(tip.querySelector("kbd.key").textContent, "Ctrl I");
  assert.equal(tip.querySelectorAll("kbd").length, 1, "one chip for the one shortcut of this platform");
  assert.equal(button.getAttribute("aria-describedby"), tip.id);
  assert.match(app, /\$\("\.photo-info-toggle"\)\.dataset\.tooltip = "Info";/);
  assert.doesNotMatch(app, /⌘I \/ Ctrl\+I/);
});

const pressPalette = (ui, key, init = {}) => ui.key(key, init, ui.$("#palette .pal-input") || ui.w.document.body);
async function typePalette(ui, value, group) {
  const input = ui.$("#palette .pal-input");
  input.value = value;
  input.dispatchEvent(new ui.w.Event("input", { bubbles: true }));
  await until(() => ui.$(`#palette .pal-group[aria-label^="${group}"] [data-pal="0"]`));
}

test("⌘K ignores a second Enter or click while it leaves, so an action runs once", async (t) => {
  const ui = await boot(t);
  ui.key("k", { metaKey: true }, ui.w.document.body);
  await until(() => ui.$("#palette")?.open && ui.$('#palette [data-pal="0"]'));
  const syncs = () => ui.calls.filter((call) => call === "POST /v1/sync").length;
  const row = ui.$('#palette [data-pal="0"]');
  assert.match(row.textContent, /Sync now/);
  pressPalette(ui, "Enter");
  assert.ok(ui.$("#palette").inert, "the palette is leaving");
  ui.key("Enter", {}, ui.w.document.body);
  row.click();
  await until(() => syncs() >= 1 && ui.idle());
  await ui.finishAll();
  await wait(50);
  assert.equal(syncs(), 1);
});

test("⌘K reopened after the system closed it mid-exit is visible, live and stays open", async (t) => {
  const ui = await boot(t);
  ui.key("k", { metaKey: true }, ui.w.document.body);
  await until(() => ui.$("#palette")?.open);
  const dialog = ui.$("#palette");
  dialog.dispatchEvent(new ui.w.Event("cancel", { cancelable: true }));
  assert.equal(dialog.inert, true);
  dialog.close();
  assert.equal(dialog.open, false);
  ui.key("k", { metaKey: true }, ui.w.document.body);
  assert.equal(dialog.open, true);
  assert.equal(dialog.inert, false, "the leftover exit no longer holds it inert");
  assert.equal(ui.running(dialog).filter((animation) => !animation.options.pseudoElement && !animation.reversed).length, 0);
  await ui.finishAll();
  assert.equal(dialog.open, true, "the old exit never closes the new palette");
  assert.equal(ui.w.document.activeElement, dialog.querySelector(".pal-input"));
});

test("a dialog opened from ⌘K returns focus to what opened the palette", async (t) => {
  const ui = await boot(t, { asyncClose: true });
  const opener = ui.$(".palette-open");
  opener.focus();
  opener.click();
  await until(() => ui.$("#palette")?.open && ui.$('#palette [data-pal="2"]'));
  assert.match(ui.$('#palette [data-pal="2"]').textContent, /Create shared folder/);
  ui.$('#palette [data-pal="2"]').click();
  await until(ui.settled(() => ui.$("#dialog").open && !ui.$("#palette").open && ui.idle()));
  await wait(20);
  ui.$("#cancel-dialog").click();
  await until(ui.settled(() => !ui.$("#dialog").open));
  assert.equal(ui.w.document.activeElement, opener);
});

test("⌘Enter on a file past the first page loads pages until its row is selected and focused", async (t) => {
  const entries = Array.from({ length: 250 }, (_, i) => ({ path: `deep/f${String(i).padStart(3, "0")}.txt`, name: `f${String(i).padStart(3, "0")}.txt`, hash: `h${i}`, size: 1, rev: 1 }));
  const ui = await boot(t, {
    answers: {
      "/v1/search": () => ({ groups: [{ type: "files", count: 1, rows: [{ volume: "documents", folder: "documents", path: "deep/f150.txt", name: "f150.txt", hash: "h150", size: 1, rev: 1 }] }] }),
      "/v1/browse": (args) => {
        const query = new URL(args.route, "http://x").searchParams;
        const start = query.get("after") ? entries.findIndex((row) => row.path === query.get("after")) + 1 : 0;
        const page = entries.slice(start, start + 100);
        return { entries: page, next: start + 100 < entries.length ? page.at(-1).path : null };
      },
    },
  });
  ui.key("k", { metaKey: true }, ui.w.document.body);
  await until(() => ui.$("#palette")?.open);
  await typePalette(ui, "f150", "Files");
  pressPalette(ui, "Enter", { metaKey: true });
  await until(ui.settled(() => ui.$('.browser-file-row[aria-current="true"]') && ui.w.document.activeElement === ui.$('.browser-file-row[aria-current="true"]')));
  assert.equal(ui.$('.browser-file-row[aria-current="true"]').dataset.name, "f150.txt");
  assert.equal(ui.$$(".browser-file-row").length, 200, "it stops at the page that holds the row");
});

test("⌘Enter on a month row opens that month in the gallery and closes the palette", async (t) => {
  const ui = await boot(t, {
    volumes: [{ ...base, id: "photos", name: "photos", gallery: true }],
    answers: {
      "/v1/search": () => ({ groups: [{ type: "photos", count: 3, label: "Sep 2026", periods: [{ volume: "photos", folder: "photos", label: "September 2026", cursor: "2026-09-30|~", count: 3 }], rows: [] }] }),
      "/v1/gallery?": () => ({ items: [], next: null, previous: null, days: {}, timeline: [], undated: { count: 0, videos: 0, rev: 0 } }),
    },
  });
  ui.key("k", { metaKey: true }, ui.w.document.body);
  await until(() => ui.$("#palette")?.open);
  await typePalette(ui, "september", "Photos");
  assert.match(ui.$('#palette [data-pal="0"]').textContent, /September 2026/);
  pressPalette(ui, "Enter", { metaKey: true });
  await until(ui.settled(() => !ui.$("#palette").open && ui.calls.some((call) => call.startsWith("GET /v1/gallery?") && call.includes("from=2026-09-30"))));
});

const photo = (name, day) => ({ path: name, hash: `h-${name}`, kind: "image", date: `2026-09-${day}T10:00:00`, cursor: `2026-09-${day}T10:00:00|${name}`, size: 1, rev: 1, dateSource: "capture date" });
async function viewerGallery(t, items, { info = () => ({}), ...options } = {}) {
  const deleted = new Set();
  const ui = await boot(t, {
    ...options,
    volumes: [{ ...base, id: "photos", name: "photos", gallery: true }],
    answers: {
      "/v1/gallery/delete": (args) => {
        deleted.add(args.body.path);
        return { paths: [args.body.path], rows: [{ path: args.body.path, rev: 2 }] };
      },
      "/v1/gallery?": () => {
        const shown = items.filter((item) => !deleted.has(item.path));
        return { items: shown, next: null, previous: null, days: { "2026-09-20": shown.length }, timeline: [{ month: "2026-09", count: shown.length, videos: 0 }], undated: { count: 0, videos: 0, rev: 0 } };
      },
      "/v1/gallery/preview": () => ({ data: "data:image/png;base64,AAAA" }),
      "/v1/gallery/info": info,
      "/v1/gallery/memories": () => ({ items: [] }),
      "/v1/gallery/periods": () => ({ periods: [] }),
    },
  });
  ui.$('.folder-card[data-id="photos"]').click();
  await until(ui.settled(() => ui.$$(".photo-thumb[data-photo] .photo-open").length === items.length && ui.idle()));
  return ui;
}
async function openViewer(ui, index) {
  const tile = ui.$$(".photo-thumb[data-photo] .photo-open")[index];
  tile.focus();
  tile.click();
  await until(ui.settled(() => ui.$("#dialog.photo-viewer")?.open && ui.$(".photo-delete")));
  return tile;
}
async function confirmDelete(ui) {
  ui.$(".photo-delete").click();
  await until(() => ui.$("#background-dialog") && ui.$("#dialog").open && ui.$("#submit-dialog")?.textContent === "Delete");
  ui.$("#dialog-form").requestSubmit();
}

test("deleting the last shown photo while the folder still indexes keeps Preparing photos instead of No photos yet", async (t) => {
  const items = [photo("a.jpg", "20")];
  const deleted = new Set();
  const ui = await boot(t, {
    volumes: [{ ...base, id: "photos", name: "photos", gallery: true }],
    answers: {
      "/v1/gallery/delete": (args) => {
        deleted.add(args.body.path);
        return { paths: [args.body.path], rows: [{ path: args.body.path, rev: 2 }] };
      },
      "/v1/gallery?": () => ({ indexing: true, items: items.filter((item) => !deleted.has(item.path)), next: null, previous: null, days: {}, timeline: [], undated: { count: 0, videos: 0, rev: 0 } }),
      "/v1/gallery/preview": () => ({ data: "data:image/png;base64,AAAA" }),
      "/v1/gallery/info": () => ({}),
      "/v1/gallery/memories": () => ({ items: [] }),
      "/v1/gallery/periods": () => ({ periods: [] }),
    },
  });
  ui.$('.folder-card[data-id="photos"]').click();
  await until(ui.settled(() => ui.$(".photo-thumb[data-photo] .photo-open")));
  await openViewer(ui, 0);
  await confirmDelete(ui);
  await until(() => deleted.size && !ui.$(".photo-thumb[data-photo]"));
  await wait(40);
  assert.doesNotMatch(emptyText(ui), /No photos yet/);
});

test("double-clicking the photo in the viewer zooms it and a second double click shows it whole, and the next photo opens unzoomed", async (t) => {
  const ui = await viewerGallery(t, [photo("a.jpg", "20"), photo("b.jpg", "19")]);
  await openViewer(ui, 0);
  await until(() => ui.$("#dialog .photo-viewer-image img"));
  const frame = ui.$("#dialog .photo-viewer-image");
  const win = ui.w;
  ui.$("#dialog .photo-viewer-image img").dispatchEvent(new win.MouseEvent("dblclick", { bubbles: true, cancelable: true }));
  assert.ok(frame.classList.contains("zoomed"));
  assert.equal(frame.style.getPropertyValue("--photo-zoom"), "2.5");
  ui.$("#dialog .photo-viewer-image img").dispatchEvent(new win.MouseEvent("dblclick", { bubbles: true, cancelable: true }));
  assert.equal(frame.style.getPropertyValue("--photo-zoom"), "1");
  ui.$("#dialog .photo-viewer-image img").dispatchEvent(new win.MouseEvent("dblclick", { bubbles: true, cancelable: true }));
  ui.$(".photo-next").click();
  await until(ui.settled(() => ui.$("#dialog .photo-viewer-head h2")?.textContent === "b.jpg"));
  await until(() => ui.$("#dialog .photo-viewer-image img"));
  const last = ui.$("#dialog .photo-viewer-image");
  last.querySelector("img").dispatchEvent(new win.MouseEvent("dblclick", { bubbles: true, cancelable: true }));
  assert.equal(last.style.getPropertyValue("--photo-zoom"), "2.5");
  ui.$("#cancel-dialog").click();
  assert.equal(last.style.getPropertyValue("--photo-zoom"), "1", "closing unzooms first so the whole photo shrinks back into its tile");
  await until(ui.settled(() => !ui.$("#dialog").open));
  await openViewer(ui, 0);
  ui.$(".photo-next").click();
  await until(ui.settled(() => ui.$("#dialog .photo-viewer-head h2")?.textContent === "b.jpg"));
  assert.ok(!ui.$("#dialog .photo-viewer-image").classList.contains("zoomed"));
  assert.match(fs.readFileSync(new URL("../apps/desktop/src/style.css", import.meta.url), "utf8"), /\.photo-viewer-image img \{[^}]*transform: translate\(var\(--photo-x, 0px\), var\(--photo-y, 0px\)\) scale\(var\(--photo-zoom, 1\)\);/);
});

test("the viewer captions a photo with its date alone at the lower left, and shows nothing for a video or an undated photo", async (t) => {
  const info = () => ({ captured: "2026-09-12T18:42:00", location: { latitude: 41.3874, longitude: 2.1686 } });
  const ui = await viewerGallery(t, [photo("dated.jpg", "20"), { ...photo("clip.mp4", "19"), kind: "video" }, { ...photo("undated.jpg", "18"), date: "" }], { info });
  const title = () => ui.$("#dialog .photo-viewer-head h2").textContent;
  const caption = () => ui.$("#dialog .photo-viewer-caption").innerHTML;
  await openViewer(ui, 0);
  assert.equal(title(), "dated.jpg");
  assert.equal(caption(), "<p>September 20, 2026</p>");
  await until(ui.settled(() => !ui.$("#dialog .photo-info-body .scaffold-line")));
  assert.equal(caption(), "<p>September 20, 2026</p>");
  for (const name of ["clip.mp4", "undated.jpg"]) {
    ui.$(".photo-next").click();
    await until(ui.settled(() => title() === name));
    assert.equal(caption(), "");
  }
  const rule = /\.photo-viewer-caption \{[^}]*\}/.exec(style)[0];
  assert.doesNotMatch(rule, /align-items|text-align|justify/);
  assert.match(style, /\.photo-viewer-caption:empty,\s+\.photo-info-open \.photo-viewer-caption \{\s+display: none;/);
});

test("the photo viewer shows its own errors over the photo and its result notices above it", async (t) => {
  const ui = await viewerGallery(t, [photo("a.jpg", "20"), photo("b.jpg", "19"), photo("c.jpg", "18")]);
  await openViewer(ui, 0);
  const viewer = ui.$("#dialog.photo-viewer");
  await confirmDelete(ui);
  await until(ui.settled(() => ui.$("#dialog.photo-viewer")?.open && !ui.$("#background-dialog") && ui.$("#notice .notice-card") && ui.idle()));
  assert.equal(ui.$("#notice").parentElement, ui.$("#dialog.photo-viewer"), "a result notice is drawn inside the viewer, above the photo");
  assert.match(ui.$("#notice").textContent, /deleted/i);
  Object.assign(ui.status, { role: "replica", hubUnavailable: true, hub: "http://casa", hubId: "hub" });
  for (const poll of ui.polls) await poll();
  await until(ui.settled(() => ui.$(".photo-delete")?.getAttribute("aria-disabled") === "true"));
  ui.$(".photo-delete").click();
  const error = ui.$("#dialog.photo-viewer #dialog-error");
  await until(ui.settled(() => !error.hidden));
  assert.match(error.textContent, /hub/i, "the explanation is written inside the viewer");
  assert.match(style, /\.photo-viewer #dialog-error \{[^}]*position: absolute;[^}]*bottom: var\(--space-6\);/, "over the photo rather than below the window");
  ui.$("#cancel-dialog").click();
  await until(ui.settled(() => !viewer.open && ui.idle()));
  assert.equal(ui.$("#notice").parentElement, ui.$("main"), "closing the viewer puts the notices back");
});

test("deleting the only photo from the viewer closes the viewer once the confirmation leaves, and focus lands in the gallery", async (t) => {
  const ui = await viewerGallery(t, [photo("solo.jpg", "20")]);
  await openViewer(ui, 0);
  await confirmDelete(ui);
  await until(ui.settled(() => !ui.$("#dialog")?.open && !ui.$("#background-dialog") && ui.idle()));
  assert.equal(ui.$$("dialog.photo-viewer[open]").length, 0, "the viewer never stays on the deleted photo");
  assert.notEqual(ui.w.document.activeElement, ui.w.document.body, "focus is not dropped on the page");
  assert.ok(ui.$("#content").contains(ui.w.document.activeElement));
});

test("after deleting inside the viewer, closing it returns focus to the photo it shows", async (t) => {
  const ui = await viewerGallery(t, [photo("a.jpg", "21"), photo("b.jpg", "20")]);
  await openViewer(ui, 0);
  await confirmDelete(ui);
  await until(ui.settled(() => ui.$("#dialog.photo-viewer")?.open && !ui.$("#background-dialog") && ui.$$(".photo-thumb[data-photo] .photo-open").length === 1 && ui.idle()));
  ui.$("#cancel-dialog").click();
  await until(ui.settled(() => !ui.$("#dialog").open));
  const left = ui.$$(".photo-thumb[data-photo] .photo-open");
  assert.equal(left.length, 1);
  assert.equal(ui.w.document.activeElement, left[0]);
});

test("a layered confirmation that closes asynchronously returns focus to the viewer control that opened it", async (t) => {
  const ui = await viewerGallery(t, [photo("a.jpg", "21"), photo("b.jpg", "20")], { asyncClose: true });
  await openViewer(ui, 0);
  ui.$(".photo-delete").focus();
  ui.$(".photo-delete").click();
  await until(() => ui.$("#background-dialog") && ui.$("#dialog").open && ui.$("#submit-dialog")?.textContent === "Delete");
  ui.$("#cancel-dialog").focus();
  ui.$("#cancel-dialog").click();
  await until(ui.settled(() => !ui.$("#background-dialog")));
  await wait(20);
  assert.equal(ui.w.document.activeElement, ui.$(".photo-delete"));
  assert.ok(ui.$("#dialog.photo-viewer").open);
});

const file = (path, directory = false) => ({ path, name: path.split("/").pop(), hash: directory ? "" : `h-${path}`, size: 1, rev: 1, ...(directory ? { directory: 1, files: 1 } : {}) });
function browseAnswer(listings) {
  return (args) => ({ entries: listings[new URL(args.route, "http://x").searchParams.get("prefix") || ""] || [], next: null });
}

test("moving between listings of one folder never leaves ghosts of the previous listing", async (t) => {
  const listings = { "": [file("a", true), file("x.txt"), file("y.txt")], a: [file("a/1.txt")] };
  const ui = await boot(t, {
    answers: {
      "/v1/browse": browseAnswer(listings),
      "/v1/activity": () => ({ versions: [{ volume: "documents", path: "x.txt", rev: 3, hash: "h3", size: 1, created: new Date().toISOString(), author: "hub" }], next: null }),
    },
  });
  ui.$('.folder-card[data-id="documents"]').click();
  await until(() => ui.$$(".browser-file-row").length === 3 && ui.idle());
  await wait(60);
  ui.$('.browser-file-row[data-action="browse-directory"]').click();
  await until(() => ui.$$(".browser-file-row:not(.row-leaving)").length === 1 && ui.idle());
  await wait(60);
  assert.equal(ui.$(".row-leaving"), null, "a subfolder is a new listing");
  ui.$('.folder-breadcrumb [data-action="browse-directory"]').click();
  await until(() => ui.$$(".browser-file-row:not(.row-leaving)").length === 3 && ui.idle());
  await wait(60);
  assert.equal(ui.$(".row-leaving"), null, "so is the breadcrumb's parent");
  ui.$('[data-action="folder-tab"][data-id="recent"]').click();
  await until(() => ui.$("#content .history-row") && ui.idle());
  await wait(60);
  assert.equal(ui.$(".row-leaving"), null, "and Recent");
});

test("a row that leaves while the page's scroll is not yet restored fades where it was in its list", async (t) => {
  const listings = { "": [file("p1.txt"), file("p2.txt"), file("p3.txt"), file("p4.txt")] };
  const ui = await boot(t, { answers: { "/v1/browse": browseAnswer(listings) } });
  const { w } = ui;
  const scrolls = new WeakMap();
  Object.defineProperty(w.HTMLElement.prototype, "scrollTop", { configurable: true, get() { return scrolls.get(this) || 0; }, set() {} });
  const flat = w.HTMLElement.prototype.getBoundingClientRect;
  w.HTMLElement.prototype.getBoundingClientRect = function () {
    const rect = flat.call(this);
    const page = this.parentElement?.closest(".page");
    const shift = page ? page.scrollTop : 0;
    return { ...rect, top: rect.top - shift, bottom: rect.bottom - shift, y: rect.y - shift };
  };
  Object.defineProperty(w.document, "hidden", { configurable: true, get: () => false });
  ui.$('.folder-card[data-id="documents"]').click();
  await until(() => ui.$$(".browser-file-row").length === 4 && ui.idle());
  await wait(60);
  scrolls.set(ui.$("#content .page"), 400);
  ui.$("#content .page").append(w.document.createElement("i"));
  await wait(60);
  const index = [...ui.$('.browser-file-row[data-name="p3.txt"]').parentElement.children].indexOf(ui.$('.browser-file-row[data-name="p3.txt"]'));
  listings[""] = listings[""].filter((row) => row.path !== "p3.txt");
  ui.status.volumes[0] = { ...ui.status.volumes[0], files: 19 };
  for (const poll of ui.polls) await poll();
  await until(() => ui.$(".row-leaving") && ui.idle());
  const ghost = ui.$(".row-leaving");
  assert.equal(ghost.dataset.name, "p3.txt");
  const list = ghost.parentElement.getBoundingClientRect();
  assert.equal(ghost.style.getPropertyValue("--ghost-y"), `${index * 50 - list.top}px`, "measured in its list, so it scrolls with the rows");
  assert.match(style, /:has\(> \.row-leaving\) \{\s*position: relative;\s*\}\s*\.row-leaving \{\s*position: absolute;/);
});

test("stepping through photos asks for metadata only once the viewer rests on one", async (t) => {
  const asked = [];
  const info = (args) => {
    asked.push(new URLSearchParams(args.route.split("?")[1]).get("path"));
    return {};
  };
  const ui = await viewerGallery(t, [photo("a.jpg", "20"), photo("b.jpg", "19"), photo("c.jpg", "18")], { info });
  await openViewer(ui, 0);
  ui.$(".photo-next").click();
  await until(ui.settled(() => ui.$("#dialog .photo-viewer-head h2")?.textContent === "b.jpg"));
  ui.$(".photo-next").click();
  await until(ui.settled(() => ui.$("#dialog .photo-viewer-head h2")?.textContent === "c.jpg"));
  await until(() => asked.includes("c.jpg"));
  assert.deepEqual(asked, ["c.jpg"]);
});
