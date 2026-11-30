import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const components = fs.readFileSync(new URL("../apps/mobile/src/components.jsx", import.meta.url), "utf8");
const app = fs.readFileSync(new URL("../apps/mobile/src/App.jsx", import.meta.url), "utf8");
const theme = fs.readFileSync(new URL("../apps/mobile/src/theme.js", import.meta.url), "utf8");

test("a sheet draws no status line of its own while an action runs", () => {
  const sheet = components.slice(components.indexOf("export function Sheet("), components.indexOf("export function ConfirmDialog("));
  assert.doesNotMatch(sheet, /busyLabel/);
  assert.doesNotMatch(sheet, /<Busy/);
  assert.match(sheet, /press: \(label\) => \{\s+if \(busy\) return;\s+armed\.current = !!label;\s+setPressed\(label\);/, "a tap during a run never moves the dots");
  assert.match(sheet, /if \(busy && !armed\.current\) setPressed\(null\);\s+if \(!busy\) setPressed\(null\);\s+armed\.current = false;\s+\}, \[busy\]\);/, "a row keeps the dots only for the run its own tap started");
  assert.match(sheet, /armed\.current = false;\s+setPressed\(null\);\s+\}, \[title\]\);/, "another sheet forgets the row");
  const button = components.slice(components.indexOf("export function Button("), components.indexOf("export function Field("));
  assert.match(button, /sheet\?\.press\(null\);\s+onPress\?\.\(\);/, "a button's tap disarms the last row");
  assert.match(sheet, /<SheetAction\.Provider value=\{action\}>\s+<SheetSlot\.Provider/);
  assert.match(sheet, /\{footer != null && \(\s+<SheetAction\.Provider value=\{action\}>\s+<View style=\{s\.sheetFooter\}>\{footer\}<\/View>/, "footer buttons reach the sheet's action too");
  assert.doesNotMatch(app, /busyLabel|setActionLabel|"Working…"/, "no generic Working… label reaches a sheet");
});

test("the action row that started a sheet's action carries the Busy dots in its icon slot", () => {
  const row = components.slice(components.indexOf("export function ActionRow("), components.indexOf("export function StatusRow("));
  assert.match(row, /const running = !!sheet\?\.busy && sheet\.pressed === label;/);
  assert.match(row, /sheet\?\.press\(label\);\s+onPress\?\.\(\);/);
  assert.match(row, /disabled && !running && s\.disabled/, "the running row is not dimmed with the others");
  assert.match(row, /running \? \(\s+<View style=\{s\.actionRowMark\}>\s+<Busy /);
  assert.match(row, /<Icon name=\{icon\} size=\{g\.buttonIcon\}/);
  assert.match(theme, /actionRowMark: \{ width: g\.buttonIcon, height: g\.buttonIcon, alignItems: "center", justifyContent: "center" \}/);
});

test("a sheet's commit buttons show their own busy state", () => {
  assert.doesNotMatch(app, /label="(Change address|Rename|Restore selected)"\s+busy=\{busy\}/);
});

test("a sheet is busy, locked open and shows an error only for an action it started", () => {
  assert.match(app, /setActionSheet\(openSheet\.current\);\s+setActionKey\(options\.key \|\| null\);\s+setBusy\(true\);/, "each action remembers the sheet open when it started");
  assert.match(app, /const ownSheet = !!shownSheet && actionSheet === shownSheet;\s+const sheetBusy = busy && ownSheet;/);
  assert.match(app, /videoSheet\(shownSheet\)\)\}\s+busy=\{sheetBusy\}\s+notice=\{\s+!!error &&\s+ownSheet && \(\s+<ErrorNotice\s+error=\{error\}\s+retry=\{retryAction\.current\}/);
  assert.doesNotMatch(app, /\{!!error && shownSheet\.kind !== "folder-actions"/);
  for (const label of ["Change address", "Rename", "Start streaming", "Start syncing", "Restore selected"]) {
    const at = app.indexOf(`label="${label}"`);
    assert.match(app.slice(at, at + 300), /busy=\{sheetBusy\}/, label);
  }
  assert.match(app, /locked=\{actionLocked\}\s+busy=\{sheetBusy\}\s+enable=\{configureGallery\}/);
  const gallery = fs.readFileSync(new URL("../apps/mobile/src/GallerySource.jsx", import.meta.url), "utf8");
  assert.match(gallery, /label=\{source \? "Save changes" : "Enable uploads"\}\s+busy=\{busy\}/);
  const sheet = components.slice(components.indexOf("export function Sheet("), components.indexOf("export function ConfirmDialog("));
  assert.match(sheet, /\{!!notice && <View style=\{menu \? s\.sheetNotice : undefined\}>\{notice\}<\/View>\}/, "a menu sheet insets its error like its rows");
  assert.match(theme, /sheetNotice: \{ paddingHorizontal: wide \? g\.workspaceInset : g\.rowPaddingX \}/);
});

test("local actions own their sheet and a running select sheet keeps its mode and buttons", () => {
  assert.match(app, /localAction\.current = true;\s+setActionSheet\(openSheet\.current\);/, "a sheet's share failure shows in that sheet");
  assert.match(app, /onChange=\{\(value\) => !sheetBusy && setSheet\(\{ \.\.\.shownSheet, mode: value \}\)\}/);
  assert.match(app, /label="Start streaming"[\s\S]{0,120}disabled=\{actionLocked\}/);
  assert.match(app, /disabled=\{tooBig \|\| actionLocked\}\s+busy=\{sheetBusy\}/);
  const music = fs.readFileSync(new URL("../apps/mobile/src/MusicLibrary.jsx", import.meta.url), "utf8");
  assert.match(music, /<Button primary label=\{label\} disabled=\{!ready\} busy=\{busy\}/, "Create and Rename playlist show their own busy state");
  assert.equal((music.match(/locked=\{locked\}\s+busy=\{busy\}/g) || []).length, 2);
  assert.match(app, /locked=\{actionLocked\}\s+busy=\{sheetBusy\}\s+open=\{setSheet\}/);
});
