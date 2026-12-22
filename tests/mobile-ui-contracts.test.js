import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { transformWithEsbuild } from "vite";
import { noticeMetrics } from "../apps/desktop/src/notice-contract.js";
import { geometry, radius, space } from "../apps/mobile/src/design-tokens.js";
import { palettes } from "../apps/mobile/src/palette.js";
import { fontCap, maxTextScale, railLabelFontCap, textSizes } from "../apps/mobile/src/text-size.js";

const read = (name) => fs.readFileSync(new URL(`../apps/mobile/src/${name}`, import.meta.url), "utf8");
const app = read("App.jsx");
const components = read("components.jsx");
const notice = read("Notice.jsx");
const theme = read("theme.js");

function makeStyles(wide, fontScale, textScale, compact = wide) {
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
  return context.makeStyles(palettes.light, wide, compact, fontScale, textScale);
}

test("the notice dock sits above the measured tab bar, mini player and selection bar", () => {
  assert.match(notice, /export function NoticeStack\(\{ items, onDismiss, onAction, onHold, onRelease, disabled, lift = 0 \}\)/);
  assert.match(notice, /bottom: insets\.bottom \+ lift \+ space\[4\],/);
  assert.match(notice, /height - insets\.top - insets\.bottom - lift - 2 \* space\[4\]/);
  assert.match(app, /<View onLayout=\{\(\{ nativeEvent: \{ layout \} \}\) => setBottomBars\(layout\.height\)\}>\s+\{!onboarding && \(\s+<MiniPlayer[\s\S]+?<SelectionBar[\s\S]+?<Navigation[\s\S]+?<\/View>\s+<\/KeyboardPane>/);
  assert.match(app, /<NoticeStack\s+items=\{noticeShown\.stack\}\s+lift=\{bottomBars\}/);
  assert.doesNotMatch(app, /items=\{noticeShown\.stack\.filter\(\(n\) => n\.kind === "info"\)\}\s+lift=/, "a sheet's own stack covers the bars under it");
  assert.match(app, /const noticeShown = noticeLayout\(noticeItems, \{ attention: wide \? 2 : 1, results: 1 \}\);/, "one card on the phone, two on the Fold, one result");
  assert.match(app, /<StateBanner item=\{noticeShown\.state\} onAction=\{noticeAction\} disabled=\{actionLocked\} \/>/, "a lasting state sits under the header, never over the list");
  assert.match(notice, /export function StateBanner\(\{ item, onAction, disabled \}\)/);
});

test("a notice is drawn by one stack at a time and does not replay its entrance when a sheet moves it", () => {
  assert.match(app, /\{!shownSheet && \(\s+<NoticeStack\s+items=\{noticeShown\.stack\}/, "the main stack waits until the sheet, closing included, is gone");
  assert.doesNotMatch(app, /\(!sheet \|\| detail\) && \(\s+<NoticeStack/, "never alongside a sheet that is still leaving");
  assert.match(app, /<Sheet\s+closing=\{!sheet \|\| detail\}\s+onExited=\{releaseSheet\}\s+overlay=\{\s+<NoticeStack/);
  assert.match(notice, /const seen = useRef\(shown\.has\(shownKey\(item\)\)\)\.current;\s+const progress = useRef\(new Animated\.Value\(seen && !leaving \? 1 : 0\)\)\.current;/, "a notice already on screen mounts in place");
  assert.match(notice, /const shownKey = \(item\) => \(item\.created == null \? null : `\$\{item\.id\}:\$\{item\.created\}`\);/, "a pushed-again notice is new and enters");
  assert.match(notice, /useEffect\(\(\) => \(\) => leaving && shown\.delete\(shownKey\(item\)\), \[leaving\]\);/);
});

test("with a screen reader on a pill keeps a close and holds its timer only while it is drawn", () => {
  assert.match(notice, /screenReaderOn\(\)\.then\(\(on\) => live && setReader\(on\)\);/);
  assert.match(notice, /if \(!reader \|\| !pill \|\| !item\.action \|\| leaving \|\| !onHold\) return;\s+onHold\(item\.id\);\s+return \(\) => onRelease\?\.\(item\.id\);/, "a pill a newer result replaces is released, so it still expires");
  assert.match(notice, /\{\(!pill \|\| reader\) && \(\s+<Pressable\s+accessibilityRole="button"\s+accessibilityLabel="Dismiss notification"/);
  assert.doesNotMatch(notice, /accessibilityActions/);
  assert.equal(app.match(/onHold=\{\(id\) => notices\.hold\(id\)\}\s+onRelease=\{\(id\) => notices\.release\(id\)\}/g).length, 2, "both stacks hold and release through the shared store");
  assert.match(read("announce.js"), /export const screenReaderOn = \(\) => AccessibilityInfo\.isScreenReaderEnabled\(\)\.catch\(\(\) => false\);/);
  assert.match(read("theme.js"), /noticePillMain: \{\s+alignItems: "center",\s+minHeight: g\.touchHeight,\s+paddingVertical: sp\[2\],/);
});

test("Fold rail labels use the pill size, ignore the app text size and cap the system scale", () => {
  for (const textScale of [1, 1.15, 1.3]) {
    const label = makeStyles(true, 1, textScale).compactNavLabel;
    assert.equal(label.fontSize, geometry.pillFont);
    assert.equal(label.lineHeight, geometry.pillLine);
  }
  assert.ok(geometry.pillFont * railLabelFontCap * 4.4 <= 60, "Favorites at the cap fits the 60 dp item");
  assert.equal(components.match(/maxFontSizeMultiplier=\{[^}]*railLabelFontCap/g).length, 2, "both rail label sites cap the scale");
  assert.match(components, /numberOfLines=\{1\}\s+maxFontSizeMultiplier=\{compact \? railLabelFontCap : undefined\}/);
});

test("every list row shares one 44 dp lead slot and the two-line row height", () => {
  const s = makeStyles(false, 1, 1);
  assert.equal(s.leadSlot.width, 44);
  assert.equal(s.homeLead.width, 44);
  assert.equal(s.rowThumb.width, 44);
  assert.equal(s.settingRowTall.minHeight, 74);
  assert.equal(s.folderRow.minHeight, 74);
  assert.equal(s.machineRow.minHeight, 74);
  assert.match(components, /<ProgressRing size=\{g\.touchHeight\}/);
  assert.match(read("FilePreview.jsx"), /<View style=\{s\.leadSlot\}>\s+\{thumbnail \? \(/);
  assert.match(components, /export function HistoryGlyph[\s\S]+?<View style=\{s\.leadSlot\}>\s+<View style=\{\[s\.historyGlyph[\s\S]+?size=\{16\}/);
  assert.match(components, /<View style=\{s\.leadSlot\}>\{tile\}<\/View>/);
  assert.match(app, /s\.settingRow,\s+s\.settingRowTall,\s+s\.separator,\s+\(\(previewEntry/, "Files rows use the tall row");
  assert.match(app, /s\.settingRow,\s+s\.settingRowTall,\s+index > 0 && s\.separator,\s+s\.row,/, "History rows use the tall row");
  assert.match(read("FolderRecent.jsx"), /\[s\.settingRow, s\.settingRowTall, s\.row, index > 0 && s\.separator, pressed && s\.pressed\]/);
  assert.equal((app.match(/<View style=\{s\.leadSlot\}>/g) || []).length, 3, "Copies rows hold their icons in the slot");
});

test("32 dp tiles hold 16 dp glyphs and loading rows inside a list draw no border", () => {
  assert.match(components, /<Icon name=\{icon\} size=\{16\} color=\{c\.accent\} \/>/, "sheet header");
  assert.match(components, /<Icon name=\{icon\} size=\{16\} \/>/, "confirm dialog header");
  assert.match(components, /size=\{wide \? 20 : 16\}\s+color=\{tone === "danger"/, "device tile");
  const s = makeStyles(false, 1, 1);
  assert.equal(s.scaffoldGrouped.borderWidth, 0);
  assert.match(app, /<Scaffold grouped label="Loading files" \/>/);
  assert.match(components, /grouped && s\.scaffoldGrouped/);
});

test("on the phone the folder and file headers put the actions on the back row", () => {
  assert.match(app, /const stackedHeader =\s+!wide &&\s+!onboarding &&\s+\(detail \|\| !\(musicDeep && !musicArtist\)\) &&\s+\(detail \|\| \(!!folder && screen === "Folders"\)\);/);
  assert.equal((app.match(/\{stackedHeader && \(\s+<View style=\{s\.rowAction\}>\s+\{headerLead\}\s+\{headerSync\}/g) || []).length, 2, "file and folder back rows");
  assert.match(app, /\{!stackedHeader && headerLead\}/);
  assert.match(app, /\{!stackedHeader && headerSync\}/);
  assert.match(app, /numberOfLines=\{wide \? undefined : 2\}/, "file titles take two lines");
  assert.match(components, /numberOfLines=\{wide \? undefined : 1\}\s+style=\{detail \? s\.detailTitle : s\.title\}/, "folder titles take one line");
  assert.match(app, /const headerLine = videoView \? unbroken\(videoSubtitle\) : musicLine \? unbroken\(musicLine\) : folderSubtitle;[\s\S]+subtitle=\{headerLine\}/, "subtitles wrap only at the dot");
  assert.match(theme, /headerBack: \{ flexDirection: "row", alignItems: "center", justifyContent: "space-between"/);
});

test("a shared font cap keeps the app text size times the system scale within the layout", () => {
  for (const { value } of textSizes) {
    assert.ok(fontCap(value) >= 1);
    assert.ok(value * fontCap(value) <= Math.max(maxTextScale, value) + 1e-9);
  }
  assert.equal(fontCap(1), maxTextScale);
  assert.equal(fontCap("unknown"), maxTextScale);
  const text = read("Text.jsx");
  assert.match(text, /maxFontSizeMultiplier=\{maxFontSizeMultiplier \?\? cap\}/);
  assert.match(app, /<FontCap\.Provider value=\{fontCap\(prefs\.textSize\)\}>/);
  for (const file of fs.readdirSync(new URL("../apps/mobile/src/", import.meta.url)).filter((name) => name.endsWith(".jsx") && !["Text.jsx", "ErrorBoundary.jsx"].includes(name))) {
    const source = read(file);
    for (const [, names] of source.matchAll(/import \{([^}]*)\} from "react-native";/g))
      assert.doesNotMatch(names, /\bText\b/, `${file} takes Text from the shared wrapper`);
  }
});

test("large text scrolls the music tabs, grows video badges and scales the Fold date column", () => {
  assert.match(read("MusicLibrary.jsx"), /<SegmentedControl\s+options=\{tabs\.map[\s\S]+?fit\s+onChange=\{select\}/);
  assert.match(components, /contentContainerStyle=\{fit \? s\.segmentsFitContent : undefined\}/);
  const s = makeStyles(false, 1, 1.3);
  assert.equal(s.segmentFit.flexShrink, 0, "tabs never shrink below their label");
  assert.equal(s.segmentFit.flexGrow, 1, "tabs fill the width when they fit");
  assert.equal(s.videoBadge.height, undefined);
  assert.equal(s.videoBadge.minHeight, geometry.tagHeight);
  assert.equal(s.videoBadgeText.lineHeight, geometry.tagLine * 1.3);
  const fold = (fontScale, textScale) => makeStyles(true, fontScale, textScale);
  assert.equal(fold(1, 1).historyDate.width, 90);
  assert.equal(fold(1.3, 1.3).historyDate.width, Math.ceil(90 * 1.69));
  assert.equal(fold(1.3, 1.3).historyDate.flexShrink, 0);
});

test("the unfolded Fold stacks every side column into one full-width column and keeps the split from 1100 dp", () => {
  const fold = makeStyles(true, 1, 1, true);
  const large = makeStyles(true, 1, 1, false);
  assert.equal(fold.detailGrid.flexDirection, "column");
  assert.equal(fold.detailSide.width, undefined);
  assert.equal(fold.musicSplit.flexDirection, "column");
  assert.equal(fold.musicSplitList.width, undefined);
  assert.equal(fold.videoEpisodeStill.width, 160);
  assert.equal(fold.videoState.flexDirection, "row");
  assert.equal(large.videoState.flexDirection, "column");
  assert.equal(large.detailGrid.flexDirection, "row");
  assert.equal(large.detailSide.width, geometry.detailSideWidth);
  assert.equal(large.musicSplit.flexDirection, "row");
  assert.equal(large.musicSplitList.width, geometry.detailSideWidth);
  assert.equal(large.videoEpisodeStill.width, 120);
  assert.match(app, /wide,\s+compact,\s+active:/);
});

test("the Fold title page is the desktop hero with only the mark-all action for shows and a single Play for movies", () => {
  const library = read("VideoLibrary.jsx");
  const fold = library.slice(library.indexOf("const heroActions"), library.indexOf("return (\n    <View style={s.musicPage}>\n      <Band item={item} art={art} back={back} backLabel={videoBackLabel(route)} more={() => more(item, season?.season)}>\n        {!wide && stage}"));
  assert.ok(fold.length < library.length / 2, "the Fold's hero ends before the phone's page");
  assert.match(fold, /<WatchedButton watched=\{watched\} show onPress=\{\(\) => mark\(item, !watched\)\} \/>/);
  assert.match(read("VideoLibrary.jsx"), /const unmark = show \? "mark all episodes as unwatched" : "mark as unwatched";\s+if \(!watched\) return <Button label=\{show \? "Mark all episodes as watched" : "Mark as watched"\}/);
  assert.doesNotMatch(fold, /Start over|Continue/);
  assert.equal((fold.match(/primary label=\{playLabel/g) || []).length, 1);
  assert.doesNotMatch(fold.slice(0, fold.indexOf(") : (")), /play\(/, "a show has no Play button in the hero");
  assert.match(library, /if \(compact\)\s+return \(\s+<View style=\{s\.musicPage\}>\s+<Band[\s\S]+?\{hero\}[\s\S]+?\{episodesPane\}/);
  assert.match(library, /upNext=\{ep\.id === target\?\.id\}/);
  assert.match(library, /\(compact \? upNext : ep\.position\) && s\.videoNow/);
  assert.match(read("StickyDetailSide.jsx"), /if \(!wide \|\| compact \|\| !position\)/);
});

test("the phone's Now playing has no Up next, the Fold heads its queue, and search actions open as the shared sheet", () => {
  const now = read("NowPlayingPage.jsx");
  assert.doesNotMatch(now, /queueOpen|shownQueue|nowUpNext|title="Up next"/, "the phone shows no Up next row and no queue sheet");
  assert.match(now, /<ScrollView style=\{s\.flex\} contentContainerStyle=\{s\.searchBody\}>\s+<Eyebrow>Up next<\/Eyebrow>\s+\{queueRows\}/, "the Fold's queue pane is headed Up next");
  assert.match(now, /\{twoPane && !!state\?\.id && <View style=\{s\.nowQueue\}>\{list\}<\/View>\}/);
  assert.doesNotMatch(now, /nowQueueSheet|nowQueueScrim/);
  const search = read("GlobalSearch.jsx");
  assert.match(search, /<Sheet\s+title=\{searchTitle\(shownHeld\)\}\s+subtitle=\{subtitle\(shownHeld\)\}\s+lead=\{<Lead item=\{shownHeld\} cover=\{cover\} \/>\}\s+menu\s+closing=\{!held\}\s+onClose=\{\(\) => setHeld\(null\)\}\s+onExited=\{releaseHeld\}\s+>/);
  assert.doesNotMatch(search, /searchSheet/);
  assert.match(search, /setHeld\(null\);\s+releaseHeld\(\);\s+onOpen\(item, query, mode\);/, "opening an item drops the action sheet at once, so it never closes together with Search");
  assert.doesNotMatch(app, /&& !sheet && \(\s+<(MiniPlayer|SelectionBar)/, "a sheet never removes the bars behind it");
  assert.match(app, /<SelectionBar[\s\S]*?leaving=\{!photoSelection\}\s+onLeft=\{releaseSelection\}/);
});

test("a screen's header actions are the small icon button 12 dp apart, while Back, Close and Search stay ghost at 48 dp", () => {
  const app = read("App.jsx");
  const components = read("components.jsx");
  const header = app.slice(app.indexOf("const headerLead = ("), app.indexOf("const headerSync = ("));
  assert.match(header, /label="Open"\s+icon="external"\s+size="small"/, "Open is small");
  assert.match(header, /hitSlop=\{8\}\s+style=\{\(\{ pressed \}\) => \[\s+s\.button,\s+s\.smallIconButton,/, "the file ⋯ is the small icon button with its 48 dp reach");
  assert.match(header, /<Button\s+iconOnly\s+size="small"\s+label="Folder actions"/);
  assert.match(header, /<Button\s+iconOnly\s+ghost\s+label="Search"/, "Search stays the quiet 48 dp button");
  assert.doesNotMatch(header, /<Button\s+iconOnly\s+ghost\s+size=/);
  const syncStart = app.indexOf("const headerSync = (");
  const sync = app.slice(syncStart, app.indexOf("\n  );", syncStart));
  assert.match(sync, /iconOnly\s+size="small"\s+label="Sync now"/);
  assert.match(app, /iconOnly\s+size="small"\s+label=\{`\$\{musicPageMenu\.kind/, "a music page's ⋯ is small too");
  assert.match(read("theme.js"), /rowAction: \{ flexDirection: "row", alignItems: "center", gap: sp\[3\] \},/, "12 dp between the header actions");
  assert.match(read("theme.js"), /smallIconButton: \{\s+width: g\.buttonSmallHeight,\s+height: g\.buttonSmallHeight,\s+minHeight: g\.buttonSmallHeight,/, "32 dp square even beside the 48 dp minimum of a raw button");
  assert.match(components, /hitSlop=\{small \? 8 : undefined\}/, "a small button keeps a 48 dp target");
  assert.match(components, /<Button label="Back" ghost icon="back" iconOnly/, "a sheet's Back stays ghost");
  assert.match(components, /label="Close"\s+ghost\s+icon="close"\s+iconOnly/, "a sheet's Close stays ghost");
});

test("sheets that offer choices list them as action rows under the sheet header, never as bordered buttons", () => {
  const search = read("GlobalSearch.jsx");
  const held = search.slice(search.indexOf("const sheet = shownHeld ? ("), search.indexOf("return (\n    <Modal"));
  assert.match(held, /lead=\{<Lead item=\{shownHeld\} cover=\{cover\} \/>\}/, "the result is the header's lead");
  assert.match(held, /<ActionRow label=\{searchVerb\(shownHeld/);
  assert.match(held, /<ActionRow label="Show in folder" icon="folder-open"/);
  assert.doesNotMatch(held, /<Button/, "no bordered button for a choice");
  const app = read("App.jsx");
  const peek = app.slice(app.indexOf('{shownSheet.kind === "peek" && ('), app.indexOf('{shownSheet.kind === "hub-actions" && sheetLeaving && ('));
  assert.match(peek, /<ActionRow\s+label="View details"/);
  assert.match(peek, /<ActionRow\s+icon="export"\s+label="Share this file"/);
  assert.doesNotMatch(peek, /<Button/);
  assert.match(app, /kind === "peek"\s+\? \{\s+title: shownSheet\.entry\.path\.split\("\/"\)\.pop\(\),\s+icon: fileIcon\(shownSheet\.entry\.path\),\s+subtitle: bytes\(shownSheet\.entry\.size \|\| 0\),\s+menu: true,/, "the peek is a menu sheet, so its rows run edge to edge");
  assert.match(peek, /<View style=\{s\.sheetPreview\}>\s+<FilePreview/, "and its preview keeps the sheet padding");
  const components = read("components.jsx");
  assert.match(components, /\{!!lead && !onBack && lead\}\s+\{!!icon && !lead && !onBack && \(/, "a sheet draws a lead in place of its icon tile");
});

// The other tests read these files as text, so only this one notices a file the app cannot be built from.
test("every phone source file compiles", async () => {
  const src = new URL("../apps/mobile/src/", import.meta.url);
  const names = fs.readdirSync(src, { recursive: true }).filter((name) => /\.jsx?$/.test(name));
  assert.ok(names.includes("App.jsx"));
  for (const name of names)
    await transformWithEsbuild(fs.readFileSync(new URL(name, src), "utf8"), name, { loader: "jsx", jsx: "automatic" });
});
