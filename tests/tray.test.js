import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { JSDOM } from "jsdom";

const read = (name) => fs.readFileSync(new URL(`../apps/desktop/src/${name}`, import.meta.url), "utf8");
const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
};
const clock = (value) => new Date(value).toLocaleTimeString("en", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

async function tray(t, status, { api = null, update = { available: false }, cover = () => ({}), commands = {} } = {}) {
  const dom = new JSDOM('<div id="tray-content"></div>', { runScripts: "outside-only", url: "http://tauri.localhost" });
  const w = dom.window;
  t.after(() => w.close());
  const intervals = [];
  w.setInterval = (fn, ms) => intervals.push([fn, ms]);
  w.matchMedia = () => ({ matches: false });
  w.ResizeObserver = class {
    observe() {}
  };
  w.lucide = { createIcons() {} };
  const ui = { w, calls: [], emitted: [], listeners: {}, covers: [], status, intervals, shown: async () => true };
  w.__TAURI__ = {
    core: {
      invoke: async (command, args) => {
        ui.calls.push({ command, args });
        if (commands[command]) return commands[command](args);
        if (command === "check_update") return update;
        if (command !== "api") return;
        if (args.route.startsWith("/v1/music/cover?")) {
          const key = new URLSearchParams(args.route.split("?")[1]).get("key");
          ui.covers.push(key);
          return cover(key);
        }
        if (api) {
          const answer = await api(args);
          if (answer !== undefined) return answer;
        }
        return typeof ui.status === "function" ? ui.status() : ui.status;
      },
    },
    event: {
      listen: async (name, handler) => {
        ui.listeners[name] = handler;
        return () => {};
      },
      emit: async (name, payload) => {
        ui.emitted.push([name, payload]);
      },
    },
    window: { getCurrentWindow: () => ({ isVisible: () => ui.shown() }) },
  };
  const shared = [read("clock-time.js"), read("notice-contract.js")].join("\n").replace(/export /g, "");
  const own = read("tray.js").replace(/^import \{ dayTime, pauseEnd \} from "\.\/clock-time\.js";\r?\nimport \{ folderProblem \} from "\.\/notice-contract\.js";\r?\n/, "");
  await w.eval(`(async () => {${shared}\n${own}\nwindow.refreshTray = refresh;})()`);
  await settle();
  ui.$ = (selector) => w.document.querySelector(selector);
  ui.$$ = (selector) => [...w.document.querySelectorAll(selector)];
  ui.routes = () => ui.calls.filter(({ command }) => command === "api").map(({ args }) => args.route);
  ui.commands = () => ui.calls.map(({ command }) => command);
  return ui;
}

const folder = (id, extra = {}) => ({ id, name: id, selected: true, bytes: 1024, sync: { state: "synced" }, ...extra });
const LAST = new Date(new Date().setHours(14, 2, 0, 0)).toISOString();

test("up to date is exactly the heading and the footer, whatever the number of folders", async (t) => {
  for (const count of [1, 50]) {
    const ui = await tray(t, { role: "hub", phase: "idle", lastSync: LAST, volumes: Array.from({ length: count }, (_, i) => folder(`f${i}`)) });
    assert.equal(ui.$(".tray-heading strong").textContent, "Up to date");
    assert.equal(ui.$(".tray-heading p").textContent, `Last completed ${clock(LAST)} · ${count === 1 ? "1 folder" : "50 folders"}`);
    assert.equal(ui.$(".tray-folders"), null, "no folder that is up to date gets a row");
    assert.equal(ui.$(".tray-music"), null);
    assert.equal(ui.$(".tray-progress"), null);
    assert.deepEqual(ui.$$(".tray-foot > button").map((el) => el.dataset.action), ["sync", "open", "more"]);
    assert.equal(ui.$(".tray-more-menu"), null);
    assert.ok(ui.$(".tray-heading .tray-role"));
    assert.equal(ui.commands().includes("main_window_open"), false, "Open Arca is always in the footer");
  }
});

test("disconnected and choose a folder keep their heading and list no folders", async (t) => {
  const ui = await tray(t, { role: "replica", phase: "unlinked", lastSync: null, volumes: [folder("saved", { conflicts: 2 })] });
  assert.equal(ui.$(".tray-heading strong").textContent, "Disconnected");
  assert.equal(ui.$(".tray-heading p").textContent, "Local files are kept on this device");
  const logo = ui.$(".tray-heading .tray-brand-icon");
  assert.equal(logo.getAttribute("src"), "assets/arca-icon-small.svg");
  assert.equal(logo.getAttribute("alt"), "Arca");
  assert.equal(ui.$(".tray-folders"), null);
  const hub = await tray(t, { role: "hub", phase: "needs-folder", volumes: [] });
  assert.equal(hub.$(".tray-heading strong").textContent, "Choose a shared folder");
  assert.equal(hub.$(".tray-folders"), null);
});

test("syncing lists only transferring folders, counts waiting ones and fills a bar with folders done", async (t) => {
  const volumes = [
    folder("photos", { sync: { state: "syncing" } }),
    folder("music", { sync: { state: "scanning" } }),
    ...["a", "b", "c", "d"].map((id) => folder(id, { sync: { state: "pending" } })),
    ...["e", "f"].map((id) => folder(id)),
  ];
  const ui = await tray(t, { role: "replica", phase: "syncing", volumes });
  assert.equal(ui.$(".tray-heading strong").textContent, "Syncing 6 folders");
  assert.equal(ui.$(".tray-heading p").textContent, "2 of 8 folders · 4 more waiting");
  assert.equal(ui.$(".tray-progress").getAttribute("value"), "0.25");
  assert.deepEqual(ui.$$(".tray-folders > button").map((el) => [el.dataset.folder, el.querySelector("small").textContent]), [["photos", "Syncing"], ["music", "Scanning"]]);
  assert.equal(ui.$$(".tray-folders .busy-grid").length, 2);
  ui.$('[data-folder="photos"]').click();
  await settle();
  assert.ok(ui.calls.some(({ command, args }) => command === "show_main" && args.folder === "photos"), "a row opens its folder");
});

test("attention rows sort errors, conflicts and transfers, cap at four and name the rest", async (t) => {
  const volumes = [
    folder("photos", { sync: { state: "syncing" } }),
    folder("documents", { conflicts: 3 }),
    folder("scans", { sync: { state: "error", error: "EACCES" } }),
    folder("notes", { sync: { state: "pending" } }),
    folder("music", { sync: { state: "scanning" } }),
  ];
  const ui = await tray(t, { role: "hub", phase: "idle", backup: { error: "Disk full" }, volumes });
  const heading = ui.$(".tray-heading");
  assert.ok(heading.classList.contains("tray-error"), "Needs attention reads in the error ink");
  assert.equal(heading.querySelector("strong").textContent, "Needs attention");
  assert.equal(heading.querySelector("p").textContent, "3 conflicts in documents · 1 folder error · backup failed");
  const rows = ui.$$(".tray-folders > button");
  assert.deepEqual(rows.map((el) => el.querySelector(".tray-folder-name").textContent), ["scans", "Backup", "documents", "photos", "1 more · Open Arca"]);
  assert.ok(rows[0].matches(".tray-tone-error") && rows[0].querySelector('[data-lucide="circle-alert"]'));
  assert.ok(rows[1].querySelector('[data-lucide="shield"]'));
  assert.ok(rows[2].matches(".tray-tone-conflict") && rows[2].querySelector('[data-lucide="triangle-alert"]'));
  assert.equal(rows[2].querySelector("small").textContent, "3 conflicts");
  assert.equal(rows[4].dataset.action, "open");
  assert.equal(ui.$$('.tray-folders [data-folder="notes"]').length, 0, "a pending folder never gets a row");
  rows[1].click();
  await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(ui.emitted.at(-1))), ["notice-action", { action: "backup" }], "the backup row opens Settings › Backup");
  const many = await tray(t, { role: "hub", phase: "idle", volumes: [folder("a", { conflicts: 1 }), folder("b", { conflicts: 2 })] });
  assert.equal(many.$(".tray-heading p").textContent, "3 conflicts in 2 folders");
});

test("paused shows when it ends, offers Resume and lists no folders; offline names the hub", async (t) => {
  const until = Date.now() + 3600000;
  const ui = await tray(t, { role: "replica", phase: "paused", pauseUntil: until, lastSync: LAST, volumes: [folder("a", { sync: { state: "paused" }, conflicts: 1 })] });
  const heading = ui.$(".tray-heading");
  const day = new Date(until).toDateString() === new Date().toDateString() ? "" : `${new Date(until).toLocaleDateString("en", { weekday: "short" })} `;
  assert.equal(heading.querySelector("strong").textContent, `Paused until ${day}${clock(until)}`);
  assert.equal(heading.querySelector("p").textContent, `Sync resumes on its own · last completed ${clock(LAST)}`);
  assert.ok(heading.classList.contains("tray-warn"));
  assert.equal(ui.$(".tray-folders"), null);
  heading.querySelector('[data-action="resume"]').click();
  await settle();
  const resume = ui.calls.find(({ args }) => args?.route === "/v1/pause");
  assert.deepEqual({ ...resume.args.body }, { paused: false });
  assert.ok(ui.commands().includes("hide_tray"));
  const forever = await tray(t, { role: "replica", phase: "paused", pauseUntil: null, lastSync: LAST, volumes: [] });
  assert.equal(forever.$(".tray-heading strong").textContent, "Paused");
  for (const phase of ["offline", "syncing", "idle", "error"]) {
    const offline = await tray(t, { role: "replica", phase, hubUnavailable: true, hubName: "casa", lastSync: LAST, volumes: [folder("a", { sync: { state: "pending" } })] });
    assert.equal(offline.$(".tray-heading strong").textContent, "Offline", phase);
    assert.equal(offline.$(".tray-heading p").textContent, `Cannot reach casa · last completed ${clock(LAST)}`);
    assert.ok(offline.$(".tray-heading.tray-warn"));
    assert.equal(offline.$(".tray-folders"), null);
  }
});

test("paused offers no Sync now in the footer and ⌘R sends no sync", async (t) => {
  const ui = await tray(t, { role: "replica", phase: "paused", pauseUntil: null, lastSync: LAST, volumes: [folder("a")] });
  assert.deepEqual(ui.$$(".tray-foot > button").map((el) => el.dataset.action), ["open", "more"]);
  assert.ok(ui.$('.tray-heading [data-action="resume"]'), "Resume stays beside the heading");
  const key = new ui.w.KeyboardEvent("keydown", { key: "r", metaKey: true, ctrlKey: true, bubbles: true, cancelable: true });
  ui.w.document.dispatchEvent(key);
  await settle();
  assert.equal(key.defaultPrevented, true, "the webview never reloads");
  assert.equal(ui.routes().includes("/v1/sync"), false);
  ui.$('[data-action="more"]').click();
  await settle();
  assert.deepEqual(ui.$$(".tray-more-menu button").map((el) => el.dataset.action), ["resume", "quit"]);
  const running = await tray(t, { role: "replica", phase: "idle", lastSync: LAST, volumes: [folder("a")] });
  running.w.document.dispatchEvent(new running.w.KeyboardEvent("keydown", { key: "r", metaKey: true, ctrlKey: true, bubbles: true }));
  await settle();
  assert.ok(running.routes().includes("/v1/sync"));
});

test("a folder row takes the window's state word, offline keeps decisions, and an old time carries its day", async (t) => {
  const volumes = [
    folder("scans", { sync: { state: "error", error: "ENOSPC: no space left on device, write '/Volumes/Scans/a.pdf'" } }),
    folder("projects", { sync: { state: "error", error: "ENOENT: no such file or directory, scandir '/Volumes/Archive/projects'" } }),
    folder("notes", { sync: { state: "error", error: 'Folder scan stopped: "A.md" and "a.md" differ only by letter case.' } }),
    folder("held", { sync: { state: "synced", held: { files: 2 } } }),
  ];
  const ui = await tray(t, { role: "replica", phase: "idle", lastSync: LAST, volumes });
  const words = () => ui.$$(".tray-folders > button").map((el) => [el.querySelector(".tray-folder-name").textContent, el.querySelector("small").textContent]);
  assert.deepEqual(words(), [["scans", "Disk full"], ["projects", "Path missing"], ["notes", "Name collision"], ["held", "Needs attention"]]);
  const offline = await tray(t, {
    role: "replica",
    phase: "idle",
    hubUnavailable: true,
    hubName: "casa",
    lastSync: LAST,
    volumes: [folder("documents", { conflicts: 2 }), folder("held", { sync: { state: "synced", held: { files: 1 } } }), folder("photos", { sync: { state: "syncing" } })],
  });
  assert.equal(offline.$(".tray-heading strong").textContent, "Offline");
  assert.deepEqual(
    offline.$$(".tray-folders > button").map((el) => [el.dataset.folder, el.querySelector("small").textContent]),
    [["held", "Needs attention"], ["documents", "2 conflicts"]],
    "conflicts and held deletions still need a decision; transfers are not listed",
  );
  const monday = new Date();
  monday.setDate(monday.getDate() - 2);
  monday.setHours(14, 32, 0, 0);
  const away = await tray(t, { role: "replica", phase: "idle", hubUnavailable: true, hubName: "casa", lastSync: monday.toISOString(), volumes: [] });
  assert.equal(away.$(".tray-heading p").textContent, `Cannot reach casa · last completed ${monday.toLocaleDateString("en", { weekday: "long" })} 14:32`);
  const old = new Date(monday);
  old.setDate(old.getDate() - 20);
  const stale = await tray(t, { role: "replica", phase: "idle", lastSync: old.toISOString(), volumes: [] });
  assert.equal(stale.$(".tray-heading p").textContent, `Last completed ${old.toLocaleDateString("en", { month: "short", day: "numeric" })} 14:32 · 0 folders`);
  const until = new Date();
  until.setDate(until.getDate() + 2);
  until.setHours(8, 0, 0, 0);
  const paused = await tray(t, { role: "replica", phase: "paused", pauseUntil: until.getTime(), lastSync: LAST, volumes: [] });
  assert.equal(paused.$(".tray-heading strong").textContent, `Paused until ${until.toLocaleDateString("en", { weekday: "short" })} 08:00`);
});

test("⋯ expands the footer in place with both pauses and Quit; Escape closes it, then the popover", async (t) => {
  const ui = await tray(t, { role: "replica", phase: "idle", volumes: [] });
  ui.$('[data-action="more"]').click();
  await settle();
  assert.equal(ui.$('[data-action="more"]').getAttribute("aria-expanded"), "true");
  assert.ok(ui.$(".tray-foot + .tray-more-menu"));
  assert.deepEqual(ui.$$(".tray-more-menu button").map((el) => el.dataset.action), ["pause", "pause-tomorrow", "quit"]);
  ui.w.document.dispatchEvent(new ui.w.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  assert.equal(ui.$(".tray-more-menu"), null);
  assert.equal(ui.commands().includes("hide_tray"), false);
  ui.w.document.dispatchEvent(new ui.w.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await settle();
  assert.ok(ui.commands().includes("hide_tray"));
  ui.$('[data-action="more"]').click();
  await settle();
  const before = new Date();
  ui.$('[data-action="pause-tomorrow"]').click();
  await settle();
  const pause = ui.calls.find(({ args }) => args?.route === "/v1/pause");
  const next = new Date(before);
  next.setHours(8, 0, 0, 0);
  if (next <= before) next.setDate(next.getDate() + 1);
  const expected = Math.ceil((next - before) / 1000);
  assert.equal(pause.args.body.paused, true);
  assert.ok(pause.args.body.seconds <= 86400 && Math.abs(pause.args.body.seconds - expected) <= 1, "until the next 08:00 local");
  ui.status = { role: "replica", phase: "paused", volumes: [] };
  await ui.w.refreshTray();
  ui.$('[data-action="more"]').click();
  await settle();
  assert.deepEqual(ui.$$(".tray-more-menu button").map((el) => el.dataset.action), ["resume", "quit"]);
  ui.w.document.dispatchEvent(new ui.w.KeyboardEvent("keydown", { key: "q", metaKey: true, bubbles: true }));
  await settle();
  assert.ok(ui.commands().includes("quit_app"), "⌘Q works with ⋯ closed or open");
});

test("Command-Q and Command-O work while ⋯ is closed", async (t) => {
  const ui = await tray(t, { role: "replica", phase: "idle", volumes: [] });
  ui.w.document.dispatchEvent(new ui.w.KeyboardEvent("keydown", { key: "o", metaKey: true, bubbles: true }));
  await settle();
  assert.ok(ui.calls.some(({ command, args }) => command === "show_main" && args.folder === null));
  ui.w.document.dispatchEvent(new ui.w.KeyboardEvent("keydown", { key: "q", metaKey: true, bubbles: true }));
  await settle();
  assert.ok(ui.commands().includes("quit_app"));
});

test("an available update shows one row whose Install asks the main window to install", async (t) => {
  const ui = await tray(t, { role: "hub", phase: "idle", volumes: [] }, { update: { available: true, version: "0.7.37" } });
  assert.equal(ui.$(".tray-update-text").textContent, "v0.7.37 is ready");
  ui.$('.tray-update [data-action="update"]').click();
  await settle();
  assert.ok(ui.emitted.some(([name]) => name === "install-update"));
  assert.equal(ui.$('.tray-update [data-action="update"]').textContent, "Install");
  const none = await tray(t, { role: "hub", phase: "idle", volumes: [] });
  assert.equal(none.$(".tray-update"), null);
});

test("an installing update reads Updating to vX with the busy mark and no second line, like the sidebar card", async (t) => {
  const ui = await tray(t, { role: "hub", phase: "idle", volumes: [] }, { update: { available: true, version: "0.8.7" } });
  ui.listeners["update-state"]({ payload: { updating: true, version: "0.8.7" } });
  assert.equal(ui.$(".tray-update").getAttribute("aria-busy"), "true");
  assert.ok(ui.$(".tray-update .busy-grid"));
  assert.equal(ui.$(".tray-update-text strong").textContent, "Updating to v0.8.7");
  assert.equal(ui.$(".tray-update-text small"), null);
  assert.equal(ui.$('.tray-update [data-action="update"]'), null);
});

test("tray shortcut hints follow the platform and Sync now shows its own", async (t) => {
  const ui = await tray(t, { role: "hub", phase: "idle", volumes: [] });
  assert.equal(ui.$('.tray-foot [data-action="sync"] kbd.key').textContent, "Ctrl R", "one key chip with the platform's modifier");
  assert.match(read("tray.js"), /<kbd class="key">\$\{apple \? "⌘" : "Ctrl "\}\$\{key\}<\/kbd>/);
  assert.match(fs.readFileSync(new URL("../apps/desktop/src-tauri/src/main.rs", import.meta.url), "utf8"), /"Quit Arca \(sync continues\)"/);
});

test("tray closes after Sync now or Pause succeeds and stays open to show a failure", async (t) => {
  let failure = null;
  const ui = await tray(t, { role: "replica", phase: "idle", volumes: [] }, {
    api: ({ route }) => {
      if (failure && route === "/v1/sync") throw failure;
    },
  });
  const calls = () => ui.calls.map(({ command, args }) => (command === "api" ? args.route : command));
  ui.$('[data-action="sync"]').click();
  await settle();
  assert.deepEqual(calls().slice(calls().indexOf("/v1/sync"), calls().indexOf("/v1/sync") + 2), ["/v1/sync", "hide_tray"]);
  ui.calls.length = 0;
  ui.$('[data-action="more"]').click();
  await settle();
  ui.$('[data-action="pause"]').click();
  await settle();
  assert.deepEqual(calls().slice(0, 2), ["/v1/pause", "hide_tray"]);
  assert.deepEqual({ ...ui.calls[0].args.body }, { paused: true, seconds: 3600 });
  ui.calls.length = 0;
  failure = new Error("The daemon is unavailable. Use Start service.");
  ui.$('[data-action="sync"]').click();
  await settle();
  assert.equal(calls().includes("hide_tray"), false);
  assert.match(ui.$("#tray-error").textContent, /daemon is unavailable/);
});

test("tray offers Start service and Quit while the daemon is unavailable", async (t) => {
  let ui = null;
  ui = await tray(t, { role: "replica", phase: "idle", volumes: [] }, {
    api: () => {
      if (!ui?.commands().includes("start_daemon")) throw "The daemon is unavailable. Use Start service.";
    },
  });
  assert.equal(ui.$(".tray-heading strong").textContent, "Service stopped");
  assert.equal(ui.$(".tray-menu [data-action=\"quit\"]").textContent, "Quit ArcaCtrl Q");
  assert.deepEqual(ui.$$(".tray-menu button").map((button) => button.dataset.action), ["start", "open", "quit"]);
  ui.$('[data-action="start"]').click();
  await settle();
  assert.ok(ui.commands().includes("start_daemon"));
  assert.equal(ui.$(".tray-heading strong").textContent, "Not synced yet");
  assert.equal(ui.$(".tray-heading p").textContent, "No completed sync yet · 0 folders");
});

test("the native tray reads offline while only the hub is unreachable", () => {
  const source = fs.readFileSync(new URL("../apps/desktop/src-tauri/src/main.rs", import.meta.url), "utf8");
  assert.match(source, /fn hub_offline\(status: &serde_json::Value\) -> bool \{\s*status\["phase"\] == "offline" \|\| \(status\["phase"\] == "checking" && status\["hubUnavailable"\] == true\)\s*\}/, "a check that keeps failing to reach the hub is offline too");
  assert.match(source, /let offline = hub_offline\(status\);/);
  assert.match(source, /\(!offline && status\["error"\]\.as_str\(\)\.is_some\(\)\)/, "the hub's own error no longer raises the alert");
  assert.match(source, /"offline" \| "checking" if hub_offline\(status\) && tray_state\(status\) == "alert" => "Arca · needs attention",\s+"offline" \| "checking" if hub_offline\(status\) => "Arca · offline",\s+"checking" => "Arca · checking",/);
  assert.match(source, /fn a_replica_checking_its_hub_after_a_start_reads_checking\(\) \{[\s\S]*?s\["hubUnavailable"\] = json!\(true\);[\s\S]*?assert_eq!\(tray_text\(&s\), "Arca · offline"\);\s*assert_eq!\(tray_state\(&s\), "default"\);/, "the Rust test covers a failing check");
  assert.match(source, /Ok\(s\) => tray_text\(s\),/, "the tooltip comes from tray_text");
  assert.match(source, /fn an_unreachable_hub_reads_offline_but_other_problems_still_raise_the_alert\(\)/, "the Rust test exists");
});

test("the native tray popover is placed inside the clicked monitor's work area", () => {
  const source = fs.readFileSync(new URL("../apps/desktop/src-tauri/src/main.rs", import.meta.url), "utf8");
  assert.match(source, /fn tray_popover_origin\(click: \(f64, f64\), popover: \(f64, f64\), work: ScreenRect, scale: f64\) -> \(f64, f64\)/, "one pure function of click, popover size, work area and scale");
  assert.match(source, /let area = monitor\.work_area\(\);/, "the work area comes from the monitor under the click");
  assert.match(source, /else \{show_tray_at\(&w,\(position\.x,position\.y\)\);\}/, "the tray click places the popover through it");
  assert.match(source, /fn resize_tray[\s\S]*?if cfg!\(target_os = "macos"\) \{\s*w\.set_size\(size\)[^\n]*\n\s*if let Some\(point\) = anchor \{ place\(point\); \}\s*\} else \{\s*if let Some\(point\) = anchor \{ place\(point\); \}\s*w\.set_size\(size\)/, "macOS resizes then places, other systems place then resize");
  assert.doesNotMatch(source, /place_tray\(&w, point, size\)\?/, "a failed placement never stops the resize");
  assert.match(source, /let \(x, y\) = tray_popover_target\(point, space\(&monitor\), scale, work, \(size\.width, size\.height\)\);/, "the point-to-origin mapping is pure");
  assert.match(source, /let _ = w\.show\(\);\s*let _ = place_tray\(w, point, size\);/, "placed again after show, after a DPI change");
  assert.match(source, /w\.cursor_position\(\)[\s\S]*?\(cursor\.0 \/ primary, cursor\.1 \/ primary\)/, "macOS picks the monitor from the cursor in points");
  assert.match(source, /monitor_under\(point, &bounds\)/, "the monitor choice is the pure helper");
  assert.doesNotMatch(source, /position\.x-160\.0/, "no fixed offset from the click");
  for (const name of ["a_bottom_taskbar_opens_the_popover_above_the_click", "a_top_menu_bar_or_taskbar_opens_the_popover_below_the_click", "side_taskbars_keep_the_popover_beside_them", "a_scaled_secondary_monitor_uses_its_own_work_area_and_scale", "a_mixed_scale_mac_picks_the_monitor_under_the_click_in_points", "the_target_maps_points_to_monitor_pixels_and_back", "the_popover_never_crosses_the_work_area"]) {
    assert.match(source, new RegExp(`fn ${name}\\(\\)`), `the Rust test ${name} exists`);
  }
});

test("Now playing is one compact row without Previous, patched in place from music-state", async (t) => {
  const ui = await tray(t, { role: "replica", phase: "idle", volumes: [folder("music", { music: true })] }, { cover: () => ({ data: "data:image/jpeg;base64,AAAA" }) });
  const { $ } = ui;
  const playing = { title: "Flamenco Sketches", artist: "Miles Davis", album: "Kind of Blue", folder: "music", cover: "a".repeat(64), playing: true };
  assert.deepEqual(ui.emitted.map(([name, payload]) => [name, payload.command]), [["music-command", "state"]]);
  assert.equal($(".tray-music"), null);
  ui.listeners["music-state"]({ payload: playing });
  await settle();
  assert.ok($(".tray-heading + .tray-music + .tray-foot"), "between the heading and the footer when no folder needs anything");
  assert.equal($(".tray-music strong").textContent, "Flamenco Sketches");
  assert.equal($(".tray-track-line > span").textContent, "· Miles Davis");
  assert.equal($('.tray-music [data-music="previous"]'), null, "no Previous in the row");
  assert.deepEqual(ui.$$(".tray-music button").map((el) => el.dataset.music), ["show", "toggle", "next"]);
  assert.equal($(".tray-music .music-cover img")?.getAttribute("src"), "data:image/jpeg;base64,AAAA");
  const toggle = $('.tray-music [data-music="toggle"]');
  ui.listeners["music-state"]({ payload: { ...playing, title: "All Blues", playing: false, next: false } });
  assert.equal($('.tray-music [data-music="toggle"]'), toggle, "the row is patched in place");
  assert.equal(toggle.getAttribute("aria-label"), "Play");
  assert.equal($('.tray-music [data-music="next"]').disabled, true);
  assert.equal($(".tray-music strong").textContent, "All Blues");
  for (const command of ["toggle", "next"]) {
    $('.tray-music [data-music="next"]').disabled = false;
    $(`.tray-music [data-music="${command}"]`).click();
    await settle();
    assert.deepEqual([ui.emitted.at(-1)[0], ui.emitted.at(-1)[1].command], ["music-command", command]);
  }
  assert.ok(!ui.commands().some((command) => ["show_main", "hide_tray"].includes(command)), "controls keep the popover open");
  $(".tray-track").click();
  await settle();
  assert.deepEqual([ui.emitted.at(-1)[0], ui.emitted.at(-1)[1].command], ["music-command", "show"]);
  assert.ok(ui.calls.some(({ command, args }) => command === "show_main" && args.folder === null));
  ui.listeners["music-state"]({ payload: null });
  assert.equal($(".tray-music"), null);
});

test("the popover has no folder viewport: rows are capped instead of scrolled", () => {
  assert.doesNotMatch(read("tokens.css"), /--tray-folders-max-height/);
  assert.doesNotMatch(read("style.css"), /--tray-folders-max-height/);
  const css = read("style.css");
  assert.match(css, /\n\.tray-menu\.tray-foot \{\s*flex-direction: row;/);
  assert.match(css, /\n\.tray-progress \{[^}]*height: 3px;/);
  assert.match(css, /\n\.tray-tone-error > svg \{\s*color: var\(--erFg\);/);
  assert.match(css, /\n\.tray-tone-conflict > svg \{\s*color: var\(--waFg\);/);
});

test("the tray asks the main window for the player state again whenever it gains focus", async (t) => {
  const ui = await tray(t, { role: "replica", phase: "idle", volumes: [] });
  assert.deepEqual(ui.emitted.map(([name, payload]) => [name, payload.command]), [["music-command", "state"]]);
  ui.w.dispatchEvent(new ui.w.Event("focus"));
  await settle();
  assert.deepEqual(ui.emitted.map(([name, payload]) => [name, payload.command]), [["music-command", "state"], ["music-command", "state"]]);
});

test("tray covers retry a minute after a failure, never after unavailable, and keep only the two newest", async (t) => {
  const answers = { a: [{ retry: true }, { data: "data:image/jpeg;base64,QQ==" }], b: [{ unavailable: true }], c: [{ data: "data:image/jpeg;base64,Qw==" }], d: [{ data: "data:image/jpeg;base64,RA==" }] };
  const key = (letter) => letter.repeat(64);
  const ui = await tray(t, { role: "replica", phase: "idle", volumes: [] }, { cover: (value) => answers[value[0]].shift() || { data: "data:image/jpeg;base64,Rg==" } });
  const show = async (cover) => {
    ui.listeners["music-state"]({ payload: { title: "T", artist: "A", album: "B", folder: "music", cover, playing: true, next: true } });
    await new Promise((resolve) => setImmediate(resolve));
  };
  const realNow = Date.now;
  try {
    await show(key("a"));
    assert.equal(ui.$(".tray-music .music-cover img"), null);
    await show(key("a"));
    assert.equal(ui.covers.length, 1, "no second request within a minute");
    ui.w.Date.now = Date.now = () => realNow() + 61000;
    await show(key("a"));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(ui.covers.length, 2);
    assert.equal(ui.$(".tray-music .music-cover img")?.getAttribute("src"), "data:image/jpeg;base64,QQ==");
    await show(key("b"));
    await show(key("b"));
    assert.equal(ui.covers.filter((value) => value === key("b")).length, 1, "unavailable is remembered");
    await show(key("c"));
    await show(key("d"));
    await show(key("a"));
    assert.equal(ui.covers.filter((value) => value === key("a")).length, 3, "only the two newest covers stay cached");
  } finally {
    Date.now = realNow;
  }
});

test("the daemon publishes when a timed pause ends, and nothing once it is resumed", async (t) => {
  const os = await import("node:os");
  const path = await import("node:path");
  const { init } = await import("../packages/daemon/storage.js");
  const { start } = await import("../packages/daemon/server.js");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "arca-tray-pause-"));
  init(home, { port: 0, name: "Mac" });
  const daemon = await start(home, { timer: false });
  daemon.engine.store.addVolume("Docs");
  t.after(async () => {
    await daemon.close();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const post = (body) =>
    fetch(`http://127.0.0.1:${daemon.port}/v1/pause`, {
      method: "POST",
      headers: { authorization: `Bearer ${daemon.engine.config.adminToken}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    }).then((response) => response.json());
  const before = Date.now();
  const paused = await post({ paused: true, seconds: 86400 });
  assert.equal(paused.phase, "paused");
  assert.ok(paused.pauseUntil >= before + 86400000 && paused.pauseUntil <= Date.now() + 86400000);
  const resumed = await post({ paused: false });
  assert.equal(resumed.pauseUntil, null);
  assert.equal((await post({ paused: true })).pauseUntil, null, "an indefinite pause has no end");
});

test("the tray ⋯ menu enters from its trigger and fades out inert over the fast exit before it is removed", async (t) => {
  const ui = await tray(t, { role: "replica", phase: "idle", volumes: [] });
  const style = ui.w.document.createElement("style");
  style.textContent = read("tokens.css");
  ui.w.document.head.append(style);
  const animations = [];
  ui.w.Element.prototype.animate = function (frames, options) {
    let resolve;
    const animation = { element: this, frames: JSON.parse(JSON.stringify(frames)), options, finished: new Promise((done) => (resolve = done)), finish: () => resolve() };
    animations.push(animation);
    return animation;
  };
  ui.$('[data-action="more"]').click();
  await settle();
  const menu = ui.$(".tray-more-menu");
  assert.deepEqual(animations.at(-1).frames, [{ opacity: 0, transform: "translateY(-4px)" }, { opacity: 1, transform: "none" }]);
  assert.equal(animations.at(-1).options.duration, 120);
  ui.$('[data-action="more"]').click();
  await settle();
  assert.equal(ui.$(".tray-more-menu"), menu, "it stays while it leaves");
  assert.equal(menu.inert, true);
  assert.equal(ui.$('[data-action="more"]').getAttribute("aria-expanded"), "false");
  assert.deepEqual(animations.at(-1).frames, [{ opacity: 1 }, { opacity: 0 }]);
  assert.equal(animations.at(-1).options.duration, 80);
  assert.equal(animations.at(-1).options.easing.replace(/\s/g, ""), "cubic-bezier(0.4,0,0.6,1)", "it leaves on the exit curve");
  animations.at(-1).finish();
  await settle();
  assert.equal(ui.$(".tray-more-menu"), null);
  assert.equal(ui.$('[data-action="more"]').getAttribute("aria-expanded"), "false");
});

test("Pause until tomorrow lasts until the next local 08:00, always under 24 hours of wall time and the daemon's limit", (t) => {
  const source = read("tray.js");
  const body = source.slice(source.indexOf("function untilTomorrow("), source.indexOf("\n}\n", source.indexOf("function untilTomorrow(")) + 2);
  const untilTomorrow = new Function(`${body}\nreturn untilTomorrow;`)();
  const zone = process.env.TZ;
  t.after(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });
  process.env.TZ = "Europe/Madrid";
  const at = (text) => untilTomorrow(new Date(text));
  assert.equal(at("2026-06-10T07:00:00"), 3600);
  assert.equal(at("2026-06-10T08:00:00"), 86399, "exactly 08:00 waits for tomorrow, one second short of a day");
  assert.equal(at("2026-06-10T08:00:01"), 86399);
  assert.equal(at("2026-06-10T20:00:00"), 12 * 3600);
  assert.equal(at("2026-03-28T20:00:00"), 11 * 3600, "the night clocks go forward is an hour shorter");
  assert.equal(at("2026-03-28T08:30:00"), 22 * 3600 + 1800);
  assert.equal(at("2026-03-28T08:00:00"), 23 * 3600 - 1, "and never reaches a full day of wall time");
  assert.equal(at("2026-10-24T20:00:00"), 13 * 3600, "the night clocks go back is an hour longer");
  assert.equal(at("2026-10-24T08:30:00"), 86399, "but stays within the daemon's one-day pause");
  for (let hour = 0; hour < 24; hour++) {
    const seconds = at(`2026-10-24T${String(hour).padStart(2, "0")}:15:00`);
    assert.ok(seconds >= 1 && seconds < 86400, `${hour}:15 → ${seconds}`);
  }
});

test("checking the hub after a launch reads as such with the last sync and no progress", async (t) => {
  const ui = await tray(t, { role: "replica", phase: "checking", hubName: "casa", lastSync: LAST, volumes: [folder("docs", { sync: { state: "pending" } })] });
  assert.equal(ui.$(".tray-heading strong").textContent, "Checking hub…");
  assert.equal(ui.$(".tray-heading p").textContent, `Last completed ${clock(LAST)}`);
  assert.equal(ui.$(".tray-progress"), null);
  assert.equal(ui.$(".tray-heading.tray-warn"), null);
});

test("the Rust shell no longer defines or registers the unused main_window_open command", () => {
  const source = fs.readFileSync(new URL("../apps/desktop/src-tauri/src/main.rs", import.meta.url), "utf8");
  assert.doesNotMatch(source, /main_window_open/);
});

test("the tray checks for an update by the wall clock and when it opens an hour after the last check", async (t) => {
  let now = Date.now();
  const ui = await tray(t, { role: "hub", phase: "idle", volumes: [] }, { update: { available: true, version: "9.9.9" } });
  ui.w.Date.now = () => now;
  const checks = () => ui.commands().filter((command) => command === "check_update").length;
  const minute = ui.intervals.find(([, ms]) => ms === 60000)[0];
  assert.equal(checks(), 1);
  now += 50 * 60 * 1000;
  ui.w.dispatchEvent(new ui.w.Event("focus"));
  minute();
  await settle();
  assert.equal(checks(), 1, "opening it within the hour does not check again");
  now += 20 * 60 * 1000;
  ui.w.dispatchEvent(new ui.w.Event("focus"));
  await settle();
  assert.equal(checks(), 2, "opening it after an hour checks");
  now += 6 * 60 * 60 * 1000;
  minute();
  await settle();
  assert.equal(checks(), 3, "six hours of wall clock check even when timers slept");
  now -= 3 * 24 * 60 * 60 * 1000;
  minute();
  await settle();
  assert.equal(checks(), 4, "a clock set back checks again instead of waiting for the old time");
  assert.equal(ui.$(".tray-update-text").textContent, "v9.9.9 is ready");
  ui.listeners["update-state"]({ payload: { updating: true, version: "9.9.9" } });
  now += 7 * 60 * 60 * 1000;
  minute();
  ui.w.dispatchEvent(new ui.w.Event("focus"));
  await settle();
  assert.equal(checks(), 4, "no check starts while an update installs");
});

test("the tray asks for status every two seconds only while its popover is on screen, focused or not", async (t) => {
  const ui = await tray(t, { role: "hub", phase: "idle", volumes: [] });
  const status = () => ui.routes().filter((route) => route === "/v1/status").length;
  const every = ui.intervals.find(([, ms]) => ms === 2000)[0];
  ui.shown = async () => false;
  const loaded = status();
  for (let n = 0; n < 5; n++) await every();
  await settle();
  assert.equal(status(), loaded, "a closed popover does not poll");
  ui.shown = async () => true;
  await every();
  await settle();
  assert.equal(status(), loaded + 1, "a popover shown without taking focus refreshes on the next tick");
  ui.w.dispatchEvent(new ui.w.Event("focus"));
  await settle();
  assert.equal(status(), loaded + 2, "taking focus refreshes at once");
  ui.w.dispatchEvent(new ui.w.Event("blur"));
  await every();
  await settle();
  assert.equal(status(), loaded + 3, "losing focus while still on screen keeps it fresh");
  ui.shown = async () => false;
  await every();
  await settle();
  assert.equal(status(), loaded + 3, "hiding it stops the polling again");
  ui.shown = async () => {
    throw new Error("no window");
  };
  await every();
  await settle();
  assert.equal(status(), loaded + 4, "an unknown visibility polls");
});

test("an unchanged refresh rewrites nothing, and a changed one finds the focused control again by its action", async (t) => {
  const ui = await tray(t, { role: "replica", phase: "idle", lastSync: LAST, volumes: [folder("docs")] });
  let icons = 0;
  ui.w.lucide.createIcons = () => icons++;
  const every = ui.intervals.find(([, ms]) => ms === 2000)[0];
  const heading = ui.$(".tray-heading");
  const sync = ui.$('[data-action="sync"]');
  sync.focus();
  ui.status = { role: "replica", phase: "idle", lastSync: new Date(Date.parse(LAST) + 40000).toISOString(), volumes: [folder("docs", { bytes: 4096 })] };
  await every();
  await settle();
  ui.w.dispatchEvent(new ui.w.Event("focus"));
  await settle();
  assert.equal(ui.$(".tray-heading"), heading, "a status whose rendering is identical keeps every node");
  assert.equal(ui.$('[data-action="sync"]'), sync);
  assert.equal(ui.w.document.activeElement, sync);
  assert.equal(icons, 0, "no icon is created again");
  ui.status = { role: "replica", phase: "syncing", volumes: [folder("docs", { sync: { state: "syncing" } }), folder("notes", { sync: { state: "pending" } })] };
  await every();
  await settle();
  assert.notEqual(ui.$(".tray-heading"), heading, "a change is drawn");
  assert.equal(icons, 1);
  assert.ok(ui.$('.tray-folders [data-folder="docs"]'));
  assert.notEqual(ui.$('[data-action="sync"]'), sync);
  assert.equal(ui.w.document.activeElement, ui.$('[data-action="sync"]'), "focus follows Sync now into the new content");
  ui.$('[data-folder="docs"]').focus();
  ui.status = { role: "replica", phase: "syncing", volumes: [folder("notes", { sync: { state: "syncing" } }), folder("docs", { sync: { state: "syncing" } })] };
  await every();
  await settle();
  assert.equal(ui.w.document.activeElement, ui.$('[data-folder="docs"]'), "a repeated row is found by its folder, not its place");
  ui.status = { role: "replica", phase: "idle", lastSync: LAST, volumes: [folder("docs"), folder("notes")] };
  await every();
  await settle();
  assert.equal(ui.$(".tray-folders"), null);
  assert.equal(ui.w.document.activeElement, ui.$('[data-action="sync"]'), "a row that disappears hands focus to Sync now");
});

test("a refresh never moves focus into the popover when no control in it had focus", async (t) => {
  const ui = await tray(t, { role: "replica", phase: "idle", volumes: [] });
  const every = ui.intervals.find(([, ms]) => ms === 2000)[0];
  ui.status = { role: "replica", phase: "syncing", volumes: [folder("docs", { sync: { state: "syncing" } })] };
  await every();
  await settle();
  assert.ok(ui.$('.tray-folders [data-folder="docs"]'));
  assert.equal(ui.w.document.activeElement, ui.w.document.body);
});

test("the ⋯ menu stays open, with focus on its control, across a changed refresh", async (t) => {
  const ui = await tray(t, { role: "replica", phase: "idle", volumes: [] });
  const every = ui.intervals.find(([, ms]) => ms === 2000)[0];
  ui.$('[data-action="more"]').click();
  await settle();
  ui.$('[data-action="pause-tomorrow"]').focus();
  ui.status = { role: "replica", phase: "syncing", volumes: [folder("docs", { sync: { state: "syncing" } })] };
  await every();
  await settle();
  assert.deepEqual(ui.$$(".tray-more-menu button").map((el) => el.dataset.action), ["pause", "pause-tomorrow", "quit"]);
  assert.equal(ui.$('[data-action="more"]').getAttribute("aria-expanded"), "true");
  assert.equal(ui.w.document.activeElement, ui.$('[data-action="pause-tomorrow"]'));
});

test("a rejected Sync now keeps its error across refreshes until the next action or the popover closes", async (t) => {
  let failure = new Error("The daemon is unavailable. Use Start service.");
  const ui = await tray(t, { role: "replica", phase: "idle", lastSync: LAST, volumes: [] }, {
    api: ({ route }) => {
      if (failure && route === "/v1/sync") throw failure;
    },
  });
  const every = ui.intervals.find(([, ms]) => ms === 2000)[0];
  ui.$('[data-action="sync"]').click();
  await settle();
  assert.match(ui.$("#tray-error").textContent, /daemon is unavailable/);
  ui.status = { role: "replica", phase: "syncing", volumes: [folder("docs", { sync: { state: "syncing" } })] };
  for (let tick = 0; tick < 3; tick++) await every();
  ui.w.dispatchEvent(new ui.w.Event("focus"));
  await settle();
  assert.ok(ui.$('.tray-folders [data-folder="docs"]'), "the refreshes did draw the new state");
  assert.match(ui.$("#tray-error").textContent, /daemon is unavailable/, "the error outlives later refreshes");
  failure = null;
  ui.$('[data-action="sync"]').click();
  await settle();
  assert.equal(ui.$("#tray-error").textContent, "", "acting again clears it");
  assert.ok(ui.commands().includes("hide_tray"));
  failure = new Error("Sync failed");
  ui.$('[data-action="sync"]').click();
  await settle();
  assert.equal(ui.$("#tray-error").textContent, "Error: Sync failed");
  ui.shown = async () => false;
  await every();
  await settle();
  ui.shown = async () => true;
  await every();
  await settle();
  assert.equal(ui.$("#tray-error").textContent, "", "a popover that closed reopens without the old error");
  ui.$('[data-action="sync"]').click();
  await settle();
  assert.equal(ui.$("#tray-error").textContent, "Error: Sync failed");
  ui.w.document.dispatchEvent(new ui.w.KeyboardEvent("keydown", { key: "Escape" }));
  await settle();
  assert.equal(ui.$("#tray-error").textContent, "", "Escape closes the popover and its error with it");
});

test("a failed Start service keeps its error on Service stopped across refreshes", async (t) => {
  const ui = await tray(t, { role: "replica", phase: "idle", volumes: [] }, {
    api: () => {
      throw "The daemon is unavailable. Use Start service.";
    },
    commands: {
      start_daemon: () => {
        throw new Error("Could not start the service");
      },
    },
  });
  const every = ui.intervals.find(([, ms]) => ms === 2000)[0];
  assert.equal(ui.$(".tray-heading strong").textContent, "Service stopped");
  ui.$('[data-action="start"]').click();
  await settle();
  const heading = ui.$(".tray-heading");
  await every();
  await settle();
  assert.equal(ui.$(".tray-heading"), heading);
  assert.equal(ui.$("#tray-error").textContent, "Error: Could not start the service");
});

test("reopening ⋯ while it fades out shows a live menu again", async (t) => {
  const ui = await tray(t, { role: "replica", phase: "idle", volumes: [] });
  const style = ui.w.document.createElement("style");
  style.textContent = read("tokens.css");
  ui.w.document.head.append(style);
  const animations = [];
  ui.w.Element.prototype.animate = function (frames, options) {
    let resolve;
    const animation = { element: this, frames, options, finished: new Promise((done) => (resolve = done)), finish: () => resolve() };
    animations.push(animation);
    return animation;
  };
  ui.$('[data-action="more"]').click();
  await settle();
  const closing = ui.$(".tray-more-menu");
  ui.w.document.dispatchEvent(new ui.w.KeyboardEvent("keydown", { key: "Escape" }));
  await settle();
  const fade = animations.at(-1);
  assert.equal(fade.element, closing);
  ui.$('[data-action="more"]').click();
  await settle();
  fade.finish();
  await settle();
  const menu = ui.$(".tray-more-menu");
  assert.ok(menu);
  assert.notEqual(menu, closing, "the faded menu is replaced");
  assert.ok(!menu.inert);
  assert.equal(ui.$('[data-action="more"]').getAttribute("aria-expanded"), "true");
});

test("focus stays on the footer's Open Arca when an attention row adds another Open Arca above it", async (t) => {
  const row = (id) => folder(id, { sync: { state: "error", error: "Disk full" } });
  const status = { role: "replica", phase: "idle", lastSync: LAST, volumes: [1, 2, 3, 4].map((n) => row(`f${n}`)) };
  const ui = await tray(t, status);
  ui.w.document.hasFocus = () => true;
  ui.$('.tray-foot [data-action="open"]').focus();
  ui.status = { ...status, volumes: [1, 2, 3, 4, 5].map((n) => row(`f${n}`)) };
  await ui.w.refreshTray();
  await settle();
  assert.ok(ui.$$('[data-action="open"]').length >= 2, "a second Open Arca appeared");
  assert.equal(ui.w.document.activeElement, ui.$('.tray-foot [data-action="open"]'));
});

test("a refresh while the popover window is not focused moves no focus", async (t) => {
  const status = { role: "replica", phase: "idle", lastSync: LAST, volumes: [] };
  const ui = await tray(t, status);
  ui.w.document.hasFocus = () => true;
  ui.$('[data-action="sync"]').focus();
  ui.w.document.hasFocus = () => false;
  const focus = ui.w.HTMLElement.prototype.focus;
  let moved = 0;
  ui.w.HTMLElement.prototype.focus = function () {
    moved++;
    return focus.call(this);
  };
  ui.status = { ...status, phase: "syncing", volumes: [folder("a", { sync: { state: "syncing" } })] };
  await ui.w.refreshTray();
  await settle();
  assert.equal(moved, 0);
});

test("a folder holding missing files is listed under Needs attention while it stays up to date otherwise", async (t) => {
  const held = { files: 1204, directories: ["/srv/arca/photos/2023"], more: 0, token: "t" };
  const ui = await tray(t, { role: "hub", phase: "idle", volumes: [folder("photos", { sync: { state: "synced", held } }), folder("notes")] });
  assert.equal(ui.$(".tray-heading strong").textContent, "Needs attention");
  const rows = ui.$$(".tray-folders > button");
  assert.deepEqual(rows.map((el) => [el.dataset.folder, el.querySelector("small").textContent]), [["photos", "Needs attention"]]);
  assert.ok(rows[0].matches(".tray-tone-error"));
});

test("a pending web sign-in takes the warning heading and a Review row above the folders that opens the prompt, and leaves when it ends", async (t) => {
  const volumes = [folder("scans", { sync: { state: "error", error: "EACCES" } }), folder("documents", { conflicts: 2 })];
  const ui = await tray(t, { role: "replica", hubName: "casa", phase: "idle", lastSync: LAST, webApprovals: 1, volumes });
  const heading = ui.$(".tray-heading");
  assert.ok(heading.classList.contains("tray-warn"));
  assert.equal(heading.querySelector("strong").textContent, "Needs your approval");
  assert.equal(heading.querySelector("p").textContent, "A browser is asking to open casa");
  const rows = ui.$$(".tray-folders > button");
  assert.deepEqual(rows.map((el) => el.querySelector(".tray-folder-name").textContent), ["Web sign-in request", "scans", "documents"]);
  assert.ok(rows[0].matches(".tray-tone-conflict") && rows[0].querySelector('[data-lucide="log-in"]'));
  assert.equal(rows[0].querySelector("small").textContent, "Review");
  rows[0].click();
  await settle();
  const shown = ui.calls.findIndex(({ command }) => command === "show_main");
  assert.ok(shown >= 0);
  assert.deepEqual({ ...ui.calls[shown].args }, { folder: null });
  assert.equal(ui.emitted.at(-1)[0], "web-approval", "the main window is asked to show the prompt");
  ui.status = { role: "replica", hubName: "casa", phase: "idle", lastSync: LAST, webApprovals: 0, volumes };
  await ui.w.refreshTray();
  assert.equal(ui.$(".tray-heading strong").textContent, "Needs attention");
  assert.deepEqual(ui.$$(".tray-folders > button").map((el) => el.querySelector(".tray-folder-name").textContent), ["scans", "documents"]);
  const hub = await tray(t, { role: "hub", phase: "idle", lastSync: LAST, webApprovals: 2, volumes: [folder("a")] });
  assert.equal(hub.$(".tray-heading p").textContent, "A browser is asking to open this hub");
  assert.equal(hub.$$(".tray-folders > button").length, 1, "one row however many requests wait");
  for (const phase of ["paused", "needs-folder"]) {
    const held = await tray(t, { role: "hub", phase, pauseUntil: null, lastSync: LAST, webApprovals: 1, volumes: [folder("a", { conflicts: 1 })] });
    assert.equal(held.$(".tray-heading strong").textContent, "Needs your approval", phase);
    assert.ok(held.$(".tray-heading.tray-warn"), phase);
    assert.deepEqual(held.$$(".tray-folders > button").map((el) => el.dataset.action), ["approval"], `${phase} keeps only the approval row, matching the alert icon`);
  }
});

test("the native tray takes its attention icon while a web sign-in waits", () => {
  const source = fs.readFileSync(new URL("../apps/desktop/src-tauri/src/main.rs", import.meta.url), "utf8");
  assert.match(source, /fn tray_state\(status: &serde_json::Value\) -> &str \{\s*if awaiting_approval\(status\) \{ return "alert"; \}/);
  assert.match(source, /status\["webApprovals"\]\.as_u64\(\)\.unwrap_or\(0\) > 0/);
  assert.match(source, /fn a_pending_web_sign_in_raises_the_alert_until_it_ends\(\)/, "the Rust test exists");
});

test("on macOS the tray opens the popover from both buttons and never attaches the native menu", () => {
  const source = fs.readFileSync(new URL("../apps/desktop/src-tauri/src/main.rs", import.meta.url), "utf8");
  assert.match(source, /fn attaches_native_menu\(\) -> bool \{\s*!cfg!\(target_os = "macos"\)\s*\}/, "only Windows and Linux keep the native menu");
  assert.match(source, /let tray_builder = if attaches_native_menu\(\) \{ tray_builder\.menu\(&menu\) \} else \{ tray_builder \};/, "the menu is attached through that one rule");
  assert.doesNotMatch(source, /\.tooltip\("Arca · your files, on your devices"\)\s*\.menu\(&menu\)/, "the menu is never attached unconditionally");
  assert.match(source, /fn opens_popover\(button: tauri::tray::MouseButton\) -> bool \{\s*button == tauri::tray::MouseButton::Left \|\| \(cfg!\(target_os = "macos"\) && button == tauri::tray::MouseButton::Right\)\s*\}/, "a right click opens the popover on macOS");
  assert.match(source, /if !opens_popover\(button\) \{return;\}/, "the tray click handler asks that rule for every button");
  assert.match(source, /fn macos_opens_the_popover_from_both_buttons_and_attaches_no_native_menu\(\)/, "the Rust test exists");
});

test("a Dock click shows the main window again when it is hidden or minimized", () => {
  const source = fs.readFileSync(new URL("../apps/desktop/src-tauri/src/main.rs", import.meta.url), "utf8");
  assert.match(source, /\.build\(tauri::generate_context!\(\)\)\s*\.expect\("Unable to launch Arca"\)\s*\.run\(\|app, event\| \{\s*#\[cfg\(target_os = "macos"\)\]\s*if let tauri::RunEvent::Reopen \{ \.\. \} = event \{\s*if reopen_shows_window\(main_window_showing\(app\)\) \{\s*show_main_window\(app\);/, "the Reopen event shows the window");
  assert.match(source, /fn reopen_shows_window\(main_showing: bool\) -> bool \{\s*!main_showing\s*\}/, "a visible window is left alone");
  assert.match(source, /w\.is_visible\(\)\.unwrap_or\(false\) && !w\.is_minimized\(\)\.unwrap_or\(false\)/, "hidden and minimized both count as not showing");
  assert.match(source, /fn show_main_window[\s\S]*?w\.show\(\);\s*let _ = w\.unminimize\(\);\s*let _ = w\.set_focus\(\);[\s\S]*?t\.hide\(\)/, "one function shows, unminimizes, focuses and closes the popover");
  assert.match(source, /"open" => \{\s*show_main_window\(app\);\s*\}/, "Open Arca uses it too");
  assert.match(source, /fn a_dock_click_shows_the_window_only_while_it_is_not_showing\(\)/, "the Rust test exists");
});

test("the tray tells a first sync still to come from a sync that is pending", async (t) => {
  const ui = await tray(t, { role: "replica", phase: "idle", lastSync: null, volumes: [folder("docs", { sync: { state: "pending", lastCompleted: LAST } })] });
  assert.equal(ui.$(".tray-heading strong").textContent, "Pending");
  assert.match(ui.$(".tray-heading p").textContent, /^Last completed /);
  const source = fs.readFileSync(new URL("../apps/desktop/src-tauri/src/main.rs", import.meta.url), "utf8");
  assert.match(source, /"idle" if tray_state\(status\) == "alert" => "Arca · needs attention",\s+"idle" if status\["lastSync"\]\.is_null\(\)[\s\S]{0,160}\["lastCompleted"\][\s\S]{0,60}=> "Arca · not synced yet",\s+"idle" => "Arca · sync pending",/);
});
