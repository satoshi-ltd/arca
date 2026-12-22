import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { JSDOM } from "jsdom";

const source = (name) => fs.readFileSync(new URL(`../apps/desktop/src/${name}`, import.meta.url), "utf8");
const html = source("index.html");
const script = [
  source("gallery-timeline-layout.js").replace(/export /g, ""),
  source("photo-zoom.js").replace(/export /g, ""),
  source("file-icons.js").replace(/export /g, ""),
  source("music-library.js").replace(/export /g, ""),
  source("favorite-order.js").replace(/export /g, ""),
  source("clock-time.js").replace(/export /g, ""),
  source("notice-contract.js").replace(/export /g, ""),
  source("app.js")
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

async function boot(t, status, answers = {}) {
  const dom = new JSDOM(html, { runScripts: "outside-only", url: "http://tauri.localhost" });
  const w = dom.window;
  const pending = new Set();
  t.after(async () => {
    do {
      await Promise.allSettled([...pending]);
      await new Promise((resolve) => setTimeout(resolve, 50));
    } while (pending.size || w.document.body?.getAttribute("aria-busy") === "true");
    dom.window.close();
  });
  w.setInterval = () => 0;
  w.__TAURI__ = {
    core: {
      invoke: (command, args) => {
        const request = (async () => {
          if (command === "bootstrap") return { setup: false, status };
          if (command !== "api") return {};
          if (args.route === "/v1/status") return status;
          if (args.route === "/v1/favorites") return { favorites: [] };
          for (const [prefix, answer] of Object.entries(answers)) if (args.route.startsWith(prefix)) return answer(args);
          return {};
        })();
        pending.add(request);
        request.finally(() => pending.delete(request));
        return request;
      },
    },
    event: { listen: async () => () => {}, emit: async () => {} },
  };
  w.eval(`(async()=>{${script}\n})()`);
  return w;
}

const base = { selected: 1, sync: { state: "synced", lastCompleted: new Date().toISOString() }, conflicts: 0, files: 20, bytes: 2048 };
const hub = (volumes, extra = {}) => ({ id: "hub", name: "Casa", role: "hub", phase: "idle", hub: "", volumes, ...extra });

test("a folder row's state tints its tile, leads its subtitle and drops the pill; only progress draws a ring", async (t) => {
  const w = await boot(
    t,
    hub([
      { ...base, id: "docs", name: "documents", conflicts: 2 },
      { ...base, id: "scans", name: "scans", sync: { state: "error", error: "EACCES: permission denied" } },
      { ...base, id: "projects", name: "projects", path: "/Volumes/Archive/projects", sync: { state: "error", error: "ENOENT: no such file" } },
      { ...base, id: "music", name: "music", music: true, sync: { state: "idle" } },
      { ...base, id: "backups", name: "backups" },
    ]),
  );
  const row = (id) => w.document.querySelector(`.folder-card[data-id="${id}"]`);
  await until(() => row("backups"));
  const docs = row("docs");
  assert.ok(docs.querySelector(".home-lead > .tile.large.wa"));
  assert.equal(docs.querySelector(".home-ring"), null);
  assert.equal(docs.querySelector(".meta").textContent, "2 conflicts · 20 files · 2.0 KB");
  assert.ok(docs.querySelector(".meta .state-word.state-wa"));
  assert.ok(docs.querySelector('[data-action="folder-conflicts"]'), "Review stays");
  const scans = row("scans");
  assert.ok(scans.querySelector(".home-lead > .tile.large.er"));
  assert.equal(scans.querySelector(".meta").textContent, "Needs attention · EACCES: permission denied");
  assert.ok(scans.querySelector(".meta .state-word.state-er"));
  const projects = row("projects");
  assert.equal(projects.querySelector(".meta").textContent, "Path missing · /Volumes/Archive/projects");
  assert.ok(projects.querySelector('[data-action="locate-folder"]'));
  assert.match(projects.querySelector(".row-main").getAttribute("aria-label"), /, Path missing$/);
  const music = row("music");
  assert.equal(music.querySelector(".tile.wa, .tile.er, .tile.id"), null, "a folder that never synced keeps the normal tile");
  assert.equal(music.querySelector(".meta").textContent, "Not synced yet · 20 files · 2.0 KB");
  assert.equal(row("backups").querySelector(".meta").textContent, "20 files · 2.0 KB");
  assert.equal(w.document.querySelector(".folder-card .pill"), null, "no folder row carries a state pill");
  const app = source("app.js");
  assert.match(app, /if \(status\.phase === "paused"\) return \["Paused", "id", "pause"\];/);
  assert.match(app, /if \(status\.hubUnavailable\) return \["Offline", "id", "wifi-off"\];/);
  const css = source("style.css");
  assert.match(css, /\n\.tile\.wa,\n\.row-preview\.wa \{\s*background: var\(--waBg\);\s*color: var\(--waFg\);/);
  assert.match(css, /\n\.tile\.er,\n\.row-preview\.er \{\s*background: var\(--erBg\);\s*color: var\(--erFg\);/);
  assert.match(css, /\n\.tile\.id,\n\.row-preview\.id \{\s*background: var\(--idBg\);\s*color: var\(--idFg\);/);
  assert.doesNotMatch(css, /home-conflict|\.history-row\.conflict > \.icon/);
});

test("a folder names its state from folder-level errors only; isolated file issues read as a count", async (t) => {
  const failing = (id, error) => ({ ...base, id, name: id, path: `/data/${id}`, sync: { state: "error", error } });
  const w = await boot(
    t,
    hub([
      failing("one", "Could not sync 1 file: notes/missing-chapter.md: ENOENT: no such file or directory, open 'notes/missing-chapter.md'"),
      failing("many", "Could not sync 3 files: a.txt: ENOENT: gone; b.txt: EACCES: denied; c.txt: EBUSY: busy"),
      failing("write", "Could not write 2 files to this folder: x/missing.png: ENOSPC: no space left on device; y.png: ENOENT"),
      failing("read", "Could not read 1 file in this folder: locked.docx: EBUSY: resource busy or locked"),
      failing("both", "Could not read 1 file in this folder: locked.docx: EBUSY: busy; Could not sync 2 files: a.txt: ENOENT: gone; b.txt: EACCES: denied"),
      failing("root", "ENOENT: no such file or directory, scandir '/data/root'"),
      failing("marker", "Volume unavailable or marker missing; synchronization stopped"),
      failing("full", "ENOSPC: no space left on device, write"),
      failing("other", "The file missing.txt is locked"),
    ]),
  );
  const row = (id) => w.document.querySelector(`.folder-card[data-id="${id}"]`);
  await until(() => row("other"));
  const word = (id) => (row(id).querySelector(".row-main[role=button]") || row(id)).getAttribute("aria-label").split(", ").pop();
  assert.equal(word("one"), "Could not sync 1 file");
  assert.equal(word("many"), "Could not sync 3 files");
  assert.equal(word("write"), "Could not sync 2 files");
  assert.equal(word("read"), "Could not sync 1 file");
  assert.equal(word("both"), "Could not sync 3 files");
  assert.equal(row("one").querySelector('[data-action="locate-folder"]'), null, "a file issue never offers Locate…");
  assert.equal(word("root"), "Path missing");
  assert.ok(row("root").querySelector('[data-action="locate-folder"]'));
  assert.equal(word("marker"), "Path missing");
  assert.equal(word("full"), "Disk full");
  assert.equal(word("other"), "Needs attention");
});

test("a paused hub draws every folder on a neutral tile with its kind glyph and the word Paused", async (t) => {
  const w = await boot(t, hub([{ ...base, id: "photos", name: "photos", gallery: true }], { phase: "paused" }));
  await until(() => w.document.querySelector('.folder-card[data-id="photos"]'));
  const row = w.document.querySelector('.folder-card[data-id="photos"]');
  assert.ok(row.querySelector(".home-lead > .tile.large.id"));
  assert.ok(!row.querySelector('[data-icon="pause"]'), "the kind glyph stays");
  assert.equal(row.querySelector(".meta").textContent, "Paused · 20 files · 2.0 KB");
  assert.equal(row.querySelector(".meta .state-word").className, "state-word");
});

test("history tints conflict and deleted previews behind their glyph", async (t) => {
  const ago = new Date(Date.now() - 60000).toISOString();
  const versions = [
    { rev: 3, volume: "docs", path: "brief.conflict-fold-9f3a.md", created: ago, author: "fold", deleted: 0, hash: "a" },
    { rev: 2, volume: "docs", path: "old-plan.md", created: ago, author: "mac", deleted: 1 },
    { rev: 1, volume: "docs", path: "notes.md", created: ago, author: "mac", deleted: 0, hash: "b" },
  ];
  const w = await boot(t, hub([{ ...base, id: "docs", name: "documents" }]), { "/v1/activity": () => ({ versions, next: null }) });
  await until(() => w.document.querySelector(".folder-card"));
  w.document.querySelector('[data-view="history"]').click();
  await until(() => w.document.querySelectorAll(".history-row").length === 3);
  const [conflict, deleted, plain] = w.document.querySelectorAll(".history-row");
  assert.ok(conflict.querySelector(".row-preview.wa"));
  assert.ok(deleted.querySelector(".row-preview.id"));
  assert.equal(plain.querySelector(".row-preview"), null);
});

test("no control carries a native title: hinted buttons rely on the shared tooltip alone", () => {
  for (const name of ["app.js", "index.html", "tray.js"]) {
    const text = source(name);
    assert.doesNotMatch(text, /<button\b[^>]*\stitle=/, `${name} has no button with title=`);
    assert.doesNotMatch(text, /<[a-z]+\b[^>]*\b(data-tooltip|aria-label)="[^"]*"[^>]*\stitle=|<[a-z]+\b[^>]*\stitle="[^"]*"[^>]*\bdata-tooltip=/, `${name} pairs no title with a tooltip`);
    assert.doesNotMatch(text, /<span class="mono" title=/);
  }
  assert.match(source("app.js"), /\$\("\.photo-info-toggle"\)\.dataset\.tooltip = "Info";/);
});

test("a control that cannot act now is dimmed and never takes the press fill", () => {
  const css = source("style.css");
  const press = [...css.matchAll(/(?:^|\n)([^{}@]+)\{([^}]*)\}/g)].filter(([, , body]) => /background: var\(--press\)|opacity: 0\.85/.test(body));
  const selectors = press.flatMap(([, list]) => list.split(",").map((one) => one.trim()));
  for (const selector of selectors.filter((one) => /^(:not\(\[aria-disabled="true"\]\))?\.(secondary|icon-button|primary|history-row)|menu-items button/.test(one)))
    assert.match(selector, /:not\(\[aria-disabled="true"\]\)/, selector);
  assert.match(css, /button:disabled,\s*button\[aria-disabled="true"\],\s*\.history-row\[aria-disabled="true"\] \{\s*opacity: 0\.5;/);
});

test("an empty state's 40 px arch uses the small drawing", async () => {
  const { brandDrawing } = await import("../packages/core/brand-mark.js");
  const app = source("app.js");
  const helpers = app.slice(app.indexOf("const brandArch = () =>"), app.indexOf("const brandDraw ="));
  const pick = app.slice(app.indexOf("function empty("), app.indexOf("\n}\n", app.indexOf("function empty(")) + 2);
  const run = new Function("icon", `${helpers}\n${pick}\nreturn empty("This folder is empty", "", "", "arca");`);
  const markup = run((name) => `<span data-icon="${name}"></span>`);
  const size = Number(/\.empty > \.brand-arch \{\s*width: (\d+)px;/.exec(source("style.css"))[1]);
  const drawing = brandDrawing(size);
  assert.equal(drawing, brandDrawing(40));
  assert.ok(markup.includes(`d="${drawing.arch}"`), "the arch is the drawing for its size");
  assert.ok(markup.includes(`<path d="${drawing.door}"/>`));
});

test("a replica checking its hub after a launch says so in the sidebar, without the busy animation", async (t) => {
  const last = new Date(Date.now() - 3600000).toISOString();
  const w = await boot(t, {
    id: "mac",
    name: "macbook-pro",
    role: "replica",
    phase: "checking",
    hub: "http://casa:17831",
    hubName: "casa",
    lastSync: last,
    volumes: [{ ...base, id: "docs", name: "documents", sync: { state: "pending", lastCompleted: last } }],
  }, { "/v1/remote": () => ({ volumes: [] }) });
  const q = (selector) => w.document.querySelector(selector);
  await until(() => q('.folder-card[data-id="docs"]') && q("#connection")?.textContent);
  assert.equal(q("#connection").textContent, "Checking hub…");
  assert.equal(q("#connection").className, "id");
  assert.equal(q("#connection .busy-grid"), null);
  assert.match(q("#last-sync").textContent, /^Last sync /);
  assert.equal(q("#last-sync").hidden, false);
  assert.equal(q(".sidebar .brand-mark")?.classList.contains("is-busy") ?? false, false);
  const app = source("app.js");
  assert.equal(app.split("Checking hub…").length - 1, 1, "one definition of the words");
  assert.equal(app.split("checking: CHECKING_HUB,").length - 1, 1, "the sidebar card owns it; Devices rows carry no sync state");
});

test("a timed pause leads the status card's second line with its end, and names it in the card and the rail tooltip", async (t) => {
  const last = new Date(Date.now() - 120000).toISOString();
  const clock = (value) => new Date(value).toLocaleTimeString("en", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const replica = (pauseUntil) => ({
    id: "mac",
    name: "macbook-pro",
    role: "replica",
    phase: "paused",
    pauseUntil,
    hub: "http://casa:17831",
    hubName: "casa",
    lastSync: last,
    volumes: [{ ...base, id: "docs", name: "documents" }],
  });
  const open = async (pauseUntil) => {
    const w = await boot(t, replica(pauseUntil), { "/v1/remote": () => ({ volumes: [] }) });
    const q = (selector) => w.document.querySelector(selector);
    await until(() => q("#connection")?.textContent === "Paused" && !q("#status-device").hidden);
    return q;
  };
  const end = new Date();
  end.setHours(23, 59, 0, 0);
  const timed = await open(end.getTime());
  assert.equal(timed("#last-sync").textContent, "Until 23:59 · last sync 2 min ago");
  assert.equal(timed("#last-sync").hidden, false);
  assert.equal(timed("#last-sync").title, "Until 23:59 · last sync 2 min ago", "the tooltip reads the whole line");
  assert.equal(timed("#last-sync").dataset.prefix, "Until 23:59 · last sync ");
  assert.equal(timed(".status-card").getAttribute("aria-label"), "macbook-pro, Paused until 23:59");
  assert.equal(timed("#status-device").title, "macbook-pro · Paused until 23:59");
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(8, 0, 0, 0);
  const day = tomorrow.toLocaleDateString("en", { weekday: "short" });
  const later = await open(tomorrow.getTime());
  assert.equal(later("#last-sync").textContent, `Until ${day} ${clock(tomorrow)} · last sync 2 min ago`);
  assert.equal(later(".status-card").getAttribute("aria-label"), `macbook-pro, Paused until ${day} 08:00`);
  const forever = await open(null);
  assert.equal(forever("#last-sync").textContent, "Last sync 2 min ago");
  assert.equal(forever("#last-sync").title, "Last sync 2 min ago");
  assert.equal(forever(".status-card").getAttribute("aria-label"), "macbook-pro, Paused");
  assert.equal(forever("#status-device").title, "macbook-pro · Paused");
});

test("the end of a pause shows the day only when it is not today, and the tray shares the clock", async () => {
  const { clockTime, pauseEnd } = await import("../apps/desktop/src/clock-time.js");
  const now = new Date(2026, 10, 12, 10, 0);
  assert.equal(pauseEnd(new Date(2026, 10, 12, 15, 30).getTime(), now), "15:30");
  assert.equal(pauseEnd(new Date(2026, 10, 13, 8, 0).getTime(), now), "Fri 08:00");
  assert.equal(clockTime(new Date(2026, 10, 12, 7, 5)), "07:05");
  assert.match(source("tray.js"), /^import \{ dayTime, pauseEnd \} from "\.\/clock-time\.js";/);
  assert.doesNotMatch(source("app.js"), /const clockTime =/);
  const css = source("style.css").replace(/\r\n/g, "\n");
  assert.match(css, /\n#last-sync \{\s*grid-column: 1 \/ -1;\s*min-width: 0;\s*white-space: nowrap;\s*overflow: hidden;\s*text-overflow: ellipsis;\s*\}/, "the second line is one line on a wide window");
  assert.match(css, /\n@media \(max-width: 760px\) \{\s*#last-sync \{\s*white-space: normal;\s*\}\s*\}/, "and wraps again under 760 px, through the one narrow query");
});

function stoppedBoot(t, { upAfter = Infinity, stopped = "", startError = "", hold = false } = {}) {
  const dom = new JSDOM(html, { runScripts: "outside-only", url: "http://tauri.localhost" });
  const w = dom.window;
  t.after(() => w.close());
  w.setInterval = () => 0;
  const ticks = [];
  const timeout = w.setTimeout.bind(w);
  w.setTimeout = (work, ms, ...rest) => (ms === 1000 ? ticks.push(() => work(...rest)) : timeout(work, ms, ...rest));
  let probes = 0;
  let started = false;
  const status = hub([{ ...base, id: "docs", name: "documents" }]);
  w.__TAURI__ = {
    core: {
      invoke: async (command, args) => {
        if (command === "bootstrap") return { setup: false, stopped: true, ...(stopped ? { error: stopped } : {}) };
        if (command === "start_daemon" && startError) throw new Error(startError);
        if (command === "start_daemon") started = true;
        if (command !== "api") return {};
        if (args.route === "/v1/status" && hold && !started) throw "The daemon is unavailable. Use Start service.";
        if (args.route === "/v1/status" && ++probes <= upAfter) throw "The daemon is unavailable. Use Start service.";
        if (args.route === "/v1/status") return status;
        if (args.route === "/v1/favorites") return { favorites: [] };
        return {};
      },
    },
    event: { listen: async () => () => {}, emit: async () => {} },
  };
  w.eval(`(async()=>{${script}\n})()`);
  const tick = async () => {
    await until(() => ticks.length);
    ticks.shift()();
    await new Promise((resolve) => timeout(resolve, 5));
  };
  return { w, tick, probes: () => probes, pendingTicks: () => ticks.length };
}

test("a launch with the service not yet answering shows the launch mark with Starting… and no sidebar", async (t) => {
  const { w, probes } = stoppedBoot(t);
  const q = (selector) => w.document.querySelector(selector);
  await until(() => q("#content .launch-mark p"));
  assert.equal(q("#content .launch-mark p").textContent, "Starting…");
  assert.ok(w.document.body.classList.contains("starting-mode"));
  assert.doesNotMatch(q("#content").textContent, /Service stopped/);
  assert.equal(q('#content [data-action="start"]'), null);
  assert.equal(probes(), 0);
  assert.match(source("style.css"), /\.starting-mode \.sidebar \{\s*display: none;/);
});

test("a service that starts listening within fifteen seconds replaces the starting state without a click", async (t) => {
  const { w, tick, probes } = stoppedBoot(t, { upAfter: 2 });
  const q = (selector) => w.document.querySelector(selector);
  await until(() => q("#content .launch-mark p"));
  for (let i = 0; i < 2; i++) {
    await tick();
    assert.match(q("#content .launch-mark p").textContent, /Starting…/, `still starting after ${i + 1} s`);
  }
  await tick();
  await until(() => q('.folder-card[data-id="docs"]'));
  assert.equal(probes(), 3);
  assert.notEqual(q("#connection").textContent, "Service stopped");
  assert.equal(w.document.body.classList.contains("starting-mode"), false);
});

test("the quiet launch probe stops after fifteen seconds and then shows Service stopped", async (t) => {
  const { w, tick, probes, pendingTicks } = stoppedBoot(t);
  const q = (selector) => w.document.querySelector(selector);
  for (let i = 0; i < 15; i++) await tick();
  assert.equal(probes(), 15);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(pendingTicks(), 0);
  assert.match(q("#content").textContent, /Service stopped/);
  assert.ok(q('#content [data-action="start"]'));
  assert.equal(w.document.body.classList.contains("starting-mode"), false);
});

test("pressing Start service shows the starting state, then the error line when the start fails", async (t) => {
  const { w } = stoppedBoot(t, { stopped: "Could not reach the service.", startError: "Port 17831 is in use." });
  const q = (selector) => w.document.querySelector(selector);
  await until(() => q('#content [data-action="start"]'));
  q('#content [data-action="start"]').click();
  await until(() => /Port 17831 is in use\./.test(q("#content").textContent));
  assert.match(q("#content").textContent, /Service stopped/);
  assert.ok(q('#content [data-action="start"]'));
});

test("pressing Start service shows Starting… until the probe succeeds", async (t) => {
  const { w, tick } = stoppedBoot(t, { stopped: "Stopped.", upAfter: 0, hold: true });
  const q = (selector) => w.document.querySelector(selector);
  await until(() => q('#content [data-action="start"]'));
  q('#content [data-action="start"]').click();
  await until(() => q("#content .launch-mark p"));
  await tick();
  await until(() => q('.folder-card[data-id="docs"]'));
});

test("a folder card with an inline action is a plain article that opens from its name and tile; others stay one button", async (t) => {
  const w = await boot(
    t,
    hub([
      { ...base, id: "docs", name: "documents", conflicts: 2 },
      { ...base, id: "lost", name: "lost", path: "/data/lost", sync: { state: "error", error: "ENOENT: no such file or directory, scandir '/data/lost'" } },
      { ...base, id: "plain", name: "plain" },
    ]),
  );
  const row = (id) => w.document.querySelector(`.folder-card[data-id="${id}"]`);
  await until(() => row("plain"));
  for (const id of ["docs", "lost"]) {
    const card = row(id);
    assert.equal(card.getAttribute("role"), null);
    assert.equal(card.getAttribute("tabindex"), null);
    assert.equal(card.dataset.action, undefined);
    assert.equal(card.querySelector(".row-main").getAttribute("role"), "button");
    assert.equal(card.querySelector(".row-main").dataset.action, "folder-detail");
    assert.equal(card.querySelector(".home-lead").dataset.action, "folder-detail");
    assert.equal(card.querySelector(".secondary.small-button").closest("[role=button]"), null, "the inner button is its own control");
  }
  const plain = row("plain");
  assert.equal(plain.getAttribute("role"), "button");
  assert.equal(plain.dataset.action, "folder-detail");
  assert.equal(plain.querySelector(".row-main").getAttribute("role"), null);
});

test("the folder status line carries its full text as a tooltip and puts the byte figure before the path", async (t) => {
  const progress = { volume: "docs", stage: "upload", direction: "upload", path: "a/very/long/path/to/a/file.bin", filesDone: 1, filesTotal: 4, sizeDone: 1024, sizeTotal: 4096, bytesDone: 512, bytesTotal: 2048 };
  const w = await boot(t, hub([{ ...base, id: "docs", name: "documents" }], { progress, phase: "syncing" }));
  const card = () => w.document.querySelector('.folder-card[data-id="docs"]');
  await until(() => card());
  const meta = card().querySelector(".meta");
  assert.equal(meta.dataset.tooltip, meta.textContent);
  assert.ok(meta.textContent.indexOf("512 B / 2.0 KB") < meta.textContent.indexOf("a/very/long/path"));
});

test("the update card sets its mark beside the heading: the download icon while available, the busy mark while installing", () => {
  const card = new JSDOM(html).window.document.querySelector("#update-card");
  assert.equal(card.firstElementChild.className, "update-mark");
  assert.ok(card.querySelector(".update-mark .busy-grid") && card.querySelector('.update-mark [data-icon="download"]'));
  assert.equal(card.querySelector(".hint"), null);
  const css = source("style.css");
  assert.match(css, /\.update-card \{[^}]*grid-template-columns: auto 1fr;/);
  assert.match(css, /\.update-card\[aria-busy="true"\] \.update-mark > svg,\n\.update-card:not\(\[aria-busy="true"\]\) \.update-mark > \.busy-grid \{\n  display: none;/);
  assert.match(css, /\.update-card button \{\n  grid-column: 1 \/ -1;/);
});

test("fields and dialog buttons take --control-height from the base rules, with no per-context vertical padding", () => {
  const css = source("style.css");
  const rule = (selector) =>
    [...css.matchAll(new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{([^}]*)\\}`, "g"))].map((m) => m[1]).join("\n");
  assert.match(rule(':where(input:not([type="checkbox"], [type="radio"], [type="range"]), select)'), /min-height: var\(--control-height\);/);
  assert.match(rule("input,\nselect,\ntextarea"), /padding: 0 var\(--space-3\);/);
  assert.match(rule("textarea"), /padding: var\(--space-2\) var\(--space-3\);/);
  assert.match(rule(".field-with-icon"), /min-height: var\(--control-height\);/);
  assert.match(rule(".field-with-icon input"), /min-height: 0;\n  padding: 0;/);
  assert.match(rule(".field-with-icon > .field-picker"), /min-height: 0;/);
  assert.match(rule(".dialog-actions > button"), /padding: 0 var\(--space-4\);/);
  assert.doesNotMatch(rule(".dialog-actions > button"), /padding: [1-9]/);
  assert.match(rule(".setting-row input"), /padding: 0 var\(--space-3\);/);
});

test("device rows let the name take the free space and fold their cells into the device line in a 581 to 840 px list", () => {
  const css = source("style.css");
  assert.match(css, /\.device-row\.device-entry > \.row-main \{\n  flex: 1 1 160px;\n  min-width: 160px;\n  max-width: none;/);
  assert.match(css, /\.device-cell\.device-seen \{\n  width: 160px;/);
  const tier = css.slice(css.indexOf("@container (min-width: 581px) and (max-width: 840px) {"), css.indexOf("@container (max-width: 580px) {"));
  assert.ok(tier.length > 100, "the middle tier exists before the compact one");
  assert.match(tier, /\.device-row\.device-entry \{\n    display: grid;/);
  assert.match(tier, /\.device-row\.device-entry > \.tile,\n  \.device-row\.device-entry > \.device-end \{\n    grid-row: 1 \/ span 2;/);
  assert.match(tier, /\.device-row\.device-entry > \.row-main \{\n    display: contents;/);
  assert.match(tier, /\.device-row\.device-entry > \.device-cells \{[^}]*overflow: hidden;\n    text-overflow: ellipsis;\n    white-space: nowrap;/);
  assert.match(tier, /\.device-cells \.device-version:not\(:empty\)::before,[^{]*\.device-cells \.device-seen:not\(:empty\)::before \{\n    content: "·";/);
});

test("folded device lines drop the leading dot without segments, path pickers fit the field, and detected devices show v only for a real version", () => {
  const css = source("style.css");
  assert.match(css, /\.device-row\.device-entry:has\(\.device-segs:empty\) \.device-cells \.device-version::before \{\n    content: none;/);
  assert.match(css, /\.field-with-icon > \.field-picker \{\n  align-self: stretch;\n  height: auto;\n  min-height: 0;/);
  const app = source("app.js");
  assert.match(app, /\/\^\\d\/\.test\(p\.arca\.version \|\| ""\) \? ` · v\$\{escape\(p\.arca\.version\)\}` : ""/);
  const tray = source("tray.js");
  assert.doesNotMatch(tray.slice(tray.indexOf("function updateRow()"), tray.indexOf("function draw()")), /<small>/);
});

test("the desktop window opens wide enough for the Devices list to show its columns", () => {
  const tokens = source("tokens.css");
  const conf = JSON.parse(fs.readFileSync(new URL("../apps/desktop/src-tauri/tauri.conf.json", import.meta.url), "utf8"));
  const px = (name) => Number(new RegExp(`${name}: (\\d+)px;`).exec(tokens)[1]);
  const list = conf.app.windows[0].width - px("--sidebar-width") - 2 * px("--space-6") - 16;
  assert.ok(list > 840, `the list is ${list} px at the default window width`);
});

test("the status card names open conflicts by their count, whole, and every state label fits beside the two controls", async (t) => {
  const idle = (volumes) => ({ id: "mac", name: "macbook-pro", role: "replica", phase: "idle", hub: "http://casa:17831", hubName: "casa", lastSync: new Date().toISOString(), volumes });
  const open = async (volumes) => {
    const w = await boot(t, idle(volumes), { "/v1/remote": () => ({ volumes: [] }) });
    await until(() => w.document.querySelector("#connection")?.textContent && !w.document.querySelector("#status-device").hidden);
    return w.document;
  };
  assert.equal((await open([{ ...base, id: "a", name: "a", conflicts: 1 }])).querySelector("#connection").textContent, "1 conflict");
  const several = await open([{ ...base, id: "a", name: "a", conflicts: 2 }, { ...base, id: "b", name: "b", conflicts: 3 }]);
  assert.equal(several.querySelector("#connection").textContent, "5 conflicts");
  assert.equal(several.querySelector("#connection").className, "wa");
  const shell = source("app.js");
  const labels = [...shell.slice(shell.indexOf("function updateShell()"), shell.indexOf('const connection = $("#connection");')).matchAll(/\["([A-Z][^"]+)", "(?:id|ok|wa|er|sy)"/g)].map((match) => match[1]);
  assert.ok(labels.length >= 8, `found the state labels: ${labels}`);
  for (const label of [...labels, "99 conflicts"]) assert.ok(label.length <= 17, `“${label}” fits the room the 240 px card leaves beside Pause and Sync now`);
});

test("the status card draws its backup line only while a full backup is on or a hub holds reports", async (t) => {
  const device = (backup) => ({ id: "mac", name: "macbook-pro", role: "replica", phase: "idle", hub: "http://casa:17831", hubName: "casa", lastSync: new Date().toISOString(), backup, volumes: [{ ...base, id: "docs", name: "docs" }] });
  const line = async (status) => {
    const w = await boot(t, status, { "/v1/remote": () => ({ volumes: [] }) });
    await until(() => w.document.querySelector("#connection")?.textContent && !w.document.querySelector("#status-device").hidden);
    return w.document.querySelector("#backup-summary");
  };
  const off = await line(device({ enabled: false }));
  assert.equal(off.hidden, true, "no backup, no line");
  assert.equal(off.textContent, "");
  const on = await line(device({ enabled: true, lastSync: new Date().toISOString() }));
  assert.equal(on.hidden, false);
  assert.equal(on.textContent.trim(), "Full backup enabled");
  assert.equal((await line(device({ enabled: true, error: "disk full" }))).textContent.trim(), "Full backup needs attention");
  const hubStatus = (devices) => ({ id: "hub", name: "Casa", role: "hub", phase: "idle", hub: "", lastSync: new Date().toISOString(), devices, volumes: [{ ...base, id: "docs", name: "docs" }] });
  assert.equal((await line(hubStatus([]))).hidden, true, "a hub nobody backs up to draws no line");
  const reported = await line(hubStatus([{ id: "nas", name: "nas", role: "replica", backup_enabled: 1, backup_updated: new Date().toISOString(), revoked: 0 }]));
  assert.equal(reported.textContent.trim(), "1 backup reported");
  assert.equal((await line(hubStatus([{ id: "nas", name: "nas", role: "replica", backup_enabled: 1, backup_updated: null, revoked: 0 }]))).textContent.trim(), "Backup pending");
});
