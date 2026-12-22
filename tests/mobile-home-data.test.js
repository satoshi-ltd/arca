import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

test("the phone Folders screen has no Just arrived row, type icons, no previews and no last file", () => {
  const app = fs.readFileSync(new URL("../apps/mobile/src/App.jsx", import.meta.url), "utf8");
  const components = fs.readFileSync(new URL("../apps/mobile/src/components.jsx", import.meta.url), "utf8");
  assert.doesNotMatch(app, /ArrivalsStrip|homeFromActivity|arrivals/);
  assert.doesNotMatch(components, /ArrivalsStrip|JUST ARRIVED/);
  assert.doesNotMatch(fs.readFileSync(new URL("../apps/mobile/src/home-data.js", import.meta.url), "utf8"), /arrival/i);
  assert.doesNotMatch(app, /latestLine|homeLatest/);
  assert.doesNotMatch(app, /previews/, "a folder row never shows file content");
  assert.doesNotMatch(components, /homeMosaic|homeStack/);
  assert.doesNotMatch(components, /homeConflict/, "a ring only means sync progress");
  assert.doesNotMatch(fs.readFileSync(new URL("../apps/mobile/src/theme.js", import.meta.url), "utf8"), /homeConflict/);
});

test("a folder row carries its state in the leading tile and the caption's first word", async () => {
  const { folderState, machineTone, historyTone } = await import("../apps/mobile/src/home-data.js");
  assert.deepEqual(folderState({ status: "Up to date", conflict: true }), { tone: "warning", word: "Conflict", icon: "conflict" });
  assert.deepEqual(folderState({ status: "Needs attention", conflict: true }), { tone: "danger", word: "Needs attention", icon: "alert" });
  for (const status of ["Paused", "Offline", "Disconnected"])
    assert.deepEqual(folderState({ status }), { tone: "neutral", word: status, icon: null }, `${status} keeps the kind glyph on a neutral tile`);
  assert.deepEqual(folderState({ status: "Incomplete" }), { tone: null, word: "Incomplete", icon: null });
  assert.deepEqual(folderState({ status: "Up to date" }), { tone: null, word: null, icon: null });
  assert.deepEqual(folderState({ status: "Syncing", conflict: true }), { tone: null, word: null, icon: null }, "syncing keeps the progress ring");
  assert.equal(machineTone("Removed"), "danger");
  assert.equal(machineTone("Offline"), "neutral");
  assert.equal(machineTone("Linked"), null);
  assert.equal(historyTone({ path: "a.conflict-x.md" }), "warning");
  assert.equal(historyTone({ path: "a.conflict-x.md", resolved: true }), null);
  assert.equal(historyTone({ path: "a.md", deleted: true }), "neutral");
  const components = fs.readFileSync(new URL("../apps/mobile/src/components.jsx", import.meta.url), "utf8");
  const row = components.slice(components.indexOf("export function FolderRow("), components.indexOf("const TABS"));
  assert.doesNotMatch(row, /<Badge/, "folder rows show no state chip");
  assert.match(row, /state\.tone === "warning" && s\.tileWarning/);
  assert.match(row, /state\.tone === "danger" && s\.tileDanger/);
  assert.match(row, /state\.tone === "neutral" && s\.tileNeutral/);
  assert.match(row, /name=\{state\.icon \|\| icon\}/);
  const theme = fs.readFileSync(new URL("../apps/mobile/src/theme.js", import.meta.url), "utf8");
  assert.match(theme, /tileWarning: \{ backgroundColor: c\.warningBg \}/);
  assert.match(theme, /tileDanger: \{ backgroundColor: c\.dangerBg \}/);
  assert.match(theme, /tileNeutral: \{ backgroundColor: c\.hover \}/);
  const machine = components.slice(components.indexOf("export function MachineRow("), components.indexOf("export function SettingsGroup("));
  assert.match(machine, /<Badge>\{state\}<\/Badge>/, "devices keep their chip");
  assert.match(machine, /tone === "danger" && s\.tileDanger/);
});

test("Recent and History draw a revision the same way: one tinted glyph tile and one caption", async () => {
  const { historyCaption } = await import("../apps/mobile/src/home-data.js");
  assert.equal(historyCaption({ path: "a.md", deleted: true }, "1.0 KB"), "Deleted · recoverable");
  assert.equal(historyCaption({ path: "a.conflict-x.md" }, "1.0 KB"), "Conflict copy retained");
  assert.equal(historyCaption({ path: "a.conflict-x.md", resolved: true }, "1.0 KB"), "Conflict resolved · copy kept");
  assert.equal(historyCaption({ path: "a.md", resolved: true }, "1.0 KB"), "1.0 KB", "only a conflict copy reads resolved");
  const read = (name) => fs.readFileSync(new URL(`../apps/mobile/src/${name}`, import.meta.url), "utf8");
  for (const name of ["App.jsx", "FolderRecent.jsx"]) {
    assert.match(read(name), /<HistoryGlyph row=\{row\} \/>/, name);
    assert.match(read(name), /\{historyCaption\(row, bytes\(row\.size\)\)\}/, name);
  }
  const glyph = read("components.jsx").match(/export function HistoryGlyph[\s\S]*?\n\}/)[0];
  assert.match(glyph, /s\.historyGlyph, tone === "warning" && s\.tileWarning, tone === "neutral" && s\.tileNeutral/);
});

test("with the hub away a streamed library's caption counts what still plays on the phone", async () => {
  const { streamedOfflineCaption } = await import("../apps/mobile/src/home-data.js");
  const rows = new Map([
    ["v:a", { volume: "v", state: "done" }],
    ["v:b", { volume: "v", state: "done" }],
    ["v:c", { volume: "v", state: "queued" }],
    ["m:a", { volume: "m", state: "done" }],
  ]);
  assert.equal(streamedOfflineCaption("v", true, rows), "2 downloads to watch");
  assert.equal(streamedOfflineCaption("m", false, rows), "1 track downloaded");
  assert.equal(streamedOfflineCaption("x", true, rows), "Nothing downloaded");
  const app = fs.readFileSync(new URL("../apps/mobile/src/App.jsx", import.meta.url), "utf8");
  const row = app.slice(app.indexOf("const streamedRow = "), app.indexOf("const shownFavorites"));
  assert.match(row, /status=\{status\.offline \? "Offline" : undefined\}/, "the row carries Offline as its state word on the neutral tile");
  assert.match(app.slice(app.indexOf("const streamedCaption = "), app.indexOf("const streamedRow = ")), /if \(status\.offline\) return streamedOfflineCaption/);
});

test("a library's header line says what it is reading or what is downloaded, and offline wins", async () => {
  const { libraryLine, libraryState } = await import("../apps/mobile/src/home-data.js");
  const downloads = new Map([["m:a", { volume: "m", state: "done" }]]);
  assert.equal(libraryLine({ volume: "m", downloads }), "", "nothing to say leaves the usual counts");
  assert.equal(libraryLine({ indexing: true, tracks: 1204 }), "Reading… 1,204 tracks so far");
  assert.equal(libraryLine({ indexing: true, tracks: 1, episodes: true }), "Reading… 1 episode so far");
  assert.equal(libraryLine({ indexing: true }), "Reading…");
  assert.equal(libraryLine({ video: true, indexing: { done: 412, total: 1280 }, matching: { done: 1, total: 2 } }), "Reading 412 of 1,280 videos…");
  assert.equal(libraryLine({ video: true, matching: { done: 3, total: 8 } }), "Matching 3 of 8 titles…");
  assert.equal(libraryLine({ video: true, indexing: true }), "Reading videos…");
  assert.equal(libraryLine({ offline: true, indexing: true, tracks: 9, volume: "m", downloads }), "Offline · 1 track downloaded");
  assert.equal(libraryLine({ video: true, offline: true, volume: "v", downloads }), "Offline · Nothing downloaded");
  assert.deepEqual(["Offline · 1 track downloaded", "Reading… 3 tracks so far", "Matching titles…", "3 tracks", ""].map(libraryState), ["Offline", "Reading", "Matching", "", ""]);
  for (const kept of [{ indexing: true, tracks: 9 }, { video: true, indexing: { done: 412, total: 1280 } }, { video: true, matching: { done: 3, total: 8 } }])
    assert.equal(libraryLine({ ...kept, live: false }), "", "a reading the hub left halfway is not announced as going on");
  const app = fs.readFileSync(new URL("../apps/mobile/src/App.jsx", import.meta.url), "utf8");
  assert.match(app, /const hubAway = !!status\.offline \|\| !connected;\s+const videoAway = hubAway \|\| !!shownVideo\?\.offline;/, "a reload with the hub away does not flip the line");
  assert.match(app, /offline: !currentFolder\?\.selected && videoAway,\s+live: !videoAway,/, "a kept Movies & TV library keeps its usual line offline");
  assert.match(app, /offline: audioStreaming && hubAway,\s+live: !hubAway && !status\.paused,/, "so does a kept Audio library, and a paused one");
  assert.match(app, /tracks: shownMusic\.library\.read,/);
  assert.match(app, /announce\(headerLine\);\s+\}, \[lineFolder, lineState\]\);/, "a screen reader hears the state, not each count");
});

test("an up-to-date folder sums up in three short facts, and anything else keeps the full summary", async () => {
  const { folderGlance } = await import("../apps/mobile/src/home-data.js");
  const now = new Date(2026, 11, 17, 12).getTime();
  const at = (ms, saved = false) => ({ change: { created: new Date(now - ms).toISOString(), path: "a.md", author: "mac" }, saved });
  const base = { state: "Up to date", conflicts: 0, change: at(2 * 3600000), retention: "1m", now };
  assert.deepEqual(folderGlance(base), {
    cells: [["Status", "Up to date"], ["Last change", "2 h ago"], ["Versions", "30 days"]],
    label: "Up to date, last change 2 hours ago, versions kept 30 days",
  });
  const spoken = (ms) => [folderGlance({ ...base, change: at(ms) }).cells[1][1], folderGlance({ ...base, change: at(ms) }).label.split(", versions")[0]];
  assert.deepEqual(spoken(5000), ["just now", "Up to date, last change just now"]);
  assert.deepEqual(spoken(60000), ["1 min ago", "Up to date, last change 1 minute ago"]);
  assert.deepEqual(spoken(3600000), ["1 h ago", "Up to date, last change 1 hour ago"]);
  assert.deepEqual(spoken(3 * 86400000), ["Dec 14", "Up to date, last change December 14"], "a date leaves its time to Recent, so it fits a third of the line");
  assert.deepEqual(spoken(400 * 86400000)[0], "Nov 12, 2025");
  const off = folderGlance({ ...base, retention: "off" });
  assert.equal(off.cells[2][1], "Off");
  assert.equal(off.label, "Up to date, last change 2 hours ago, older versions not kept");
  assert.equal(folderGlance({ ...base, retention: "forever" }).label, "Up to date, last change 2 hours ago, versions kept forever");
  assert.equal(folderGlance({ ...base, change: undefined }).cells[1][1], "…", "a change still being read holds its place, so the files below do not jump");
  const visit = folderGlance({ ...base, state: "Syncing", rest: "Up to date" });
  assert.deepEqual(visit.cells, [["Status", "Syncing"], ["Last change", "2 h ago"], ["Versions", "30 days"]], "a visit with nothing left to download changes the word, not the height");
  assert.equal(visit.label, "Syncing, last change 2 hours ago, versions kept 30 days");
  assert.equal(folderGlance({ ...base, state: "Syncing", rest: "Waiting" }), null, "a sync with something left to download");
  for (const state of ["Syncing", "Waiting", "Paused", "Needs attention", "Offline", "Disconnected", "Incomplete", "Not synced yet"])
    assert.equal(folderGlance({ ...base, state }), null, state);
  assert.equal(folderGlance({ ...base, conflicts: 1 }), null, "a conflict");
  assert.equal(folderGlance({ ...base, change: null }), null, "a change that could not be read");
  assert.equal(folderGlance({ ...base, change: { change: null, saved: false } }), null, "a folder with no changes yet");
  assert.equal(folderGlance({ ...base, change: at(5000, true) }), null, "a change last known while offline");
});

test("the phone draws the short summary as one sentence, and a first label only under something else", () => {
  const app = fs.readFileSync(new URL("../apps/mobile/src/App.jsx", import.meta.url), "utf8");
  const components = fs.readFileSync(new URL("../apps/mobile/src/components.jsx", import.meta.url), "utf8");
  assert.match(app, /\(glance \? <FolderGlance \{\.\.\.glance\} \/> : \(/);
  assert.match(app, /folderGlance\(\{\s+state: folderStateOf\(currentFolder\),\s+rest: folderStateOf\(currentFolder, false\),\s+conflicts: [^\n]+\?\.conflicts,\s+change: shownChange,\s+retention: historyRetention,/);
  assert.match(components, /export function FolderGlance[\s\S]*?<View accessible accessibilityLabel=\{label\} style=\{\[s\.group, s\.statsGrid\]\}>/);
  const section = components.slice(components.indexOf("export function Section("), components.indexOf("export function FolderGlance"));
  assert.match(section, /\{!!label && <Eyebrow style=\{titled && s\.spokenOnly\}>\{label\}<\/Eyebrow>\}/, "the label stays a header for screen readers: iOS ignores one set on a plain View");
  const theme = fs.readFileSync(new URL("../apps/mobile/src/theme.js", import.meta.url), "utf8");
  assert.match(theme, /spokenOnly: \{ position: "absolute", width: 1, height: 1, overflow: "hidden", color: "transparent" \}/, "it takes no room and is still on screen, so it is read");
  assert.match(app, /titled=\{index === 0 && section\.label === view && connected && !status\.paused && !noticeShown\.state && !shownFavorites\.length\}/);
  assert.match(app, /<Section label="Devices" titled=\{!noticeShown\.state\}>/);
});
