import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import * as copy from "../apps/mobile/src/confirm-copy.js";
import { titledError } from "../apps/mobile/src/action-errors.js";
import { errorNotice } from "../apps/desktop/src/notice-contract.js";
import { DELETED_HERE, NOT_HERE_YET, missingNote } from "../apps/mobile/src/file-history.js";
import { recentWhen } from "../apps/mobile/src/history-days.js";
import { deviceStatus, folderStatus, localCopyNote } from "../apps/mobile/src/home-data.js";
import { SEARCH_COVERS, searchKey, searchPending } from "../apps/mobile/src/search-local.js";
import { crashScheme, rememberTheme } from "../apps/mobile/src/crash-theme.js";

const read = (name) => fs.readFileSync(new URL(`../apps/mobile/src/${name}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const app = read("App.jsx");

test("Erase this device names the exact device in its field and says when the typed name does not match", () => {
  const erase = copy.eraseDevice({ folders: 1, size: 10, pending: 0, name: "Pixel 9 Pro Fold" });
  assert.equal(erase.confirmLabel, "Type “Pixel 9 Pro Fold” to confirm");
  const dialog = read("components.jsx").slice(read("components.jsx").indexOf("export function ConfirmDialog("), read("components.jsx").indexOf("export function SelectionBar("));
  assert.match(dialog, /hint=\{typed !== confirmName \? NAME_MISMATCH : undefined\}/);
  assert.match(read("components.jsx"), /export const NAME_MISMATCH = "Doesn’t match yet: type the name exactly as shown\.";/);
});

test("cancelling Erase resolves quietly and a failed erase is titled for the erase", () => {
  const erase = app.slice(app.indexOf("async function destroy()"), app.indexOf("function disconnect()"));
  assert.match(erase, /key: "erase",\s+\},\s+\),\s+\);\s+\}\s*$/, "confirm() gets no third argument, so Cancel calls nothing");
  assert.match(erase, /errorTitle: "Could not erase this device"/);
  assert.match(app, /errorCode\.current = \{ message, code: e\.code, hubOnly: !!options\.hubOnly, title: options\.errorTitle \};/);
  assert.match(app, /titledError\(\s+errorNotice\([\s\S]*?\),\s+errorCode\.current\.message === error \? errorCode\.current\.title : undefined,\s+\)/);
  const failed = titledError(errorNotice("Device files could not be removed"), "Could not erase this device");
  assert.equal(failed.title, "Could not erase this device");
  assert.equal(titledError(errorNotice("Network request failed"), "Could not erase this device").title, "Hub unreachable", "a specific title is kept");
  assert.equal(titledError(errorNotice("boom"), undefined).title, "Could not complete action");
});

test("a file that is not on the phone says why its actions are dimmed", () => {
  const base = { localEntry: null, connected: true, offline: false, current: { rev: 5 } };
  assert.equal(missingNote(base), NOT_HERE_YET);
  assert.equal(NOT_HERE_YET, "Not on this phone yet. Open, Share, Rename and Delete work once it downloads.");
  assert.equal(missingNote({ ...base, current: { rev: 4, deleted: true } }), DELETED_HERE);
  assert.equal(DELETED_HERE, "Deleted · restore a version to get it back.");
  assert.equal(missingNote({ ...base, localEntry: { uri: "file://a" } }), null, "a file on the phone shows no line");
  assert.equal(missingNote({ ...base, connected: false }), null, "offline captions stay as they are");
  assert.equal(missingNote({ ...base, offline: true }), null);
  assert.match(read("FileHistory.jsx"), /const missing = missingNote\(\{ localEntry, connected, offline, current \}\);[\s\S]*?\{!!missing && <Text style=\{s\.caption\}>\{missing\}<\/Text>\}/);
  assert.match(app, /label="Open"[\s\S]{0,200}?disabled=\{!engine\.current \|\| !sheet\.localEntry\}\s+reason=\{missingNote\(\{/, "Open carries the reason");
});

test("a narrow Recent row ends with the time today and the short date otherwise", () => {
  const now = new Date(2026, 11, 1, 15, 0);
  assert.equal(recentWhen(new Date(2026, 11, 1, 14, 32).toISOString(), now), "14:32");
  assert.equal(recentWhen(new Date(2026, 10, 30, 17, 48).toISOString(), now), "Nov 30");
  assert.equal(recentWhen(new Date(2026, 8, 30, 9, 12).toISOString(), now), "Sep 30");
  const recent = read("FolderRecent.jsx");
  assert.match(recent, /\{historyCaption\(row, bytes\(row\.size\)\)\}\s+\{!wide && !!row\.created && \(\s+<Text style=\{s\.tabularTime\}>\{` · \$\{recentWhen\(row\.created\)\}`\}<\/Text>/);
  assert.match(recent, /\{wide && <Text numberOfLines=\{1\} style=\{\[s\.mono, s\.historyRevision\]\}>rev \{row\.rev\}<\/Text>\}\s+\{wide && <Text style=\{\[s\.caption, s\.historyDate\]\}>\{date\(row\.created\)\}<\/Text>\}/, "wide rows use History's columns");
});

test("a pending disconnect offers Disconnect anyway behind a confirmation in the hub's sheet", () => {
  const spec = copy.disconnectAnyway("casa");
  assert.equal(spec.title, "Disconnect from casa?");
  assert.equal(spec.message, "casa cannot be reached, so it cannot be told. This phone stops syncing and keeps its local files; casa keeps a stale entry for it that you can remove in its Devices.");
  assert.equal(spec.label, "Disconnect anyway");
  assert.equal(spec.destructive, true);
  const hub = read("HubConnection.jsx");
  assert.doesNotMatch(hub, /Retry disconnect/, "the row keeps its ⋯ while leaving is pending");
  assert.match(hub, /icon="more"/);
  const sheet = app.slice(app.indexOf('{shownSheet.kind === "hub-actions" && sheetLeaving && ('), app.indexOf('{shownSheet.kind === "hub-actions" && !sheetLeaving && ('));
  assert.ok(sheet.indexOf('label="Retry disconnect"') > 0 && sheet.indexOf('label="Retry disconnect"') < sheet.indexOf('label="Disconnect anyway…"'));
  assert.match(sheet, /label="Disconnect anyway…"\s+icon="unplug"\s+danger/);
  const forced = app.slice(app.indexOf("function disconnectAnyway()"), app.indexOf("const [directory, setDirectory]"));
  assert.match(forced, /confirm\(confirmCopy\.disconnectAnyway\(catalog\?\.name\), \(\) =>/);
  assert.match(forced, /await client\.forgetHub\(\);/);
  assert.doesNotMatch(forced, /destroy|unselect|remove/i, "local files and destinations stay");
});

test("the Fold's Local copy card names why the first copy is not finishing", () => {
  const base = { issue: null, completed: null, paused: false, offline: false, connected: true };
  assert.equal(localCopyNote({ ...base, paused: true }), "Sync is paused · resume to finish the first copy.");
  assert.equal(localCopyNote({ ...base, offline: true }), "Offline · reconnect to finish the first copy.");
  assert.equal(localCopyNote({ ...base, connected: false, paused: true }), "Disconnected · connect to a hub to finish the first copy.");
  assert.equal(localCopyNote(base), "Keep the app open to finish syncing.");
  assert.equal(localCopyNote({ ...base, paused: true, completed: "2026-12-01" }), "Available offline.");
  assert.equal(localCopyNote({ ...base, paused: true, issue: "ENOSPC" }), "Sync is paused · resume to finish the first copy.");
  assert.match(app, /\{localCopyNote\(\{\s+issue: folderIssue\(currentFolder\),/);
});

test("Search shows a scaffold while a query is pending and names Movies & TV when nothing matches", () => {
  const key = searchKey("jasmine", "", 0);
  assert.equal(searchPending("jasmine", "", key), true);
  assert.equal(searchPending("jasmine", searchKey("jasmin", "", 0), key), true, "an older query's results do not settle a new one");
  assert.equal(searchPending("jasmine", key, key), false);
  assert.equal(searchPending("  ", "", searchKey("  ", "", 0)), false);
  assert.equal(SEARCH_COVERS, "Search covers folders, files, photos, music, podcasts and Movies & TV.");
  const search = read("GlobalSearch.jsx");
  assert.match(search, /\{pending && !failure && !items\.length && \(\s+<View accessible accessibilityRole="progressbar" accessibilityLabel="Searching"/);
  assert.match(search, /\{!pending && !!query\.trim\(\) && results/);
  assert.match(search, /finally \{\s+if \(live\) setSettled\(key\);/);
});

test("the folder and the device name one state with one precedence", () => {
  const when = (v) => v;
  const base = { issue: null, syncing: false, completed: null, pending: false, cycle: false };
  for (const input of [
    { connected: false, paused: true, offline: true },
    { connected: false, paused: false, offline: true },
    { connected: true, paused: true, offline: true },
    { connected: true, paused: false, offline: true },
    { connected: true, paused: false, offline: false },
  ])
    assert.equal(folderStatus({ ...base, ...input }), deviceStatus(input, when).word, JSON.stringify(input));
  assert.equal(folderStatus({ ...base, connected: true }), "Not synced yet");
  assert.equal(folderStatus({ ...base, connected: true, issue: "x", offline: true }), "Needs attention");
  assert.match(read("components.jsx"), /const warning = \["Incomplete", "Paused"\]\.includes\(children\);/, "a first copy still to come is neutral");
});

test("Settings keeps the notification and app settings failures in their cards, in product words", () => {
  const settings = app.slice(app.indexOf('label="System notifications"'), app.indexOf("<Eyebrow>Storage</Eyebrow>"));
  assert.match(settings, /run\(\(\) => setNotifications\(v\), \{ place: "notifications" \}\)/);
  assert.match(settings, /\{placed\("notifications"\)\}\s+\{placeError\?\.place === "notifications" && placeError\.code === NOTIFICATIONS_DENIED && \(\s+<Button\s+label="Open settings"/);
  assert.match(app, /run\(\(\) => Linking\.openSettings\(\), \{ place: "app-settings" \}\)/);
  assert.match(app, /Arca out of Sleeping apps\.\s+<\/Text>\s+\{placed\("app-settings"\)\}/);
  assert.match(app, /setPlaceError\(\{ place: options\.place, message: placeMessage\(e, options\.hubOnly\), code: e\.code \}\)/);
  assert.doesNotMatch(app, /\$\{engine\.current\.nameReportError\}/);
  assert.match(app, /body: `Not updated on the hub yet\. It reaches the hub once \$\{client\.state\(\)\.catalog\?\.name \|\| "your hub"\} answers\.`/);
  assert.match(read("runtime.js"), /new Error\("Allow Arca notifications in system settings\."\)/);
  const item = errorNotice("Allow Arca notifications in system settings.");
  assert.equal(item.body, "Allow Arca notifications in system settings.");
});

test("the crash screen uses the saved theme and keeps the trace under Details", () => {
  assert.equal(crashScheme("dark", "light"), "light");
  assert.equal(crashScheme("light", "dark"), "dark");
  assert.equal(crashScheme("dark", "system"), "dark");
  assert.equal(crashScheme("light", null), "light");
  rememberTheme("light");
  assert.equal(crashScheme("dark"), "light", "the theme App saw last applies");
  rememberTheme(undefined);
  assert.equal(crashScheme("dark"), "dark");
  assert.match(app, /useEffect\(\(\) => rememberTheme\(prefs\.theme\), \[prefs\.theme\]\);/);
  const boundary = read("ErrorBoundary.jsx");
  assert.match(boundary, /const scheme = crashScheme\(Appearance\.getColorScheme\(\)\);/);
  assert.match(boundary, /state = \{ error: null, generation: 0, open: false, copied: "" \};/);
  assert.match(boundary, /accessibilityState=\{\{ expanded: open \}\}/);
  assert.match(boundary, /\{open && \(\s+<ScrollView style=\{s\.details\}>/);
  assert.match(boundary, /\(\) => this\.flash\("Copied"\),\s+\(\) => this\.flash\("Copy unavailable"\),/);
  assert.match(boundary, /setTimeout\(\(\) => this\.setState\(\{ copied: "" \}\), 2000\)/);
  assert.match(boundary, /\{copied \|\| "Copy details"\}/);
});
