import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { libraryState } from "../apps/mobile/src/library-states.js";
import { historyEmpty, offlineHistory } from "../apps/mobile/src/history-empty.js";

const read = (file) => fs.readFileSync(new URL(`../apps/mobile/src/${file}`, import.meta.url), "utf8");
const app = read("App.jsx");
const GLYPHS = { photos: "image", audio: "music", video: "clapperboard" };

test("every library kind says failed, offline, reading and empty with the same table", () => {
  for (const [kind, icon] of Object.entries(GLYPHS)) {
    const failed = libraryState(kind, "failed", { hubName: "Casa", error: "The library index is damaged." });
    assert.deepEqual(failed, { icon, title: "Library unavailable", text: "Could not read this library. Try again.", hint: "The library index is damaged.", retry: true });
    const offline = libraryState(kind, "offline", { hubName: "Casa" });
    assert.equal(offline.icon, icon);
    assert.equal(offline.title, "Nothing saved on this phone");
    assert.match(offline.text, /^You are offline\. /);
    assert.ok(offline.retry && offline.devices);
    const reading = libraryState(kind, "reading");
    assert.deepEqual([reading.icon, reading.title], ["arca", "Reading this library"]);
    assert.equal(libraryState(kind, "empty").icon, "arca");
  }
  assert.equal(libraryState("audio", "offline", { hubName: "Casa" }).text, "You are offline. This library appears once Casa answers.");
  assert.equal(libraryState("video", "offline").text, "You are offline. This library streams from your hub; join your home network or Tailscale to watch.");
  assert.deepEqual(Object.keys(GLYPHS).map((kind) => libraryState(kind, "empty").title), ["No photos yet", "No music on this phone yet", "No videos yet"]);
});

test("a failed read is not called offline, and the three libraries draw the shared component", () => {
  assert.match(read("MusicLibrary.jsx"), /return offline \|\| error \? \(\s+<LibraryState\s+kind="audio"\s+state=\{offline \? "offline" : "failed"\}/);
  assert.match(read("FolderGallery.jsx"), /\{!!error && linked && !sections\.length && \(\s+<LibraryState\s+kind="photos"\s+state="failed"/);
  for (const file of ["MusicLibrary.jsx", "VideoLibrary.jsx", "FolderGallery.jsx"])
    assert.doesNotMatch(read(file), /"You are offline"|"Connect to your hub to watch"/, file);
});

test("saved data shown offline carries one neutral message", () => {
  assert.match(read("components.jsx"), /export function OfflineNote\(\{ children \}\) \{\s+return <InlineMessage icon="wifi-off">\{`Offline · \$\{children\}`\}<\/InlineMessage>;/);
  assert.match(app, /<OfflineNote>showing saved devices<\/OfflineNote>/);
  assert.match(app, /<OfflineNote>showing saved history · recent entries only<\/OfflineNote>/);
  assert.match(read("FolderRecent.jsx"), /<OfflineNote>showing saved versions<\/OfflineNote>/);
  assert.match(read("FileHistory.jsx"), /\{!reachable && !!history\.versions\.length && \(\s+<OfflineNote>showing saved versions<\/OfflineNote>/);
  assert.deepEqual(historyEmpty({ offline: true }), offlineHistory("No saved history"));
  assert.deepEqual(offlineHistory("No saved versions"), { icon: "wifi-off", title: "No saved versions", text: "Offline. Connect to the hub to load its history." });
});

test("Folders and a folder's page show one state card, above the summary, with every action that applies", () => {
  const start = app.indexOf('{screen === "Folders" && (!connected || status.paused) && (');
  assert.ok(start > 0 && start < app.indexOf("<FolderGlance {...glance} />"));
  const card = app.slice(start, app.indexOf("</Card>", start));
  assert.match(card, /title=\{connected \? "Paused" : connection\?\.leaving \? "Disconnection pending" : "Disconnected"\}/);
  assert.match(card, /\{!connected && <Button label="Open Devices"/);
  assert.match(card, /\{!!status\.paused && \(\s+<Button\s+label="Resume"/);
  assert.equal((app.match(/<Card title="Paused">/g) || []).length, 0);
});

test("one-field sheets have no box and mark a refused value at the field", () => {
  for (const kind of ["rename-file", "hub-address"]) {
    const sheet = app.slice(app.indexOf(`{shownSheet.kind === "${kind}" && (`)).split("\n              )}\n")[0];
    assert.doesNotMatch(sheet, /s\.group/, kind);
    assert.match(sheet, new RegExp(`error=\\{placedMessage\\("${kind}"\\)\\}\\s+onChangeText=\\{\\(value\\) => \\{\\s+clearPlace\\("${kind}"\\);`));
    assert.match(sheet, new RegExp(`place: "${kind}"`));
  }
  const music = read("MusicLibrary.jsx");
  const name = music.slice(music.indexOf("function PlaylistName("), music.indexOf("const DOWNLOAD_ACTIONS"));
  assert.doesNotMatch(name, /s\.group/);
  assert.match(name, /error=\{error\}\s+onChangeText=\{\(next\) => \{\s+clearError\(\);/);
  assert.match(app, /place: \["create", "rename"\]\.includes\(kind\) \? "playlist-name" : undefined,/);
});

test("Devices loads inside its list and says what is missing under it", () => {
  const list = app.slice(app.indexOf('<Section label="Devices"'));
  assert.ok(list.indexOf("role=\"Replica\"") < list.indexOf('<Scaffold grouped label="Loading devices" />'));
  assert.match(list, /<\/View>\s+\{machinesLoaded && !machines\?\.length && \(\s+<EmptyState\s+icon="devices"\s+title="No other devices saved"/);
});

test("a refused playlist name does not follow into the next sheet, and a listing failure after a rename still shows", () => {
  assert.match(app, /useEffect\(\(\) => clearPlace\("playlist-name"\), \[sheet\?\.kind\]\);/);
  assert.match(app, /if \(folder\) await listFiles\(\)\.catch\(\(e\) => setError\(e\.message\)\);/);
});

test("a video library that failed becomes live again when the hub recovers unchanged", () => {
  assert.match(app, /!old\.offline && \(fresh\.changed \|\| !old\.live\) \? \{ key, library: fresh\.library, offline: false, live: true \} : old/);
});

test("file detail offers Retry only with a connection, and Devices without one", () => {
  assert.match(read("FileHistory.jsx"), /retry=\{connected \? retry : undefined\}\s+devices=\{connected \? undefined : devices\}/);
  assert.match(app, /devices=\{\(\) => selectTab\("Devices"\)\}\s+retry=/, "file detail is a sheet, so Devices has to close it");
  assert.match(app, /\{\(!connected \|\| history\.offline\) && !!history\.versions\.length && \(\s+<OfflineNote>/);
});
