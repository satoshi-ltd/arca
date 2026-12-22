import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { enterKind, screenDepth } from "../apps/mobile/src/screen-depth.js";

const app = fs.readFileSync(new URL("../apps/mobile/src/App.jsx", import.meta.url), "utf8");
const base = { onboarding: false, step: "welcome", detail: false, inFolder: true, musicLevel: null, videoRoute: null, directory: "" };

test("every step deeper pushes forward and every step back pushes back", () => {
  const at = (fields) => screenDepth({ ...base, ...fields });
  assert.equal(enterKind(at({ directory: "2026" }), at({})), "forward", "a sub-folder");
  assert.equal(enterKind(at({ directory: "2026/trip" }), at({ directory: "2026" })), "forward");
  assert.equal(enterKind(at({}), at({ directory: "2026" })), "back");
  assert.equal(enterKind(at({ videoRoute: [{ kind: "home" }, { kind: "movie" }] }), at({ videoRoute: [{ kind: "home" }] })), "forward", "a title page");
  assert.equal(enterKind(at({ musicLevel: 2 }), at({ musicLevel: 1 })), "forward", "artist to album");
  assert.equal(enterKind(at({ inFolder: false }), at({})), "back", "back to Folders");
  assert.equal(enterKind(at({ detail: true }), at({ directory: "a/b/c" })), "forward", "a file detail is always deeper");
  assert.equal(enterKind(at({ onboarding: true, step: "pair" }), at({ onboarding: true, step: "welcome" })), "forward", "the next onboarding step");
  assert.equal(enterKind(at({ musicLevel: 0 }), at({ musicLevel: 0 })), "fade", "a tab switch at the same level");
});

test("the screen remounts on every level and restores the scroll it left when going back", () => {
  assert.match(app, /key=\{screenKey\}/);
  const key = app.split("\n").find((line) => line.includes("const screenKey = "));
  for (const part of ['${onboarding ? onboardingStep : ""}', "videoRoute.length}:${videoRoute.length > 1 ? videoRoute.at(-1).id ?? \"\" : \"\"}", ":${directory}"]) assert.ok(key.includes(part), part);
  assert.match(app, /\{!musicView && <ScrollMemory id=\{screenKey\} restore=\{screenEnter === "back"\} \/>\}/);
  const pane = fs.readFileSync(new URL("../apps/mobile/src/KeyboardPane.jsx", import.meta.url), "utf8");
  assert.match(pane, /if \(restore\) frame = requestAnimationFrame\([\s\S]*?scrollTo\(scrollOffset\(id\)\)/);
  assert.match(pane, /keepScroll\(id, live\.current\?\.offset\(\) \?\? 0\)/);
});

test("a tab change or leaving setup fades, and a video title or season change keeps the library mounted", () => {
  assert.match(app, /const place = `\$\{onboarding\}:\$\{view\}`;/);
  assert.match(app, /const screenEnter = place === lastPlace\.current \? enterKind\(depth, lastDepth\.current\) : "fade";/);
  const key = app.split("\n").find((line) => line.includes("const screenKey = "));
  assert.doesNotMatch(key, /JSON\.stringify\(videoRoute/, "a season or tab inside a title never remounts the screen");
  const library = fs.readFileSync(new URL("../apps/mobile/src/VideoLibrary.jsx", import.meta.url), "utf8");
  assert.match(library, /const \[sort, setSortState\] = useState\(\(\) => librarySort\.current\);/, "the chosen sort survives opening a title");
});

test("on the Fold, opening a show or album beside its list keeps the list mounted", () => {
  const key = app.split("\n").find((line) => line.includes("const screenKey = "));
  assert.ok(key.includes("musicAt ? musicAt.level + 1 : musicRoute.length"));
  assert.ok(key.includes("musicAt ? musicRoute[musicAt.level] : musicRoute.at(-1)"));
});

test("Back on a file names the place it returns to", async () => {
  const { detailBack } = await import("../apps/mobile/src/screen-depth.js");
  assert.equal(detailBack("Folders", true), "Folder");
  assert.equal(detailBack("Folders", false), "Folders", "a file opened from Search over the Folders list");
  for (const tab of ["Devices", "History", "Settings"]) {
    assert.equal(detailBack(tab, false), tab);
    assert.equal(detailBack(tab, true), tab, `${tab} is what shows, whatever folder waits behind it`);
  }
  const app = fs.readFileSync(new URL("../apps/mobile/src/App.jsx", import.meta.url), "utf8");
  assert.match(app, /label=\{detailBack\(view, !!folder\)\}\s+icon="back"/);
});

test("the breadcrumb opens on its last crumb", () => {
  const components = fs.readFileSync(new URL("../apps/mobile/src/components.jsx", import.meta.url), "utf8");
  const crumbs = components.slice(components.indexOf("export function Breadcrumbs("), components.indexOf("const AnimatedSafeArea"));
  assert.match(crumbs, /const toEnd = \(\) => strip\.current\?\.scrollToEnd\(\{ animated: false \}\);/);
  assert.match(crumbs, /<ScrollView\s+ref=\{strip\}[\s\S]*?onLayout=\{toEnd\}\s+onContentSizeChange=\{toEnd\}/);
});

test("Recent titles a change with the file's name, versions line up on the Fold, and a filtered History offers everything", () => {
  const read = (name) => fs.readFileSync(new URL(`../apps/mobile/src/${name}`, import.meta.url), "utf8");
  const recent = read("FolderRecent.jsx");
  assert.match(recent, /\{historyPath\(row\.path\)\.name\}/);
  assert.match(recent, /\{!!historyPath\(row\.path\)\.dir && `\$\{historyPath\(row\.path\)\.dir\} · `\}\s+\{historyCaption\(/);
  const versions = read("FileHistory.jsx");
  assert.match(versions, /style=\{\[s\.mono, s\.historyRevision\]\}>rev \{row\.rev\}<\/Text>\}\s+\{\(wide \|\| row\.rev === target\.currentRev \|\| restorable\(row\)\) && \(\s+<View style=\{wide && s\.versionAction\}>/);
  assert.match(read("theme.js"), /versionAction: \{ width: Math\.ceil\(128 \* fontScale \* textScale\), flexShrink: 0, alignItems: "flex-end" \}/);
  assert.match(
    read("App.jsx"),
    /action=\{\s+\(historyFilter !== "revisions" \|\| !!historyVolume\) && \(\s+<Button\s+label="Show all changes"\s+icon="history"\s+onPress=\{\(\) => \{\s+setHistoryVolume\(""\);\s+setHistoryFilter\("revisions"\);/,
  );
});
