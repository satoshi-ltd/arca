import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { noticeMetrics } from "../apps/desktop/src/notice-contract.js";
import { geometry, radius, space } from "../apps/mobile/src/design-tokens.js";
import { palettes } from "../apps/mobile/src/palette.js";

const folder = new URL("../apps/mobile/src/", import.meta.url);
const read = (file) => fs.readFileSync(new URL(file, folder), "utf8").replace(/\r\n/g, "\n");

const theme = read("theme.js");

function makeStyles(wide = false) {
  const context = {
    g: geometry,
    n: noticeMetrics,
    sp: space,
    r: radius,
    palettes,
    StyleSheet: { create: (value) => value, absoluteFillObject: {}, absoluteFill: {} },
  };
  const source = theme
    .replace(/^import .*;$/gm, "")
    .replace("export { palettes };", "")
    .replace("export function styles", "function styles");
  vm.runInNewContext(source + ";this.makeStyles = styles;", context);
  return context.makeStyles(palettes.light, wide, wide, 1, 1);
}

function openings(source) {
  const tags = [];
  for (const { index } of source.matchAll(/<Pressable\b/g)) {
    let depth = 0;
    let end = index;
    for (; source[end] !== ">" || depth; end++) depth += source[end] === "{" ? 1 : source[end] === "}" ? -1 : 0;
    tags.push(source.slice(index, end));
  }
  return tags;
}

const STILL = /style=\{\[?(s\.[A-Za-z]*(?:[Bb]ackdrop|[Ss]crim|MenuDismiss)\b|StyleSheet\.absoluteFill)|accessible=\{false\}|accessibilityLabel="Close favorites"|accessibilityRole="image"|"Hide controls"/;

test("everything the phone lets you press answers the finger, except backdrops and the photo or video itself", () => {
  let checked = 0;
  const still = [];
  for (const file of fs.readdirSync(folder).filter((name) => name.endsWith(".jsx")))
    for (const tag of openings(read(file))) {
      checked++;
      if (!/pressed/.test(tag) && !STILL.test(tag)) still.push(`${file}: ${tag.replace(/\s+/g, " ").slice(0, 160)}`);
    }
  assert.deepEqual(still, []);
  assert.ok(checked > 60, "the scan reads the real pressables");
});

test("rows fill edge to edge while held, and buttons over media take the media control fill", () => {
  const app = read("App.jsx");
  for (const [name, source, label] of [
    ["Files", app, "entryLabel(e)"],
    ["History", app, "`View history for ${row.path}`"],
    ["Recent", read("FolderRecent.jsx"), "View history for"],
    ["Search", read("GlobalSearch.jsx"), 'item.type === "more"'],
  ]) {
    const row = openings(source).find((tag) => tag.includes(label));
    assert.match(row, /pressed && s\.pressed\b/, name);
  }
  const viewer = openings(read("PhotoViewer.jsx")).filter((tag) => tag.includes("s.viewerIconButton"));
  assert.ok(viewer.length >= 4 && viewer.every((tag) => tag.includes("pressed && s.pressedMedia")));
});

test("a setting with a switch is one pressable switch that covers its row", () => {
  const components = read("components.jsx");
  const toggle = components.slice(components.indexOf("export function Toggle("), components.indexOf("export function Scrub("));
  assert.equal(openings(toggle).length, 1);
  assert.match(toggle, /return \(\s+<Pressable\s+accessibilityRole="switch"\s+accessibilityLabel=\{label\}\s+accessibilityHint=\{description\}/);
  assert.match(toggle, /disabled=\{disabled\}\s+onPress=\{\(\) => onChange\(!value\)\}\s+style=\{\(\{ pressed \}\) => \[s\.row, s\.toggleRow, description && s\.settingRowTall, pressed && s\.pressed\]\}/);
  const s = makeStyles();
  for (const [margin, padding] of [["marginHorizontal", "paddingHorizontal"], ["marginVertical", "paddingVertical"]]) {
    assert.equal(s.toggleRow[margin], -s.settingRow[padding], "the fill reaches the row's edges");
    assert.equal(s.toggleRow[padding], s.settingRow[padding], "and the text stays where it was");
  }
  assert.equal(s.toggleRow.minHeight, s.settingRow.minHeight);
  assert.equal(s.group.overflow, "hidden", "the card clips the fill");
});
