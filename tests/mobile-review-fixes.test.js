import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const loadPanResponder = (modules) => {
  const require = createRequire(path.join(modules, "noop.js"));
  const babel = require("@babel/core");
  const source = path.join(modules, "react-native", "Libraries", "Interaction");
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "arca-pan-"));
  try {
    for (const name of ["PanResponder", "TouchHistoryMath"]) {
      const { code } = babel.transformSync(fs.readFileSync(path.join(source, `${name}.js`), "utf8"), {
        babelrc: false,
        configFile: false,
        filename: `${name}.js`,
        plugins: [require.resolve("babel-plugin-syntax-hermes-parser"), require.resolve("@babel/plugin-transform-flow-strip-types"), require.resolve("@babel/plugin-transform-modules-commonjs")],
      });
      fs.writeFileSync(path.join(out, `${name}.cjs`), code.replace("./TouchHistoryMath", "./TouchHistoryMath.cjs"));
    }
    const loaded = createRequire(path.join(out, "noop.js"))("./PanResponder.cjs");
    return loaded.default || loaded;
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
};

const read = (name) => fs.readFileSync(new URL(`../apps/mobile/src/${name}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const app = read("App.jsx");

const COMPONENT = /\n(?:export default |export )?function [A-Za-z]\w*\s*\(|\n(?:export )?const [A-Z]\w* = (?:memo\()?\(/g;
const NOT_NAMES = new Set(["null", "true", "false", "undefined", "typeof", "void", "new", "in", "instanceof"]);
const OPEN = { "(": ")", "[": "]", "{": "}" };
const closing = (text, at) => {
  const stack = [];
  for (let i = at; i < text.length; i++) {
    if (OPEN[text[i]]) stack.push(OPEN[text[i]]);
    else if (")]}".includes(text[i])) {
      if (stack.pop() !== text[i]) return -1;
      if (!stack.length) return i;
    }
  }
  return -1;
};
const depNames = (deps) => [...deps.matchAll(/(?<![\w$.])[A-Za-z_$][\w$]*/g)].map((m) => m[0]).filter((name) => !NOT_NAMES.has(name));
const topDeclarations = (body) => {
  const found = new Map();
  for (const m of body.matchAll(/\n {2}(?:const|let|var)\s/g)) {
    const from = m.index + m[0].length;
    let i = from;
    let declarator = from;
    while (i < body.length && body[i] !== ";") {
      if (OPEN[body[i]]) {
        const end = closing(body, i);
        if (end < 0) break;
        i = end + 1;
        continue;
      }
      if (body[i] === "=" && body[i + 1] !== "=" && body[i + 1] !== ">" && !"=!<>".includes(body[i - 1]) && declarator !== null) {
        const pattern = body.slice(declarator, i);
        const names = /^\s*[A-Za-z_$][\w$]*\s*$/.test(pattern) ? [pattern.trim()] : [...pattern.matchAll(/([A-Za-z_$][\w$]*)\s*(?=[,}\]=])/g)].map((n) => n[1]);
        for (const name of names) if (!found.has(name)) found.set(name, m.index);
        declarator = null;
      } else if (body[i] === "," && declarator === null) declarator = i + 1;
      i++;
    }
  }
  return found;
};
const hookDepsBeforeDeclaration = (source) => {
  const bounds = [...source.matchAll(COMPONENT)].map((m) => m.index).concat(source.length);
  const late = [];
  for (let b = 0; b < bounds.length - 1; b++) {
    const body = source.slice(bounds[b], bounds[b + 1]);
    const declared = topDeclarations(body);
    for (const comma of body.matchAll(/,\s*\[/g)) {
      const open = comma.index + comma[0].length - 1;
      const end = closing(body, open);
      if (end < 0 || !/^\s*,?\s*\)\s*[;,]/.test(body.slice(end + 1))) continue;
      for (const name of depNames(body.slice(open + 1, end)))
        if (declared.has(name) && declared.get(name) > open) late.push(name);
    }
  }
  return late;
};

test("no hook in a phone component lists a value declared after it, so every effect sees its real dependency", () => {
  const files = fs.readdirSync(new URL("../apps/mobile/src/", import.meta.url)).filter((name) => name.endsWith(".jsx"));
  for (const name of files) assert.deepEqual(hookDepsBeforeDeclaration(read(name)), [], name);
  const viewer = read("PhotoViewer.jsx");
  const effect = viewer.indexOf("toValue: barShown ? 1 : 0");
  for (const value of ["const visible =", "const item =", "const barShown =", "const words ="])
    assert.ok(viewer.indexOf(value) < effect, `${value} precedes the chrome fade`);
  assert.deepEqual(hookDepsBeforeDeclaration("\nfunction A() {\n  useEffect(() => {}, [late]);\n  const late = 1;\n}\n"), ["late"]);
  const scan = (deps, after) => hookDepsBeforeDeclaration(`\nfunction A({ prop }) {\n  const early = 1;\n  useEffect(() => {\n    const inner = 2;\n  }, ${deps});\n${after}\n}\n`);
  assert.deepEqual(scan("[!!current]", "  const current = 1;"), ["current"]);
  assert.deepEqual(scan("[index === null]", "  const [index, setIndex] = useState(null);"), ["index"]);
  assert.deepEqual(scan("[list[0], other.inner]", "  const list = [],\n    other = {};"), ["list", "other"]);
  assert.deepEqual(scan("[shape.width]", "  const { width: w, height, ...shape } = useWindowDimensions();"), ["shape"]);
  assert.deepEqual(scan("[early, prop, inner, Math.max(prop, 1)]", "  const ok = 1;"), [], "earlier, props, nested and globals are fine");
});

test("a failed subtitle falls back once to the last choice that took effect and never erases a saved choice it only restored", async () => {
  const { subtitleFallback } = await import("../apps/mobile/src/subtitles.js");
  const english = { kind: "file", key: "file:en", label: "English", path: "a.en.srt" };
  assert.deepEqual(subtitleFallback({ previous: english, remember: true, reverting: false }), { option: english, remember: true });
  assert.deepEqual(subtitleFallback({ previous: null, remember: false, reverting: false }), { option: null, remember: false }, "a restored choice that fails leaves the saved one alone");
  assert.deepEqual(subtitleFallback({ previous: english, remember: true, reverting: true }), { option: null, remember: false }, "a revert that fails ends at Off");
  assert.deepEqual(subtitleFallback(null), { option: null, remember: false });
  const player = read("VideoPlayer.jsx");
  const choose = player.slice(player.indexOf("const choose = (option, remember = true"), player.indexOf("useEffect(", player.indexOf("const choose = (option, remember = true")));
  assert.doesNotMatch(choose, /applied\.current = option && option\.kind !== "off"/, "an untried sidecar is not yet the applied choice");
  assert.match(choose, /if \(choice\.sidecar && !cueCache\.current\.has\(choice\.sidecar\)\)[\s\S]*?else \{\s+attempted\.current = null;\s+applied\.current = choice\.track \|\| choice\.sidecar \? option : null;/);
  assert.match(player, /if \(attempted\.current\?\.sidecar === sidecar\) \{\s+applied\.current = attempted\.current\.option;\s+attempted\.current = null;\s+\}/, "cues that load make the choice applied");
});

test("the folder word, the device word and the Local copy line follow one precedence: Disconnected, Paused, Needs attention, Offline", async () => {
  const { deviceStatus, folderStatus, localCopyNote } = await import("../apps/mobile/src/home-data.js");
  const when = (v) => v;
  const line = {
    Disconnected: "Disconnected · connect to a hub to finish the first copy.",
    Paused: "Sync is paused · resume to finish the first copy.",
    "Needs attention": "Sync needs attention.",
    Offline: "Offline · reconnect to finish the first copy.",
  };
  for (const connected of [false, true])
    for (const paused of [false, true])
      for (const issue of [null, "Not enough storage space"])
        for (const offline of [false, true]) {
          const input = { connected, paused, issue, offline };
          const expected = !connected ? "Disconnected" : paused ? "Paused" : issue ? "Needs attention" : offline ? "Offline" : null;
          const word = folderStatus({ ...input, syncing: false, completed: null, pending: false, cycle: false });
          assert.equal(word, expected || "Not synced yet", JSON.stringify(input));
          assert.equal(localCopyNote(input), line[word] || "Keep the app open to finish syncing.", JSON.stringify(input));
          assert.equal(localCopyNote({ ...input, completed: "2026-12-01" }), connected && !paused && issue ? "Sync needs attention." : "Available offline.");
          const device = deviceStatus({ connected, paused, offline, error: issue && !offline ? issue : offline ? "Hub Casa unreachable" : null }, when).word;
          const outage = offline && expected === "Needs attention" ? "Offline" : expected;
          assert.equal(device, outage || "Not synced yet", `device ${JSON.stringify(input)}`);
        }
  assert.equal(deviceStatus({ connected: true, offline: true, error: "Hub Casa unreachable" }, when).word, "Offline", "the outage's own error is not a second state");
  assert.equal(deviceStatus({ connected: true, error: "disk full" }, when).word, "Needs attention");
  const home = read("home-data.js");
  assert.equal(home.match(/sharedState\(\{ connected, paused, issue/g)?.length, 2, "one precedence function decides both words");
});

test("a renamed phone says the name reaches the hub later only when the hub is unreachable; other report failures sit in the name card", () => {
  const save = app.slice(app.indexOf("await engine.current.rename(nextName);"), app.indexOf('{ place: "name" }'));
  assert.match(save, /const failure = engine\.current\.nameReportError;\s+if \(!reported && failure && !\(isHubUnreachable\(failure\) && !client\.state\(\)\.connection\?\.leaving\)\)\s+setPlaceError\(\{ place: "name", message: placeMessage\(failure\), code: failure\.code \}\);\s+else if \(!reported && failure\)\s+notices\.push\(\{[\s\S]*?It reaches the hub once/);
  assert.match(read("replica.js"), /this\.nameReportError = error;/, "the failure keeps its code for isHubUnreachable");
});

test("Disconnect anyway never starts a sentence with a lowercase fallback, and the hub sheet reads the pending disconnect live", async () => {
  const copy = await import("../apps/mobile/src/confirm-copy.js");
  const unnamed = copy.disconnectAnyway(undefined);
  assert.equal(unnamed.title, "Disconnect from the hub?");
  assert.match(unnamed.message, /^The hub cannot be reached, so it cannot be told\. .*; the hub keeps a stale entry/);
  assert.doesNotMatch(app, /disconnectAnyway\(catalog\?\.name \|\| "your hub"\)/);
  assert.doesNotMatch(app, /shownSheet\.leaving|kind: "hub-actions", leaving/);
  assert.match(app, /if \(!connection && sheet\?\.kind === "hub-actions"\) setSheet\(null\);/);
});

test("the hub sheet keeps the rows it opened with while it slides out after a disconnect finishes", () => {
  assert.match(app, /if \(sheet\?\.kind === "hub-actions" && connection\) hubLeaving\.current = !!connection\.leaving;\s+const sheetLeaving = sheet === shownSheet && connection \? !!connection\.leaving : hubLeaving\.current;/);
  assert.match(app, /\{shownSheet\.kind === "hub-actions" && sheetLeaving && \(/);
  assert.match(app, /\{shownSheet\.kind === "hub-actions" && !sheetLeaving && \(/);
  assert.match(app, /new URL\(connection\.url\)\.host, sheetLeaving \? "Disconnection pending" : ""\]/);
  assert.doesNotMatch(app, /shownSheet\.kind === "hub-actions" && !?!?connection\?\.leaving/);
});

test("a name saved while a disconnect is pending, or with no hub, says it is used when this phone connects", () => {
  assert.match(app, /body: client\.state\(\)\.connection && !client\.state\(\)\.connection\.leaving\s+\? "It reaches the hub once the hub is reachable\."\s+: "It is used when this phone connects to a hub\.",/);
  assert.match(read("replica.js"), /const connection = this\.client\.state\(\)\.connection;\s+if \(!connection \|\| connection\.leaving \|\| this\.hubUnavailable\) return false;/);
});

test("the Fold preview and the pull offset reset only when the folder changes, so subfolders and View details keep the preview", () => {
  assert.match(app, /pull\.setValue\(0\);\s+\}, \[folder\]\);/);
  assert.match(app, /setPreviewEntry\(null\);\s+\}, \[folder\?\.id\]\);/);
});

test("closing Search forgets the settled query, so reopening with the same words shows the scaffold until results arrive", () => {
  const search = read("GlobalSearch.jsx");
  const reset = search.slice(search.indexOf("if (!mounted) {"), search.indexOf("}, [mounted]);"));
  assert.match(reset, /setQuery\(""\);/);
  assert.match(reset, /setSettled\(""\);/);
  assert.match(reset, /setAttempt\(0\);/);
});

test("a Recent row from another year names the year, as History does", async () => {
  const { dayLabel, recentWhen } = await import("../apps/mobile/src/history-days.js");
  const now = new Date(2026, 11, 1, 12);
  assert.equal(recentWhen(new Date(2025, 10, 3, 9).getTime(), now), "Nov 3, 2025");
  assert.equal(recentWhen(new Date(2026, 10, 3, 9).getTime(), now), "Nov 3");
  assert.equal(recentWhen(new Date(2025, 10, 3).getTime(), now), dayLabel(new Date(2025, 10, 3).getTime(), now));
});

test("the crash screen's Copied and a failed subtitle are announced on iOS too, where a live region is not read", () => {
  const crash = read("ErrorBoundary.jsx");
  assert.match(crash, /this\.setState\(\{ copied \}\);\s+if \(Platform\.OS === "ios"\) AccessibilityInfo\.announceForAccessibility\(copied\);/, "Android already reads the live region");
  assert.match(crash, /import \{\s+AccessibilityInfo,\s+Appearance,\s+Platform,/);
  const player = read("VideoPlayer.jsx");
  assert.match(player, /setCueNotice\(message\);\s+if \(Platform\.OS === "ios"\) AccessibilityInfo\.announceForAccessibility\(message\);/, "Android already reads the live region");
  assert.match(player, /^import \{ AccessibilityInfo, Animated, AppState, Image, Modal, Platform,/m);
  for (const source of [crash, player]) assert.equal(source.match(/announceForAccessibility\(/g).length, 1);
});

test("a kept library offline lists only titles this phone can play now", async () => {
  const { keptTitles, normalizeLibrary } = await import("../apps/mobile/src/video-library.js");
  const { playableHere } = await import("../apps/mobile/src/video-downloads.js");
  const library = normalizeLibrary({
    version: "1",
    movies: [{ id: "m1", path: "Up.mkv", title: "Up" }, { id: "m2", path: "Coco.mp4", title: "Coco" }, { id: "m3", path: "Soul.mp4", title: "Soul" }],
    shows: [
      { id: "s1", title: "Bluey", seasons: [{ season: 1, episodes: [{ id: "e1", path: "Bluey/S01E01.mkv", episode: 1 }, { id: "e2", path: "Bluey/S01E02.mp4", episode: 2 }] }] },
      { id: "s2", title: "Dark", seasons: [{ season: 1, episodes: [{ id: "e3", path: "Dark/S01E01.mkv", episode: 1 }] }] },
    ],
  });
  const here = new Set(["w/v/Up.mkv", "w/v/Coco.mp4", "w/v/Bluey/S01E02.mp4", "w/v/Dark/S01E01.mkv"]);
  const files = { work: (scope, volume, path) => `${scope}/${volume}/${path}`, present: (uri) => here.has(uri) };
  const titles = (platform) => keptTitles(library, playableHere({ files, scope: "w", volume: "v", platform, downloads: null })).map((card) => card.title);
  assert.deepEqual(titles("android"), ["Bluey", "Coco", "Dark", "Up"], "Soul is not on this phone yet");
  assert.deepEqual(titles("ios"), ["Bluey", "Coco"], "Matroska plays only from the hub on iPhone");
  const saved = { localSource: (volume, item) => (item.path === "Soul.mp4" ? { uri: "d/Soul.mp4" } : null) };
  assert.ok(keptTitles(library, playableHere({ files, scope: "w", volume: "v", platform: "ios", downloads: saved })).some((card) => card.title === "Soul"));
  assert.deepEqual(keptTitles(library, playableHere({ files: undefined, scope: "w", volume: "v", platform: "android", downloads: saved })).map((card) => card.title), ["Soul"], "no engine yet: only downloads");
  assert.match(app, /const keptPlayable = useMemo\(\s+\(\) => playableHere\(\{ files: replica\?\.files, scope: replica\?\.scope, volume: folder\?\.id, platform: Platform\.OS, downloads: downloads\.current \}\),\s+\[replica, replica\?\.scope, folder\?\.id, videoDownloads, status\.last\],\s+\);/, "file checks run again only when the library, scope, folder, downloads or a sync change");
  assert.match(app, /keptPlayable=\{keptPlayable\}/);
  const videos = read("VideoLibrary.jsx");
  const memo = videos.indexOf("const keptCards = useMemo(() => (offline && kept ? keptTitles(library, keptPlayable) : []), [library, offline, kept, keptPlayable]);");
  assert.ok(memo > 0 && memo < videos.indexOf("if (!library)", videos.indexOf("export function VideoLibrary(")), "the memo runs before any early return");
  assert.equal(videos.match(/keptTitles\(/g).length, 1);
});

test("Try again on Now playing keeps shuffle as it was", () => {
  const page = read("NowPlayingPage.jsx");
  const retry = page.slice(page.indexOf("const retry = () => {"), page.indexOf("};", page.indexOf("const retry = () => {")));
  assert.match(retry, /play\(queue\.context, track, parseTrackNode\(state\.id\)\?\.position \?\? -1, \(state\.position \|\| 0\) \/ 1000, !!state\.shuffle\);/);
  assert.match(app, /play=\{\(context, track, position, at, shuffle = false\) => playMusic\(context, track, shuffle, position, at\)\}/);
});

test("deleting from a shared gallery names what was deleted, videos included", async () => {
  const { mediaCount } = await import("../apps/mobile/src/media-words.js");
  assert.equal(`${mediaCount([{ kind: "video" }])} deleted`.replace(/\u00a0/g, " "), "1 video deleted");
  assert.equal(`${mediaCount([{}, {}, { kind: "video" }])} deleted`.replace(/\u00a0/g, " "), "2 photos and 1 video deleted");
  assert.equal(`${mediaCount({ kind: "photo" })} deleted`.replace(/\u00a0/g, " "), "1 photo deleted");
  assert.match(app, /\{ success: `\$\{mediaCount\(item\)\} deleted`, hubOnly: true \}/);
  assert.doesNotMatch(app, /"Photos deleted"/);
});

test("a gallery video takes the drag only when it is clearly vertical from the start and begins above the control band", async () => {
  const { videoDragIntent } = await import("../apps/mobile/src/viewer-gestures.js");
  const at = { height: 900, controls: 34 + 176 };
  const from = (start, dx, dy, ignored) => videoDragIntent({ ...at, dx, dy, moveY: start + dy, ignored });
  assert.deepEqual(from(300, 2, 30), { capture: true, ignored: false });
  assert.deepEqual(from(300, 4, 6), { capture: false, ignored: false }, "still a tap");
  assert.equal(from(300, 14, 20).capture, false, "a diagonal drag is not vertical enough");
  const seek = from(300, 30, 4);
  assert.deepEqual(seek, { capture: false, ignored: true }, "a horizontal start is a seek");
  assert.equal(from(300, 32, 90, seek.ignored).capture, false, "a seek that drifts down stays a seek");
  assert.deepEqual(from(760, 0, 80), { capture: false, ignored: true }, "a drag from the control band is the controls'");
  assert.deepEqual(from(640, 0, 80), { capture: true, ignored: false }, "the band is judged where the finger started, not where it is now");
  const gallery = read("GalleryVideo.jsx");
  assert.match(gallery, /intent\.current\.controls = insets\.bottom \+ 2 \* VIEWER_STRIP_HEIGHT;/);
  assert.match(gallery, /onStartShouldSetPanResponderCapture: \(\) => \{\s+intent\.current\.ignored = false;\s+return false;\s+\}/);
  assert.match(gallery, /videoDragIntent\(\{ dx: g\.dx, dy: g\.dy, moveY: g\.moveY, height: intent\.current\.height, controls: intent\.current\.controls, ignored: intent\.current\.ignored \}\)/);
  assert.doesNotMatch(gallery, /g\.y0|g\.x0/, "PanResponder sets the origin only on grant, after the capture decision");
  assert.doesNotMatch(gallery, /isVerticalIntent/);
});

test("with the installed PanResponder, a drag that starts in the video control band is never captured", async (t) => {
  const modules = path.join(root, "apps", "mobile", "node_modules");
  if (!fs.existsSync(path.join(modules, "@babel", "core"))) return t.diagnostic("apps/mobile dependencies are not installed");
  const PanResponder = loadPanResponder(modules);
  const { videoDragIntent } = await import("../apps/mobile/src/viewer-gestures.js");
  const drag = (startY, endY) => {
    const responder = PanResponder.create({
      onMoveShouldSetPanResponderCapture: (_, g) => videoDragIntent({ dx: g.dx, dy: g.dy, moveY: g.moveY, height: 900, controls: 210 }).capture,
    });
    const touch = { touchActive: true, startPageX: 200, startPageY: startY, startTimeStamp: 1, currentPageX: 200, currentPageY: startY, currentTimeStamp: 1, previousPageX: 200, previousPageY: startY, previousTimeStamp: 1 };
    const history = { numberActiveTouches: 1, indexOfSingleActiveTouch: 0, mostRecentTimeStamp: 1, touchBank: [touch] };
    responder.panHandlers.onStartShouldSetResponderCapture({ nativeEvent: { touches: [{}] }, touchHistory: history });
    history.touchBank[0] = { ...touch, currentPageX: 201, currentPageY: endY, currentTimeStamp: 20 };
    history.mostRecentTimeStamp = 20;
    return responder.panHandlers.onMoveShouldSetResponderCapture({ nativeEvent: { touches: [{}] }, touchHistory: history });
  };
  assert.equal(drag(820, 880), false, "the control band keeps its drag");
  assert.equal(drag(300, 360), true, "a drag above the band moves the video");
});

test("the playing library is read again when the playing folder, the music index, a sync or a playlist edit changes, not on every folder visit", () => {
  const effect = app.slice(app.indexOf("const [playingMusic, setPlayingMusic] = useState(null);"), app.indexOf("const playingStream = {"));
  assert.match(effect, /if \(!replica \|\| !playingVolume\) return undefined;/);
  assert.match(effect, /\}, \[replica, playingVolume, status\.musicTick, status\.last, musicEdits\]\);/);
  assert.doesNotMatch(effect, /folder\?\.id/);
});

test("before the playing library loads, the mini player names an episode by its show context and otherwise stays neutral", async () => {
  const { GENERIC_TRACK_ERROR, playbackError, playingNoun } = await import("../apps/mobile/src/stream-state.js");
  const { trackNodeId } = await import("../apps/mobile/src/music-library.js");
  assert.equal(playingNoun({ podcast: true }, null), "episode");
  assert.equal(playingNoun({}, null), "track");
  assert.equal(playingNoun(null, trackNodeId("show:0123456789abcdef", "a:ep.mp3", 2)), "episode");
  assert.equal(playingNoun(null, trackNodeId("album:x", "a:song.mp3", 0)), null);
  assert.equal(playbackError({ error: GENERIC_TRACK_ERROR }, { noun: null }), "Couldn't play this.");
  assert.equal(playbackError({ error: GENERIC_TRACK_ERROR }, { noun: null, streamed: true, reachable: true, hubName: "Casa" }), "Couldn't stream this from Casa.");
  assert.equal(playbackError({ error: GENERIC_TRACK_ERROR }, { noun: "episode" }), "This episode couldn't be played.");
  const music = read("MusicLibrary.jsx");
  const mini = music.slice(music.indexOf("export function MiniPlayer("));
  assert.match(mini, /const noun = playingNoun\(track, state\.id\);/);
  assert.doesNotMatch(mini, /"Next track"|"Unknown track"/);
});
