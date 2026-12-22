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

async function until(check, tries = 300) {
  for (let i = 0; i < tries; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("UI did not reach expected state");
}

async function boot(t, status, { answers: given = {}, hash = "", expose = "" } = {}) {
  const answers = { "/v1/machines": () => ({ machines: [] }), "/v1/discovery": () => ({ peers: [] }), ...given };
  const dom = new JSDOM(html, { runScripts: "outside-only", url: `http://tauri.localhost/${hash}` });
  const w = dom.window;
  const pending = new Set();
  const calls = [];
  const intervals = [];
  const listeners = {};
  t.after(async () => {
    do {
      await Promise.allSettled([...pending]);
      await new Promise((resolve) => setTimeout(resolve, 50));
    } while (pending.size || w.document.body?.getAttribute("aria-busy") === "true");
    dom.window.close();
  });
  w.setInterval = (run, ms) => intervals.push({ run, ms });
  w.HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  w.HTMLDialogElement.prototype.close = function () {
    this.removeAttribute("open");
  };
  w.__TAURI__ = {
    core: {
      invoke: (command, args) => {
        const request = (async () => {
          if (command === "bootstrap") return { setup: false, status };
          if (command !== "api") return {};
          calls.push([args.route.split("?")[0], args.body]);
          for (const [prefix, answer] of Object.entries(answers)) if (args.route.startsWith(prefix)) return answer(args);
          if (args.route === "/v1/status") return typeof status === "function" ? status() : status;
          if (args.route === "/v1/favorites") return { favorites: [] };
          return {};
        })();
        pending.add(request);
        request.finally(() => pending.delete(request)).catch(() => {});
        return request;
      },
    },
    event: {
      listen: async (name, run) => {
        listeners[name] = run;
        return () => {};
      },
      emit: async () => {},
    },
  };
  w.eval(`(async()=>{${script}\n${expose}\n})()`);
  return { w, calls, intervals, listeners, q: (selector) => w.document.querySelector(selector), qa: (selector) => [...w.document.querySelectorAll(selector)] };
}

const base = { selected: 1, sync: { state: "synced", lastCompleted: new Date().toISOString() }, conflicts: 0, files: 20, bytes: 2048 };
const hub = (volumes, extra = {}) => ({ id: "hub", name: "Casa", role: "hub", phase: "idle", hub: "", volumes, devices: [], lastSync: new Date().toISOString(), ...extra });
const replica = (volumes, extra = {}) => ({ id: "mac", name: "macbook", role: "replica", phase: "idle", hub: "http://casa:17831", hubName: "casa", volumes, devices: [], lastSync: new Date().toISOString(), ...extra });

test("Sync now keeps its place while a sync runs: dimmed, aria-disabled, tooltip Syncing…, and never activates", async (t) => {
  const ui = await boot(t, hub([{ ...base, id: "docs", name: "docs" }], { phase: "syncing" }));
  await until(() => ui.q('#sync-controls [data-action="sync"]'));
  const now = ui.q('#sync-controls [data-action="sync"]');
  assert.deepEqual(ui.qa("#sync-controls button").map((el) => el.dataset.action), ["pause", "sync"]);
  assert.equal(now.getAttribute("aria-disabled"), "true");
  assert.equal(now.dataset.tooltip, "Syncing…");
  assert.equal(now.getAttribute("aria-label"), "Sync now");
  now.click();
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(ui.calls.some(([route]) => route === "/v1/sync"), false);
  const idle = await boot(t, hub([{ ...base, id: "docs", name: "docs" }]));
  await until(() => idle.q('#sync-controls [data-action="sync"]'));
  assert.equal(idle.q('#sync-controls [data-action="sync"]').getAttribute("aria-disabled"), null);
  assert.equal(idle.q('#sync-controls [data-action="sync"]').dataset.tooltip, "Sync now");
  idle.q('#sync-controls [data-action="sync"]').click();
  await until(() => idle.calls.some(([route]) => route === "/v1/sync"));
});

test("while paused Sync now is not offered in the palette and a Retry now that maps to sync sends nothing", async (t) => {
  const ui = await boot(t, hub([{ ...base, id: "docs", name: "docs" }], { phase: "paused" }), { expose: "window.__handle = handle; window.__paletteActions = paletteActions;" });
  await until(() => ui.w.__handle && ui.q(".folder-card"));
  assert.deepEqual([...ui.w.__paletteActions().map((row) => row.label)], ["Resume sync", "Create shared folder", "Open Settings"]);
  await ui.w.__handle("sync", "");
  await settleUI();
  assert.equal(ui.calls.some(([route]) => route === "/v1/sync"), false);
  const running = await boot(t, hub([{ ...base, id: "docs", name: "docs" }]), { expose: "window.__handle = handle; window.__paletteActions = paletteActions;" });
  await until(() => running.w.__handle && running.q(".folder-card"));
  assert.equal(running.w.__paletteActions()[0].label, "Sync now");
  await running.w.__handle("sync", "");
  assert.ok(running.calls.some(([route]) => route === "/v1/sync"));
});

test("Settings has no Synchronization row, and Node and Port are never invented", async (t) => {
  const ui = await boot(t, replica([{ ...base, id: "docs", name: "docs" }], { phase: "paused" }), { hash: "#/settings" });
  await until(() => ui.q("#machine-name"));
  const titles = (page) => page.qa(".setting-row strong").map((el) => el.textContent);
  assert.ok(!titles(ui).includes("Synchronization"), "the sidebar card already says whether synchronization runs");
  assert.equal(ui.q("#content .setting-row .pill.ok [data-icon='check']"), null);
  const runtime = ui.qa(".setting-row").find((el) => el.querySelector("strong")?.textContent === "Runtime");
  assert.equal(runtime.textContent.replace(/\s+/g, " ").trim(), "RuntimePort Not reported · Node Not reported");
  const enabled = await boot(t, hub([{ ...base, id: "docs", name: "docs" }], { port: 17831, nodeVersion: "24.1.0" }), { hash: "#/settings" });
  await until(() => enabled.q("#machine-name"));
  assert.ok(!titles(enabled).includes("Synchronization"));
  const shown = enabled.qa(".setting-row").find((el) => el.querySelector("strong")?.textContent === "Runtime");
  assert.equal(shown.textContent, "RuntimePort 17831 · Node 24.1.0");
});

test("saving the device name says so, and a rejected name shows its error beside the field", async (t) => {
  let reject = false;
  const ui = await boot(t, hub([{ ...base, id: "docs", name: "docs" }]), {
    hash: "#/settings",
    answers: {
      "/v1/settings": () => {
        if (reject) throw "That name is already taken.";
        return {};
      },
    },
  });
  await until(() => ui.q("#machine-name"));
  const field = ui.q("#machine-name");
  field.value = "Casa 2";
  field.dispatchEvent(new ui.w.Event("change", { bubbles: true }));
  await until(() => /Device name saved\./.test(ui.q("#notice").textContent));
  assert.equal(ui.q("#machine-name-error").hidden, true);
  reject = true;
  ui.q("#machine-name").value = "Taken";
  ui.q("#machine-name").dispatchEvent(new ui.w.Event("change", { bubbles: true }));
  await until(() => !ui.q("#machine-name-error").hidden);
  assert.equal(ui.q("#machine-name-error").textContent, "That name is already taken.");
  assert.equal(ui.q("#machine-name").getAttribute("aria-invalid"), "true");
  assert.equal(ui.q("#machine-name").getAttribute("aria-describedby"), "machine-name-error");
});

test("a view change sets the document title to Heading · Arca and moves focus to the new h1", async (t) => {
  const ui = await boot(t, hub([{ ...base, id: "docs", name: "docs" }]));
  await until(() => ui.q('.folder-card[data-id="docs"]'));
  ui.q('[data-view="history"]').click();
  await until(() => ui.q("#content h1")?.textContent === "History" && ui.w.document.activeElement === ui.q("#content h1"));
  assert.equal(ui.w.document.title, "History · Arca");
  ui.q('[data-view="settings"]').click();
  await until(() => ui.q("#content h1")?.textContent === "Settings" && ui.w.document.activeElement === ui.q("#content h1"));
  assert.equal(ui.w.document.title, "Settings · Arca");
});

test("an empty History caused by a filter or a folder says what is true and offers Show all changes, which clears both", async (t) => {
  const ui = await boot(t, hub([{ ...base, id: "docs", name: "docs" }]), {
    hash: "#/history?volume=docs&filter=conflicts",
    answers: { "/v1/activity": () => ({ versions: [], next: null }) },
  });
  await until(() => ui.q('[data-action="history-show-all"]'));
  assert.equal(ui.q("#history-list .empty h2").textContent, "No conflicts");
  assert.equal(ui.q("#history-list .empty p").textContent, "Nothing needs your decision.");
  ui.q('[data-action="history-show-all"]').click();
  await until(() => ui.w.location.hash === "#/history");
  await until(() => /No history yet/.test(ui.q("#history-list")?.textContent || ""));
  assert.equal(ui.q('[data-action="history-show-all"]'), null, "the unfiltered empty state is unchanged");
  const folder = await boot(t, hub([{ ...base, id: "docs", name: "docs" }]), {
    hash: "#/history?volume=docs",
    answers: { "/v1/activity": () => ({ versions: [], next: null }) },
  });
  await until(() => folder.q('[data-action="history-show-all"]'));
  assert.equal(folder.q("#history-list .empty p").textContent, "Nothing has changed here yet.");
});

test("Delete names the file, and a deleted file's newest version is Deleted with a line to restore an older one", async (t) => {
  const versions = [
    { rev: 9, created: new Date().toISOString(), deleted: true, size: 0, author: "hub", hash: null },
    { rev: 4, created: new Date(Date.now() - 86400000).toISOString(), deleted: false, size: 12, author: "hub", hash: "h1" },
  ];
  const ui = await boot(t, hub([{ ...base, id: "docs", name: "docs" }]), {
    hash: "#/history?volume=docs&path=notes%2Fbrief.md",
    answers: { "/v1/history": () => ({ versions, next: null }) },
  });
  await until(() => ui.q(".file-version-row"));
  const first = ui.qa(".file-version-row")[0];
  assert.equal(first.querySelector(".pill").textContent, "Deleted");
  assert.equal(ui.qa(".file-version-row .pill").some((el) => el.textContent === "Current"), false);
  assert.equal(ui.q("#history-list .hint").textContent, "This file is deleted. Restore an older version below.");
  const live = await boot(t, hub([{ ...base, id: "docs", name: "docs" }]), {
    hash: "#/history?volume=docs&path=notes%2Fbrief.md",
    answers: { "/v1/history": () => ({ versions: [{ ...versions[1], rev: 10 }], next: null, local: null }) },
  });
  await until(() => live.q(".file-version-row"));
  assert.equal(live.q(".file-version-row .pill").textContent, "Current");
  assert.equal(live.q("#history-list .hint"), null);
  live.q('[data-action="delete-file"]')?.click();
  await until(() => live.q("#dialog[open] h2"));
  assert.equal(live.q("#dialog h2").textContent, "Delete “brief.md”?");
});

test("Files rows carry the time of the last change, folders keep their count and size", async (t) => {
  const created = new Date(Date.now() - 2 * 3600000).toISOString();
  const ui = await boot(t, hub([{ ...base, id: "docs", name: "docs" }]), {
    hash: "#/folders/docs",
    answers: {
      "/v1/browse": () => ({
        entries: [
          { name: "notes", path: "notes", directory: 1, files: 6, size: 48 * 1024 },
          { name: "brief.md", path: "brief.md", directory: 0, size: 12 * 1024, rev: 3, hash: "h", created },
          { name: "old.md", path: "old.md", directory: 0, size: 100, rev: 2, hash: "o" },
        ],
        next: null,
      }),
    },
  });
  await until(() => ui.q(".browser-file-row"));
  const lines = ui.qa(".browser-file-row p").map((el) => el.textContent);
  assert.deepEqual(lines, ["6 files · 48.0 KB", "12.0 KB · 2 h ago", "100 B"]);
  assert.deepEqual(ui.qa(".browser-file-note").map((el) => [el.textContent, el.dataset.relative]), [["6 files", undefined], ["2 h ago", created]]);
  assert.deepEqual(ui.qa(".browser-file-size").map((el) => el.textContent), ["48.0 KB", "12.0 KB", "100 B"]);
  const head = ui.q(".folder-explorer > .browser-file-head");
  assert.deepEqual([...head.children].map((el) => el.textContent), ["Name", "Modified", "Size"]);
  assert.equal(head.getAttribute("aria-hidden"), "true", "each row already reads as one button");
  assert.ok(head.nextElementSibling.matches(".browser-file-row"));
  assert.equal(ui.q(".folder-explorer + .hint").textContent, "Space to preview");
});

const blockAt = (css, from) => {
  const start = css.indexOf(from);
  assert.ok(start >= 0, from);
  let depth = 0;
  for (let i = css.indexOf("{", start); i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}" && --depth === 0) return css.slice(start, i + 1);
  }
};

test("Files lays its rows out in columns only where they fit, and in one line of the compact height", () => {
  const css = fs.readFileSync(new URL("../apps/desktop/src/style.css", import.meta.url), "utf8");
  assert.match(css, /\n\.browser-file-head \{\s*display: none;\s*\}/, "a narrow list has no head row");
  assert.match(css, /\n\.folder-explorer \{\s*container: folder-list \/ inline-size;/, "the list's own width decides, with or without the copy panel beside it");
  const wide = blockAt(css, "@media not all and (max-width: 760px) {\n  @container folder-list (min-width: 560px) {");
  assert.match(wide, /\.browser-file-head,\s*\.browser-file-row \{[^}]*min-height: var\(--row-height-compact\);\s*padding: 0 var\(--row-padding-x\);/);
  assert.match(wide, /\.browser-file-size,\s*\.browser-file-head > :last-child \{[^}]*text-align: right;\s*font-variant-numeric: tabular-nums;/);
  assert.match(wide, /\.browser-file-row > \.row-preview \{\s*width: var\(--space-7\);\s*height: var\(--space-7\);/, "a thumbnail fits the one-line row");
  assert.doesNotMatch(css.replace(wide, ""), /\.browser-file-row > div,\s*\.browser-file-row p \{\s*display: contents;/, "elsewhere the facts stay under the name");
});

test("every kind of folder opens under the same trail and header, and Folders in it goes back", async (t) => {
  const kinds = { docs: {}, pics: { gallery: true }, songs: { music: true }, films: { video: true } };
  const ui = await boot(t, hub(Object.entries(kinds).map(([id, kind]) => ({ ...base, id, name: id, ...kind }))), {
    answers: { "/v1/browse": () => ({ entries: [], next: null }), "/v1/gallery": () => ({ items: [], timeline: [], next: null }) },
    hash: "#/folders",
  });
  const glyphs = new Set();
  for (const id of Object.keys(kinds)) {
    await until(() => ui.q(`.folder-card[data-id="${id}"]`));
    ui.q(`.folder-card[data-id="${id}"]`).click();
    await until(() => ui.q(".detail-head h1")?.textContent === id);
    const head = ui.q("#content > .detail-head");
    assert.deepEqual([...head.children].map((el) => el.className.split(" ")[0]), ["folder-breadcrumb", "heading"], `${id}: the trail, then the name`);
    assert.deepEqual([...head.querySelectorAll(".music-trail > :not(svg, [data-icon])")].map((el) => el.textContent), ["Folders", id]);
    assert.equal(head.querySelector(".music-trail [aria-current]").textContent, id);
    assert.equal(head.querySelector(".back"), null);
    const tile = head.querySelector(".heading > .detail-title > .tile.large");
    assert.ok(tile, `${id} shows its type tile`);
    glyphs.add(tile.innerHTML);
    head.querySelector('.music-trail [data-action="back-folders"]').click();
  }
  assert.equal(glyphs.size, 4, "each kind has its own icon");
  await until(() => ui.q(".folder-card"));
});

test("Folders and Devices leave out a first label that repeats the title, and keep it under anything else", async (t) => {
  const css = fs.readFileSync(new URL("../apps/desktop/src/style.css", import.meta.url), "utf8");
  assert.match(css, /\n\.heading \{[^}]*min-height: calc\(var\(--space-6\) \+ var\(--header-row-height\) \+ var\(--header-bottom-gap\)\);/, "a page without a button keeps its title and first card at the same height");
  assert.match(css, /\n\.detail-head > \.heading \{[^}]*min-height: 0;/);
  const docs = [{ ...base, id: "docs", name: "docs" }];
  const labels = (ui) => ui.qa("#content .section-label").map((el) => el.textContent.trim());
  const answers = { "/v1/remote": () => ({ name: "casa", volumes: docs }) };
  const linked = await boot(t, replica(docs), { hash: "#/folders", answers });
  await until(() => linked.q(".folder-card"));
  assert.ok(!labels(linked).includes("Folders"));
  assert.equal(linked.q("#content .page > section").getAttribute("aria-label"), "Folders");
  linked.q('[data-view="devices"]').click();
  await until(() => linked.q("#devices-list .device-list"));
  assert.ok(!labels(linked).includes("Devices"));
  assert.equal(linked.q("#devices-list > section").getAttribute("aria-label"), "Devices");
  const alone = await boot(t, replica(docs, { hub: null, hubId: null }), { hash: "#/folders", answers });
  await until(() => alone.q(".folder-card"));
  assert.ok(labels(alone).includes("Folders"), "the hub connection card comes first, so the group says its name");
  alone.q('[data-view="devices"]').click();
  await until(() => alone.q("#devices-list"));
  assert.ok(labels(alone).includes("Devices"));
});

test("a folder not yet counted reads Not counted yet, sizes reach TB and dates beyond this year carry it", async (t) => {
  const old = new Date(Date.now() - 400 * 86400000).toISOString();
  const ui = await boot(
    t,
    hub(
      [
        { ...base, id: "huge", name: "huge", files: 3, bytes: 2 * 1024 ** 4 },
        { ...base, id: "fresh", name: "fresh", files: undefined, bytes: undefined },
      ],
      { lastSync: old },
    ),
  );
  await until(() => ui.q('.folder-card[data-id="fresh"]'));
  assert.equal(ui.q('.folder-card[data-id="huge"] .meta').textContent, "3 files · 2.0 TB");
  assert.equal(ui.q('.folder-card[data-id="fresh"] .meta').textContent, "Not counted yet");
  assert.match(ui.q("#last-sync").textContent, /^Last sync .*\b\d{4}\b/);
  assert.equal(ui.q("#last-sync").title, ui.q("#last-sync").textContent);
});

test("relative times re-render on the one-minute tick", async (t) => {
  const ui = await boot(t, hub([{ ...base, id: "docs", name: "docs" }], { lastSync: new Date().toISOString() }));
  await until(() => ui.q("#last-sync")?.dataset.relative);
  ui.q("#last-sync").dataset.relative = new Date(Date.now() - 5 * 60000).toISOString();
  const tick = ui.intervals.find((timer) => timer.ms === 60000);
  assert.ok(tick, "a quiet timer re-renders relative times");
  tick.run();
  assert.equal(ui.q("#last-sync").textContent, "Last sync 5 min ago");
  assert.equal(ui.q("#last-sync").title, "Last sync 5 min ago", "the tooltip keeps the whole line when it is cut");
});

test("a Devices load failure shows one notice with Retry and a hint naming the missing source", async (t) => {
  const ui = await boot(t, hub([{ ...base, id: "docs", name: "docs" }]), {
    hash: "#/machines",
    answers: {
      "/v1/discovery": () => {
        throw "Discovery is down.";
      },
    },
  });
  await until(() => ui.q('#notice [data-action="refresh"]'));
  assert.equal(ui.qa("#notice .notice-card").length, 1);
  assert.equal(ui.q("#notice .notice-actions").textContent.trim(), "Retry");
  await until(() => [...ui.qa("#content .hint")].some((el) => el.textContent === "Discovery unavailable."));
  assert.equal(ui.qa("#content .hint").some((el) => /Discovery is down/.test(el.textContent)), false, "the technical text is not repeated");
});

test("the replica's Stop syncing panel names the local choice", async (t) => {
  const ui = await boot(t, replica([{ ...base, id: "docs", name: "docs" }]), { hash: "#/folders/docs" });
  await until(() => ui.q(".detail-side .panel"));
  assert.match(ui.q("body").textContent.replace(/\s+/g, " "), /You choose whether this device's copy is kept or deleted\./);
});

test("the palette ignores Enter until its results are current", async (t) => {
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const row = { type: "folder", id: "docs", name: "docs", of: "folders" };
  const ui = await boot(t, hub([{ ...base, id: "docs", name: "docs" }]), {
    answers: {
      "/v1/search": async () => {
        await gate;
        return { groups: [{ id: "folders", label: "Folders", count: 1, rows: [row] }] };
      },
    },
  });
  await until(() => ui.q('.folder-card[data-id="docs"]'));
  ui.w.document.body.dispatchEvent(new ui.w.KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true }));
  await until(() => ui.q("#palette .pal-input"));
  const input = ui.q("#palette .pal-input");
  input.value = "doc";
  input.dispatchEvent(new ui.w.Event("input", { bubbles: true }));
  assert.equal(ui.q("#palette .pal-field").classList.contains("pal-pending"), true);
  assert.equal(ui.q("#palette .pal-body").getAttribute("aria-busy"), "true");
  input.dispatchEvent(new ui.w.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(ui.q("#palette").open, true, "Enter did nothing while the query was in flight");
  release();
  await until(() => !ui.q("#palette .pal-field").classList.contains("pal-pending"));
  assert.equal(ui.q("#palette .pal-body").getAttribute("aria-busy"), null);
});

test("the wizard focuses its first field, groups the roles, shows a busy label and clears errors", async (t) => {
  const dom = new JSDOM(html, { runScripts: "outside-only", url: "http://tauri.localhost" });
  const w = dom.window;
  t.after(() => w.close());
  w.setInterval = () => 0;
  w.setTimeout = () => 0;
  let finish;
  w.__TAURI__ = {
    core: {
      invoke: async (command, args) => {
        if (command === "bootstrap") return { setup: true, root: "/tmp/Arca" };
        if (command === "setup_info") return { root: args.root, freeBytes: 1000000000 };
        if (command === "initialize") return new Promise((resolve) => (finish = resolve));
        if (command === "api") return { id: "setup", name: "My PC", role: "hub", root: "/tmp/Arca", volumes: [], devices: [], phase: "needs-folder", retention: { days: 0, versions: 0 } };
        throw new Error(command);
      },
    },
  };
  await w.eval(`(async()=>{${script}\n})()`);
  const q = (selector) => w.document.querySelector(selector);
  const submit = () => q("#setup-form").dispatchEvent(new w.Event("submit", { bubbles: true, cancelable: true }));
  assert.equal(w.document.activeElement, q("#setup-form h1"), "the welcome page focuses its heading");
  submit();
  await until(() => q('[name="name"]'));
  assert.equal(w.document.activeElement, q('[name="name"]'), "the first field is focused after each render");
  assert.equal(q("[role=radiogroup]").getAttribute("aria-label"), "Role");
  assert.equal(q("[role=radiogroup]").querySelectorAll(".role-card").length, 2);
  assert.match(w.document.title, /^Set up this device · Arca$/);
  q('[name="name"]').value = "My PC";
  q('[name="role"][value="hub"]').checked = true;
  submit();
  await until(() => q('[name="root"]'));
  assert.equal(w.document.activeElement, q('[name="root"]'));
  q("#setup-error").hidden = false;
  q("#setup-error").textContent = "stale";
  submit();
  await until(() => q('#setup-form button[type="submit"]').getAttribute("aria-busy") === "true");
  assert.equal(q("#setup-error").hidden, true, "an old error is cleared when the next check starts");
  assert.match(q('#setup-form button[type="submit"]').textContent, /Finishing…/);
  assert.ok(q('#setup-form button[type="submit"] .busy-grid'));
  assert.equal(q('#setup-form button[type="submit"]').disabled, true);
  await until(() => finish);
  finish();
});

test("web sign-in shows a routine expiry as a hint, not an error, and Copy rows for both commands", () => {
  const app = source("app.js");
  assert.match(app, /message === SESSION_ENDED \? `<p class="hint" id="login-notice">/);
  assert.match(app, /commandRow\("In Docker", WEB_CODE_DOCKER\)\}\$\{commandRow\("Installed directly", WEB_CODE_DIRECT\)/);
  assert.match(app, /wait\.innerHTML = inlineMessage\(result\.state === "denied" \? "Access denied\." : "Request expired\. Try again\.", "error"\)/);
  assert.match(app, /const restore = working\(submit, "Signing in…"\)/);
});

test("the player shows a busy mark, labelled skips and M, F and arrow keys; the viewer leaves video controls their arrows", () => {
  const app = source("app.js");
  assert.match(app, /<div class="video-loading" role="status" aria-label="Loading video">\$\{busyIcon\(\)\}<\/div>/);
  assert.match(app, /videoButton\("back10", "Back 10 seconds", "rotate-ccw", "", "10"\)/);
  assert.match(app, /videoButton\("forward30", "Forward 30 seconds", "rotate-cw", "", "30"\)/);
  assert.match(app, /video\.addEventListener\("waiting", \(\) => videoBusy\(!video\.paused\)\)/);
  for (const event of ["playing", "canplay"]) assert.match(app, new RegExp(`video\\.addEventListener\\("${event}", \\(\\) => videoBusy\\(false\\)\\)`));
  assert.doesNotMatch(app, /video\.addEventListener\("stalled"/, "a finished download that stops fetching is not a wait");
  assert.match(app, /event\.key === "ArrowUp" \|\| event\.key === "ArrowDown"/);
  assert.match(app, /event\.key\.toLowerCase\(\) === "m"/);
  assert.match(app, /event\.key\.toLowerCase\(\) === "f"/);
  assert.match(app, /event\.target\.closest\?\.\("\[data-video\], video, input\[type=range\]"\)\) return;/);
});

test("Quick Look says Details, explains a missing preview and the Files list hints Space", () => {
  const app = source("app.js");
  assert.match(app, /data-ql="open">Details<\/button>/);
  assert.match(app, /\$\{keyChip\("↵"\)\}Details<\/span>/);
  assert.match(app, /No preview for this file type\./);
  assert.match(app, /Preview unavailable\./);
  assert.match(app, /<p class="hint">Space to preview<\/p>/);
});

test("the older-version mark and the video badge expose text without a tooltip", () => {
  const app = source("app.js");
  assert.match(app, /class="device-older" tabindex="0" data-tooltip="Older than the hub’s v\$\{escape\(hubVersion\)\}">[^`]*<span class="sr-only">, older than the hub’s v\$\{escape\(hubVersion\)\}<\/span>/);
  assert.match(app, /<span class="photo-video-badge" role="img" aria-label="Video">/);
});

test("library failures share one Retry empty state; Show more says how many are left; played and failed tracks say so", () => {
  const app = source("app.js");
  assert.match(app, /function mediaFailure\(action, detail, symbol\)/);
  for (const action of ["music-retry", "video-retry", "refresh"]) assert.match(app, new RegExp(`mediaFailure\\("${action}"`));
  assert.match(app, /icon\("image-off"\)\}<p>Preview unavailable\. Try opening the file\.<\/p>/);
  assert.match(app, /const moreLabel = \(left\) => `Show more · \$\{left\.toLocaleString\("en"\)\} left`;/);
  assert.equal((app.match(/music-more", "", "secondary"\)/g) || []).length, 5);
  assert.doesNotMatch(app, /button\("Show more(?: tracks| episodes)?", "music-more"/);
  assert.match(app, /music-length music-played" role="img" aria-label="Played"/);
  assert.match(app, /const MUSIC_FAILED = "Can't play this track";/);
  assert.match(app, /#music-player \.music-player-track > div, #music-mini \.music-mini-text/);
});

test("at 760 px the sleep menu keeps its column beside the controls and nothing hides the volume group", () => {
  const css = source("style.css");
  const narrow = css.slice(css.indexOf("@media (max-width: 760px) {\n  .music-range.video-volume"));
  assert.match(narrow, /\.music-player \{\s*grid-template-columns: minmax\(0, 1fr\) minmax\(0, 1\.5fr\) auto;/);
  assert.doesNotMatch(narrow.slice(0, narrow.indexOf("@media (max-width: 480px)")), /\.music-player-volume \{\s*display: none;/);
  assert.match(css, /#music-player \.music-player-volume > :not\(\.sleep-slot\) \{\s*display: none;/);
});

test("notice cards have one dismiss control at 24 px, pills none, and no Dismiss link", () => {
  const app = source("app.js");
  assert.doesNotMatch(app, /notice-muted/);
  assert.match(app, /\$\{action \? `<div class="notice-actions">\$\{action\}<\/div>` : ""\}/);
  assert.match(source("tokens.css"), /--notice-close: 24px;/);
  assert.match(app, /\$\{pill \? "" : `<button class="notice-close" data-action="dismiss" aria-label="Dismiss notification">/);
  assert.match(source("style.css"), /\.notice-close \{\s*flex: none;\s*width: var\(--notice-close\);\s*height: var\(--notice-close\);/);
});

test("the main window installs an update when the tray asks", () => {
  const app = fs.readFileSync(new URL("../apps/desktop/src/app.js", import.meta.url), "utf8");
  assert.match(app, /listen\("install-update", \(\) =>\s+action\(async \(\) => \{\s+try \{\s+await handle\("install-update"\);\s+\} catch \(error\) \{\s+await invoke\("show_main", \{ folder: null \}\);\s+throw error;/);
  assert.match(app, /name === "install-update"\) \{\s+if \(updating\) return;/);
});

const sectionLabels = (ui) => ui.qa("#content .section-label").map((el) => el.textContent);

test("Settings groups a device in six sections and a hub in seven, with every control kept", async (t) => {
  const volumes = [{ ...base, id: "docs", name: "docs" }];
  const onHub = await boot(t, hub(volumes), { hash: "#/settings" });
  await until(() => onHub.q("#machine-name"));
  assert.deepEqual(sectionLabels(onHub), ["This device", "Network", "Hub backup", "History", "Media", "Service", "Danger zone"]);
  const onDevice = await boot(t, replica(volumes), { hash: "#/settings" });
  await until(() => onDevice.q("#machine-name"));
  assert.deepEqual(sectionLabels(onDevice), ["Hub connection", "This device", "Network", "Full backup on this device", "Service", "Danger zone"]);
  const rowsOf = (page, label) => {
    const section = page.qa("#content section").find((el) => el.querySelector(".section-label")?.textContent === label);
    return [...section.querySelectorAll(".setting-row > .row-main > strong")].map((el) => el.textContent);
  };
  assert.deepEqual(rowsOf(onHub, "Network"), ["Authorized devices", "Connection mode", "Tailscale addresses", "Allow HTTP connections", "Find devices on Tailscale"]);
  assert.deepEqual(rowsOf(onDevice, "Network"), ["Connection mode", "Tailscale addresses", "Find devices on Tailscale"]);
  assert.deepEqual(rowsOf(onDevice, "This device").filter((title) => ["Device name", "Default folder location", "Theme"].includes(title)), ["Device name", "Default folder location", "Theme"]);
  assert.ok(rowsOf(onDevice, "Service").includes("Become the replacement hub") && rowsOf(onDevice, "Service").includes("Reconnect to a hub"), "Recovery lives in Service");
  assert.ok(onHub.q("#content #image-settings + #video-settings"), "Photos and Movies & TV share the Media section");
  assert.equal(onDevice.q("#content #video-settings"), null);
  assert.equal(onDevice.qa("#content .hint").some((el) => /Movies & TV settings live on the hub/.test(el.textContent)), false, "the pointer sentence is gone");
});

const conflictVersion = (path, rev, extra = {}) => ({ volume: "docs", path, rev, created: new Date().toISOString(), size: 11, deleted: false, author: "hub", hash: `h-${rev}`, ...extra });
const conflictAnswers = (extra = {}) => {
  const copy = "brief.md.conflict-phone-fold-9f3a";
  return {
    "/v1/activity": (args) => (args.route.includes("filter=conflicts") ? { versions: [conflictVersion(copy, 12)], next: null } : { versions: [], next: null }),
    "/v1/browse": () => ({ entries: [], next: null }),
    "/v1/history": (args) => ({ versions: [conflictVersion(new URLSearchParams(args.route.split("?")[1]).get("path"), args.route.includes("conflict-") ? 12 : 11)] }),
    ...extra,
  };
};
const openConflictCard = async (ui) => {
  await until(() => ui.q('.folder-card[data-id="docs"]'));
  ui.q('.folder-card[data-id="docs"] .row-main').click();
  await until(() => ui.q(".folder-conflicts .history-row"));
};

test("a folder in conflict lists its conflict copies in a card above Files, and a row opens Resolve conflict; with none the card is absent", async (t) => {
  const ui = await boot(t, hub([{ ...base, id: "docs", name: "docs", conflicts: 1 }]), { answers: conflictAnswers() });
  await openConflictCard(ui);
  assert.equal(ui.q(".folder-conflicts h3").textContent, "1 conflict to review");
  assert.equal(ui.q(".folder-conflicts .history-row strong").textContent, "brief.md.conflict-phone-fold-9f3a");
  assert.equal(ui.q(".folder-conflicts").nextElementSibling.className, "folder-browser-tools");
  assert.equal(ui.q(".folder-conflicts [data-action='folder-conflicts']").textContent, "Review");
  ui.q(".folder-conflicts .history-row").click();
  await until(() => ui.q("#dialog[open] .conflict-options"));
  assert.equal(ui.qa(".conflict-options .role-card").length, 2);
  const clean = await boot(t, hub([{ ...base, id: "docs", name: "docs" }]), { answers: conflictAnswers() });
  await until(() => clean.q('.folder-card[data-id="docs"]'));
  clean.q('.folder-card[data-id="docs"] .row-main').click();
  await until(() => clean.q(".folder-browser-tools"));
  assert.equal(clean.q(".folder-conflicts"), null);
});

test("Resolve conflict shows the first line of a text version and a thumbnail for an image, and nothing when the preview fails", async (t) => {
  const text = await boot(t, hub([{ ...base, id: "docs", name: "docs", conflicts: 1 }]), {
    answers: conflictAnswers({
      "/v1/file-preview": (args) => ({ kind: "text", lines: args.route.includes("conflict-") ? ["", "  Ship on Monday.", "second"] : ["Ship on Friday.", "second"], truncated: false }),
    }),
  });
  await openConflictCard(text);
  text.q(".folder-conflicts .history-row").click();
  await until(() => text.qa(".conflict-options .conflict-excerpt").length === 2);
  assert.deepEqual(text.qa(".conflict-options .conflict-excerpt").map((el) => el.textContent), ["Ship on Friday.", "Ship on Monday."]);
  assert.equal(text.q(".conflict-options .conflict-thumb"), null);

  const copy = "photo.png.conflict-phone-fold-9f3a";
  const image = await boot(t, hub([{ ...base, id: "docs", name: "docs", conflicts: 1 }]), {
    answers: conflictAnswers({
      "/v1/activity": (args) => (args.route.includes("filter=conflicts") ? { versions: [conflictVersion(copy, 12)], next: null } : { versions: [], next: null }),
      "/v1/gallery/preview": () => ({ data: "data:image/png;base64,AAAA" }),
    }),
  });
  await openConflictCard(image);
  image.q(".folder-conflicts .history-row").click();
  await until(() => image.qa(".conflict-options .conflict-thumb").length === 2);
  assert.equal(image.q(".conflict-options .conflict-excerpt"), null);

  const failing = await boot(t, hub([{ ...base, id: "docs", name: "docs", conflicts: 1 }]), {
    answers: conflictAnswers({ "/v1/file-preview": () => { throw new Error("gone"); } }),
  });
  await openConflictCard(failing);
  failing.q(".folder-conflicts .history-row").click();
  await until(() => failing.calls.filter(([route]) => route === "/v1/file-preview").length === 2);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(failing.qa(".conflict-options .role-card").length, 2);
  assert.equal(failing.q(".conflict-options .conflict-excerpt"), null);
});

test("the skip buttons show their seconds beside the arrow, never on top of it", () => {
  const css = source("style.css");
  const block = (selector) => css.slice(css.indexOf(`${selector} {`), css.indexOf("}", css.indexOf(`${selector} {`)));
  assert.doesNotMatch(block(".video-skip-count"), /position: absolute/);
  assert.match(block(".video-skip"), /width: auto/);
});

test("a folder holding a mass disappearance asks before deleting it from every device, with Check again", async (t) => {
  const held = { files: 1204, directories: ["/srv/arca/photos/2023", "/srv/arca/photos/2024", "/srv/arca/photos/a", "/srv/arca/photos/b", "/srv/arca/photos/c"], more: 2, token: "shown" };
  let changed = false;
  const ui = await boot(
    t,
    hub([
      { ...base, id: "photos", name: "photos", path: "/srv/arca/photos", sync: { ...base.sync, held } },
      { ...base, id: "docs", name: "documents" },
      { ...base, id: "scans", name: "scans", sync: { state: "error", error: "EACCES: permission denied", held: { ...held, files: 1 } } },
      { ...base, id: "busy", name: "busy", sync: { state: "syncing", held } },
    ]),
    {
      answers: {
        "/v1/review-deletions": () => {
          if (changed) throw new Error("The missing files changed. Review them again.");
          return { accepted: true };
        },
      },
    },
  );
  const row = () => ui.q('.folder-card[data-id="photos"]');
  const reviews = () => ui.calls.filter(([route]) => route === "/v1/review-deletions").map(([, body]) => JSON.stringify(body));
  await until(() => row());
  assert.ok(row().querySelector(".home-lead > .tile.large.er"));
  assert.equal(row().querySelector(".meta").textContent, "Needs attention · 1,204 files are missing from this folder. Nothing has been deleted on other devices.");
  const review = () => row().querySelector('[data-action="folder-problem"]');
  assert.equal(review().textContent, "Review");
  const dialog = ui.q("#dialog");
  review().click();
  await until(() => dialog.open && ui.q("#dialog-recheck"));
  assert.equal(dialog.querySelector("h2").textContent, "Delete 1,204 files from every device?");
  assert.match(dialog.querySelector(".modal-title p").textContent, /^These files are no longer in “photos” on this hub\. /);
  assert.deepEqual(ui.qa("#dialog-content li").map((li) => li.textContent), [...held.directories, "and 2 more"]);
  assert.deepEqual(ui.qa(".dialog-actions button").filter((b) => !b.hidden).map((b) => b.textContent.trim()), ["Cancel", "Check again", "Delete from every device"]);
  assert.ok(ui.q("#submit-dialog").classList.contains("danger"));
  assert.ok(dialog.classList.contains("wide-dialog") && dialog.classList.contains("confirmation-dialog"));
  assert.equal(ui.w.document.activeElement, ui.q("#cancel-dialog"));
  ui.q("#dialog-recheck").click();
  await until(() => reviews().length === 1);
  assert.equal(reviews()[0], JSON.stringify({ id: "photos", confirm: false }));
  await until(() => !dialog.open);
  review().click();
  await until(() => dialog.open && ui.q("#dialog-recheck"));
  ui.q("#submit-dialog").click();
  await until(() => reviews().length === 2);
  assert.equal(reviews()[1], JSON.stringify({ id: "photos", confirm: true, token: "shown" }));
  assert.equal(ui.qa("#dialog-recheck").length, 1);
  const scans = ui.q('.folder-card[data-id="scans"]');
  assert.equal(scans.querySelector(".meta").textContent, "Needs attention · EACCES: permission denied · 1 file is missing from this folder. Nothing has been deleted on other devices.");
  assert.ok(scans.querySelector('[data-action="folder-problem"]'));
  assert.equal(ui.q('.folder-card[data-id="busy"] .tile.er'), null, "a syncing folder keeps its progress state");
  await until(() => !dialog.open);
  changed = true;
  review().click();
  await until(() => dialog.open && ui.q("#dialog-recheck"));
  ui.q("#submit-dialog").click();
  await until(() => !ui.q("#dialog-error").hidden);
  assert.match(ui.q("#dialog-error").textContent, /The missing files changed\. Review them again\.$/);
});

test("deletions a device sent are reviewed on the hub as kept files, with Keep files", async (t) => {
  const held = { files: 51, directories: ["/srv/arca/photos/album"], more: 0, token: "sent", from: ["Pixel"] };
  const ui = await boot(t, hub([{ ...base, id: "photos", name: "photos", path: "/srv/arca/photos", sync: { ...base.sync, held } }]), {
    answers: { "/v1/review-deletions": () => ({ accepted: true }) },
  });
  const row = () => ui.q('.folder-card[data-id="photos"]');
  await until(() => row());
  assert.equal(row().querySelector(".meta").textContent, "Needs attention · 51 files deleted on Pixel are kept on the hub. Nothing has been deleted on other devices.");
  const dialog = ui.q("#dialog");
  row().querySelector('[data-action="folder-problem"]').click();
  await until(() => dialog.open && ui.q("#dialog-recheck"));
  assert.equal(dialog.querySelector("h2").textContent, "Delete 51 files from every device?");
  assert.equal(
    dialog.querySelector(".modal-title p").textContent,
    "Pixel deleted these files from “photos”. The hub kept them and sent them back, so nothing has been deleted on other devices yet.",
  );
  assert.deepEqual(ui.qa(".dialog-actions button").filter((b) => !b.hidden).map((b) => b.textContent.trim()), ["Cancel", "Keep files", "Delete from every device"]);
  ui.q("#dialog-recheck").click();
  await until(() => ui.calls.some(([route]) => route === "/v1/review-deletions"));
  assert.equal(JSON.stringify(ui.calls.find(([route]) => route === "/v1/review-deletions")[1]), JSON.stringify({ id: "photos", confirm: false }));
});

test("a dialog opened with the pointer rings no button unless it is the safe default, a favourite's tooltip appears only when its name is cut, and the segmented thumb settles on the enter curve", () => {
  const app = source("app.js");
  assert.match(app, /document\.addEventListener\("pointerdown", \(\) => \(menuByKeyboard = false\), true\);\s+document\.addEventListener\("keydown", \(\) => \(menuByKeyboard = true\), true\);/);
  assert.match(app, /function roleTag\(role\) \{\s+return !role \|\| role === "replica" \? "" : `<span class="tag">\$\{escape\(role\[0\]\.toUpperCase\(\) \+ role\.slice\(1\)\)\}<\/span>`;/, "a role tag reads in sentence case");
  assert.match(app, /\$\("#dialog"\)\.showModal\(\);\s+if \(!menuByKeyboard && document\.activeElement\?\.matches\?\.\("#dialog button:not\(\[autofocus\]\)"\)\) \{\s+\$\("#dialog"\)\.tabIndex = -1;\s+\$\("#dialog"\)\.focus\(\);/, "the autofocused Cancel of a confirmation keeps its focus");
  assert.match(source("style.css"), /\ndialog:focus-visible \{\s+outline: none;/);
  assert.match(app, /const name = target\.querySelector\?\.\(":scope > \.favorite-name"\);\s+if \(name && name\.clientWidth > 0 && name\.scrollWidth <= name\.clientWidth\) return;/);
  assert.match(app, /\{ duration: motionDuration\("--motion-enter"\), easing: motionSpring\(\) \}/);
  const css = source("style.css");
  assert.match(css, /\n\.launch-mark \.brand-draw-door \{\s+fill: var\(--mark-tile\);\s+\}\s+\[data-theme="dark"\] \.launch-mark \.brand-draw-door \{\s+fill: var\(--mark-door\);/, "on light the tile-less arch is one green, door included");
  assert.match(css, /\n\.tray-body #tray-error \{[^}]*color: var\(--erFg\);/);
  assert.match(css, /dialog:has\(:where\(#submit-dialog\.danger\)\) \.modal-title \.tile \{\s+background: var\(--erBg\);\s+color: var\(--erFg\);/);
});

const fileVersions = () => [
  { rev: 10, created: new Date().toISOString(), deleted: false, size: 12, author: "hub", hash: "h2" },
  { rev: 4, created: new Date(Date.now() - 86400000).toISOString(), deleted: false, size: 12, author: "hub", hash: "h1" },
];
const settleUI = () => new Promise((resolve) => setTimeout(resolve, 80));
const historyHash = "#/history?volume=docs&path=notes%2Fbrief.md";

test("while paused Sync now says why it is off and ⌘R sends nothing; Restore finishes once on its own answer", async (t) => {
  const ui = await boot(t, hub([{ ...base, id: "docs", name: "docs" }], { phase: "paused" }), {
    hash: historyHash,
    answers: { "/v1/history": () => ({ versions: fileVersions(), next: null }), "/v1/restore": () => ({ rev: 11 }) },
  });
  await until(() => ui.q('#sync-controls [data-action="sync"]') && ui.q('.file-version-row [data-action="restore"]'));
  const now = ui.q('#sync-controls [data-action="sync"]');
  assert.equal(now.getAttribute("aria-disabled"), "true");
  assert.equal(now.dataset.tooltip, "Resume sync first");
  assert.equal(now.getAttribute("aria-label"), "Sync now, resume sync first");
  now.click();
  ui.w.document.body.dispatchEvent(new ui.w.KeyboardEvent("keydown", { key: "r", metaKey: true, ctrlKey: true, bubbles: true }));
  await settleUI();
  assert.equal(ui.calls.some(([route]) => route === "/v1/sync"), false, "neither the button nor ⌘R asks for a sync");
  ui.q('.file-version-row [data-action="restore"]').click();
  await until(() => ui.q("#dialog[open] #submit-dialog"));
  ui.q("#submit-dialog").click();
  await until(() => !ui.q("#dialog").open && /Version restored: notes\/brief\.md as rev 11/.test(ui.q("#notice").textContent));
  assert.equal(ui.calls.filter(([route]) => route === "/v1/restore").length, 1);
  assert.equal(ui.calls.some(([route]) => route === "/v1/sync"), false);
  const refused = await boot(t, hub([{ ...base, id: "docs", name: "docs" }]), {
    hash: historyHash,
    answers: {
      "/v1/history": () => ({ versions: fileVersions(), next: null }),
      "/v1/restore": () => ({ rev: 11 }),
      "/v1/sync": () => {
        throw "Resume synchronization first";
      },
    },
  });
  await until(() => refused.q('.file-version-row [data-action="restore"]'));
  refused.q('.file-version-row [data-action="restore"]').click();
  await until(() => refused.q("#dialog[open] #submit-dialog"));
  refused.q("#submit-dialog").click();
  await until(() => !refused.q("#dialog").open && /Version restored/.test(refused.q("#notice").textContent));
  assert.equal(refused.calls.filter(([route]) => route === "/v1/restore").length, 1);
  assert.ok(refused.calls.some(([route]) => route === "/v1/sync"), "the follow-up sync was asked for and its refusal ignored");
  assert.doesNotMatch(refused.q("#notice").textContent, /Resume synchronization first/);
});

test("a failed rename is titled by its action and a refused name marks the name field", async (t) => {
  let answer = () => {
    throw "EACCES: permission denied, rename";
  };
  const ui = await boot(t, hub([{ ...base, id: "docs", name: "docs" }]), {
    hash: historyHash,
    answers: { "/v1/history": () => ({ versions: fileVersions(), next: null }), "/v1/rename-file": (args) => answer(args) },
  });
  await until(() => ui.q('[data-action="rename-file"]'));
  ui.q('[data-action="rename-file"]').click();
  await until(() => ui.q('#dialog[open] [name="name"]'));
  ui.q("#submit-dialog").click();
  await until(() => !ui.q("#dialog-error").hidden);
  assert.equal(ui.q("#dialog-error strong").textContent, "Could not rename file");
  answer = () => {
    throw "A file or folder with that name already exists";
  };
  ui.q("#submit-dialog").click();
  const field = ui.q('#dialog [name="name"]');
  await until(() => field.getAttribute("aria-invalid") === "true");
  assert.equal(ui.q("#dialog-error").hidden, true, "the card stays hidden");
  assert.equal(ui.w.document.getElementById(field.getAttribute("aria-describedby")).textContent, "A file or folder with that name already exists");
  assert.ok(ui.q("#dialog").open);
  field.value = "brief-2.md";
  field.dispatchEvent(new ui.w.Event("input", { bubbles: true }));
  assert.equal(field.getAttribute("aria-invalid"), null, "editing the field clears its error");
  assert.equal(field.getAttribute("aria-describedby"), null);
});

test("Connect shows an address or code error at its field, not in the card", async (t) => {
  const ui = await boot(t, { id: "mac", name: "macbook", role: "replica", phase: "unlinked", hub: "", volumes: [], devices: [] }, { hash: "#/settings" });
  await until(() => ui.q('[data-action="connect"]'));
  ui.q('[data-action="connect"]').click();
  await until(() => ui.q('#dialog[open] [name="url"]'));
  const address = ui.q('#dialog [name="url"]');
  address.value = "foo";
  ui.qa('[data-code="pair"]').forEach((cell, index) => (cell.value = String(index)));
  ui.q("#submit-dialog").click();
  await until(() => address.getAttribute("aria-invalid") === "true");
  assert.match(ui.w.document.getElementById(address.getAttribute("aria-describedby")).textContent, /^Enter the full hub address/);
  assert.equal(ui.q("#dialog-error").hidden, true);
  assert.equal(ui.calls.some(([route]) => route === "/v1/connect"), false);
  address.value = "http://casa:17831";
  address.dispatchEvent(new ui.w.Event("input", { bubbles: true }));
  assert.equal(address.getAttribute("aria-invalid"), null);
  ui.q('[data-code="pair"][data-digit="5"]').value = "";
  ui.q("#submit-dialog").click();
  const group = ui.q("#dialog .code-inputs");
  await until(() => group.getAttribute("aria-describedby"));
  const message = ui.w.document.getElementById(group.getAttribute("aria-describedby"));
  assert.equal(message.textContent, "Enter all six digits.");
  assert.ok(ui.qa('[data-code="pair"]').every((cell) => cell.getAttribute("aria-invalid") === "true"));
  assert.equal(message.nextElementSibling.hidden, true, "the message takes the place of the six-digit hint");
  assert.equal(ui.q("#dialog-error").hidden, true);
});

const press = (ui, action, id = "") => {
  const control = ui.w.document.createElement("button");
  control.dataset.action = action;
  control.dataset.id = id;
  ui.w.document.body.append(control);
  control.click();
  control.remove();
};

test("a stopped folder explains itself in product words, keeps the raw text under Details and offers the row's fix", async (t) => {
  const full = "ENOSPC: no space left on device, write '/Volumes/Scans/scans/2026/scan-0412.pdf'";
  const missing = "ENOENT: no such file or directory, scandir '/Volumes/Archive/projects'";
  const collision = 'Folder scan stopped: "Report.pdf" and "report.pdf" differ only by letter case. These names cannot coexist on a case-insensitive disk. Rename one of them to a distinct name, then retry. Files have not been changed.';
  const failing = (id, error, extra = {}) => ({ ...base, id, name: id, sync: { state: "error", error }, ...extra });
  const ui = await boot(t, hub([failing("scans", full), failing("projects", missing), failing("notes", collision)]));
  const row = (id) => ui.q(`.folder-card[data-id="${id}"]`);
  await until(() => row("notes"));
  assert.equal(row("scans").querySelector(".meta").textContent, "Disk full · The disk holding this folder is full. Sync continues when space is free.");
  assert.equal(row("projects").querySelector(".meta").textContent, "Path missing · The folder is not where Arca left it.");
  assert.equal(row("notes").querySelector(".meta").textContent, "Name collision · “Report.pdf” and “report.pdf” differ only by letter case.");
  for (const id of ["scans", "projects", "notes"]) assert.doesNotMatch(row(id).textContent, /ENOSPC|ENOENT|no space left|scandir|Folder scan stopped/);
  const open = async (id) => {
    if (ui.q("#dialog").open) ui.q("#cancel-dialog").click();
    await until(() => !ui.q("#dialog").open);
    press(ui, "folder-problem", id);
    await until(() => ui.q("#dialog[open] #dialog-title"));
    return {
      body: ui.q("#dialog-content .modal-title p").textContent,
      raw: ui.q("#dialog-content details.approval-raw"),
      submit: ui.q("#submit-dialog"),
    };
  };
  const projects = await open("projects");
  assert.equal(projects.body, "The folder is not where Arca left it. Reconnect its disk, or show Arca where it is now; nothing has been deleted.");
  assert.equal(projects.raw.open, false);
  assert.equal(projects.raw.querySelector("p").textContent, missing);
  assert.equal(projects.submit.hidden, false);
  assert.equal(projects.submit.textContent, "Locate…");
  projects.submit.click();
  await until(() => /^Locate “projects”/.test(ui.q("#dialog[open] #dialog-title")?.textContent || ""));
  const scans = await open("scans");
  assert.equal(scans.body, "The disk holding scans is full. Free some space, or move the folder to a disk with room; sync continues on its own.");
  assert.equal(scans.raw.querySelector("p").textContent, full);
  assert.equal(scans.submit.hidden, true, "a hub has no Change location…, so Close stands alone");
  assert.equal(ui.q("#cancel-dialog").textContent, "Close");
  const notes = await open("notes");
  assert.match(notes.body, /^“Report\.pdf” and “report\.pdf” in notes differ only by letter case/);
  assert.equal(notes.submit.hidden, true);
  for (const text of [projects.body, scans.body, notes.body]) assert.doesNotMatch(text, /ENOSPC|ENOENT|letter case\. These names/);
  assert.equal(ui.calls.some(([route]) => route === "/v1/sync"), false, "the dialog never syncs every folder");
  const mac = await boot(t, replica([failing("scans", full)]), { answers: { "/v1/remote": () => ({ name: "casa", volumes: [] }) } });
  await until(() => mac.q('.folder-card[data-id="scans"] [data-action="move-folder"]'));
  press(mac, "folder-problem", "scans");
  await until(() => mac.q("#dialog[open] #submit-dialog"));
  assert.equal(mac.q("#submit-dialog").textContent, "Change location…");
  mac.q("#submit-dialog").click();
  await until(() => mac.q("#dialog[open] #dialog-title")?.textContent === "Change folder location");
});

test("every action a failure notice shows is one the app handles, titles name the failed action, and a status poll never claims one", async (t) => {
  const app = source("app.js");
  const handled = new Set([...app.matchAll(/name === "([\w-]+)"/g)].map((match) => match[1]));
  const prefixes = [...app.matchAll(/name\.startsWith\("([\w-]+)"\)/g)].map((match) => match[1]);
  const works = (name) => handled.has(name) || prefixes.some((prefix) => name.startsWith(prefix));
  for (const [, name] of app.matchAll(/notice\([^;]*?action: "([\w-]+)"/g)) assert.ok(works(name), `a notice offers ${name}, which handle() ignores`);
  let failStatus = false;
  const ui = await boot(t, hub([{ ...base, id: "docs", name: "docs" }]), {
    expose: "window.__notice = notice; window.__downloadFailed = downloadFailed; window.__pollStatus = pollStatus;",
    answers: {
      "/v1/status": () => {
        if (failStatus) throw "Status read failed";
        return hub([{ ...base, id: "docs", name: "docs" }]);
      },
      "/v1/music/download": () => ({ downloads: [] }),
    },
  });
  await until(() => ui.w.__notice && ui.q(".folder-card"));
  failStatus = true;
  await ui.w.__pollStatus(true);
  await settleUI();
  assert.equal(ui.q("#notice .notice-card"), null, "a background status read is not an action of the user");
  failStatus = false;
  const card = (id) => ui.q(`#notice [data-notice-id="${id}"]`);
  const actions = (id) => [...card(id).querySelectorAll("[data-action]")].map((el) => el.dataset.action);
  const callers = [
    ["action", () => ui.w.__notice("Something broke", true), "Could not complete action"],
    ["action", () => ui.w.__notice("Request failed", true, { failure: "Could not save favorites" }), "Could not save favorites"],
    ["music", () => ui.w.__notice("Playback was interrupted. Press Play to continue.", true, { id: "music", failure: "Could not play “So What”" }), "Could not play “So What”"],
    ["video", () => ui.w.__notice("These subtitles could not be read", true, { id: "video", failure: "Could not load subtitles" }), "Could not load subtitles"],
    ["access", () => ui.w.__notice("Hub refused this device's credential (401)", true, { id: "access" }), "Hub sign-in required"],
    ["music-download:docs:Miles Davis/Kind of Blue/01 So What.flac", () => ui.w.__downloadFailed("music", "docs", { path: "Miles Davis/Kind of Blue/01 So What.flac", error: "The hub stopped sending the file." }), "Could not download “01 So What.flac”"],
  ];
  for (const [id, push, title] of callers) {
    push();
    await until(() => card(id));
    assert.equal(card(id).querySelector("strong").textContent, title);
    for (const name of actions(id)) assert.ok(works(name), `${title} shows ${name}, which handle() ignores`);
    if (["action", "music", "video"].includes(id)) assert.deepEqual(actions(id), ["dismiss"], `${title} has no real retry and offers none`);
  }
  const first = "music-download:docs:Miles Davis/Kind of Blue/01 So What.flac";
  const second = "music-download:docs:Miles Davis/Kind of Blue/02 Freddie Freeloader.flac";
  const group = "music-downloads:docs:The hub stopped sending the file.";
  ui.w.__downloadFailed("music", "docs", { path: "Miles Davis/Kind of Blue/02 Freddie Freeloader.flac", error: "The hub stopped sending the file." });
  await until(() => card(group));
  assert.equal(card(first), null, "failures with the same reason collapse into one card");
  assert.equal(card(second), null);
  assert.equal(card(group).querySelector("strong").textContent, "Could not download 2 tracks");
  assert.equal(card(group).querySelector(".notice-details pre").textContent, "01 So What.flac\n02 Freddie Freeloader.flac");
  ui.w.__downloadFailed("music", "docs", { path: "Miles Davis/Kind of Blue/03 Blue in Green.flac", error: "No space left on device" });
  const third = "music-download:docs:Miles Davis/Kind of Blue/03 Blue in Green.flac";
  await until(() => card(third));
  assert.equal(card(third).querySelector("strong").textContent, "Could not download “03 Blue in Green.flac”", "a different reason keeps its own card");
  assert.ok(card(group), "the collapsed card stays");
  card(group).querySelector('[data-action="download-again"]').click();
  await until(() => ui.calls.some(([route]) => route === "/v1/music/download"));
  const queued = ui.calls.find(([route]) => route === "/v1/music/download")[1];
  assert.deepEqual({ ...queued, paths: [...queued.paths] }, { volume: "docs", paths: ["Miles Davis/Kind of Blue/01 So What.flac", "Miles Davis/Kind of Blue/02 Freddie Freeloader.flac"] });
  await until(() => !card(group));
  assert.ok(card(third).querySelector('[data-action="download-again"]'), "the other failure still offers Download again");
  const revoked = "music-download:docs:Miles Davis/Kind of Blue/04 All Blues.flac";
  ui.w.__downloadFailed("music", "docs", { path: "Miles Davis/Kind of Blue/04 All Blues.flac", error: "This device was removed there (401)" });
  await until(() => card(revoked));
  const pair = card(revoked).querySelector("[data-action]:not([data-action='dismiss'])");
  assert.equal(pair.dataset.action, "connect", "a revoked credential offers Pair again, not Download again");
  assert.equal(pair.textContent, "Pair again");
});

test("a download failure card leaves once its item downloads again, and a retry that fails again shows even after a dismissal", async (t) => {
  const ui = await boot(t, hub([{ ...base, id: "docs", name: "docs", music: true }]), {
    expose: "window.__downloadFailed = downloadFailed; window.__loadMusicDownloads = loadMusicDownloads;",
  });
  await until(() => ui.w.__loadMusicDownloads && ui.q(".folder-card"));
  const path = "Miles Davis/Kind of Blue/01 So What.flac";
  const id = `music-download:docs:${path}`;
  const card = () => ui.q(`#notice [data-notice-id="${id}"]`);
  const rows = (state, error = "") => ui.w.__loadMusicDownloads("docs", [{ path, hash: "h", size: 10, done: 0, state, ...(error ? { error } : {}) }]);
  await rows("queued");
  await rows("failed", "The hub stopped sending the file.");
  await until(() => card());
  await rows("downloading");
  await until(() => !card());
  await rows("failed", "The hub stopped sending the file.");
  await until(() => card());
  card().querySelector('[data-action="dismiss"]').click();
  await until(() => !card());
  await rows("queued");
  await rows("failed", "The hub stopped sending the file.");
  await until(() => card());
  await rows("done");
  await until(() => !card());
});

test("a grouped download failure that drops to one item keeps that item's card, and a removed download takes its card away", async (t) => {
  const ui = await boot(t, hub([{ ...base, id: "docs", name: "docs", music: true }]), {
    expose: "window.__loadMusicDownloads = loadMusicDownloads;",
  });
  await until(() => ui.w.__loadMusicDownloads && ui.q(".folder-card"));
  const [a, b] = ["Album/01 A.flac", "Album/02 B.flac"];
  const error = "The hub stopped sending the file.";
  const row = (path, state) => ({ path, hash: path, size: 10, done: 0, state, ...(state === "failed" ? { error } : {}) });
  const cards = () => ui.qa("#notice [data-notice-id]").map((card) => card.dataset.noticeId).filter((id) => id.startsWith("music-download"));
  await ui.w.__loadMusicDownloads("docs", [row(a, "queued"), row(b, "queued")]);
  await ui.w.__loadMusicDownloads("docs", [row(a, "failed"), row(b, "failed")]);
  await until(() => cards().length === 1 && cards()[0].startsWith("music-downloads:"));
  await ui.w.__loadMusicDownloads("docs", [row(a, "downloading"), row(b, "failed")]);
  await until(() => cards().length === 1 && cards()[0] === `music-download:docs:${b}`);
  await ui.w.__loadMusicDownloads("docs", [row(a, "downloading")]);
  await until(() => cards().length === 0);
});

test("Pair again after revoked access reconnects to the same hub: Reconnect to your hub, never replacement recovery", async (t) => {
  const revoked = "This device was removed there (401)";
  const ui = await boot(t, replica([{ ...base, id: "docs", name: "docs" }], { error: revoked }), {
    expose: "window.__notice = notice;",
    answers: { "/v1/remote": () => ({ name: "casa", volumes: [] }), "/v1/connect": () => ({ connected: true, name: "casa" }) },
  });
  const pairAgain = () => ui.q('#notice [data-notice-id="status:access"] [data-action]:not([data-action="dismiss"])');
  await until(() => pairAgain());
  assert.equal(pairAgain().textContent, "Pair again");
  assert.equal(pairAgain().dataset.action, "connect");
  pairAgain().click();
  await until(() => ui.q("#dialog[open] #dialog-title"));
  assert.equal(ui.q("#dialog-title").textContent, "Reconnect to your hub");
  assert.equal(ui.q("#submit-dialog").textContent, "Connect");
  ui.qa('#dialog [data-code="pair"]').forEach((cell, index) => (cell.value = String(index + 1)));
  ui.q("#submit-dialog").click();
  await until(() => ui.calls.some(([route]) => route === "/v1/connect"));
  assert.deepEqual({ ...ui.calls.find(([route]) => route === "/v1/connect")[1] }, { url: "http://casa:17831", code: "123456", reconcile: false });
  const action = await boot(t, replica([{ ...base, id: "docs", name: "docs" }]), { expose: "window.__notice = notice;", answers: { "/v1/remote": () => ({ name: "casa", volumes: [] }) } });
  await until(() => action.w.__notice && action.q(".folder-card"));
  action.w.__notice(revoked, true, { id: "access" });
  await until(() => action.q('#notice [data-notice-id="access"]'));
  assert.equal(action.q('#notice [data-notice-id="access"] [data-action]:not([data-action="dismiss"])').dataset.action, "connect");
});

test("Pair again on the revoked-access system notification opens Reconnect to your hub, never replacement recovery", async (t) => {
  const ui = await boot(t, replica([{ ...base, id: "docs", name: "docs" }], { error: "This device was removed there (401)" }), {
    answers: { "/v1/remote": () => ({ name: "casa", volumes: [] }), "/v1/connect": () => ({ connected: true, name: "casa" }), "/v1/network": () => null },
  });
  await until(() => ui.q(".folder-card") && ui.listeners["notice-action"]);
  ui.listeners["notice-action"]({ payload: { action: "pair" } });
  await until(() => ui.q("#dialog[open] #dialog-title"));
  assert.equal(ui.q("#dialog-title").textContent, "Reconnect to your hub");
  ui.qa('#dialog [data-code="pair"]').forEach((cell, index) => (cell.value = String(index + 1)));
  ui.q("#submit-dialog").click();
  await until(() => ui.calls.some(([route]) => route === "/v1/connect"));
  assert.deepEqual({ ...ui.calls.find(([route]) => route === "/v1/connect")[1] }, { url: "http://casa:17831", code: "123456", reconcile: false });
});

test("a mistyped browser number ends that request: the approval stays open with the error and Close only, and the poll leaves it", async (t) => {
  const request = { id: "r1", ip: "100.64.0.7", host: "casa:17831", browser: "Safari on macOS", agent: "Mozilla", created: Date.now(), expires: Date.now() + 600000 };
  let pending = [request];
  const ui = await boot(t, hub([{ ...base, id: "docs", name: "docs" }]), {
    answers: {
      "/v1/web-approvals": (args) => {
        if (args.body?.decision === "allow") {
          pending = pending.filter((r) => r.id !== args.body.id);
          throw "That number belongs to a different request.";
        }
        if (args.body?.decision === "deny") throw "This request has ended";
        return { requests: pending };
      },
    },
  });
  await until(() => ui.q(".folder-card") && ui.intervals.some(({ ms }) => ms === 3000));
  const poll = () => ui.intervals.filter(({ ms }) => ms === 3000).forEach(({ run }) => run());
  poll();
  await until(() => ui.q('#dialog[open] [data-code="approval"]'));
  const cells = ui.qa('[data-code="approval"]');
  cells.forEach((cell, index) => (cell.value = String(index + 1)));
  cells[5].dispatchEvent(new ui.w.Event("input", { bubbles: true }));
  await settleUI();
  ui.q("#submit-dialog").click();
  await until(() => ui.q("#dialog-content .message-error"));
  await settleUI();
  assert.ok(ui.q("#dialog").open);
  assert.equal(ui.q("#dialog-content .message-error").textContent, "That number does not match. Ask the browser to start again.");
  assert.equal(ui.q('#dialog [data-code="approval"]'), null, "no number can be typed again");
  assert.equal(ui.q("#submit-dialog").hidden, true, "no Allow");
  assert.equal(ui.q("#cancel-dialog").textContent, "Close");
  assert.equal(ui.w.document.activeElement, ui.q("#cancel-dialog"));
  assert.equal(ui.q("#notice .notice-card"), null, "no toast");
  poll();
  await settleUI();
  await settleUI();
  assert.ok(ui.q("#dialog").open, "the poll leaves the ended request's error on screen");
  assert.equal(ui.q("#dialog-content .message-error").textContent, "That number does not match. Ask the browser to start again.");
  ui.q("#cancel-dialog").click();
  await until(() => !ui.q("#dialog").open);
  await settleUI();
  assert.equal(ui.calls.some(([route, body]) => route === "/v1/web-approvals" && body?.decision === "deny"), false, "an ended request is not denied");
  pending = [{ ...request, id: "r2" }];
  poll();
  await until(() => ui.q('#dialog[open] [data-code="approval"]'));
  assert.equal(ui.q("#dialog").dataset.approval, "r2", "a new request opens after Close");
  assert.equal(ui.q("#cancel-dialog").textContent, "Deny");
});

test("a poll that lands while Allow waits for a mismatch leaves the approval open, and a later request still denies with its own button", async (t) => {
  const request = { id: "r1", ip: "100.64.0.7", host: "casa:17831", browser: "Safari on macOS", agent: "Mozilla", created: Date.now(), expires: Date.now() + 600000 };
  let pending = [request];
  let answer;
  const ui = await boot(t, hub([{ ...base, id: "docs", name: "docs" }]), {
    answers: {
      "/v1/web-approvals": async (args) => {
        if (args.body?.decision === "allow") {
          pending = pending.filter((r) => r.id !== args.body.id);
          await new Promise((resolve) => (answer = resolve));
          throw "That number belongs to a different request.";
        }
        if (args.body?.decision === "deny") {
          pending = pending.filter((r) => r.id !== args.body.id);
          return { denied: true };
        }
        return { requests: pending };
      },
    },
  });
  await until(() => ui.q(".folder-card") && ui.intervals.some(({ ms }) => ms === 3000));
  const poll = () => ui.intervals.filter(({ ms }) => ms === 3000).forEach(({ run }) => run());
  poll();
  await until(() => ui.q('#dialog[open] [data-code="approval"]'));
  const cells = ui.qa('[data-code="approval"]');
  cells.forEach((cell, index) => (cell.value = String(index + 1)));
  cells[5].dispatchEvent(new ui.w.Event("input", { bubbles: true }));
  await settleUI();
  ui.q("#submit-dialog").click();
  await until(() => answer);
  poll();
  await settleUI();
  await settleUI();
  assert.ok(ui.q("#dialog").open, "the poll does not close an approval whose Allow is still pending");
  answer();
  await until(() => ui.q("#dialog-content .message-error"));
  await settleUI();
  assert.equal(ui.q("#dialog-content .message-error").textContent, "That number does not match. Ask the browser to start again.");
  ui.q("#cancel-dialog").click();
  await until(() => !ui.q("#dialog").open);
  await settleUI();
  pending = [{ ...request, id: "r2" }];
  poll();
  await until(() => ui.q('#dialog[open] [data-code="approval"]'));
  assert.equal(ui.q("#dialog").dataset.approval, "r2");
  ui.q("#cancel-dialog").click();
  await until(() => ui.calls.some(([route, body]) => route === "/v1/web-approvals" && body?.decision === "deny"));
  assert.equal(ui.calls.find(([route, body]) => route === "/v1/web-approvals" && body?.decision === "deny")[1].id, "r2");
});

test("permanent choices look permanent: Movies & TV counts what it removes, retention Off always confirms, promotion is danger", async (t) => {
  let remove = 214;
  const retention = [];
  const ui = await boot(t, hub([{ ...base, id: "films", name: "films" }]), {
    answers: {
      "/v1/folder-retention": (args) => {
        retention.push(args.body);
        return { remove, confirmation: "preview" };
      },
    },
  });
  await until(() => ui.q(".folder-card"));
  press(ui, "setup-library", "films");
  await until(() => ui.q('#dialog[open] [name="kind"]'));
  const choose = (kind) => {
    const radio = ui.q(`#dialog [name="kind"][value="${kind}"]`);
    radio.checked = true;
    radio.dispatchEvent(new ui.w.Event("change", { bubbles: true }));
  };
  const submit = ui.q("#submit-dialog");
  choose("video");
  await until(() => /214/.test(submit.textContent));
  assert.equal(submit.textContent, "Set up and remove 214 versions");
  assert.ok(submit.classList.contains("danger"));
  assert.equal(submit.disabled, false);
  assert.equal(ui.q("#library-loss .message-warning").textContent, "Removes 214 older versions of files in films for good. Current files stay as they are.");
  assert.deepEqual({ ...retention[0] }, { id: "films", mode: "off" }, "a preview only, nothing applied");
  choose("music");
  await until(() => submit.textContent === "Set up");
  assert.equal(submit.classList.contains("danger"), false, "Photos and Audio keep the plain Set up");
  assert.equal(ui.q("#library-loss").textContent, "");
  ui.q("#cancel-dialog").click();
  await until(() => !ui.q("#dialog").open);
  remove = 0;
  ui.q('[data-action="folder-detail"]').click();
  await until(() => ui.q('#folder-retention [data-id="off"]'));
  ui.q('#folder-retention [data-id="off"]').click();
  await until(() => ui.q("#dialog[open] #dialog-title"));
  assert.equal(ui.q("#dialog-title").textContent, "Stop keeping older versions of films?");
  assert.match(ui.q("#dialog-content").textContent, /cannot be undone from History, on any device\. No older versions are removed now\./);
  assert.equal(ui.q("#submit-dialog").textContent, "Turn off version history");
  assert.ok(ui.q("#submit-dialog").classList.contains("danger"));
  assert.equal(retention.some((body) => body.apply), false, "Off waits for the confirmation");
  ui.q("#submit-dialog").click();
  await until(() => retention.some((body) => body.apply));
  const mac = await boot(t, replica([{ ...base, id: "docs", name: "docs" }]), {
    answers: { "/v1/remote": () => ({ name: "casa", volumes: [] }), "/v1/promotion-plan": () => ({ catalog: [], missing: [], ready: true, backupEnabled: false }) },
  });
  await until(() => mac.q(".folder-card"));
  press(mac, "promote");
  await until(() => mac.q("#dialog[open] #submit-dialog"));
  assert.equal(mac.q("#submit-dialog").textContent, "Make this device the hub");
  assert.ok(mac.q("#submit-dialog").classList.contains("danger"));
});

test("Movies & TV setup says it is counting, then falls back to the danger Set up when the preview never answers", async (t) => {
  let answer;
  t.after(() => answer?.({ remove: 0 }));
  const ui = await boot(t, hub([{ ...base, id: "films", name: "films" }]), {
    answers: { "/v1/folder-retention": () => new Promise((resolve) => (answer = resolve)) },
  });
  await until(() => ui.q(".folder-card"));
  const waits = [];
  const later = ui.w.setTimeout;
  ui.w.setTimeout = (run, ms, ...rest) => (ms === 10000 ? waits.push(run) : later(run, ms, ...rest));
  press(ui, "setup-library", "films");
  await until(() => ui.q('#dialog[open] [name="kind"]'));
  const radio = ui.q('#dialog [name="kind"][value="video"]');
  radio.checked = true;
  radio.dispatchEvent(new ui.w.Event("change", { bubbles: true }));
  const submit = ui.q("#submit-dialog");
  await until(() => ui.q("#library-loss [role=status]"));
  assert.equal(ui.q("#library-loss").textContent, "Counting older versions…");
  assert.equal(submit.disabled, true);
  assert.equal(waits.length, 1, "the wait is bounded");
  waits[0]();
  await until(() => submit.textContent === "Set up and remove older versions");
  assert.ok(submit.classList.contains("danger"));
  assert.equal(submit.disabled, false);
  assert.equal(ui.q("#library-loss .message-warning").textContent, "Removes the older versions of files in films for good. Current files stay as they are.");
});

test("unavailable desktop controls say why, and a replica's full backup has one name", async (t) => {
  const mac = await boot(t, replica([{ ...base, id: "docs", name: "docs" }], { platform: "darwin", backup: { enabled: true, path: "/Volumes/Archive/arca-backup" } }), {
    hash: "#/settings",
    answers: {
      "/v1/remote": () => ({ name: "casa", volumes: [] }),
      "/v1/network": () => ({ mode: "standalone", tailscale: { state: "stopped", self: null }, publishing: false }),
    },
  });
  await until(() => mac.q('[data-action="tailscale"]'));
  const tailscale = mac.q('[data-action="tailscale"]');
  assert.equal(tailscale.getAttribute("aria-disabled"), "true");
  assert.equal(tailscale.dataset.tooltip, "Connect Tailscale on this Mac first");
  assert.equal(tailscale.getAttribute("aria-label"), "Tailscale, connect Tailscale on this Mac first");
  const mode = tailscale.closest(".setting-row").querySelector(".row-main p").textContent;
  assert.match(mode, /Tailscale is not connected on this Mac\.$/);
  tailscale.click();
  const reconnect = mac.q('[data-action="replacement-hub"]');
  assert.equal(reconnect.getAttribute("aria-disabled"), "true");
  assert.equal(reconnect.dataset.tooltip, "Turn off full backup first");
  assert.equal(reconnect.closest(".setting-row").querySelector(".row-main p").textContent, "Local files remain. Turn off full backup first.");
  reconnect.click();
  await settleUI();
  assert.equal(mac.q("#dialog").open, false, "Reconnect… opens nothing while full backup is on");
  assert.equal(mac.calls.some(([route, body]) => route === "/v1/network" && body), false, "the Tailscale segment changes nothing");
  assert.equal(mac.q('[data-backup-toggle]').getAttribute("aria-label"), "Full backup on this device");
  press(mac, "disable-backup");
  await until(() => mac.q("#dialog[open] #dialog-title"));
  const shown = () => [mac.q("#dialog-title").textContent, mac.q("#dialog-content").textContent, mac.q("#submit-dialog").textContent];
  const off = shown();
  assert.deepEqual([off[0], off[2]], ["Turn off full backup?", "Turn off full backup"]);
  mac.q("#cancel-dialog").click();
  await until(() => !mac.q("#dialog").open);
  press(mac, "enable-backup");
  await until(() => mac.q("#dialog[open] #dialog-title"));
  const on = shown();
  assert.deepEqual([on[0], on[2]], ["Turn on full backup", "Turn on full backup"]);
  const replicaText = [mac.q("#content").textContent, ...off, ...on].join("\n");
  assert.doesNotMatch(replicaText, /hub backup|\brev\b/i);
  const versions = [...fileVersions(), { rev: 2, created: new Date(Date.now() - 9 * 86400000).toISOString(), deleted: false, size: 10, author: "hub", hash: "h0", kept: false }];
  const hubUI = await boot(t, hub([{ ...base, id: "docs", name: "docs" }]), { hash: historyHash, answers: { "/v1/history": () => ({ versions, next: null }) } });
  await until(() => hubUI.qa(".file-version-row").length === 3);
  const cleaned = hubUI.qa(".file-version-row")[2].querySelector('[data-action="restore"]');
  assert.equal(cleaned.getAttribute("aria-disabled"), "true");
  assert.equal(cleaned.dataset.tooltip, "Cleanup removed this version’s content");
  cleaned.click();
  await settleUI();
  assert.equal(hubUI.q("#dialog").open, false, "a cleaned version cannot be restored");
  assert.equal(hubUI.qa(".file-version-row")[1].querySelector('[data-action="restore"]').getAttribute("aria-disabled"), null);
});

test("deleting media and downloading again need the hub, so they explain themselves while it is away", async (t) => {
  const ui = await boot(t, replica([{ ...base, id: "docs", name: "docs" }], { hubUnavailable: true }), { answers: { "/v1/remote": () => ({ name: "casa", volumes: [] }) } });
  await until(() => ui.q(".folder-card"));
  for (const action of ["video-delete", "video-delete-show", "music-delete", "download-again"])
    press(ui, action, action === "download-again" ? JSON.stringify(["music", "docs", ["a.flac"]]) : "x");
  await until(() => /This needs casa/.test(ui.q("#notice").textContent));
  await settleUI();
  assert.equal(ui.calls.some(([route]) => /\/delete|\/download|\/history/.test(route)), false);
  assert.equal(ui.q("#dialog").open, false);
});

test("Erase names exactly what to type and says when the text does not match yet", async (t) => {
  const ui = await boot(t, replica([{ ...base, id: "docs", name: "docs", path: "/Users/javi/arca/documents" }], { name: "MacBook" }), {
    answers: { "/v1/remote": () => ({ name: "casa", volumes: [] }) },
  });
  await until(() => ui.q(".folder-card"));
  press(ui, "destroy-replica");
  await until(() => ui.q('#dialog[open] [name="confirmedName"]'));
  const field = ui.q('#dialog [name="confirmedName"]');
  assert.equal(ui.q(`#dialog label[for="${field.id}"]`).textContent, "Type “MacBook” to confirm");
  const hint = ui.q("#confirm-name-hint");
  assert.equal(hint.hidden, false);
  assert.equal(hint.textContent, "Doesn’t match yet: type the name exactly as shown.");
  assert.ok(ui.q("#submit-dialog").disabled);
  field.value = "Mac";
  field.dispatchEvent(new ui.w.Event("input", { bubbles: true }));
  assert.equal(hint.hidden, false);
  assert.ok(ui.q("#submit-dialog").disabled);
  field.value = "MacBook";
  field.dispatchEvent(new ui.w.Event("input", { bubbles: true }));
  assert.equal(hint.hidden, true, "a match removes the hint");
  assert.equal(ui.q("#submit-dialog").disabled, false);
  const casa = await boot(t, hub([{ ...base, id: "docs", name: "docs" }], { name: "casa" }));
  await until(() => casa.q(".folder-card"));
  press(casa, "destroy-hub");
  await until(() => casa.q('#dialog[open] [name="confirmedName"]'));
  assert.equal(casa.q(`#dialog label[for="${casa.q('#dialog [name="confirmedName"]').id}"]`).textContent, "Type “casa” to confirm");
});

test("a file the hub does not know yet lists its local copy without an invented author, date or revision", async (t) => {
  const ui = await boot(t, hub([{ ...base, id: "docs", name: "docs" }]), {
    hash: historyHash,
    answers: { "/v1/history": () => ({ versions: [{ path: "notes/brief.md", rev: 0, hash: "h", size: 2048, deleted: 0 }], next: null }) },
  });
  await until(() => ui.q(".file-version-row"));
  assert.equal(ui.q(".file-version-row strong").textContent, "This device");
  assert.match(ui.q(".file-version-row p").textContent, / · Local copy$/);
  assert.equal(ui.q(".file-version-row .revision").textContent, "");
  assert.ok(ui.q('.file-actions-menu [data-action="rename-file"]'));
  assert.match(ui.q(".file-history-summary").textContent, /waiting to sync$/);
});

test("the renamed page reads itself again once the hub accepts the file, so the next rename sends its new revision", async (t) => {
  let accepted = false;
  const row = () => ({ path: "notes/new.md", hash: "h", size: 2048, deleted: 0, ...(accepted ? { rev: 12, created: "2026-12-01T10:00:00.000Z", author: "hub" } : { rev: 0 }) });
  const ui = await boot(t, hub([{ ...base, id: "docs", name: "docs" }]), {
    hash: "#/history?volume=docs&path=notes%2Fnew.md",
    answers: { "/v1/history": () => ({ versions: [row()], next: null }), "/v1/rename-file": () => ({ path: "notes/newer.md" }) },
    expose: "window.__pollStatus = pollStatus;",
  });
  await until(() => /waiting to sync/.test(ui.q(".file-history-summary")?.textContent || ""));
  const page = ui.q(".file-version-row");
  await ui.w.__pollStatus(true);
  assert.equal(ui.q(".file-version-row"), page, "nothing repaints while it waits");
  ui.q(".file-actions-menu summary").focus();
  accepted = true;
  await ui.w.__pollStatus(true);
  assert.equal(ui.q(".file-version-row .revision").textContent, "rev 12");
  assert.equal(ui.w.document.activeElement, ui.q(".file-actions-menu summary"));
  ui.q('[data-action="rename-file"]').click();
  await until(() => ui.q('#dialog[open] [name="name"]'));
  ui.q("#submit-dialog").click();
  await until(() => ui.calls.some(([route]) => route === "/v1/rename-file"));
  assert.equal(ui.calls.find(([route]) => route === "/v1/rename-file")[1].rev, 12);
});

test("restoring under a local row the hub has not accepted names it as this device's copy", async (t) => {
  const ui = await boot(t, hub([{ ...base, id: "docs", name: "docs" }]), {
    hash: historyHash,
    answers: { "/v1/history": () => ({ versions: [{ path: "notes/brief.md", rev: 9, hash: "h", size: 2048, deleted: 0 }, ...fileVersions()], next: null }) },
  });
  await until(() => ui.q('.file-version-row [data-action="restore"]'));
  ui.q('.file-version-row [data-action="restore"]').click();
  await until(() => ui.q("#dialog[open] .restore-versions"));
  assert.equal(ui.qa(".restore-version strong")[1].textContent, "This device · current");
  assert.match(ui.qa(".restore-version p")[1].textContent, /^Local copy · /);
});

test("a conflict review offers only versions the hub accepted, not a local copy waiting to sync", async (t) => {
  const created = "2026-12-01T10:00:00.000Z";
  const ui = await boot(t, hub([{ ...base, id: "docs", name: "docs" }]), {
    answers: {
      "/v1/history": ({ route }) =>
        route.includes("conflict-")
          ? { versions: [{ path: "a.md.conflict-fold-1", rev: 5, hash: "c", size: 4, deleted: 0, created, author: "hub" }] }
          : { versions: [{ path: "a.md", rev: 7, hash: "l", size: 4, deleted: 0 }, { path: "a.md", rev: 7, hash: null, size: 0, deleted: 1, created, author: "hub" }] },
    },
  });
  await until(() => ui.q(".folder-card"));
  const control = ui.w.document.createElement("button");
  control.dataset.action = "review-conflict";
  control.dataset.id = JSON.stringify({ volume: "docs", path: "a.md.conflict-fold-1" });
  ui.w.document.body.append(control);
  control.click();
  await until(() => ui.q("#dialog[open] .conflict-options"));
  assert.equal(ui.q('.conflict-options [value="original"]').disabled, true);
  assert.equal(ui.q('.conflict-options [value="conflict"]').checked, true);
});

test("a rename that finishes after its dialog was dismissed still moves the page, and never pulls back someone who left", async (t) => {
  let release;
  const paths = [];
  const start = async () => {
    const ui = await boot(t, hub([{ ...base, id: "docs", name: "docs" }]), {
      hash: historyHash,
      answers: {
        "/v1/history": (args) => {
          paths.push(new URLSearchParams(args.route.split("?")[1]).get("path"));
          return { versions: fileVersions(), next: null };
        },
        "/v1/rename-file": () => new Promise((resolve) => (release = () => resolve({ path: "notes/new.md" }))),
      },
    });
    await until(() => ui.q('[data-action="rename-file"]'));
    ui.q('[data-action="rename-file"]').click();
    await until(() => ui.q('#dialog[open] [name="name"]'));
    ui.q('#dialog [name="name"]').value = "new.md";
    release = null;
    ui.q("#submit-dialog").click();
    await until(() => release);
    ui.q("#cancel-dialog").click();
    await until(() => !ui.q("#dialog").open);
    return ui;
  };
  const stayed = await start();
  release();
  await until(() => stayed.q(".file-detail-head h1")?.textContent === "new.md");
  assert.equal(paths.at(-1), "notes/new.md");
  const left = await start();
  left.q('[data-action="history-back"]').click();
  await until(() => !left.q(".file-detail-head"));
  release();
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(left.q(".file-detail-head"), null);
});
