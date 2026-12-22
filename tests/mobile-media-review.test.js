import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { deletePhotos } from "../apps/mobile/src/confirm-copy.js";
import { downloadingRow, mediaCount, missingLine, positionLabel, viewerWords } from "../apps/mobile/src/media-words.js";
import { GENERIC_TRACK_ERROR, hubFailure, loadingControl, playbackError } from "../apps/mobile/src/stream-state.js";
import { cueFailure } from "../apps/mobile/src/subtitles.js";
import { galleryYears } from "../apps/mobile/src/gallery-scale.js";
import { keptTitles, normalizeLibrary } from "../apps/mobile/src/video-library.js";
import { pendingDownloads } from "../apps/mobile/src/thumbnail-cache.js";

const read = (file) => fs.readFileSync(new URL(`../apps/mobile/src/${file}`, import.meta.url), "utf8");
const app = read("App.jsx");
const viewer = read("PhotoViewer.jsx");
const galleryVideo = read("GalleryVideo.jsx");
const videoLibrary = read("VideoLibrary.jsx");
const videoPlayer = read("VideoPlayer.jsx");
const music = read("MusicLibrary.jsx");
const nowPlaying = read("NowPlayingPage.jsx");
const spec = fs.readFileSync(new URL("../SPEC.md", import.meta.url), "utf8");

const photo = { kind: "image", path: "a.jpg" };
const clip = { kind: "video", path: "b.mp4" };

test("a video page keeps its bar and filmstrip, takes a downward drag and exposes details and dismiss", () => {
  assert.match(viewer, /const barShown = chromeOn \|\| item\?\.kind === "video";/);
  assert.equal(viewer.match(/pointerEvents=\{barShown \? "box-none" : "none"\}/g)?.length, 2, "the bar and the filmstrip take touches on a video");
  assert.match(viewer, /toValue: barShown \? 1 : 0/);
  assert.match(viewer, /<GalleryVideo[\s\S]*?onDrag=\{onDrag\}\s+onDragEnd=\{onDragEnd\}\s+onAction=\{onAction\}/);
  assert.match(galleryVideo, /onMoveShouldSetPanResponderCapture: \(_, g\) => \{\s+if \(!onDrag\) return false;\s+const next = videoDragIntent\(/, "only a vertical drag leaves the system controls");
  assert.match(galleryVideo, /\{ name: "details", label: words\.details \},\s+\{ name: "dismiss", label: words\.dismiss \}/);
  assert.match(galleryVideo, /<View style=\{frame\} accessibilityLabel=\{words\.label\} \{\.\.\.actions\} \{\.\.\.responder\.panHandlers\}>/);
  assert.doesNotMatch(spec, /The top bar stays visible/, "SPEC §5 states one rule for the bar");
  assert.match(spec, /One rule for the bar: a photo page opens without the bar[^\n]*a video page always shows the bar and the filmstrip/);
});

test("a kept Movies & TV library plays offline from its saved grid and carries no caption of its own", () => {
  const library = normalizeLibrary({
    version: "1",
    movies: [{ id: "m2", path: "Up.mkv", title: "Up", year: 2009 }, { id: "m1", path: "Coco.mkv", title: "Coco", year: 2017 }],
    shows: [{ id: "s1", title: "Bluey", seasons: [{ season: 1, episodes: [{ id: "e1", path: "Bluey/S01E01.mkv", episode: 1 }] }] }],
  });
  const cards = keptTitles(library);
  assert.deepEqual(cards.map((card) => card.title), ["Bluey", "Coco", "Up"]);
  assert.ok(cards.every((card) => !card.saved), "no download badge: the whole library is on the phone");
  assert.deepEqual(keptTitles(null), []);
  const kept = videoLibrary.indexOf("if (keptCards.length)");
  assert.ok(kept > 0 && kept < videoLibrary.indexOf("  if (offline) {"), "a kept library with playable titles never falls into the downloads-only branch");
  assert.match(videoLibrary, /<View style=\{s\.musicPage\}>\s+<Grid key="kept" cards=\{keptCards\}/);
});

test("the video player can be closed while it resolves and retried after a failed resolve", () => {
  const waiting = videoPlayer.slice(videoPlayer.indexOf("export function VideoPlayer"));
  assert.match(waiting, /const key = session \? `\$\{session\.volume\}:\$\{session\.item\.id\}:\$\{session\.attempt \|\| 0\}:\$\{retry\}` : "";/, "Try again resolves again");
  assert.match(waiting, /\{!!video && <Button label="Try again" icon="refresh" primary onPress=\{\(\) => setRetry\(\(value\) => value \+ 1\)\} \/>\}\s+<Button label="Close" onPress=\{onClose\} \/>/);
  assert.match(waiting, /<View style=\{s\.videoTop\}>\s+<Round icon="back" label="Close player" onPress=\{onClose\} \/>\s+<Titles titles=\{playerTitles\(session\.library, session\.item\)\} \/>/, "resolving and failed states keep the bar");
  assert.match(waiting, /setFailure\(hubFailure\(error, hubName\)\)/);
  assert.match(app, /<VideoPlayer\s+session=\{videoSession\}\s+hubName=\{catalog\?\.name\}/);
  assert.equal(hubFailure(new Error("Network request failed"), "Casa"), "Hub Casa unreachable");
  assert.equal(hubFailure(new Error("This file is gone."), "Casa"), "This file is gone.");
});

test("a streamed track shows buffering, names the hub when it fails and never says track for an episode", () => {
  assert.equal(loadingControl({ buffering: true }), true);
  assert.equal(loadingControl({ buffering: true, error: "x" }), false);
  assert.equal(loadingControl({ buffering: false, playing: true }), false);
  assert.equal(loadingControl({ buffering: true, playWhenReady: false }), false, "a pause while loading shows Play");
  const service = fs.readFileSync(new URL("../apps/mobile/modules/arca-network/android/src/main/java/expo/modules/arcanetwork/MusicRemote.kt", import.meta.url), "utf8");
  assert.ok(service.includes(`else -> "${GENERIC_TRACK_ERROR}"`), "the phone recognises the service's own words");
  const failed = { error: GENERIC_TRACK_ERROR };
  assert.equal(playbackError(failed, { streamed: true, reachable: false, hubName: "Casa" }), "Hub Casa unreachable");
  assert.equal(playbackError(failed, { streamed: true, reachable: true, hubName: "Casa" }), "Couldn’t stream this track from Casa.");
  assert.equal(playbackError({ error: "This track couldn't be played." }, { streamed: true, reachable: true, hubName: "Casa" }), "Couldn’t stream this track from Casa.", "an app built before the apostrophe changed");
  assert.equal(playbackError(failed, { streamed: true, reachable: true, hubName: "Casa", podcast: true }), "Couldn’t stream this episode from Casa.");
  for (const error of [GENERIC_TRACK_ERROR, "This track’s format can’t play on this phone.", "This track is no longer on this phone. Sync the folder and try again."])
    assert.doesNotMatch(playbackError({ error }, { podcast: true }), /track/);
  assert.equal(playbackError({ error: GENERIC_TRACK_ERROR }), GENERIC_TRACK_ERROR, "a local track keeps the service's words");
  assert.equal(playbackError({}), "");
  assert.match(music, /const noun = playingNoun\(track, state\.id\);\s+const failure = playbackError\(state, \{ \.\.\.stream, noun \}\);/);
  assert.match(music, /accessibilityLabel=\{loading \? "Loading" : playing \? "Pause" : "Play"\}/);
  assert.match(music, /\{loading \? <Busy color=\{c\.ink\} \/> : <Icon name=\{playing \? "pause" : "play"\}/);
  assert.match(nowPlaying, /control\(loading \? "Loading" : playing \? "Pause" : "Play", playing \? "pause" : "play", \(\) => command\("toggle"\), false, true, loading\)/);
  assert.match(nowPlaying, /<InlineMessage tone="error">\{failure\}<\/InlineMessage>\s+<Button size="small" icon="refresh" label="Try again" onPress=\{retry\} \/>/);
  assert.match(nowPlaying, /play\(queue\.context, track, parseTrackNode\(state\.id\)\?\.position \?\? -1, \(state\.position \|\| 0\) \/ 1000, !!state\.shuffle\)/, "Try again reloads the same item at its position");
  assert.match(app, /reachable: !!connected && !status\.offline,/);
});

test("the mini player sits above the tabs on every screen once something is loaded, outside onboarding", () => {
  assert.match(app, /const playingId = usePlayingId\(!onboarding\);/);
  assert.match(app, /\{!onboarding && \(\s+<MiniPlayer\s+library=\{playingLibrary\}[\s\S]*?open=\{\(\) => setNowPlayingOpen\(true\)\}[\s\S]*?stream=\{playingStream\}/);
  assert.doesNotMatch(app, /musicFolder && \(\s+<MiniPlayer/);
  assert.ok(app.indexOf("<MiniPlayer") < app.indexOf("<Navigation\n", app.indexOf("<MiniPlayer")), "it stays above the tab bar");
});

test("the Watched tile reads Mark watched until watched, then an accent Watched that unmarks", () => {
  assert.match(videoLibrary, /<DockTile label=\{watched \? "Watched" : "Mark watched"\} icon="check" on=\{watched\} spoken=\{watched \? "Watched, mark as unwatched" : "Mark as watched"\}/);
  assert.doesNotMatch(videoLibrary, /"Unwatch"/);
  assert.match(videoLibrary, /on \? <WatchedMark \/> : <Icon name=\{icon\}/);
  assert.match(videoLibrary, /accessibilityLabel=\{`Watched, \$\{unmark\}`\}/, "the Fold hero says the state and the action");
  assert.match(videoLibrary, /watched: \["Mark as watched", "check"\],\s+unwatched: \["Mark as unwatched", "eye-off"\]/, "the ⋯ sheet keeps both marks");
  assert.match(read("theme.js"), /videoWatchedLabel: \{ color: c\.accent \}/);
});

test("a gallery video that fails returns to its poster with Play to retry", () => {
  assert.match(galleryVideo, /const failed = !!loadError \|\| status === "error";[\s\S]*?if \(failed\) onFailed\(loadError\?\.message \|\| error\?\.message \|\| UNPLAYABLE\);[\s\S]*?if \(failed\) return null;/);
  assert.match(galleryVideo, /onFailed=\{\(message\) => \{\s+setURI\(null\);\s+setError\(message\);\s+\}\}/, "the page leaves the player for the poster, Play and the message");
  assert.match(galleryVideo, /accessibilityLabel="Play video"[\s\S]*?setAttempt\(\(value\) => value \+ 1\)/);
});

test("a subtitle that cannot load says so on the picture and the previous choice comes back", () => {
  assert.equal(cueFailure("Spanish"), "Spanish subtitles could not be loaded");
  assert.equal(cueFailure(""), "These subtitles could not be loaded");
  assert.match(videoPlayer, /const message = cueFailure\(tried\?\.label\);\s+const fallback = subtitleFallback\(tried\);\s+choose\(fallback\.option, fallback\.remember, true\);\s+setCueError\(`\$\{message\}\.`\);\s+setCueNotice\(message\);/);
  assert.match(videoPlayer, /attempted\.current = \{ sidecar: choice\.sidecar, option, label: option\.label, previous: applied\.current, remember, reverting \};/);
  assert.match(videoPlayer, /\{\(!!cueNotice \|\| !!cue\) && !failed && \(\s+<View pointerEvents="none" style=\{\[s\.videoCueBox, controls && s\.videoCueRaised\]\}>/, "the notice shows in the cue slot with the panel closed");
  assert.doesNotMatch(videoPlayer, /let live = true;\s+setCueError\(""\);/, "loading the restored choice keeps the error");
});

test("the gallery says paused instead of downloading and video for videos", () => {
  assert.equal(missingLine(photo), "This photo is not on this phone yet. It appears once synchronization downloads it.");
  assert.doesNotMatch(missingLine(photo, true), /downloads it/);
  assert.match(missingLine(clip, true), /^This video is not on this phone yet\. Synchronization is paused; resume it to download this video\.$/);
  const pending = [photo, photo, clip];
  assert.deepEqual(downloadingRow(pending), { icon: "download", title: "2 photos and 1 video still downloading", caption: "Previews appear as each one reaches this phone." });
  const paused = downloadingRow(pending, true);
  assert.equal(paused.title, "Paused · resume to download 2 photos and 1 video");
  assert.equal(paused.icon, "pause");
  assert.doesNotMatch(`${paused.title} ${paused.caption}`, /downloading/);
  for (const value of Object.values(viewerWords(clip))) assert.doesNotMatch(value, /photo/i);
  assert.deepEqual(viewerWords(clip), { word: "video", label: "Video", share: "Share video", details: "Video details", remove: "Delete video", dismiss: "Close video", failed: "This video could not be displayed." });
  assert.equal(viewerWords(photo).details, "Photo details");
  assert.equal(positionLabel(clip, 3, 120), "Video 3 of 120");
  assert.equal(mediaCount([clip], "this"), "this video");
  const one = deletePhotos(clip);
  assert.equal(one.title, "Delete this video?");
  assert.equal(one.label, "Delete video");
  assert.doesNotMatch(`${one.title} ${one.message} ${one.label}`, /photo(?!s\b)|selected photos/);
  const mixed = deletePhotos([photo, photo, clip]);
  assert.equal(mixed.title, "Delete 2 photos and 1 video?");
  assert.equal(mixed.label, "Delete 2 photos and 1 video");
  assert.deepEqual(galleryYears([{ month: "2026-09", count: 5, videos: 2 }, { month: "2026-01", count: 1 }]), [{ year: "2026", month: "2026-09", count: 6, videos: 2, annual: true }]);
  assert.match(read("GalleryYear.jsx"), /const summary = mediaSummary\(year\.count - \(year\.videos \|\| 0\), year\.videos \|\| 0\);/);
  assert.equal(pendingDownloads([{ hash: "a", path: "x.jpg" }, { hash: "b", uri: "file:///y", path: "y.jpg" }]).length, 1);
  const gallery = read("FolderGallery.jsx");
  assert.match(gallery, /<StatusRow \{\.\.\.downloadingRow\(downloading, paused\)\} \/>/);
  assert.match(gallery, /folderName=\{folderName\}\s+paused=\{paused\}/);
  assert.match(app, /offline=\{!!status\.offline\}\s+paused=\{!!status\.paused\}/);
  assert.match(viewer, /\{item\.uri \? viewerWords\(item\)\.failed : missingLine\(item, paused\)\}/);
  assert.match(viewer, /accessibilityLabel=\{words\.share\}[\s\S]*?accessibilityLabel=\{words\.details\}[\s\S]*?accessibilityLabel=\{words\.remove\}/);
  assert.match(viewer, /\{viewerWords\(item\)\.details\}/, "the Info heading follows the kind");
  assert.doesNotMatch(viewer, /"(?:Share photo|Delete photo|Photo information)"/);
});
