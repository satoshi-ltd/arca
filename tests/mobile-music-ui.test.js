import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (file) =>
  fs.readFileSync(new URL(`../apps/mobile/${file}`, import.meta.url), "utf8");
const app = read("src/App.jsx");
const library = read("src/MusicLibrary.jsx");
const native = "modules/arca-network/android/src/main";

test("a music folder opens on its library, keeps View files in the folder menu and drops the album actions", () => {
  assert.match(app, /const musicFolder =\s+!!folder && !photoFolder && isMusicFolder\(catalog, folder\.id\);/);
  assert.match(app, /const musicView = musicFolder && fileView === "music";/);
  assert.match(app, /isMusicFolder\(catalog, f\.id\) && !galleryConfig\(f\)\s+\? "music"/, "opening a music folder starts on the library");
  const content = app.slice(app.indexOf(") : musicView ? ("), app.indexOf("<View style={s.detailGrid}>"));
  assert.match(content, /<MusicLibrary/);
  assert.match(content, /canPlay=\{playerAvailable\}/);
  assert.match(app, /!photoFolder &&\s+!musicView && \(glance \? <FolderGlance \{\.\.\.glance\} \/> : \(\s+<View style=\{\[s\.group, s\.statsGrid\]\}>/, "the files stats stay out of the library");
  const actions = app.slice(app.indexOf('shownSheet.kind === "folder-actions" &&'), app.indexOf('label="View history"'));
  assert.match(actions, /label=\{musicView \? "View files" : "View library"\}/);
  assert.match(actions, /\{writable && !musicFolder && !videoFolder && \(\s+<ActionRow\s+label="Add photos…"/);
  assert.match(actions, /\{!musicFolder && !videoFolder && \(\s+<ActionRow\s+label=\{source \? "Change album…" : "Link album…"\}/);
  assert.match(app, /: isMusicFolder\(catalog, f\.id\) \? "audio" : isVideoFolder\(catalog, f\.id\) \? "video" : "folders"/, "a selected music folder sits in Audio");
  assert.match(app, /galleryFolder\(f\) \? "gallery" : isMusicFolder\(catalog, f\.id\) \? audioSymbols\[f\.id\] \|\| "music" : isVideoFolder\(catalog, f\.id\) \? "clapperboard" : "folders"/, "and shows the music tile, or the podcast tile for a podcasts-only library");
});

test("Android back leaves library screens before the folder, and the mini player opens Now playing", () => {
  const back = app.slice(app.indexOf("const handler = () => {"), app.indexOf("const selectTab"));
  assert.ok(back.indexOf("musicRoute.length > 1") < back.indexOf("setFolder(null)"));
  assert.match(back, /\[\s*sheet,\s*folder,\s*view,\s*fileActionsOpen,\s*musicView,\s*musicRoute,\s*shownMusic,?\s*\]/);
  assert.doesNotMatch(back, /musicSearch/, "the library has no search of its own for Back to close");
  assert.match(back, /musicRoute\.length > 1 &&\s+shownMusic\?\.library\?\.tracks\.size/, "an empty library leaves the folder at once");
  assert.match(app, /!onboarding && \(\s+<MiniPlayer[\s\S]*?open=\{\(\) => setNowPlayingOpen\(true\)\}/);
  assert.ok(app.indexOf("<MiniPlayer") < app.indexOf("<Navigation\n", app.indexOf("<MiniPlayer")), "the mini player sits above the tab bar");
  assert.match(app, /<NowPlayingPage\s+visible=\{nowPlayingOpen\}/);
});

test("playing publishes the car library first on Android and opens the file on iPhone", () => {
  const play = app.slice(app.indexOf("function playMusic("), app.indexOf("function musicChanged("));
  assert.match(play, /if \(!playerAvailable\) \{\s+if \(engine\.current\)\s+recordMusicPlay\(engine\.current, baseContext\(context\)\)[\s\S]*?openFileDetail\(\{ path: track\.path, uri: track\.uri \}\)/, "an iPhone records the album it opens a track from");
  assert.match(play, /await publishMusic\(engine\.current\)\.catch\(\(\) => \{\}\);\s+musicRepeat\.current = await spokenRepeat\([^;]+\);\s+await player\.play\(\s*context,\s*track\.id,\s*shuffle,\s*Number\.isSafeInteger\(position\) \? position : -1,\s*\);/, "Play publishes first, after any publish in flight, so a playlist just edited or a track just downloaded is in the service's library; a failed publish never blocks playback, and a track carries its position in the queue");
  const player = read("src/music-player.js");
  assert.match(player, /Platform\.OS === "android" && typeof native\.musicPlay === "function"/);
  assert.match(player, /native\.addListener\("musicState", update\)/);
  assert.match(read("src/runtime.js"), /player: Platform\.OS === "android" \? player : null,/, "only Android publishes the car library");
});

test("the library opens on the Artists tab, Recent lists this phone's plays, and playback hides where it cannot play", () => {
  assert.doesNotMatch(library, /kind === "root"/, "there is no root list before the music");
  assert.match(library, /const tabs = musicTabs\(library\);\s+const tab = tabs\.includes\(route\[0\]\?\.kind\) \? route\[0\]\.kind : tabs\[0\];/);
  assert.match(library, /<SegmentedControl\s+options=\{tabs\.map\(\(value\) => \(\{ value, label: TAB_LABELS\[value\] \}\)\)\}\s+value=\{tab\}\s+fit\s+onChange=\{select\}/, "a tab is only a tab");
  assert.match(library, /item\.kind === "albums"\) return albums\(albumsOf\(library\.albumOrder\), undefined, memory\);/);
  const recent = library.slice(library.indexOf('item.kind === "recent"'), library.indexOf('item.kind === "podcasts"'));
  assert.match(recent, /recentPlayed\(library, history \|\| \[\]\)/);
  assert.ok(recent.indexOf("Recently played") < recent.indexOf("Recently added"), "played history first, recently added only while it is empty");
  assert.match(recent, /albumRow\(entry, index, entry\.artist\)/);
  assert.match(app, /useState\(\[\{ kind: "artists" \}\]\)/, "the library opens on Artists");
  assert.match(app, /select=\{\(kind\) => setMusicRoute\(\[\{ kind \}\]\)\}/);
  assert.match(app, /readMusicHistory\(replica\)\.then/);
  assert.doesNotMatch(library, /searchLibrary|setSearch|searching|"Close search"/, "the library has no search of its own; the one search is Search Arca");
  assert.match(app, /history=\{musicHistory\}\s+folderId=\{folder\.id\}/);
  assert.match(library, /folderContext\(folderId, context\)/, "Shuffle plays only this folder");
  assert.match(library, /context=\{folderContext\(folderId, album\.id\)\}/, "an album plays only this folder's tracks");
  assert.match(app, /recordMusicPlay\(engine\.current, baseContext\(context\)\)/);
  assert.match(library, /canPlay && tab !== "podcasts" && everything\.length > 1 &&/);
  assert.match(library, /canPlay && ids\.length > 1 &&/, "an artist with one track offers no Shuffle, like an album");
  assert.match(library, /shuffle\(LIBRARY_CONTEXT, everything\)/, "Shuffle plays the whole library");
  assert.match(library, /shuffle\(artist\.id, ids\)/, "an artist page shuffles that artist");
  assert.match(read(`${native}/java/expo/modules/arcanetwork/MusicLibrary.kt`), /const val ALBUMS = "albums"/);
  assert.match(app, /const settled = setTimeout\(read, 1500\);/, "Recent reads again once the service has written the play");
  assert.match(library, /\{canPlay && first && \(/);
  assert.match(library, /Playback on this iPhone comes in a later version/);
  assert.match(library, /formatDuration\(track\.duration\)/);
  assert.match(library, /label="Shuffle"/);
  const nowPage = read("src/NowPlayingPage.jsx");
  assert.match(nowPage, /command\("repeat", nextRepeat\(state\.repeat\)\)/);
  assert.match(nowPage, /accessibilityRole: "adjustable"/, "the progress bar seeks");
});

test("a track still downloading stays in its album, dimmed, labelled and not playable", () => {
  const list = library.slice(library.indexOf("function TrackList("), library.indexOf("const readyRows"));
  assert.match(library, /const notes = \(offline, streamed\) => \(\{\s+pending: streamed \? "Not on this phone" : offline \? "Not on this phone yet" : "Downloading",\s+missing: "Not in this folder",\s+\}\);/, "offline nothing is downloading, so the note says the track is not here yet; a streamed track not downloaded is simply not here");
  assert.match(list, /const NOTES = notes\(offline, streamed\);/);
  assert.equal(library.match(/offline=\{offline\}/g).length, 4, "an album, a show, a playlist and the list inside them pass it on");
  const waiting = list.slice(list.indexOf('if (row.state !== "ready")'), list.indexOf("const { track } = row;"));
  assert.match(waiting, /<View\s+key=\{key\}\s+accessible\s+accessibilityLabel=\{`\$\{row\.title\}, \$\{NOTES\[row\.state\]\.toLowerCase\(\)\}`\}/, "read as “title, downloading”");
  const menu = waiting.slice(waiting.indexOf("{removable && ("), waiting.indexOf("</Pressable>") + "</Pressable>".length);
  assert.match(menu, /^\{removable && \(\s+<Pressable\s+accessibilityRole="button"\s+accessibilityLabel=\{rowActions\(row\.track\)\}\s+hitSlop=\{4\}\s+onPress=\{\(\) => actions\(row\)\}/, "an editable playlist keeps its ⋯ on an entry that cannot play");
  assert.match(waiting, /accessibilityActions=\{\s+removable \? \[\{ name: "actions", label: rowActions\(row\.track\) \}\] : undefined\s+\}/);
  assert.doesNotMatch(waiting.replace(menu, ""), /Pressable|onPress|duration/, "a pending row ignores taps and shows no length");
  assert.match(waiting, /<Text style=\{\[s\.mono, s\.musicPending\]\}>\{row\.number\}<\/Text>/);
  assert.match(waiting, /style=\{\[s\.rowTitle, s\.musicPending\]\}/);
  assert.match(waiting, /style=\{\[s\.caption, s\.musicPending\]\}>\s+\{NOTES\[row\.state\]\}/);
  assert.match(read("src/theme.js"), /musicPending: \{ color: c\.mute \},/);
  assert.match(library, /subtitle=\{albumSummary\(album\)\}\s+coverUri=\{cover\(album\.cover, "large"\)\}\s+rows=\{albumRows\(library, album\)\}\s+tracks=\{album\.tracks\}/, "rows include pending tracks; Play and Shuffle use the tracks on the phone");
  assert.match(library, /: \{ track: first, index: 0, position: savedPosition\(positions, first\)\?\.position \|\| 0 \};[\s\S]*?start=\{\(\) => play\(context, start\.track, false, start\.index, start\.position\)\}/, "Play starts at the first track on the phone, where it was left");
});

test("playlists get their tab, screen, search group and Recent rows, and every track row ends in a ⋯", () => {
  assert.match(read("src/music-library.js"), /playlists: "Playlists",/);
  assert.match(library, /item\.kind === "playlists"\)\s+return \(\s+<PagedRows\s+memory=\{memory\}\s+items=\{library\.playlistOrder\.map\(\(id\) => library\.playlists\.get\(id\)\)\}/);
  assert.match(library, /library\.playlists\.has\(entry\.id\)\s+\? playlistRow\(entry, index, plural\(entry\.count, "track", "tracks"\)\)/, "Recent lists played playlists with albums");
  const screen = library.slice(library.indexOf('const playlist = item.kind === "playlist"'), library.indexOf("const gone ="));
  assert.match(screen, /subtitle=\{playlistSummary\(playlist\)\}/);
  assert.match(screen, /coverUri=\{cover\(playlist\.cover, "large"\)\}\s+icon="playlist"\s+rows=\{playlistRows\(library, playlist\)\}/);
  assert.match(screen, /context=\{folderContext\(folderId, playlist\.id\)\}/);
  assert.match(screen, /baseContext\(node\.context\) === playlist\.id &&\s+\(node\.position === null \|\| node\.position === row\.position\)/, "only the appearance that plays carries the accent");
  assert.match(screen, /trackActions\(\{\s+track: row\.track,\s+title: row\.title,\s+path: row\.path,\s+playlist,\s+entry: row\.entry,\s+\}\)\s+\}\s+removable=\{playlist\.editable\}/, "a playlist row removes the entry it shows, playable or not");
  assert.match(screen, /menu=\{playlist\.editable \? \(\) => playlistActions\(playlist\) : undefined\}\s+menuLabel="Playlist actions"/, "the playlist ⋯ sits in its head's actions on the Fold");
  assert.match(library, /const shownMenu = wide && !compact \? menu : null;/, "on the phone and the narrow Fold the ⋯ sits beside the back arrow instead");
  assert.match(library, /\{shownMenu && <Button iconOnly label=\{menuLabel\} icon="more" onPress=\{shownMenu\} \/>\}/);
  assert.match(app, /const musicPageMenu = musicDeep && !musicSplit \? musicMenu\(musicRoute\[musicAt\.level\], musicShown, audioStreaming\) : null;/);
  assert.match(app, /\{!!musicPageMenu && \(\s+<Button\s+iconOnly\s+size="small"\s+label=\{`\$\{musicPageMenu\.kind\[0\]\.toUpperCase\(\)\}\$\{musicPageMenu\.kind\.slice\(1\)\} actions`\}\s+icon="more"\s+onPress=\{\(\) =>\s+musicPageMenu\.kind === "playlist"\s+\? setSheet\(\{ kind: "playlist-actions", playlist: musicShown\.playlists\.get\(musicPageMenu\.id\) \}\)\s+: musicCollectionSheet\(musicPageMenu\)/);
  assert.match(library, /actions=\{\(row\) => trackActions\(\{ track: row\.track \}\)\}/, "an album's tracks open the same sheet");
  const list = library.slice(library.indexOf("function TrackList("), library.indexOf("const readyRows"));
  assert.match(list, /\{actions && \(\s+<Pressable\s+accessibilityRole="button"\s+accessibilityLabel=\{rowActions\(track\)\}[\s\S]*?onPress=\{\(\) => actions\(row\)\}[\s\S]*?<Icon name="more"/);
  assert.match(list, /accessibilityActions=\{\s+actions \? \[\{ name: "actions", label: rowActions\(track\) \}\] : undefined\s+\}/, "screen readers reach the ⋯ as a row action");
  assert.match(list, /play\(context, track, false, row\.position, current && track\.podcast \? null : saved\?\.position \|\| 0\)/);
  const sheet = library.slice(library.indexOf("export function MusicSheet("), library.indexOf("const playingTrack"));
  assert.match(sheet, /const editing = sheet\.track && !sheet\.streamed;/, "a streamed library's playlists are read-only");
  assert.match(sheet, /\{editing && \(\s+<ActionRow\s+label="Add to playlist…"[\s\S]*?open\(\{ kind: "add-to-playlist", track: sheet\.track \}\)/, "an entry naming no track offers only Remove");
  assert.match(sheet, /\{sheet\.playlist\?\.editable && \(\s+<ActionRow\s+label="Remove from playlist"[\s\S]*?change\("remove", sheet\)/);
  assert.match(sheet, /\.filter\(\(playlist\) => playlist\.editable\)/, "only .m3u8 playlists take new tracks");
  assert.match(sheet, /title="New playlist…"\s+caption="Saved as a file in Playlists\/"/);
  assert.match(sheet, /change\("create", \{ name, track: sheet\.track \}\)/);
  assert.match(sheet, /change\("rename", \{ name, playlist: sheet\.playlist \}\)/);
  assert.match(sheet, /<View style=\{s\.destructiveActionGroup\}>\s+<ActionRow\s+label="Delete playlist…"\s+icon="trash"\s+danger/);
  assert.match(app, /trackActions=\{\(value\) =>\s+setSheet\(\{ kind: "track-actions", \.\.\.value, streamed: audioStreaming \}\)\s+\}\s+playlistActions=\{\(playlist\) =>\s+setSheet\(\{ kind: "playlist-actions", playlist \}\)/);
  assert.match(app, /\{!!musicSheet\(shownSheet\) && \(\s+<MusicSheet/);
  const change = app.slice(app.indexOf("function changePlaylist("), app.indexOf("function deletePlaylist("));
  for (const call of ["r.addToPlaylist(folder.id, value.playlist.path, value.track.path)", "r.createPlaylist(folder.id, value.name, value.track.path)", "r.renamePlaylist(folder.id, value.playlist.path, value.name)"])
    assert.ok(change.includes(call), call);
  assert.match(change, /r\.removeFromPlaylist\(\s+folder\.id,\s+value\.playlist\.path,\s+value\.entry,\s+value\.path,\s+\)/);
  assert.match(change, /id: playlistKey\(folder\.id, result\.path\)/, "a renamed playlist stays open");
  assert.match(change, /await renameMusicPlay\(r, value\.playlist\.id, playlistKey\(folder\.id, result\.path\)\)\.catch\(\(\) => \{\}\);\s+setHistoryTick\(\(tick\) => tick \+ 1\);/, "a history that cannot be renamed never strands the renamed file, and Recent reads the renamed entry");
  const remove = app.slice(app.indexOf("function deletePlaylist("), app.indexOf("useEffect(", app.indexOf("function deletePlaylist(")));
  assert.match(remove, /await engine\.current\.removeFile\(folder\.id, playlist\.path\);/, "Delete playlist… is the phone's file deletion, so history keeps it");
  const copy = fs.readFileSync(new URL("../apps/mobile/src/confirm-copy.js", import.meta.url), "utf8");
  assert.match(remove, /hasUnsyncedContent\(folder\.id, playlist\.path\)[\s\S]*confirmCopy\.deletePlaylist\(playlist\.name, unsynced/, "a playlist the hub never received says it cannot be undone");
  assert.match(app, /hasUnsyncedContent\(sheet\.volume, sheet\.path\)/);
  assert.equal(copy.split("Its latest changes have not reached the hub, so this cannot be undone.").length, 3, "and so does a file");
  const changed = app.slice(app.indexOf("function musicChanged("), app.indexOf("function changePlaylist("));
  assert.match(changed, /setMusicEdits\(\(count\) => count \+ 1\);\s+publishMusic\(engine\.current\)\.catch\(\(\) => \{\}\);\s+if \(connected && !status\.paused\) startSync\(\);/, "an edit shows at once, reaches the car and syncs");
  assert.match(app, /\[musicFolder, folder\?\.id, replica, status\.last, status\.musicTick, musicEdits, musicOnline, status\.streamed\]/);
});

test("the native module ships the media library service, cover provider and car metadata on Media3 1.9.0", () => {
  const manifest = read(`${native}/AndroidManifest.xml`);
  assert.match(manifest, /FOREGROUND_SERVICE_MEDIA_PLAYBACK/);
  assert.match(manifest, /<service android:name="\.MusicService" android:exported="true" android:foregroundServiceType="mediaPlayback">\s+<intent-filter>\s+<action android:name="androidx\.media3\.session\.MediaLibraryService" \/>\s+<action android:name="android\.media\.browse\.MediaBrowserService" \/>/);
  assert.match(manifest, /<provider android:name="\.CoverProvider" android:authorities="\$\{applicationId\}\.arcamusic" android:exported="true" \/>/);
  assert.match(manifest, /android:name="com\.google\.android\.gms\.car\.application" android:resource="@xml\/automotive_app_desc"/);
  assert.match(read(`${native}/res/xml/automotive_app_desc.xml`), /<uses name="media" \/>/);
  const gradle = read("modules/arca-network/android/build.gradle");
  const versions = [...gradle.matchAll(/androidx\.media3:media3-[a-z]+:([0-9.]+)/g)].map((match) => match[1]);
  assert.equal(versions.length, 2);
  assert.equal(new Set(versions).size, 1, "exoplayer and session share one Media3 version");
  assert.match(gradle, /implementation\("androidx\.exifinterface:exifinterface:1\.4\.1"\)/, "the module asks for the exifinterface the app already resolves, so a release build never fetches Media3's older 1.3.6");
  const video = new URL("../apps/mobile/node_modules/expo-video/android/build.gradle", import.meta.url);
  if (fs.existsSync(video))
    assert.equal(fs.readFileSync(video, "utf8").match(/androidxMedia3Version = "([0-9.]+)"/)?.[1], versions[0], "the app links one Media3 version with expo-video");
  const module = read(`${native}/java/expo/modules/arcanetwork/ArcaNetworkModule.kt`);
  assert.match(module, /Events\("transferStopped", "musicState"\)/);
  for (const name of ["musicReload", "musicPlay", "musicCommand"]) assert.match(module, new RegExp(`AsyncFunction\\("${name}"\\)`));
  const provider = read(`${native}/java/expo/modules/arcanetwork/CoverProvider.kt`);
  assert.match(provider, /if \(mode != "r"\) throw SecurityException/);
  assert.match(provider, /Regex\("\^\[a-f0-9\]\{64\}-\(small\|large\)\\\\\.jpg\$"\)/);
  assert.match(provider, /File\(root, "arca\/\$scope\/music-covers\/\$name"\)/);
  const service = read(`${native}/java/expo/modules/arcanetwork/MusicService.kt`);
  assert.match(service, /File\(root\(context\), "music-library\.json"\)/, "the car reads the library the phone publishes");
  assert.match(service, /override fun onPlaybackResumption\(/);
  assert.doesNotMatch(service, /prepare\(\)|(?<!super)\.play\(\)/, "the service never starts playback on its own, it only forwards a controller's play");
  const reload = service.slice(service.indexOf("fun reloadRunning("), service.indexOf("fun reloadRunning(") + 500);
  assert.match(reload, /instance\?\.let \{\s+it\.reload\(done\)\s+return\s+\}/);
  assert.match(reload, /\} finally \{\s+done\(\)\s+\}/, "a reload with the service stopped still answers");
  const applying = service.slice(service.indexOf("  fun reload(done"), service.indexOf("  fun applyRename("));
  assert.match(applying, /main\.post \{\s+try \{\s+if \(session == null\) return@post\s+tree = tree\.reloaded\(next\)[\s\S]*?\} finally \{\s+done\(\)\s+\}/, "musicReload answers only once the service holds the new library");
  assert.match(module, /AsyncFunction\("musicReload"\) Coroutine \{ ->\s+val applied = CompletableDeferred<Unit>\(\)\s+MusicService\.reloadRunning\(appContext\.reactContext \?: error\("App is unavailable"\)\) \{ applied\.complete\(Unit\) \}\s+applied\.await\(\)/);
  assert.match(module, /AsyncFunction\("musicRenameHistory"\) Coroutine \{ from: String, to: String ->[\s\S]*?MusicService\.renameHistory\([^)]*\), from, to\) \{ applied\.complete\(Unit\) \}\s+applied\.await\(\)/);
  const renaming = service.slice(service.indexOf("fun renameHistory("), service.indexOf("  private val main"));
  assert.match(renaming, /current\.renamed\(from, to\)\?\.let \{ saveHistory\(app, scope, it\.history\) \}[\s\S]*?instance\?\.applyRename\(from, to, done\) \?: done\(\)/, "a renamed playlist is renamed in the history file and in the running service's memory");
  assert.match(service, /if \(session != null && loaded\.isDone\) tree\.renamed\(from, to\)\?\.let\(::adopt\)/);
  assert.match(read("src/music-player.js"), /renameHistory: \(from, to\) => native\.musicRenameHistory\(from, to\),/);
  assert.match(reload, /if \(tree\(app\)\.expand\(item\) == null\) prefs\.edit\(\)\.clear\(\)\.apply\(\)/, "erasing clears the resume point even when the service is not running");
  assert.match(service, /File\(root\(context\), "music-history\.json"\)/, "the car reads the history the phone shows");
  assert.match(service, /MusicTree\.parseTrackNodeId\(first\)\?\.let \{ played\(it\.first\) \}/, "every album started from the phone or the car is recorded");
  assert.match(service, /staged\.renameTo\(File\(directory, "music-history\.json"\)\)/);
  assert.match(service, /putString\(MediaConstants\.EXTRAS_KEY_CONTENT_STYLE_GROUP_TITLE, it\)/);
  assert.match(service, /tree = tree\.reloaded\(next\)/, "a reload never drops a play the file has not caught up with");
  assert.match(service, /out\.fd\.sync\(\)/);
  assert.match(service, /\.putBoolean\("shuffle", player\.shuffleModeEnabled\)/);
  assert.match(service, /return if \(seen\.containsKey\(slot\)\) seen\[slot\] else cover\(key, large\)\.also \{ seen\[slot\] = it \}/, "a long queue checks a missing cover once, not once per track");
  assert.match(service, /player\.shuffleModeEnabled = saved\.getBoolean\("shuffle", false\)\s+Futures\.immediateFuture\(restored\)/, "a resumed shuffle keeps shuffling");
  assert.match(read("src/files.js"), /musicHistory: \(\) => new File\(root, "music-history\.json"\)\.uri/, "the phone and the service share one history file");
  assert.match(module, /MusicService\.reloadRunning\(appContext\.reactContext/);
  assert.match(service, /tree\.stale\(current\.mediaId, current\.localConfiguration\?\.uri\?\.path\) \{ File\(it\)\.isFile \}/, "a track still on the phone keeps playing");
});

test("the phone and the native tree agree on the track node id format", () => {
  const kotlin = read(`${native}/java/expo/modules/arcanetwork/MusicLibrary.kt`);
  assert.match(kotlin, /private const val SEPARATOR = '\\u001F'/);
  assert.match(kotlin, /"track\$SEPARATOR\$context\$SEPARATOR\$track"/);
  assert.match(kotlin, /if \(position == null\) id else "\$id\$SEPARATOR\$position"/);
  assert.match(read("src/music-library.js"), /export const NODE_SEPARATOR = "\\u001F";/);
  assert.match(read("src/music-player.js"), /native\.musicPlay\(context, track, shuffle, position\)/);
  assert.match(read(`${native}/java/expo/modules/arcanetwork/ArcaNetworkModule.kt`), /AsyncFunction\("musicPlay"\) Coroutine \{ context: String, track: String, shuffle: Boolean, position: Int ->\s+music\(\)\.play\(context, track, shuffle, position\)/);
  assert.match(read(`${native}/java/expo/modules/arcanetwork/MusicRemote.kt`), /MusicTree\.trackNodeId\(contextId, trackId, position\.takeIf \{ it >= 0 \}\)/);
  const service = read(`${native}/java/expo/modules/arcanetwork/MusicService.kt`);
  assert.match(service, /tracks\.mapIndexed \{ index, track -> playable\(if \(context != null\) MusicTree\.trackNodeId\(context, track\.id, index\) else track\.id/, "every appearance in a queue has its own media id");
  assert.match(service, /id == MusicTree\.PLAYLISTS -> MediaMetadata\.MEDIA_TYPE_FOLDER_PLAYLISTS/);
});

test("Artists lists letter groups 120 artists at a time, no artist cover is round, and the car gets the letters as headings", () => {
  const index = library.slice(library.indexOf("function ArtistIndex("), library.indexOf("const resumeSeen"));
  assert.match(index, /artistGroups\(artists\.slice\(0, shown\)\)\.map\(\(group\) => \(\s+<Section key=\{group\.letter\}>\s+<Eyebrow>\{group\.letter\}<\/Eyebrow>\s+<View style=\{s\.group\}>/);
  assert.match(index, /artists.length > shown && \(\s+<Button label="Show more" onPress=\{showMore\} \/>/);
  assert.match(library, /item\.kind === "artists"\)\s+return \(\s+<ArtistIndex\s+memory=\{memory\}\s+artists=\{library\.artists\}/);
  assert.doesNotMatch(library, /(?<!Math\.)\bround\b/);
  assert.doesNotMatch(read("src/theme.js"), /musicCoverRound/);
  const kotlin = read(`${native}/java/expo/modules/arcanetwork/MusicLibrary.kt`);
  assert.match(kotlin, /text\(item, "letter"\)\.takeIf \{ LETTER\.matches\(it\) \}/);
  assert.match(kotlin, /private fun artistNode\(artist: MusicArtist\) =\s+MusicNode\([^\n]*group = artist\.letter\)/);
});

test("Now playing is a full page whose artist and album go to their screens, and a playlist's rows name each track's album", () => {
  const page = read("src/NowPlayingPage.jsx");
  assert.match(page, /export function NowPlayingPage\(\{ visible, library, stream, cover, command, play, openAlbum, openArtist, openShow, onClose, sleep, setSleep, positions \}\)/);
  assert.match(page, /accessibilityLabel=\{`Album \$\{track\?\.album \|\| state\.album\}`\}\s+disabled=\{!track\}\s+onPress=\{\(\) => track && openAlbum\(track\)\}/, "only a track this folder's library knows links to its album");
  assert.match(app, /openAlbum=\{\(track\) => openPlaying\(\[\{ kind: "albums" \}, \{ kind: "album", id: track\.albumId \}\]\)\}/);
  const opening = app.slice(app.indexOf("function openPlaying("), app.indexOf("function musicCommand("));
  assert.match(opening, /setNowPlayingOpen\(false\);[\s\S]*setFileView\("music"\);\s+setMusicRoute\(route\);/, "it closes the page and opens the album in the library, even from View files");
  const list = library.slice(library.indexOf("function TrackList("), library.indexOf("const readyRows"));
  assert.match(library, /: numbered && !withAlbum\s+\? track\.artist\s+: `\$\{track\.artist\} · \$\{track\.album\}`;/);
  const screen = library.slice(library.indexOf('const playlist = item.kind === "playlist"'), library.indexOf("const gone ="));
  assert.match(screen, /removable=\{playlist\.editable\}\s+withAlbum/, "a playlist's rows read “artist · album”");
  const album = library.slice(library.indexOf('item.kind === "album"'), library.indexOf('const playlist = item.kind === "playlist"'));
  assert.doesNotMatch(album, /withAlbum/, "an album's rows keep the artist alone");
  assert.match(library, /<TrackList[\s\S]*?withAlbum=\{withAlbum\}/);
});

test("the car reads shows from their own field and lists them under a Podcasts tab after Recent", () => {
  const tree = read(`${native}/java/expo/modules/arcanetwork/MusicLibrary.kt`);
  const service = read(`${native}/java/expo/modules/arcanetwork/MusicService.kt`);
  assert.match(tree, /val rawShows = json\.optJSONArray\("shows"\) \?: JSONArray\(\)/, "a file without shows reads as no shows");
  assert.match(tree, /text\(item, "id"\)\.takeIf \{ it\.startsWith\("show:"\) && it !in shows \}/);
  assert.match(tree, /MusicNode\(RECENT, "Recent", null, null, false\),\s+MusicNode\(PODCASTS, "Podcasts", null, null, false, grid = library\.shows\.size <= podcastFlat\)\.takeIf \{ library\.shows\.isNotEmpty\(\) \},\s+\)/);
  assert.match(tree, /count\(show\.tracks\.size, "episode", "episodes"\)/);
  assert.match(tree, /context in library\.shows -> library\.shows\[context\]\?\.tracks/, "an episode queues its show");
  assert.match(service, /id == MusicTree\.PODCASTS -> MediaMetadata\.MEDIA_TYPE_FOLDER_PODCASTS/);
  assert.match(service, /id\.startsWith\("show:"\) -> MediaMetadata\.MEDIA_TYPE_PODCAST/);
});

test("a car that allows fewer root tabs than Arca has gets Recent as the first entry of Albums", () => {
  const tree = read(`${native}/java/expo/modules/arcanetwork/MusicLibrary.kt`);
  const service = read(`${native}/java/expo/modules/arcanetwork/MusicService.kt`);
  assert.match(service, /val limit = params\?\.extras\?\.getInt\(MediaConstants\.EXTRAS_KEY_ROOT_CHILDREN_LIMIT, 0\) \?: 0\s+if \(limit > 0\) rootLimits\[browser\] = limit else rootLimits\.remove\(browser\)/, "each car's root hint is read when it connects");
  assert.match(service, /override fun onDisconnected\(session: MediaSession, controller: MediaSession\.ControllerInfo\) \{\s+rootLimits\.remove\(controller\)/);
  assert.match(service, /browse\(\)\.children\(parentId, rootLimits\[browser\]\)/);
  assert.match(tree, /if \(limit == null \|\| roots\.size <= limit\) roots\s+else roots\.filter \{ it\.id != RECENT \}/);
  assert.match(tree, /parent == ALBUMS && recentInAlbums\(limit\) -> listOf\(roots\.first \{ it\.id == RECENT \}\) \+ listing\(ALBUMS, "", GROUP_LIMIT - 1\)\.orEmpty\(\)/, "the Recent entry and the albums never exceed one car answer");
});

test("the car names its queue and lists each track with its length, and a playlist's tracks with their album", () => {
  const service = read(`${native}/java/expo/modules/arcanetwork/MusicService.kt`);
  const tree = read(`${native}/java/expo/modules/arcanetwork/MusicLibrary.kt`);
  assert.match(service, /node\.track\?\.takeIf \{ node\.playable \}\?\.let \{ return playable\(node\.id, it, false, subtitle = node\.subtitle, extras = completion\(node\.played, node\.percent\)\) \}/, "browse rows carry the tree's subtitle");
  assert.match(service, /\.apply \{ if \(subtitle != null\) setDisplayTitle\(track\.title\)\.setSubtitle\(subtitle\) \}/, "a display title makes Media3 send the subtitle instead of the artist and album");
  assert.doesNotMatch(service.slice(service.indexOf("private fun queue("), service.indexOf("private inner class Callback")), /subtitle =/, "Now Playing keeps the artist and album");
  assert.match(service, /player\.playlistMetadata = MediaMetadata\.Builder\(\)\.setTitle\(context\?\.let\(tree::queueTitle\)\)\.build\(\)/, "the queue's name reaches Android Auto as the legacy queue title");
  assert.match(service, /played\(it\.first\) \}\s+nameQueue\(first\)/);
  assert.match(service, /nameQueue\(null\)/, "a hand-built queue drops the previous name");
  assert.match(service, /nameQueue\(item\)\s+player\.shuffleModeEnabled/, "a resumed queue keeps its name");
  assert.match(tree, /val album = track\.album\.takeIf \{ base\(context\)\.startsWith\("playlist:"\) \}/);
  assert.match(tree, /listOfNotNull\(track\.artist, album, length\(track\.durationMs\)\)\.filter\(String::isNotBlank\)\.joinToString\(" · "\)/);
});

test("the car, the lock screen and Bluetooth resume a paused episode from a newer place saved on another device", () => {
  const service = read(`${native}/java/expo/modules/arcanetwork/MusicService.kt`);
  const rule = read(`${native}/java/expo/modules/arcanetwork/SyncedResume.kt`);
  assert.match(read("src/files.js"), /musicSynced: \(\) => new File\(root, "music-synced\.json"\)\.uri/);
  assert.match(service, /File\(root\(this\), "music-synced\.json"\)/, "the service reads the file the app writes");
  assert.match(service, /syncedFile\.get\(file\.lastModified\(\), file\.length\(\), tree\.library\.scope\)/, "the file is parsed again only when it changes");
  assert.match(service, /val synced = object : ForwardingPlayer\(player\) \{\s+override fun play\(\) \{\s+catchUp\(\)\s+super\.play\(\)\s+\}\s+override fun setPlayWhenReady\(playWhenReady: Boolean\) \{\s+if \(playWhenReady\) catchUp\(\)\s+super\.setPlayWhenReady\(playWhenReady\)/, "every controller's play goes through the check");
  assert.match(service, /MediaLibrarySession\.Builder\(this, synced, Callback\(\)\)/);
  assert.match(service, /queue\(it, syncedStart\(trackOf\(it\), position, false\) \?: position\)/, "a cold resume starts at the newer place");
  assert.match(service, /if \(reason == Player\.DISCONTINUITY_REASON_SEEK\) \{\s+heard\(\)/, "a seek on this phone is its own newer choice");
  assert.match(service, /heard\(first\)/, "a track picked here starts where it was asked to");
  assert.match(service, /heard\(resolved\[start\]\.mediaId\)/);
  assert.match(service, /val active = player\.isPlaying \|\| player\.playWhenReady \|\| player\.playbackState == Player\.STATE_ENDED/);
  assert.match(rule, /if \(active \|\| synced == null \|\| synced\.updated <= heardAt\) return null\s+return if \(synced\.positionMs > positionMs \+ AHEAD_MS\) synced\.positionMs else null/);
  assert.match(rule, /if \(json\.optString\("scope"\) != scope \|\| tracks == null\) emptyMap\(\)/, "another hub's positions never apply");
  assert.match(read("modules/arca-network/android/src/test/java/expo/modules/arcanetwork/SyncedResumeTest.kt"), /SyncedResume\.target/);
});

test("the car's Podcasts tab draws completion badges and starts Continue at the hub's saved place", () => {
  const service = read(`${native}/java/expo/modules/arcanetwork/MusicService.kt`);
  const tree = read(`${native}/java/expo/modules/arcanetwork/MusicLibrary.kt`);
  const rule = read(`${native}/java/expo/modules/arcanetwork/SyncedResume.kt`);
  const positions = read("src/audio-positions.js");
  const sync = read("src/music-sync.js");
  assert.match(positions, /return \{ scope, tracks, progress: episodeProgress\(positions, episodes\) \}/, "the file carries every podcast episode's completion beside the resume rows");
  assert.match(positions, /if \(isFinished\(row\)\) progress\[id\] = \{ state: "full", updated \}/);
  assert.match(positions, /state: "partial",\s+percent: Math\.max\(1, Math\.min\(99, Math\.round\(fraction\(row\.position, row\.duration\) \* 100\)\)\)/);
  assert.match(sync, /if \(notify && changed && replica\.files\.musicLibrary\) await replica\.player\.reload\?\.\(replica\.files\.musicLibrary\(\)\)/, "the car's lists refresh when a badge or the Continue episode changes");
  assert.match(rule, /fun parseProgress\(text: String\?, scope: String\?\): Map<String, EpisodeProgress>\?/);
  assert.match(rule, /if \(json\.optString\("scope"\) != scope \|\| rows == null\) null/, "another hub's or an absent section claims nothing");
  for (const name of ["NOT_PLAYED", "PARTIALLY_PLAYED", "FULLY_PLAYED"])
    assert.match(service, new RegExp(`MediaConstants\\.EXTRAS_VALUE_COMPLETION_STATUS_${name}`));
  assert.match(service, /putInt\(MediaConstants\.EXTRAS_KEY_COMPLETION_STATUS/);
  assert.match(service, /putDouble\(MediaConstants\.EXTRAS_KEY_COMPLETION_PERCENTAGE, percent \/ 100\.0\)/);
  assert.match(service, /\.apply \{ if \(extras != null\) setExtras\(extras\) \}/);
  assert.match(service, /val node = browse\(\)\.node\(mediaId\)/, "item lookups see the badges");
  assert.match(service, /val children = browse\(\)\.children\(parentId, rootLimits\[browser\]\)/, "lists see the badges");
  assert.match(service, /val continued = if \(mediaItems\.size == 1\) MusicTree\.parseContinueNodeId\(mediaItems\[0\]\.mediaId\) else null/);
  assert.match(service, /val begin = if \(continued != null\) browse\(\)\.resumePosition\(continued\)\?\.let \{ SyncedResume\.continueStart/, "Continue starts at the saved place, not through the forward-only rule");
  assert.match(service, /SyncedResume\.continueStart\(it, player\.currentMediaItem\?\.mediaId\?\.let\(::trackOf\), trackOf\(continued\), player\.currentPosition\.coerceAtLeast\(0\)\)/, "Continue never rewinds the episode already playing");
  assert.match(rule, /if \(playingTrack == track\) maxOf\(savedMs, currentMs\) else savedMs/);
  assert.equal(service.match(/MusicTree\.resolveContinue\(item\.mediaId\)/g).length, 2, "a Continue id never reaches a queue item");
  assert.match(tree, /private val podcastFlat by lazy/);
  assert.match(tree, /val roots by lazy \{ listOfNotNull\(/);
  assert.match(service, /heard\(first\)/, "a Continue start counts as this phone's own play");
  assert.match(tree, /parent == PODCASTS -> listOfNotNull\(continueNode\(\)\) \+ listing\(PODCASTS, "", podcastFlat\)\.orEmpty\(\)/, "Continue is the Podcasts tab's first entry");
  assert.match(tree, /private val podcastFlat by lazy \{ GROUP_LIMIT - if \(resume != null\) 1 else 0 \}/, "Continue never pushes a list past 120 entries");
  assert.match(tree, /compareBy<Resume> \{ it\.row\.updated \}\.thenByDescending \{ it\.track\.id \}/);
  assert.match(tree, /progress == null \|\| base\(context\) !in library\.shows -> null/, "no positions, no badge");
  assert.match(tree, /trackNodeId\(item\.show\.id, item\.track\.id, item\.index\)/, "Continue plays inside its show's queue at the episode's own place");
  const jvm = read("modules/arca-network/android/src/test/java/expo/modules/arcanetwork/MusicTreeTest.kt");
  for (const name of ["episodesCarryTheirCompletionFromTheHubsPositions", "continueComesFirstAndStartsTheNewestSavedEpisodeInItsShowQueue", "continueTakesOneEntryOfTheHundredAndTwentyTheCarCanListFlat"])
    assert.match(jvm, new RegExp(`fun ${name}\\(`));
});

test("cover paths accept only hex keys and the two sizes", async () => {
  const vm = await import("node:vm");
  const source = read("src/files.js")
    .replace(/^import .*;\r?$/gm, "")
    .replace("export const files", "const files");
  class Entry {
    constructor(...parts) {
      this.uri = parts.map((part) => (typeof part === "string" ? part : part.uri)).join("/");
    }
  }
  const files = vm.runInNewContext(source + "\nfiles;", { File: Entry, Directory: Entry, Paths: { document: "root" } });
  const key = "a".repeat(64);
  assert.equal(files.musicCover("hub-1", key, "small"), `root/arca/hub-1/music-covers/${key}-small.jpg`);
  for (const [scope, value, size] of [["hub-1", "../" + key, "small"], ["hub-1", key.toUpperCase(), "small"], ["hub-1", key, "huge"], ["../hub", key, "large"]])
    assert.throws(() => files.musicCover(scope, value, size));
});

test("the library has one back, the header's, and draws tabs only when there are two or more", () => {
  assert.doesNotMatch(library, /icon="back"/, "the body never adds a back row");
  assert.match(library, /\{tabs\.length > 1 && \(\s+<View style=\{s\.folderToolbar\}>\s+<View style=\{s\.flex\}>\s+<SegmentedControl/, "a podcasts-only folder has no one-segment control");
  assert.match(library, /\{!split && \(\s+<View style=\{s\.musicHeader\}>\s+<Cover uri=\{cover\(artist\.cover, "small"\)\} size=\{72\} icon="artist" \/>/, "on the Fold the artist heads the screen instead");
  const header = app.slice(app.indexOf('{folder && screen === "Folders" && (\n                      <View style={s.headerBack}>'), app.indexOf('{screen === "History" && wide && historyControls}'));
  assert.match(header, /label=\{\s+musicDeep\s+\? musicBackLabel\(\s+musicRoute,\s+musicAt\.level,\s+musicShown,\s+folder\.name,\s+\)\s+: "Folders"\s+\}/);
  assert.match(header, /musicDeep\s+\? setMusicRoute\(musicRoute\.slice\(0, musicAt\.level\)\)\s+: setFolder\(null\)/, "the header back leaves the level");
  assert.match(header, /\{!onboarding && \(detail \|\| !\(musicDeep && !musicArtist\)\) && \(/, "a show, album or playlist page keeps only the back arrow");
  assert.match(header, /\) : musicArtist \? \(\s+<ScreenTitle\s+contentIcon="artist"/, "the Fold heads an artist level with the artist");
  assert.doesNotMatch(app, /musicHeaderSearch|musicSearchLabel|"Search files"|"Search this folder"/, "no folder or library header has a search of its own");
  assert.match(app, /\{searchable && \(\s+<Button\s+iconOnly\s+ghost\s+label="Search"\s+icon="search"\s+onPress=\{\(\) => setGlobalSearch\(true\)\}/, "a folder's header opens the one search");
  assert.match(app, /musicView && shownMusic \? librarySummary\(shownMusic\.library\) :/, "the header counts episodes and shows like desktop");
  assert.match(app, /musicFolder\s+\? librarySymbol\(shownMusic\?\.library\)/);
  assert.match(app, /go=\{setMusicRoute\}/);
  assert.match(app, /const saved = await replica\.store\.musicLibrary\(replica\.scope, id\)\.catch\(\(\) => null\);\s+if \(saved\) symbols\[id\] = savedSymbol\(saved\.value\);/, "Folders learns which audio folders hold only podcasts");
});

test("from 1100 dp a show, album or playlist opens beside its list under one header, and below it as a page", () => {
  assert.match(library, /const pane = musicPane\(route, split\);/);
  assert.match(library, /const split = wide && !compact;/, "the two panes need a window of 1100 dp: a narrower Fold opens a page like the phone");
  assert.match(app, /const musicSplit = wide && !compact;/);
  assert.match(app, /const musicAt = musicShown \? musicPane\(musicRoute, musicSplit\) : null;/);
  assert.match(library, /pane\.detail \? go\(\[\.\.\.route\.slice\(0, pane\.level \+ 1\), next\]\) : push\(next\)/, "choosing another item replaces the detail instead of stacking it");
  assert.match(library, /\{pane\.detail \? \(\s+<View style=\{s\.musicSplit\}>\s+<View style=\{s\.musicSplitList\}>\{main\}<\/View>\s+<View style=\{s\.musicSplitPane\}>/);
  assert.match(library, /selected && s\.musicSelected/);
  assert.match(library, /pane\.detail \? \(\s+<PagedRows memory=\{memory\} items=\{list\} render=\{\(album, index\) => albumRow\(album, index, caption\(album\)\)\} \/>/, "albums list as rows beside the open album");
  assert.match(library, /\[album\.year, plural\(album\.count, "track", "tracks"\)\]\.filter\(Boolean\)\.join\(" · "\)/, "an artist's albums read year and track count");
  const theme = read("src/theme.js");
  assert.match(theme, /musicSplitList: \{ width: compact \? undefined : g\.detailSideWidth, flexShrink: 0, gap: sp\[4\] \}/);
  assert.match(theme, /musicSelected: \{ backgroundColor: c\.tint \}/);
});

test("the mini player shows the playing track's cover from its own folder's library", () => {
  assert.match(app, /folderLibrary\(replica, playingVolume\)\.then\(/);
  assert.match(app, /<MiniPlayer\s+library=\{playingLibrary\}/);
  assert.match(app, /playingVolume && playingVolume !== folder\?\.id/);
});

test("Now playing reads the playing track's own folder and its links open that folder's library", () => {
  assert.match(app, /<NowPlayingPage\s+visible=\{nowPlayingOpen\}\s+library=\{playingLibrary\}/);
  const opening = app.slice(app.indexOf("function openPlaying("), app.indexOf("function musicCommand("));
  assert.match(opening, /playingVolume && playingVolume !== folder\?\.id\s+\? locals\.find\(\(f\) => f\.id === playingVolume\)\s+: null;\s+if \(other\) openFolder\(other\)/);
  assert.ok(opening.indexOf("openFolder(other)") < opening.indexOf("setMusicRoute(route)"), "the route is set after opening the folder resets it");
  assert.match(app, /openShow=\{\(track\) => openPlaying\(\[\{ kind: "podcasts" \}, \{ kind: "show", id: track\.show \}\]\)\}/);
  assert.match(app, /openArtist=\{\(artist\) => openPlaying\(\[\{ kind: "artists" \}, \{ kind: "artist", id: artist\.id \}\]\)\}/);
});

test("the library draws no search results of its own", () => {
  assert.doesNotMatch(library, /item\.kind === "search"|results\.shows|results\.episodes/);
  assert.match(library, /open=\{\(value\) => open\(\{ kind: "show", id: value\.id \}\)\}/, "a show opens in the right pane on the Fold");
});

test("on the Fold the open show or album is the pane's own list, without a card inside the card", () => {
  assert.match(library, /\{page\(pane\.detail, true\) \|\| gone\}/);
  assert.match(library, /<View style=\{flat \? s\.musicPaneList : s\.group\}>/);
  assert.equal((library.match(/flat=\{flat\}/g) || []).length, 4, "show, album and playlist pass it through Collection to the list");
  const theme = read("src/theme.js");
  assert.match(theme, /musicPaneList: \{ marginHorizontal: -g\.rowPaddingX, borderTopWidth: 1, borderColor: c\.divider \}/);
  assert.match(theme, /borderRadius: g\.cardRadius,\s+backgroundColor: c\.surface,\s+\},\s+musicPaneList/);
});

test("episode rows keep their length on the caption line so the title takes the full width, music keeps its m:ss column", () => {
  const list = library.slice(library.indexOf("function TrackList("), library.indexOf("const readyRows"));
  assert.match(list, /caption=\{trackCaption\(track, numbered, withAlbum, !!saved \|\| current\)\}/);
  assert.match(library, /track\.podcast\s+\? episodeCaption\(track, withAlbum, started\)/);
  assert.match(list, /\{!track\.podcast && !!track\.duration && !saved && !current && \(\s+<Text style=\{s\.caption\}>\{formatDuration\(track\.duration\)\}<\/Text>/);
  const page = read("src/NowPlayingPage.jsx");
  assert.match(page, /const caption = track\.podcast \? episodeCaption\(track, false, current \|\| !!saved\) : track\.artist;/);
  assert.match(page, /\{!track\.podcast && !current && !saved && !!track\.duration && <Text style=\{s\.caption\}>\{formatDuration\(track\.duration\)\}<\/Text>\}/);
});

test("header and folder captions only wrap between their · segments", () => {
  assert.match(app, /const folderSubtitle = unbroken\(`/);
  assert.match(app, /description=\{unbroken\(folderCaption\(/);
  assert.match(app, /segments=\{deviceSegments\(\{/, "device lines wrap only between segments");
  assert.match(read("src/format.js"), /\? unbroken\(`\$\{fileCount\(folder\.files\)\}/);
});

test("Now playing names where the sound goes and a tap opens Android's own output switcher", () => {
  const page = read("src/NowPlayingPage.jsx");
  assert.match(page, /const output = state\?\.output;/);
  assert.match(page, /\{!!output\?\.name && \(\s+<Pressable accessibilityRole="button" accessibilityLabel=\{`Playing on \$\{output\.name\}, change output`\} hitSlop=\{8\} onPress=\{\(\) => player\.outputs\(\)\.catch\(\(\) => \{\}\)\}/);
  assert.match(page, /const OUTPUT_ICONS = \{ bluetooth: "bluetooth", headphones: "headphones", car: "car", phone: "phone", speaker: "speaker" \};/);
  assert.match(page, /<View style=\{s\.playerControls\}>[\s\S]*?<\/View>\s+\{!!output\?\.name && \(/, "the line sits under the transport");
  const player = read("src/music-player.js");
  assert.match(player, /outputs: async \(\) => \{\s+if \(typeof native\.musicOutputs === "function"\) await native\.musicOutputs\(\);/, "an iPhone or an older build has no switcher and shows no line");
  const remote = fs.readFileSync(new URL(`../apps/mobile/${native}/java/expo/modules/arcanetwork/MusicRemote.kt`, import.meta.url), "utf8");
  assert.match(remote, /"output" to AudioOutput\.current\(context\),/);
  assert.match(remote, /private val unwatch = AudioOutput\.watch\(context\) \{ connected\?\.takeIf \{ it\.isConnected \}\?\.let \{ emit\(state\(it\)\) \} \}/, "a headset coming or going repaints the line while paused, never from a controller that lost the service");
  assert.match(remote, /fun release\(\) \{\s+unwatch\(\)/);
  const module = fs.readFileSync(new URL(`../apps/mobile/${native}/java/expo/modules/arcanetwork/ArcaNetworkModule.kt`, import.meta.url), "utf8");
  assert.match(module, /AsyncFunction\("musicOutputs"\) \{[\s\S]*?MediaRouter2\.getInstance\(activity\)\.showSystemOutputSwitcher\(\)[\s\S]*?ACTION_BLUETOOTH_SETTINGS[\s\S]*?\}\.runOnQueue\(expo\.modules\.kotlin\.functions\.Queues\.MAIN\)/);
  const output = fs.readFileSync(new URL(`../apps/mobile/${native}/java/expo/modules/arcanetwork/AudioOutput.kt`, import.meta.url), "utf8");
  assert.match(output, /in phone -> Route\("phone", "This phone"\)/);
  assert.match(output, /AudioDeviceInfo\.TYPE_USB_DEVICE,\s+AudioDeviceInfo\.TYPE_USB_ACCESSORY,/, "a USB DAC is a wired output");
  assert.match(output, /getAudioDevicesForAttributes\(media\)/, "Android 13 and later report the routed device itself");
});

test("an album's Play and Shuffle take their own row under the header, an equal share each", () => {
  const head = library.slice(library.indexOf("<View style={[s.musicHeader, wide && s.musicHeaderWide]}>"), library.indexOf("<TrackList"));
  const text = head.slice(0, head.indexOf("<View style={s.collectionActions}>"));
  assert.doesNotMatch(text, /<Button/, "nothing but the title and facts sits beside the cover");
  assert.match(head, /<View style=\{s\.collectionActions\}>\s+\{canPlay && first && \(\s+<View style=\{s\.collectionAction\}>\s+<CollectionPlay/);
  assert.match(head, /<View style=\{s\.collectionAction\}>\s+<Button label="Shuffle" icon="shuffle" onPress=\{shuffle\} \/>\s+<\/View>/);
  assert.match(head, /\{shownMenu && <Button iconOnly label=\{menuLabel\} icon="more" onPress=\{shownMenu\} \/>\}/, "the streamed library's ⋯ keeps its square");
  const theme = read("src/theme.js");
  assert.match(theme, /collectionActions: \{ flexDirection: "row", flexWrap: "wrap", gap: sp\[2\] \},/);
  assert.match(theme, /collectionAction: \{ flexGrow: 1, flexBasis: 0, minWidth: Math\.ceil\(128 \* fontScale \* textScale\) \},/, "with large text the two wrap to full-width rows");
});

test("offline, a streamed library dims the artists, albums, playlists and shows with nothing on the phone", () => {
  const library = read("src/MusicLibrary.jsx");
  assert.match(library, /const missing = \(item\) => streamed && offline && !\(item\.ready \?\? item\.tracks\.length\);/);
  for (const item of ["playlist", "album", "artist", "show"]) assert.match(library, new RegExp(`away=\\{missing\\(${item}\\)\\}`), item);
  assert.equal((library.match(/away && s\.libraryAway/g) || []).length, 3, "rows, album tiles and show tiles");
  assert.equal((library.match(/away && "not on this phone"/g) || []).length, 3, "and TalkBack hears why");
});
