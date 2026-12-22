import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const read = (file) => fs.readFileSync(new URL(`../apps/mobile/src/${file}`, import.meta.url), "utf8");
const app = read("App.jsx");
const library = read("VideoLibrary.jsx");
const player = read("VideoPlayer.jsx");
const theme = read("theme.js");

test("a Movies & TV library waits under On hub · not selected until it is started, then joins its section with its mode", () => {
  assert.match(app, /const videoFolder =\s+!!folder && !photoFolder && !musicFolder && isVideoFolder\(catalog, folder\.id\);/);
  assert.match(app, /const videoModeOf = status\.videos \? JSON\.parse\(status\.videos\) : \{\};/);
  assert.match(app, /isVideoFolder\(catalog, f\.id\) && !galleryConfig\(f\)\s+\? "video"/, "opening a video folder starts on the library");
  const glyph = app.match(/const folderIcon = ([^;]+);/)[1];
  assert.equal(vm.runInNewContext(glyph, { photoFolder: false, musicFolder: false, videoFolder: true, librarySymbol: () => "music", shownMusic: null }), "clapperboard");
  assert.match(app, /const streamedVolumes = volumes\.filter\(\s+\(v\) => \(\(isVideoFolder\(catalog, v\.id\) && videoHeld\(v\.id\)\) \|\| \(isMusicFolder\(catalog, v\.id\) && streamedSet\.has\(v\.id\)\)\) && !locals\.some\(\(f\) => f\.id === v\.id\),\s+\);/, "only a started library joins its section");
  assert.match(app, /if \(isVideoFolder\(catalog, v\.id\)\) return folderSize\(v\);/, "a kept library is a selected folder and reads like any kept folder");
  assert.match(app.slice(app.indexOf("const streamedRow"), app.indexOf("const shownFavorites")), /tag="Streaming"/, "a streamed library carries the Streaming tag");
  assert.match(app, /onPress=\{\(\) => openFolder\(\{ id: v\.id, name: v\.name, selected: 0 \}\)\.catch/, "a started library opens on its library");
  const streamed = app.slice(app.indexOf("const streamedRow"), app.indexOf("const streamedRow") + 600);
  assert.doesNotMatch(streamed, /disabled=/, "its cached list stays browsable offline");
  const home = app.slice(app.indexOf("{folderSections("), app.indexOf("Loading shared folders"));
  assert.match(home, /\.\.\.streamedVolumes\.map\(\(v\) => \(\{ \.\.\.v, streamed: true \}\)\),/);
  assert.match(home, /!locals\.some\(\(f\) => f\.id === v\.id\) && !streamedVolumes\.some\(\(item\) => item\.id === v\.id\)/, "a library not started sits under On hub · not selected");
  assert.match(home, /onPress=\{\(\) => choose\(v\)\}/, "and its row opens Start syncing");
  assert.match(read("home-data.js"), /\{ kind: "video", label: "Movies & TV" \}/);
  assert.match(app, /\{\(!videoFolder \|\| videoStarted \|\| !!currentFolder\?\.selected\) && \(\s+<Button\s+iconOnly\s+size="small"\s+label="Folder actions"/, "a started library and an old copy have the ⋯");
  assert.match(app, /\{!audioStreaming && !videoStarted && \(\s+<View style=\{s\.actionGroup\}>/, "a started library's ⋯ holds only Stop syncing…");
  assert.match(app, /if \(videoStarted\) \{\s+const saved = \[\.\.\.videoDownloads\.values\(\)\]\.filter\(\(row\) => row\.volume === target\.id\);\s+confirm\(\s+confirmCopy\.stopVideo\(\{[\s\S]{0,200}size: saved\.reduce\(\(total, row\) => total \+ \(row\.state === "done" \? row\.size \|\| 0 : row\.done \|\| 0\), 0\),\s+kept: videoModeOf\[target\.id\] === "keep",[\s\S]{0,200}if \(videoSession\?\.volume === target\.id\) closeVideo\(\);\s+await engine\.current\.stopVideo\(target\.id\);/, "queued and partial downloads count, and a title playing from the library closes first");
  assert.match(app, /const videoHeld = \(id\) => !!videoModeOf\[id\] \|\| \[\.\.\.videoDownloads\.values\(\)\]\.some\(\(row\) => row\.volume === id\);/, "a library with downloads but no mode stays visible so Stop syncing can remove them");
  assert.match(app, /const videoStarted = videoFolder && videoHeld\(folder\.id\) && !currentFolder\?\.selected;/);
  assert.match(app, /filter\(\(entry\) => isVideoFolder\(catalog, entry\.id\) && videoHeld\(entry\.id\)\)/, "Search Arca reaches only started libraries");
  const action = app.slice(app.indexOf("function videoAction("), app.indexOf("\n  }\n", app.indexOf("function videoAction(")));
  assert.match(action, /if \(name === "remove-download" \|\| name === "cancel-download"\) \{\s+removeDownloads\(volume, downloadTargets\(item\)\);/, "from the sheet");
  assert.match(app, /cancelDownload=\{\(items\) => removeDownloads\(folder\.id, items\)\}\s+canDownload=\{\(item\) => downloadable\(item, Platform\.OS\)\}\s+kept=\{!!currentFolder\?\.selected\}/, "a kept library's page offers no per-title download");
  assert.match(app, /deleteVideos\(\{ client, volume, items: choice\.items, removeDownloads: \(rows\) => removeDownloads\(volume, rows\) \}\)/, "titles deleted on the hub still lose their copies");
  assert.match(app, /\{videoFolder && !!folder\.selected && \(\s+<ActionRow\s+label=\{videoView \? "View files" : "View library"\}/);
  assert.match(app, /if \(folder && !folder\.selected && currentFolder\?\.selected\) setFolder\(currentFolder\);/);
  assert.match(app, /const writable = !!folder\?\.selected;/, "a kept Movies & TV copy takes files like any kept folder");
  assert.match(app, /\{writable && \(\s+<ActionRow\s+label="Add files…"/, "a kept Movies & TV copy takes new files");
  assert.match(app, /\{writable && !musicFolder && !videoFolder && \(\s+<ActionRow\s+label="Add photos…"/);
  assert.match(app, /<ActionRow\s+label="Stop syncing…"\s+icon="unlink"\s+danger\s+disabled=\{busy \|\| !engine\.current\}/, "a kept copy stops syncing as a kept folder");
  const incoming = read("IncomingShare.jsx");
  assert.equal(incoming.match(/locals\.filter\(\(f\) => !!f\.selected && !galleryConfig\(f\)\)/g).length, 2, "shares land in any kept folder but a gallery");
});

test("the library reads the cache first, refreshes from the hub, and keeps the list when the hub is out of reach", () => {
  const load = app.slice(app.indexOf("const cached = await cachedVideoLibrary(replica, folder.id);"), app.indexOf("const shownVideo ="));
  assert.ok(load.indexOf("cachedVideoLibrary") < load.indexOf("refreshVideoLibrary"));
  assert.ok(load.indexOf("{ key, library: cached, offline: false, live: false }") < load.indexOf("refreshVideoLibrary"), "the saved library is on screen before the hub is asked");
  assert.match(load, /if \(!connected\) \{\s+if \(active\) setVideoData\(\{ key, library: cached, offline: true \}\);/);
  assert.match(load, /catch \(e\) \{\s+const unreachable = !!status\.offline \|\| isHubUnreachable\(e\);\s+if \(active\) setVideoData\(\{ key, library: cached, offline: unreachable, live: false, error: unreachable \? "" : e\.message \}\);/, "a hub that answered with a failure is not called offline");
  assert.match(app, /pruneVideoLibraries\(replica, catalog\)/);
  assert.match(app, /videoArtLoader\.current\?\.request\(folder\.id, key, size\)/);
  assert.match(app, /connected && !status\.offline && folder\)\s+videoArtLoader/, "art is only asked for while the hub is reachable");
});

test("title pages own their header: the backdrop band carries back and the menu, and Back leaves the title first", () => {
  assert.match(app, /const videoTitleOpen = videoDeep && !!shownVideo\?\.library;/);
  assert.match(app, /\{!onboarding && !videoTitleOpen && \(\s+<View\s+style=\{\[\s+s\.viewHeader,/);
  const back = app.slice(app.indexOf("const handler = () => {"), app.indexOf("const selectTab"));
  assert.ok(back.indexOf("videoBackPress.current()") < back.lastIndexOf("setFolder(null)"));
  assert.match(library, /<Band item=\{item\} art=\{art\} back=\{back\} backLabel=\{backLabel\} more=\{\(\) => more\(item, season\?\.season\)\}>\s+\{!wide && stage\}/);
  assert.match(library, /Resume|playLabel\(library, item\)/);
  assert.match(library, /<DockTile label="Start over" icon="rotate-ccw" onPress=\{\(\) => play\(target, 0\)\} \/>/);
  assert.match(library, /spoken=\{watched \? "Watched, mark as unwatched" : "Mark as watched"\}/);
  assert.match(library, /\{wide \? \(\s+<View style=\{s\.videoSplit\}>/, "unfolded, the page splits in two columns");
});

test("tabs show only with two or more, the Kids tab stays, and the caption says where the videos come from", () => {
  assert.match(library, /\{tabs\.length > 1 && \(\s+<View style=\{s\.videoToolbar\}>\s+<View style=\{!wide && s\.flex\}>\s+<SegmentedControl\s+scroll=\{!wide\}\s+options=\{tabs\.map/, "five tabs scroll sideways on a narrow phone instead of wrapping");
  assert.match(library, /const sorting = current !== "home";/, "Movies, TV Shows, Kids and Others all show the sort that orders them");
  assert.match(library, /const caption = !kept && <Text style=\{s\.caption\}>Streaming from hub<\/Text>;/, "online, a streamed library's caption says the videos come from the hub");
  assert.doesNotMatch(library, /localCaption|streaming/);
  assert.match(read("video-library.js"), /if \(hasKids\(library\)\) tabs\.push\("kids"\);/);
  assert.match(library, /return offline \|\| error \? \(\s+<LibraryState kind="video" state=\{offline \? "offline" : "failed"\}/);
  assert.match(library, /<LibraryState kind="video" state=\{library\.indexing \? "reading" : "empty"\} \/>/);
});

test("the ⋯ sheet holds watched marks, Remove from this device and the destructive group; deletion goes through the confirm dialog, never the offline queue", () => {
  assert.match(app, /: musicSheet\(shownSheet\) \|\| videoSheet\(shownSheet\)\)\}/);
  assert.match(app, /<VideoSheet\s+sheet=\{shownSheet\}\s+locked=\{actionLocked\}\s+act=\{\(name\) => videoAction\(name, shownSheet\)\}/);
  assert.match(library, /<View style=\{s\.destructiveActionGroup\}>/);
  assert.doesNotMatch(app.slice(app.indexOf("function deleteVideoTitles("), app.indexOf("function videoAction(")), /queue|withQueuedPositions/i);
  assert.doesNotMatch(library + app, /Mark as kids|Not for kids|\/v1\/video\/kids/, "kids overrides are hub admin only");
});

test("the player streams with the token in a header, saves positions and plays Up next in landscape", () => {
  assert.match(app, /<VideoPlayer\s+session=\{videoSession\}/);
  assert.match(app, /videoSource\(\{\s+client,\s+volume: session\.volume,\s+item: session\.item,\s+networkType,/);
  assert.match(app, /sendPosition\(\{ client, replica: engine\.current, volume: session\.volume, item: session\.item, position, duration \}\)\.catch\(\(\) => \{\}\)/);
  assert.match(app, /nextOf=\{\(item\) => \(videoSession \? followingEpisode\(videoSession\.library, item\) : null\)\}/);
  assert.match(app, /requireOptionalNativeModule\("ExpoNetwork"\) \? require\("expo-network"\) : null/);
  assert.match(player, /replaceAsync\(\{ uri: current\.uri, \.\.\.\(current\.headers \? \{ headers: current\.headers \} : \{\}\)/);
  assert.match(player, /nativeControls=\{false\}/);
  assert.match(player, /const portrait = height > width;/);
  assert.match(player, /transform: \[\{ rotate: "90deg" \}\]/, "a portrait phone shows the player turned to landscape without a native orientation lock");
  assert.match(player, /send\(\{ type: "exit", position \}\);/, "closing saves the position before the native player is released");
  assert.match(player, /send\(\{ type: "pause", position: absoluteTime\(currentRef\.current, player\.currentTime\) \}\)/);
  assert.match(player, /`Up next · in \$\{left\} s`/);
  assert.match(player, /label="Play now"/);
  assert.match(player, /label="Cancel"/);
  assert.doesNotMatch(player, /not available on this phone yet/);
  assert.match(player, /const options = subtitleOptions\(\{ availableSubtitleTracks \}, session\.item\.subtitles \|\| \[\]\);/, "the panel lists Off, embedded tracks and each sidecar file");
  assert.match(player, /player\.subtitleTrack = choice\.track;/, "choosing a sidecar turns embedded tracks off");
  assert.match(player, /remembered\.set\(titleKey\(session\.item\)/, "the choice is remembered per title");
  assert.match(player, /player\.timeUpdateEventInterval = 0\.25;/);
  assert.match(player, /const cue = sidecar && cues \? cueText\(cues, absoluteTime\(current, currentTime\)\) : null;/);
  assert.match(player, /<View pointerEvents="none" style=\{\[s\.videoCueBox, controls && s\.videoCueRaised\]\}>/, "the cue lifts above visible controls");
  assert.match(player, /cueCache\.current\.set\(sidecar, value\)/);
  assert.match(app, /loadSubtitles\(\{ client, volume: session\.volume, path, item: session\.item \}\)/);
  assert.match(player, /\.then\(\(\) => \{\s+if \(!mounted\) return;\s+if \(!engineTrack\.current\)\s+try \{\s+player\.subtitleTrack = null;/, "an engine's default or forced track never shows while the panel says Off");
  assert.match(player, /engineTrack\.current = choice\.track;/);
  assert.match(player, /if \(!option\) \{\s+if \(!engineTrack\.current\)\s+try \{\s+player\.subtitleTrack = null;\s+\} catch \{\}\s+return;\s+\}\s+restored\.current = true;/, "tracks that arrive after loading never bring the engine's default back while the panel says Off");
  assert.match(theme, /videoCue: \{\s+color: c\.onMedia,\s+backgroundColor: c\.mediaBar,[^}]*fontSize: wide \? g\.touchTitleFont : g\.touchHeadingFont,/);
  assert.match(app, /onNext=\{\(item\) => setVideoSession\(\(old\) => \(old \? \{ \.\.\.old, item, at: item\.position\?\.position \|\| 0 \} : old\)\)\}/, "Up next resumes the next episode where it stopped");
  assert.match(player, /\.then\(\(value\) => live && setSource\(\{ key, value \}\)\)/);
  assert.match(player, /\{session && source\?\.key === key \? \(/, "a new episode never mounts with the previous episode's stream");
  assert.match(player, /watchNetwork\?\.\(current, \(\) => \{[\s\S]*?send\(\{ type: "pause", position \}\);\s+player\.replaceAsync\(null\)/, "leaving Wi-Fi saves the position and drops the stream");
  assert.match(app, /watchPrivateNetwork\(source, \(listener\) => \{/);
  assert.match(player, /accessibilityActions: \[\s+\{ name: "increment", label: "Forward 30 seconds" \},\s+\{ name: "decrement", label: "Back 10 seconds" \},/);
  assert.match(player, /animationType="none"/);
});

test("Kids mode is gone: no Settings switch, stored setting or Kids-only filters, and Search Arca lists Videos", () => {
  for (const file of ["App.jsx", "VideoLibrary.jsx", "video-library.js", "video-sync.js", "theme.js"])
    assert.doesNotMatch(read(file), /kidsMode|KidsMode|KIDS_MODE|Kids mode|kidsLibrary|videoCardKids/, file);
  assert.match(app, /if \(library\) videos\.push\(\{ volume: \{ id: v\.id, name: v\.name \}, rows: searchVideos\(library, tokens, searchFold\) \}\);/);
  assert.match(app, /if \(item\.type === "video"\) \{/);
  assert.match(app, /pruneVideoLibraries\(replica, catalog\)\s+\.then\(\(\) => pruneVideoArt\(replica\)\)/);
});

test("posters carry a rating badge, title pages show facts and languages instead of the file line, and offline shows one message", () => {
  assert.match(library, /\{!wide && !!card\.rating && \(\s+<View style=\{s\.videoRating\} pointerEvents="none">/);
  assert.match(theme, /videoRating: \{\s+position: "absolute",\s+left: 6,\s+bottom: 6,/);
  assert.match(library, /<Facts facts=\{titleFacts\(item, library\)\} \/>/);
  assert.match(library, /const languages = titleFile\(library, item\) \? languageChips\(titleFile\(library, item\)\) : null;/);
  assert.match(library, /<Facts facts=\{titleFacts\(item, library\)\} \/>\s+\{!!languages && <Languages languages=\{languages\} \/>\}/, "the language chips sit under the facts row");
  assert.match(library, /<LanguageGroup icon="audio-lines" label=\{languages\.audioLabel\} codes=\{languages\.audio\} media=\{media\} \/>\s+<LanguageGroup icon="captions" label=\{languages\.subtitleLabel\} codes=\{languages\.subtitles\} media=\{media\} \/>/);
  assert.match(library, /<View style=\{s\.videoLanguageGroup\} accessible accessibilityLabel=\{label\}>\s+<Icon name=\{icon\} size=\{14\} color=\{media \? c\.onMedia : c\.soft\} \/>/, "the icon sits outside the chips, in the secondary colour");
  assert.doesNotMatch(library, /fileLine|subtitleLine/);
  assert.match(theme, /videoBadge: \{[^}]*borderWidth: 1,\s+borderColor: c\.line,/);
});

test("files with several audio tracks get an Audio panel that remembers the language per show", () => {
  assert.match(player, /useEvent\(player, "availableAudioTracksChange", \{ availableAudioTracks: \[\] \}\)/);
  assert.match(player, /: audioOptions\(availableAudioTracks, session\.item\.audioTracks\);/);
  assert.match(player, /\{!failed && audios\.length > 1 && <Round icon="audio-lines" label="Audio"/);
  assert.match(player, /player\.audioTrack = option\.track;/);
  assert.match(player, /rememberedLanguage\.set\(titleKey\(session\.item\), option\.language\)/);
  assert.match(player, /rememberedAudio\(audios, rememberedLanguage\.get\(titleKey\(session\.item\)\)\)/);
});

test("on a large tablet only the poster overlaps the backdrop band; the heading text starts below it", () => {
  const rule = (name) => theme.match(new RegExp(`\\b${name}: \\{[^}]*\\}`))[0];
  assert.doesNotMatch(rule("videoHead"), /marginTop|alignItems: "flex-end"|position/, "the heading row starts where the band ends");
  assert.match(rule("videoHead"), /alignItems: "flex-start"/);
  assert.match(rule("videoHeadPoster"), /marginTop: -\(2 \* sp\[7\]\)/);
  assert.doesNotMatch(rule("videoHeadText"), /marginTop: -|position|top:/, "the text column never moves up under the band");
  const head = library.slice(library.indexOf("<View style={s.videoHead}>"), library.indexOf("const stage = ("));
  assert.match(head, /<View style=\{s\.videoHeadPoster\}>[\s\S]*<\/View>\s+<View style=\{s\.videoHeadText\}>/);
  assert.ok(library.indexOf("<Band ") < library.indexOf("{head}"), "the band is drawn before the heading");
});

test("on the phone the title sits on its backdrop: poster, title, facts and languages inside the band, which grows to hold them", () => {
  const rule = (name) => theme.match(new RegExp(`\\b${name}: \\{[^}]*\\}`))[0];
  assert.match(library, /<View style=\{\[s\.videoBand, !!children && \(wide \? s\.videoBandHero : s\.videoBandStage\)\]\}>/);
  assert.match(rule("videoBandStage"), /height: undefined/, "no fixed band height on the phone");
  assert.match(library, /more=\{\(\) => more\(item, season\?\.season\)\}>\s+\{!wide && stage\}\s+<\/Band>/);
  const stage = library.slice(library.indexOf("const stage = ("), library.indexOf("const row = show"));
  assert.match(stage, /<View style=\{s\.videoStagePoster\}>\s+<Art uri=\{art\(item\.poster, "small"\)\} shape="poster" icon=\{show \? "tv" : "clapperboard"\} \/>\s+\{watched && <Watched \/>\}\s+<\/View>\s+<View style=\{s\.videoStageText\}>/);
  assert.match(stage, /style=\{\[s\.detailTitle, s\.videoOnMedia\]\}/, "the title uses the detail title size in the on-media colour");
  assert.match(stage, /<Facts media facts=\{titleFacts\(item, library\)\} \/>\s+\{!!languages && <Languages media languages=\{languages\} \/>\}/);
  assert.match(stage, /\{show && <Text style=\{\[s\.caption, s\.videoOnMedia\]\}>\{watchedLine\(item\)\}<\/Text>\}/);
  assert.doesNotMatch(rule("videoStagePoster"), /marginTop/, "the poster stays inside the backdrop");
  assert.match(rule("videoStage"), /alignItems: "center"/);
  const phone = library.slice(library.lastIndexOf(") : (\n        <>"), library.indexOf("export function VideoOffline"));
  assert.doesNotMatch(phone, /\{head\}/, "the phone draws no second heading under the band");
  assert.match(phone, /<>\s+\{playRow\}\s+\{facts\}/);
});

test("sort and season pickers use the app's segmented control, there is no genre filter, sort joins the tabs row unfolded, and the last tab is Others", () => {
  assert.doesNotMatch(library, /function Chip|videoChip/);
  assert.doesNotMatch(theme, /videoChip/);
  assert.doesNotMatch(library, /genre|Filters/);
  assert.doesNotMatch(read("video-library.js"), /export function genres|genre = ""/);
  assert.match(library, /const sorter = <SegmentedControl scroll=\{!wide\} options=\{MOVIE_SORTS\} value=\{sort\} onChange=\{setSort\} \/>;/);
  assert.match(library, /\{sorting && \(!wide \|\| tabs\.length < 2\) && sorter\}/, "on the phone sort has its own row");
  assert.match(library, /\{wide && sorting && sorter\}\s+<\/View>/, "unfolded, sort sits at the end of the tabs row");
  assert.match(theme, /videoToolbar: \{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between"/, "it wraps below the tabs when it does not fit");
  assert.match(library, /options=\{show\.seasons\.map\(\(entry\) => \(\{ value: entry\.season, label: seasonLabel\(entry\) \}\)\)\}/);
  const components = read("components.jsx");
  assert.match(components, /export function SegmentedControl\(\{ options, value, onChange, scroll = false, fit = false, clearable = false \}\)/);
  assert.match(components, /return scroll \|\| fit \? \(\s+<ScrollView\s+horizontal\s+showsHorizontalScrollIndicator=\{false\}/);
  assert.match(theme, /segmentScroll: \{ flex: 0, paddingHorizontal: sp\[3\] \}/, "scrolling segments size to their labels");
  assert.match(read("video-library.js"), /other: "Others",/);
});

test("library kinds read Photos, Audio and Movies & TV to people", () => {
  assert.match(app, /\{ label: "Photos", value: "gallery" \}/, "the folder view toggle says Photos");
  assert.doesNotMatch(app, /label: "Gallery"|"Video library"|shared gallery/);
  assert.match(app, /: "Streams from hub · not on this phone";/);
  assert.match(read("search-local.js"), /videos: \["Movies & TV", "title", "Movies & TV"\]/);
  for (const file of ["gallery.js", "gallery-deletions.js"]) assert.doesNotMatch(read(file), /"[^"]*\bgallery (items|source|photos)\b[^"]*"/, file);
});

test("the player plays directly, falls back to a compatible stream, and keeps absolute time through seeks and audio changes", () => {
  assert.match(app, /mode: session\.mode \|\| "auto",\s+start: session\.start \|\| 0,\s+audio: session\.audio \?\? null,/);
  assert.match(player, /audio: audioForLanguage\(value\.item, rememberedLanguage\.get\(titleKey\(value\.item\)\), sameLanguage\)/, "the remembered language chooses the first session's audio");
  assert.match(player, /reopen=\{\(request\) => resolve\(\{ \.\.\.opening\(session\), \.\.\.request \}\)\}/);
  assert.match(player, /position: absoluteTime\(currentRef\.current, player\.currentTime\),\s+duration: fullDuration\(currentRef\.current, session\.item, player\.duration\),/);
  assert.match(player, /cueText\(cues, absoluteTime\(current, currentTime\)\)/, "subtitles follow absolute time");
  assert.match(player, /restarter\.current\.request\(target, \{ audio: chosenAudio\.current \}\);/, "seeking a compatible stream restarts it, debounced");
  assert.match(player, /if \(plan === "fallback"\) fellBack\.current = true;\s+else retried\.current = true;\s+restarter\.current\.now\(\{ start: model\.current\.position, audio: chosenAudio\.current \}\);/, "errors recover once from the current position with the chosen audio");
  assert.match(player, /if \(status === "readyToPlay" && currentRef\.current\.compatible && !holding\.current\) retried\.current = false;/, "a stream that plays again may recover again later");
  assert.match(player, /const plan = seekPlan\(currentRef\.current, target, \{ duration: player\.duration, buffered: player\.bufferedPosition, currentTime: player\.currentTime, produced: produced\.current \}\);/);
  assert.match(player, /if \(Number\.isFinite\(player\.bufferedPosition\)\) produced\.current = Math\.max\(produced\.current, player\.bufferedPosition\);/, "the furthest buffered point stands in for a growing playlist's missing duration");
  assert.match(player, /produced\.current = 0;\s+player\s+\.replaceAsync/, "a new session starts with nothing produced");
  assert.match(player, /if \(!plan\.local \|\| holding\.current \|\| restarter\.current\.pending\(\)\) \{/, "only seeks beyond the produced range, or during a switch, open a session");
  assert.match(player, /player\.currentTime = plan\.time;/);
  assert.match(player, /initialAudio=\{opening\(session\)\.audio\}/);
  assert.match(player, /restarter\.current\.now\(\{ start: model\.current\.position, audio: option\.stream \}\);/, "a new audio track opens a new session");
  assert.match(player, /const audios = current\.compatible \? libraryAudioOptions\(session\.item\.audioTracks\)/);
  assert.match(player, /useEffect\(\(\) => \(\) => restarter\.current\.stop\(\), \[\]\);/, "closing drops pending sessions");
  assert.match(player, /position = switching\.current \|\| holding\.current \? null : absoluteTime\(current, player\.currentTime\);/, "switching streams keeps the seek target as the saved position");
});

test("new video sources carry no comments and take colours from the palette", () => {
  for (const file of ["VideoLibrary.jsx", "VideoPlayer.jsx", "video-library.js", "video-sync.js", "video-player-state.js", "video-audio.js", "subtitles.js", "video-compatible.js", "video-downloads.js"]) {
    const source = read(file);
    assert.doesNotMatch(source, /^\s*(\/\/|\/\*)/m, file);
  }
  const styles = theme.slice(theme.indexOf("videoArt: {"), theme.indexOf("musicPage: { gap: 16 },"));
  assert.match(styles, /videoBandScrim: \{[^}]*backgroundColor: c\.mediaScrim/);
  assert.doesNotMatch(styles, /#[0-9a-fA-F]{3,8}\b|rgba?\(/);
});

test("title pages end with the hub's Related row, in the right pane on the Fold and above a show's episodes", () => {
  assert.match(library, /const relatedRow = related && <Shelf shelf=\{related\} art=\{art\} open=\{open\} more=\{hold\} \/>;/);
  assert.match(library, /<View style=\{s\.videoSplitMain\}>\s+\{!show && facts\}\s+\{relatedRow\}\s+\{episodesPane\}/);
  assert.match(library, /\{facts\}\s+\{relatedRow\}\s+\{episodesPane\}/);
  assert.match(library, /mark=\{mark\}\s+open=\{open\}/, "tapping a related poster opens its page");
});

test("the title page poster carries the watched mark the moment the title is marked", () => {
  assert.match(library, /<Art uri=\{art\(item\.poster, "small"\)\} shape="poster" icon=\{show \? "tv" : "clapperboard"\} \/>\s+\{watched && <Watched \/>\}/);
});

test("Mark as unwatched uses the eye-off icon in the sheet, like desktop, while the page shows the watched state", () => {
  assert.match(library, /label=\{watched \? "Watched" : "Mark watched"\}/);
  assert.match(library, /unwatched: \["Mark as unwatched", "eye-off"\]/);
});

test("a movie page offers Download in its dock and every episode row shows only its download state", () => {
  assert.match(library, /const tile = show \|\| kept \? null : downloadTile\(row, allowed\);/, "the movie action is a tile in the dock beside Start over and Watched, absent in a kept library");
  assert.match(library, /const actions = titleActions\(sheet\.item, kept \? null : saved\);/, "a kept library's sheet has no download actions");
  assert.match(library, /const note = show \|\| kept \? "" : downloadNote\(row, allowed, item, Platform\.OS\);/, "one line below the tiles says why Download is off, or that a download runs");
  assert.match(library, /\{!!note && <Text style=\{s\.caption\}>\{note\}<\/Text>\}/);
  assert.match(library, /const tileAction = \{ start: \(\) => startDownload\(\[item\]\), cancel: \(\) => cancelDownload\(\[item\]\), manage: \(\) => more\(item\), none: undefined \};/);
  assert.match(library, /spoken=\{tile\.disabled \? `Download unavailable\. \$\{note\}` : tile\.action === "cancel" \? `\$\{tile\.label\}, cancel download` : tile\.label\}/);
  const dock = library.slice(library.indexOf("function DockMain("), library.indexOf("function EpisodeState("));
  assert.match(dock, /<View style=\{s\.videoDockEdge\} pointerEvents="none">/, "Resume carries its progress on its bottom edge");
  assert.match(dock, /\{ring \? <Ring large value=\{value\} \/> : on \? <WatchedMark \/> : <Icon name=\{icon\} size=\{20\} color=\{c\.ink\} \/>\}/);
  assert.match(theme, /videoDockTile: \{\s+flex: 1,\s+minWidth: 0,/, "the tiles share the column equally");
  const episode = library.slice(library.indexOf("function EpisodeState("), library.indexOf("function VideoCard("));
  assert.match(episode, /\{ep\.watched && \(\s+<View style=\{s\.videoGlyph\}>\s+<Icon name="check" size=\{20\} color=\{c\.accent\} \/>\s+<\/View>\s+\)\}\s+<DownloadGlyph glyph=\{glyph\} \/>/, "the watched check stays beside one state glyph in every state");
  assert.match(read("components.jsx"), /export function DownloadGlyph\(\{ glyph \}\) \{[\s\S]{0,120}if \(!glyph\) return null;\s+return \(\s+<View accessible accessibilityLabel=\{glyph\.label\} style=\{s\.videoGlyph\}>\s+\{glyph\.icon \? <Icon name=\{glyph\.icon\} size=\{20\} color=\{c\.mute\} \/> : <ProgressRing fraction=\{glyph\.ring\} size=\{16\} thickness=\{2\} \/>\}/);
  assert.doesNotMatch(episode, /<Tag\b/, "no text tag for the download state");
  assert.doesNotMatch(episode, /Pressable|onPress|cancel|<Ring\b|"download"/, "an episode row holds no download or cancel button");
  assert.match(library, /<EpisodeState ep=\{ep\} row=\{row\} \/>\s+\{!!more && \([\s\S]*?\)\}\s+<\/PressScale>/);
  assert.doesNotMatch(library, /Downloading season|seasonProgress|running\.active/, "the season has no progress line and no Cancel");
  assert.doesNotMatch(library, /Download season|missing\.length/, "the season picker has no general download; each episode downloads on its own");
  assert.match(library, /"remove-download": \["Remove from this device", "phone"\]/);
  assert.match(library, /"cancel-download": \["Cancel download", "x"\]/);
  assert.match(library, /download: \[downloadTile\(row, true\)\.label, "download"\]/, "the sheet says Download, Download again or Try again like the tile");
  assert.match(library, /const actions = titleActions\(sheet\.item, kept \? null : saved\);/);
  assert.match(library, /\{card\.saved && <Saved \/>\}/);
  assert.match(library, /<Icon name="circle-arrow-down" size=\{14\} color=\{c\.onMedia\} \/>/, "posters carry a small download badge");
  assert.match(theme, /videoSaved: \{\s+position: "absolute",\s+top: 6,\s+left: 6,/);
});

test("offline, the library shows its downloads, or asks to connect when there are none", () => {
  const offline = library.slice(library.indexOf("  if (offline) {"), library.indexOf("const caption ="));
  assert.match(offline, /const saved = downloadedTitles\(shown, download\);/);
  assert.match(offline, /if \(!saved\.length\) return <LibraryState kind="video" state="offline" hubName=\{hubName\} retry=\{retry\} devices=\{openDevices\} \/>;/);
  assert.match(offline, /<Text style=\{s\.caption\}>\{OFFLINE_DOWNLOADS\}<\/Text>\s+<Grid key="downloads" cards=\{saved\} art=\{art\} open=\{open\} more=\{actions\} scrollRef=\{scrollRef\} scrollY=\{scrollY\} \/>/);
  const opened = library.indexOf('if (at?.kind === "title"');
  assert.ok(opened !== -1 && opened < library.indexOf("  if (offline) {"), "a downloaded title still opens offline");
  assert.match(library, /videoShelves\(shown, download\)\.map/);
});

test("the app plays downloads without the hub, queues positions and resumes downloads when Wi-Fi or the hub returns", () => {
  assert.match(app, /playbackSource\(\{\s+downloads: downloads\.current,\s+kept: locals\.some\(\(f\) => f\.id === session\.volume && f\.selected\)\s+\? keptSource\(engine\.current\.files, engine\.current\.scope, session\.volume, session\.item, Platform\.OS\)\s+: null,\s+volume: session\.volume,\s+item: session\.item,\s+mode: session\.mode \|\| "auto",\s+audio: session\.audio \?\? null,\s+stream: \(\) =>\s+videoSource\(/);
  assert.match(app, /playbackCues\(\{\s+downloads: downloads\.current,[\s\S]{0,200}load: \(\) => loadSubtitles\(/);
  assert.match(app, /const manager = createVideoDownloads\(\{ replica, client, onChange: setVideoDownloads, canRetry: downloadsCanRetry\(replica\) \}\);/, "downloads run on any network that reaches the hub");
  assert.match(app, /const fresh = await refreshVideoLibrary\(replica, folder\.id, \{ signal: controller\.signal, downloads: downloads\.current \}\);/, "only a fresh library from the hub removes downloads");
  assert.match(app, /if \(!catalog\) return;\s+downloads\.current\?\.pruneVolumes\(catalog\)\.catch\(\(\) => \{\}\);\s+audioManager\.current\?\.pruneVolumes\(catalog\)\.catch\(\(\) => \{\}\);/);
  assert.doesNotMatch(app, /cachedVideoLibrary\([^)]*downloads/);
  assert.match(app, /if \(!connected \|\| status\.offline \|\| !replica\?\.scope\) return;\s+downloads\.current\?\.resume\(\)\.catch\(\(\) => \{\}\);\s+audioManager\.current\?\.resume\(\)\.catch\(\(\) => \{\}\);\s+flushPositions\(\{ client, replica \}\)/);
  assert.match(app, /network\?\.addNetworkStateListener\(\(\) => \{\s+downloads\.current\?\.resume\(\)\.catch\(\(\) => \{\}\);\s+audioManager\.current\?\.resume\(\)/);
  assert.match(app, /flushPositions\(\{ client, replica \}\)\.catch\(\(\) => \{\}\);\s+const listener = AppState\.addEventListener\("change", \(value\) => \{\s+if \(value !== "active"\) return;\s+downloads\.current\?\.resume\(\)\.catch\(\(\) => \{\}\);\s+audioManager\.current\?\.resume\(\)\.catch\(\(\) => \{\}\);\s+\}\);\s+return \(\) => listener\.remove\(\);\s+\}, \[connected, status\.offline, replica, replica\?\.scope\]\);/, "returning to the app resumes waiting downloads while the hub is not known unreachable");
  assert.match(app, /const downloadsCanRetry = \(replica\) => \(\) =>\s+AppState\.currentState === "active" && !replica\.hubUnavailable;/, "the retry timer acts only in the foreground with the hub not known unreachable");
  assert.match(app, /const manager = createAudioDownloads\(\{ replica, client, onChange: setAudioDownloads, canRetry: downloadsCanRetry\(replica\) \}\);/);
  const load = app.slice(app.indexOf("const cached = await cachedVideoLibrary(replica, folder.id);"), app.indexOf("const shownVideo ="));
  assert.match(load, /await withQueuedPositions\(replica, folder\.id, cached\);/, "offline, the list resumes from positions still queued");
  assert.ok(load.indexOf("flushPositions") < load.indexOf("refreshVideoLibrary"), "queued positions reach the hub before the list is read again");
  const action = app.slice(app.indexOf("function videoAction("), app.indexOf("\n  }\n", app.indexOf("function videoAction(")));
  assert.match(action, /if \(name === "download"\) \{\s+startDownload\(\[item\]\);\s+return;\s+\}/);
  assert.match(action, /if \(name === "remove-download" \|\| name === "cancel-download"\) \{\s+removeDownloads\(volume, downloadTargets\(item\)\);/);
  assert.match(app, /<VideoSheet\s+sheet=\{shownSheet\}\s+locked=\{actionLocked\}\s+act=\{\(name\) => videoAction\(name, shownSheet\)\}\s+download=\{videoDownload\}\s+canDownload=\{\(item\) => downloadable\(item, Platform\.OS\)\}/, "the sheet reads the live download state");
  assert.doesNotMatch(app, /downloaded: downloadTargets/);
});

test("titles this phone cannot play from a file offer Download disabled with the reason on its own row", () => {
  assert.match(app, /canDownload=\{\(item\) => downloadable\(item, Platform\.OS\)\}/);
  assert.match(app, /mode: session\.mode \|\| "auto",\s+audio: session\.audio \?\? null,\s+stream: \(\) =>/, "the chosen audio decides whether the file can play alone");
  assert.match(library, /const allowed = show \? false : canDownload\(item\);/);
  assert.match(app, /itemDownload\(videoDownloads\.get\(downloadKey\(folder\.id, item\.path\)\), item\)/, "a copy of an older version reads Download again");
  assert.match(library, /disabled=\{locked \|\| \(name === "download" && blocked\)\}\s+note=\{name === "download" && blocked \? downloadNote\(row, false, sheet\.item, Platform\.OS\) : undefined\}/, "an episode that cannot be downloaded shows Download disabled with the reason in its sheet");
});

test("Watch next marks a next episode Next and a recent arrival New over its still", () => {
  assert.match(library, /\{\(card\.next \|\| card\.fresh\) && \(\s+<View style=\{s\.videoNext\} pointerEvents="none">\s+<Text style=\{s\.videoNextText\}>\{card\.next \? "Next" : "New"\}<\/Text>/);
  assert.match(theme, /videoNext: \{\s+position: "absolute",\s+left: 6,\s+top: 6,/);
});

test("a Watch next card opens a sheet on long press with Details and Remove, and Undo restores it", () => {
  assert.match(library, /const held = card\.removable \? hold && \{ act: \(\) => hold\(card\), name: "remove", label: "Remove from Watch next" \} : more && \{ act: \(\) => more\(card\.item\), name: "more", label: "Title actions" \};/);
  assert.match(library, /accessibilityActions=\{held \? \[\{ name: held\.name, label: held\.label \}\] : undefined\}\s+onAccessibilityAction=\{held\?\.act\}\s+onLongPress=\{held\?\.act\}/, "TalkBack offers the same action");
  assert.match(library, /<ActionRow label="Remove from Watch next" icon="circle-minus"/);
  assert.match(app, /hold=\{\(card\) => setSheet\(\{ kind: "video-watch", card, volume: folder\.id \}\)\}/);
  assert.match(app, /client\.api\("\/v1\/video\/watch-next\/remove", \{ volume, id \}\)/);
  assert.match(app, /action: "video-watch-undo", actionLabel: "Undo"/);
  assert.match(app, /client\.api\("\/v1\/video\/watch-next\/restore", \{ volume: item\.volume, id: item\.videoId \}\)/);
});

test("phone badges centre their label: fixed tag height and no font padding", () => {
  assert.match(theme, /videoBadge: \{\s+minHeight: g\.tagHeight,\s+justifyContent: "center",\s+alignItems: "center",/);
  for (const name of ["videoBadgeText", "videoRatingText"]) assert.match(theme, new RegExp(`${name}: \\{[^}]*includeFontPadding: false, textAlignVertical: "center" \\}`), name);
});

test("the phone's poster grids hold every title without paging: rows are virtualized by the screen's own scroll", () => {
  const start = library.indexOf("function Grid(");
  const grid = library.slice(start, library.indexOf("function ", start + 10));
  assert.doesNotMatch(library, /Show more|const PAGE\b/);
  assert.match(grid, /scrollRef\.current = \(y\) => follow\.current\(y\)/, "the grid follows the scroll the screen already reports");
  assert.match(grid, /position\?\.measure\(root\.current/, "its offset inside the scroller is measured, not guessed");
  assert.match(grid, /rows\.slice\(first, last \+ 1\)/, "only the rows in range are mounted");
  assert.match(library, /\(!!card\.caption \|\| fill\) && \(/, "a card without a year keeps the row height of the others");
  assert.match(app, /<VideoLibrary[\s\S]*?scrollRef=\{galleryScroll\}\s+scrollY=\{galleryScrollY\}/);
  assert.match(theme, /videoGridRow: \{ flexDirection: "row", gap: sp\[3\], marginBottom: sp\[3\] \}/);
});

test("an open video library refreshes by itself every minute and when the app returns to the foreground, redrawing only when the hub's answer changed", () => {
  const start = app.indexOf("const timer = setInterval(refresh, VIDEO_REFRESH_MS);");
  const effect = app.slice(app.lastIndexOf("useEffect(() => {", start), app.indexOf("}, [videoFolder, folder?.id, replica, connected]);", start));
  assert.match(effect, /AppState\.currentState !== "active"/, "never while the app is in the background");
  assert.match(effect, /\(fresh\.changed \|\| !old\.live\) \? \{[^}]*\} : old\)/, "an unchanged answer keeps the same state, so nothing redraws");
  assert.match(effect, /AppState\.addEventListener\("change", \(value\) => value === "active" && refresh\(\)\)/);
  assert.match(effect, /clearInterval\(timer\);\s+listener\.remove\(\);/);
  assert.match(read("sync-cadence.js"), /export const VIDEO_REFRESH_MS = 60000;/);
});


test("the sheet separates Remove from this device (neutral smartphone) from the danger group that owns the only trash icon", () => {
  const sheet = library.slice(library.indexOf("export function VideoSheet("));
  assert.doesNotMatch(library, /Remove download/);
  assert.match(sheet, /<ActionRow\s+key=\{name\}\s+label=\{labels\[name\]\[0\]\}\s+icon=\{labels\[name\]\[1\]\}\s+divider=\{index > 0\}/);
  assert.doesNotMatch(sheet.slice(0, sheet.indexOf("destructiveActionGroup")), /"trash"|danger/);
  assert.match(sheet.slice(sheet.indexOf("destructiveActionGroup")), /icon="trash" danger/);
  assert.equal((sheet.match(/"trash"/g) || []).length, 1);
});

test("every episode row on the phone and the Fold ends with one ⋯ that opens the same sheet as the long press", () => {
  const row = library.slice(library.indexOf("function EpisodeRow("), library.indexOf("function Seasons("));
  assert.doesNotMatch(row, /compact && !!more/, "the ⋯ is not limited to the Fold");
  assert.equal((row.match(/accessibilityLabel="Episode actions"/g) || []).length, 1);
  assert.equal((row.match(/<Pressable/g) || []).length, 1, "the ⋯ is the row's only button");
  assert.match(row, /onLongPress=\{more \? \(\) => more\(ep\) : undefined\}/);
  assert.match(row, /accessibilityLabel="Episode actions" hitSlop=\{4\} onPress=\{\(\) => more\(ep\)\}/);
  assert.ok(row.indexOf("<EpisodeState") < row.indexOf('accessibilityLabel="Episode actions"'), "the state comes before the ⋯");
  assert.doesNotMatch(theme, /videoEpisodeMore|videoDownload:|videoSeasonBar/);
});

test("the episode sheet lists Mark as watched, the download action for its state, then Delete episode… in the destructive group", () => {
  const sheet = library.slice(library.indexOf("export function VideoSheet("));
  assert.match(sheet, /const saved = show \? downloadTargets\(sheet\.item\)\.some\(\(target\) => !!download\(target\)\) && "remove-download" : downloadAction\(row\);/);
  assert.ok(sheet.indexOf("actions.map") < sheet.indexOf("destructiveActionGroup"), "the destructive group comes last");
  const pane = library.slice(library.indexOf("const episodesPane"), library.indexOf("const heroActions"));
  assert.doesNotMatch(pane, /Button|cancelDownload|startDownload/, "the season holds no progress line, no Cancel and no Download season");
});

test("a title with a TMDB trailer offers Trailer on the phone and the Fold, opened on YouTube, never for kids or offline", async () => {
  const { normalizeLibrary, trailerUrl } = await import("../apps/mobile/src/video-library.js");
  const raw = (trailer, kids = false) => ({ movies: [{ id: "m:a", path: "A.mp4", title: "A", trailer, kids }], shows: [], other: [] });
  const movie = (value) => normalizeLibrary(value).movies[0];
  assert.equal(movie(raw("dQw4w9WgXcQ")).trailer, "dQw4w9WgXcQ");
  assert.equal(movie(raw("bad/key/../")).trailer, null, "only a YouTube key survives normalisation");
  assert.equal(trailerUrl(movie(raw("dQw4w9WgXcQ")), true), "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  assert.equal(trailerUrl(movie(raw("dQw4w9WgXcQ")), false), null, "offline the button is gone");
  assert.equal(trailerUrl(movie(raw("dQw4w9WgXcQ", true)), true), null, "a kids title never links out");
  assert.equal(trailerUrl(movie(raw(null)), true), null);
  assert.match(library, /const trailer = trailerUrl\(item, online\);\s+const watchTrailer = \(\) => Linking\.openURL\(trailer\)\.catch\(\(\) => \{\}\);/);
  assert.match(library, /onPress=\{\(\) => mark\(item, !watched\)\} \/>\s+\{!!trailer && <DockTile label="Trailer" icon="external" spoken="Watch the trailer on YouTube" onPress=\{watchTrailer\} \/>\}/, "the phone's dock tile comes after Watched");
  assert.equal((library.match(/\{trailerButton\}/g) || []).length, 2, "the Fold's hero offers it for movies and shows");
  assert.match(library, /cancelDownload=\{cancelDownload\}\s+online=\{!!live && !offline\}/);
  assert.match(app, /offline=\{!!shownVideo\?\.offline \|\| !connected\}\s+live=\{!!shownVideo\?\.live && connected\}/);
  assert.match(app, /\{ key, library: cached, offline: false, live: false \}/, "the cached library shown before the hub answers offers no trailer");
  assert.equal((app.match(/\{ key, library: fresh\.library, offline: false, live: true \}/g) || []).length, 2, "only a fresh answer does");
});

test("the phone's player fades in and out like the photo viewer, fades its controls and slides its panels", () => {
  assert.match(player, /const \[session, release\] = useRetained\(current\);/, "the player stays mounted while it leaves");
  assert.match(player, /Animated\.timing\(appear, \{ toValue: 1, duration: ms\(motion\.enter\)/);
  assert.match(player, /Animated\.timing\(appear, \{ toValue: 0, duration: ms\(motion\.exit\)[^\n]*finished && release\(\)/);
  assert.match(player, /<Animated\.View style=\{\[s\.videoRoot, \{ opacity: appear \}\]\} pointerEvents=\{current \? "auto" : "none"\}>/, "inert while leaving");
  assert.match(player, /useLayoutEffect\(\(\) => \{\s+if \(!leaving \|\| exited\.current\) return;[\s\S]*?player\.pause\(\);[\s\S]*?send\(\{ type: "exit", position \}\);/, "a closing player stops and saves its position at once, before the library refreshes");
  assert.match(player, /if \(!exited\.current\) send\(\{ type: "exit", position \}\);/, "and never saves twice");
  assert.match(player, /Animated\.timing\(chrome, \{ toValue: controls \? 1 : 0, duration: ms\(motion\.fast\)/);
  assert.doesNotMatch(player, /\{controls && !failed && \(/, "controls are faded, never unmounted on a tap");
  for (const area of ["videoTop", "videoCenter", "videoBottom"]) assert.match(player, new RegExp(`style=\\{\\[s\\.${area}, \\{ opacity: (failed \\? 1 : )?chrome \\}\\]\\}`));
  assert.equal((player.match(/shownPanel === "(audio|subtitles)" && !failed && \(\n\s+<Animated\.View style=\{\[s\.videoPanel, \{ opacity: panelIn/g) || []).length, 2);
});
