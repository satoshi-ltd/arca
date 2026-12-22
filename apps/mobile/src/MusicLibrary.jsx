import React, { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { entryKey, keepPage, keepScroll, pageSize, scrollOffset } from "./list-memory.js";
import { ScrollPosition } from "./KeyboardPane";
import { putFlight } from "./flight.js";
import { Animated, Image, Pressable, View } from "react-native";
import { Text } from "./Text";
import {
  Eyebrow,
  ActionRow,
  BrandArch,
  Busy,
  Button,
  DownloadGlyph,
  EmptyState,
  Field,
  Icon,
  LibraryState,
  PressScale,
  Scaffold,
  Section,
  SegmentedControl,
  SheetFooter,
  useDesign,
} from "./components";
import {
  albumRows,
  albumSummary,
  artistGroups,
  baseContext,
  episodeCaption,
  formatDuration,
  folderContext,
  LIBRARY_CONTEXT,
  libraryTracks,
  musicPane,
  musicTabs,
  orderShows,
  parseTrackNode,
  playlistRows,
  playlistSummary,
  plural,
  recentPlayed,
  showResume,
  showRows,
  showSummary,
  showTile,
  TAB_LABELS,
  trackContext,
} from "./music-library.js";
import { player, useMusicPlayer } from "./music-player";
import { ChangeFade, RiseOnce, useFlight, useRetained } from "./motion";
import { motion } from "./design-tokens.js";
import { fraction, isFinished, playedRow, resumeCandidate, savedPosition, timeLeft } from "./audio-positions.js";
import { sleepLabel } from "./sleep-timer.js";
import { useNow } from "./audio-session.js";
import { downloadGlyph } from "./video-downloads.js";
import { loadedIn, loadingControl, playbackError, playingNoun } from "./stream-state.js";

const PAGE = 120;

export function Cover({ uri, size, icon = "album" }) {
  const { s, c } = useDesign();
  const [failed, setFailed] = useState(null);
  const shown = uri && failed !== uri;
  return (
    <View
      style={[
        s.musicCover,
        size ? { width: size, height: size } : s.musicCoverFill,
      ]}
    >
      {shown ? (
        <Image
          source={{ uri }}
          style={s.galleryImage}
          onError={() => setFailed(uri)}
          accessibilityIgnoresInvertColors
        />
      ) : icon === "album" || icon === "podcast" ? (
        size ? (
          <BrandArch size={Math.round(size * 0.34)} band={c.line} />
        ) : (
          <View style={s.coverMark}>
            <BrandArch size="100%" band={c.line} />
          </View>
        )
      ) : (
        <Icon name={icon} size={size && size < 64 ? 18 : 28} color={c.mute} />
      )}
    </View>
  );
}

function MusicRow({
  title,
  caption,
  cover,
  icon,
  onPress,
  divider,
  chevron = true,
  selected = false,
  away = false,
  hold,
}) {
  const { s, c } = useDesign();
  return (
    <PressScale
      scale={false}
      {...hold}
      accessibilityRole="button"
      accessibilityLabel={[title, caption, away && "not on this phone"].filter(Boolean).join(", ")}
      accessibilityState={selected ? { selected } : undefined}
      onPress={onPress}
      style={({ pressed }) => [
        s.folderRow,
        s.groupedFolderRow,
        divider && s.separator,
        selected && s.musicSelected,
        away && s.libraryAway,
        pressed && s.pressed,
      ]}
    >
      {cover !== undefined ? (
        <Cover uri={cover} size={40} icon={icon} />
      ) : (
        <View style={s.tile}>
          <Icon name={icon} size={16} color={c.accent} />
        </View>
      )}
      <View style={[s.flex, s.stack]}>
        <Text numberOfLines={1} style={s.rowTitle}>
          {title}
        </Text>
        {!!caption && (
          <Text numberOfLines={1} style={s.caption}>
            {caption}
          </Text>
        )}
      </View>
      {chevron && <Icon name="chevron" color={c.mute} />}
    </PressScale>
  );
}

function AlbumTile({ album, cover, open, away, hold }) {
  const { s, wide } = useDesign();
  const art = useRef(null);
  return (
    <Pressable
      {...hold}
      accessibilityRole="button"
      accessibilityLabel={[album.title, album.artist, away && "not on this phone"].filter(Boolean).join(", ")}
      onPress={() =>
        wide && art.current?.measureInWindow
          ? art.current.measureInWindow((x, y, width, height) => {
              putFlight("collection", { x, y, width, height });
              open(album);
            })
          : open(album)
      }
      style={({ pressed }) => [s.musicAlbum, away && s.libraryAway, pressed && (away ? s.libraryAwayPressed : s.musicTilePressed)]}
    >
      <View ref={art}>
        <Cover uri={cover(album.cover, "small")} />
      </View>
      <Text numberOfLines={2} style={s.rowTitle}>
        {album.title}
      </Text>
      <Text numberOfLines={1} style={s.caption}>
        {album.artist}
      </Text>
    </Pressable>
  );
}

function ShowPlay({ item, resume, toggle }) {
  const { s, c } = useDesign();
  const [state] = useMusicPlayer(true);
  const loaded = parseTrackNode(state?.id)?.track === item.track.id;
  const playing = loaded && isPlaying(state);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${playing ? "Pause" : "Continue"} ${item.track.title}`}
      hitSlop={6}
      onPress={() => (loaded ? toggle() : resume(item.row.position))}
      style={({ pressed }) => [s.continuePlay, pressed && s.pressedFade]}
    >
      <Icon name={playing ? "pause" : "play"} size={18} color={c.onAccent} />
    </Pressable>
  );
}

function ShowTile({ show, tile, cover, open, selected, split, away, hold, favorite, canPlay, resume, toggle, more, forget }) {
  const { s, wide } = useDesign();
  const art = useRef(null);
  const item = tile.resume;
  const line = tile.fresh ? tile.day : tile.caption;
  const press = () =>
    wide && !split && art.current?.measureInWindow
      ? art.current.measureInWindow((x, y, width, height) => {
          putFlight("collection", { x, y, width, height });
          open(show);
        })
      : open(show);
  const body = (
    <>
      <View ref={art} style={s.musicTileCover}>
        <Cover uri={cover(show.cover, "small")} icon="podcast" />
        {tile.progress != null && <ProgressLine value={tile.progress} edge />}
        {tile.fresh && (
          <View style={s.newPill} pointerEvents="none">
            <Text style={s.newPillText}>New</Text>
          </View>
        )}
      </View>
      <Text numberOfLines={2} style={s.rowTitle}>
        {show.name}
      </Text>
      {!!line && (
        <Text numberOfLines={1} style={s.caption}>
          {line}
        </Text>
      )}
    </>
  );
  if (!item)
    return (
      <Pressable
        {...hold}
        accessibilityRole="button"
        accessibilityLabel={[show.name, tile.caption, away && "not on this phone"].filter(Boolean).join(", ")}
        accessibilityState={selected ? { selected } : undefined}
        onPress={press}
        style={({ pressed }) => [
          s.musicAlbum,
          split && s.musicAlbumSplit,
          selected && s.musicTileSelected,
          away && s.libraryAway,
          pressed && (away ? s.libraryAwayPressed : s.musicTilePressed),
        ]}
      >
        {body}
      </Pressable>
    );
  const actions = {
    continue: () => resume(item.row.position),
    startover: () => resume(0),
    forget,
    favorite: favorite.toggle,
  };
  return (
    <View style={[s.musicAlbum, split && s.musicAlbumSplit]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${show.name}, ${tile.left}`}
        accessibilityState={selected ? { selected } : undefined}
        accessibilityActions={[
          ...(canPlay
            ? [
                { name: "continue", label: "Continue" },
                { name: "startover", label: "Start over" },
              ]
            : []),
          { name: "forget", label: "Remove from Continue" },
          { name: "favorite", label: favorite.label },
        ]}
        onAccessibilityAction={({ nativeEvent }) => actions[nativeEvent.actionName]?.()}
        onPress={press}
        onLongPress={more}
        style={({ pressed }) => [
          s.musicTileBody,
          selected && s.musicTileSelected,
          pressed && s.musicTilePressed,
        ]}
      >
        {body}
      </Pressable>
      {canPlay && (
        <View style={s.showPlaySlot} pointerEvents="box-none">
          <ShowPlay item={item} resume={resume} toggle={toggle} />
        </View>
      )}
    </View>
  );
}

function usePaged(memory, initial, step) {
  const [shown, setShown] = useState(() => pageSize(memory, initial));
  const current = useRef(memory);
  if (current.current !== memory) {
    current.current = memory;
    setShown(pageSize(memory, initial));
  }
  return [
    shown,
    () => {
      keepPage(memory, shown + step);
      setShown(shown + step);
    },
  ];
}

function ShowGrid({ shows, library, positions, cover, open, chosen, split, missing, hold, favorite, canPlay, resume, toggle, more, forget, memory }) {
  const { s } = useDesign();
  const [shown, showMore] = usePaged(`${memory}:shows`, 60, 60);
  return (
    <>
      <View style={s.musicGrid}>
        {shows.slice(0, shown).map((show) => {
          const tile = showTile(show, library, positions);
          return (
            <ShowTile
              key={show.id}
              show={show}
              tile={tile}
              cover={cover}
              open={open}
              selected={chosen(show.id)}
              split={split}
              away={missing(show)}
              hold={hold(show)}
              favorite={favorite(show)}
              canPlay={canPlay}
              resume={tile.resume ? resume(tile.resume) : null}
              toggle={toggle}
              more={tile.resume ? () => more(show, tile.resume) : null}
              forget={tile.resume ? () => forget(tile.resume.row) : null}
            />
          );
        })}
      </View>
      {shows.length > shown && (
        <Button label="Show more" onPress={showMore} />
      )}
    </>
  );
}

function AlbumGrid({ albums, cover, open, missing, hold, memory }) {
  const { s } = useDesign();
  const [shown, showMore] = usePaged(`${memory}:albums`, 60, 60);
  return (
    <>
      <View style={s.musicGrid}>
        {albums.slice(0, shown).map((album) => (
          <AlbumTile key={album.id} album={album} cover={cover} open={open} away={missing(album)} hold={hold(album)} />
        ))}
      </View>
      {albums.length > shown && (
        <Button label="Show more albums" onPress={showMore} />
      )}
    </>
  );
}

const notes = (offline, streamed) => ({
  pending: streamed ? "Not on this phone" : offline ? "Not on this phone yet" : "Downloading",
  missing: "Not in this folder",
});

const isPlaying = (state) =>
  !!state && (state.playing || (state.playWhenReady && !state.ended && !state.error));

export function NowGlyph({ size = 16 }) {
  const { s, c } = useDesign();
  const [state] = useMusicPlayer(true);
  const playing = isPlaying(state);
  return (
    <ChangeFade token={playing ? "playing" : "paused"} ms={motion.fast} style={s.musicGlyph}>
      <Icon name={playing ? "audio-lines" : "music"} size={size} color={c.accent} />
    </ChangeFade>
  );
}

export function ProgressLine({ value, edge = false }) {
  const { s } = useDesign();
  return (
    <View style={[s.progressLine, edge && s.progressEdge]} pointerEvents="none">
      <View style={[s.progressFill, { width: `${Math.round(value * 100)}%` }]} />
    </View>
  );
}

function LiveMeta({ track, caption, style }) {
  const [state] = useMusicPlayer(true);
  const total = state?.duration || (track.duration || 0) * 1000;
  const at = Math.min(state?.position || 0, total || 0);
  const left = total ? timeLeft((total - at) / 1000) : "";
  return (
    <>
      <Text numberOfLines={1} style={style}>
        {[caption, left].filter(Boolean).join(" · ")}
      </Text>
      {total > 0 && <ProgressLine value={fraction(at, total)} />}
    </>
  );
}

export function RowMeta({ track, caption, saved, live, style }) {
  if (live) return <LiveMeta track={track} caption={caption} style={style} />;
  return (
    <>
      <Text numberOfLines={1} style={style}>
        {saved ? [caption, timeLeft(saved.duration - saved.position)].filter(Boolean).join(" · ") : caption}
      </Text>
      {!!saved && <ProgressLine value={fraction(saved.position, saved.duration)} />}
    </>
  );
}

const trackCaption = (track, numbered, withAlbum, started) =>
  track.podcast
    ? episodeCaption(track, withAlbum, started)
    : numbered && !withAlbum
      ? track.artist
      : `${track.artist} · ${track.album}`;

const rowActions = (track) => (track?.podcast ? "Episode actions" : "Track actions");
function TrackList({
  rows,
  context,
  isCurrent,
  play,
  numbered,
  cover,
  canPlay,
  actions,
  removable,
  withAlbum,
  offline,
  positions,
  download,
  streamed,
  compact = false,
  flat = false,
}) {
  const { s, c } = useDesign();
  const [shown, showMore] = usePaged(`${context}:tracks`, PAGE, PAGE);
  const NOTES = notes(offline, streamed);
  return (
    <>
      <View style={flat ? s.musicPaneList : s.group}>
        {rows.slice(0, shown).map((row, index) => {
          const key = `${index}:${row.track?.id || row.title}`;
          const style = [s.musicTrack, !compact && s.musicTrackTall, index > 0 && s.separator];
          if (row.state !== "ready")
            return (
              <View
                key={key}
                accessible
                accessibilityLabel={`${row.title}, ${NOTES[row.state].toLowerCase()}`}
                accessibilityActions={
                  removable ? [{ name: "actions", label: rowActions(row.track) }] : undefined
                }
                onAccessibilityAction={() => removable && actions(row)}
                style={style}
              >
                {numbered ? (
                  <View style={s.musicNumber}>
                    <Text style={[s.mono, s.musicPending]}>{row.number}</Text>
                  </View>
                ) : (
                  <Cover uri={cover(row.track?.cover, "small")} size={40} icon={row.track?.podcast ? "podcast" : "album"} />
                )}
                <View style={[s.flex, s.stack]}>
                  <Text numberOfLines={1} style={[s.rowTitle, s.musicPending]}>
                    {row.title}
                  </Text>
                  {!compact && (
                    <Text numberOfLines={1} style={[s.caption, s.musicPending]}>
                      {NOTES[row.state]}
                    </Text>
                  )}
                </View>
                {compact && (
                  <Text numberOfLines={1} style={[s.caption, s.musicPending]}>
                    {NOTES[row.state]}
                  </Text>
                )}
                {removable && (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={rowActions(row.track)}
                    hitSlop={4}
                    onPress={() => actions(row)}
                    style={({ pressed }) => [s.musicRowAction, pressed && s.musicPressed]}
                  >
                    <Icon name="more" size={20} color={c.mute} />
                  </Pressable>
                )}
              </View>
            );
          const { track } = row;
          const current = isCurrent(row);
          const saved = current ? null : savedPosition(positions, track);
          const glyph = download ? downloadGlyph(download(track)) : null;
          const played = track.podcast && !current && isFinished(playedRow(positions, track));
          return (
            <PressScale
              key={key}
              scale={false}
              accessibilityRole="button"
              accessibilityLabel={`${canPlay ? (saved ? "Resume" : "Play") : "Open"} ${track.title}, ${track.artist}${saved ? `, ${timeLeft(saved.duration - saved.position)}` : ""}${played ? ", played" : ""}${glyph ? `, ${glyph.label}` : ""}`}
              accessibilityActions={
                actions ? [{ name: "actions", label: rowActions(track) }] : undefined
              }
              onAccessibilityAction={() => actions?.(row)}
              onPress={() =>
                play(context, track, false, row.position, current && track.podcast ? null : saved?.position || 0)
              }
              style={({ pressed }) => [...style, pressed && s.pressed]}
            >
              {numbered ? (
                <View style={s.musicNumber}>
                  {current ? <NowGlyph /> : <Text style={s.mono}>{row.number}</Text>}
                </View>
              ) : (
                <Cover uri={cover(track.cover, "small")} size={40} icon={track.podcast ? "podcast" : "album"} />
              )}
              <View style={[s.flex, s.stack]}>
                <Text
                  numberOfLines={1}
                  style={[s.rowTitle, current && s.active]}
                >
                  {track.title}
                </Text>
                {!compact && (
                  <RowMeta
                    track={track}
                    caption={trackCaption(track, numbered, withAlbum, !!saved || current)}
                    saved={saved}
                    live={current}
                    style={s.caption}
                  />
                )}
              </View>
              <DownloadGlyph glyph={glyph} />
              {!numbered && current && <NowGlyph />}
              {!track.podcast && !!track.duration && !saved && !current && (
                <Text style={s.caption}>{formatDuration(track.duration)}</Text>
              )}
              {played && <Icon name="check" size={20} color={c.mute} />}
              {actions && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={rowActions(track)}
                  hitSlop={4}
                  onPress={() => actions(row)}
                  style={({ pressed }) => [s.musicRowAction, pressed && s.musicPressed]}
                >
                  <Icon name="more" size={20} color={c.mute} />
                </Pressable>
              )}
            </PressScale>
          );
        })}
      </View>
      {rows.length > shown && (
        <Button
          label={rows.some((row) => row.track?.podcast) ? "Show more episodes" : "Show more tracks"}
          onPress={showMore}
        />
      )}
    </>
  );
}

const readyRows = (library, ids) =>
  ids
    .map((id) => library.tracks.get(id))
    .filter(Boolean)
    .map((track, index) => ({
      track,
      title: track.title,
      state: "ready",
      position: null,
      number: track.track ?? index + 1,
    }));

function CollectionPlay({ tracks, label, start, toggle }) {
  const [state] = useMusicPlayer(true);
  const settled = useRef(null);
  if (state?.id && !state.buffering) settled.current = state.id;
  const here = loadedIn(state, settled.current, tracks);
  const playing = here && isPlaying(state);
  return <Button primary label={playing ? "Pause" : label(here)} icon={playing ? "pause" : "play"} onPress={here ? toggle : start} />;
}

function Collection({
  title,
  subtitle,
  coverUri,
  icon,
  rows,
  tracks,
  library,
  context,
  canPlay,
  play,
  isCurrent,
  cover,
  actions,
  removable,
  withAlbum,
  offline,
  positions,
  episodes = false,
  show,
  menu,
  menuLabel,
  download,
  streamed,
  flat = false,
  toggle,
}) {
  const { s, wide, compact } = useDesign();
  const flight = useFlight("collection", true);
  const shownMenu = wide && !compact ? menu : null;
  const first = library.tracks.get(tracks[0]);
  const resume = show ? showResume(show, library, positions) : null;
  const start = resume
    ? { track: resume.track, index: tracks.indexOf(resume.track.id), position: isCurrent({ track: resume.track }) ? null : resume.row.position }
    : { track: first, index: 0, position: savedPosition(positions, first)?.position || 0 };
  const shuffle = () => {
    const index = Math.floor(Math.random() * tracks.length);
    play(context, library.tracks.get(tracks[index]), true, index);
  };
  return (
    <>
      <View style={[s.musicHeader, wide && s.musicHeaderWide]}>
        <Animated.View ref={flight.frame} style={flight.style}>
          <Cover uri={coverUri} size={wide ? 160 : 128} icon={icon} />
        </Animated.View>
        <View style={[s.flex, s.stack]}>
          <Text accessibilityRole="header" style={s.title}>
            {title}
          </Text>
          {!!subtitle && <Text style={s.text}>{subtitle}</Text>}
        </View>
      </View>
      {/* The actions take their own row under the header, so the title keeps the width beside the cover. */}
      {((canPlay && first) || shownMenu) && (
        <View style={s.collectionActions}>
          {canPlay && first && (
            <View style={s.collectionAction}>
              <CollectionPlay
                tracks={tracks}
                label={(loaded) => (resume || (show && loaded) ? "Continue" : "Play")}
                start={() => play(context, start.track, false, start.index, start.position)}
                toggle={toggle}
              />
            </View>
          )}
          {canPlay && tracks.length > 1 && !episodes && (
            <View style={s.collectionAction}>
              <Button label="Shuffle" icon="shuffle" onPress={shuffle} />
            </View>
          )}
          {shownMenu && <Button iconOnly label={menuLabel} icon="more" onPress={shownMenu} />}
        </View>
      )}
      {!canPlay && (
        <Text style={s.caption}>
          Playback on this iPhone comes in a later version. Open a track to play
          it in another app.
        </Text>
      )}
      <TrackList
        rows={rows}
        context={context}
        isCurrent={isCurrent}
        play={play}
        numbered={!episodes}
        compact={!episodes && !withAlbum}
        cover={cover}
        canPlay={canPlay}
        actions={actions}
        removable={removable}
        withAlbum={withAlbum}
        offline={offline}
        positions={positions}
        download={download}
        streamed={streamed}
        flat={flat}
      />
    </>
  );
}

function PagedRows({ items, render, memory }) {
  const { s } = useDesign();
  const [shown, showMore] = usePaged(`${memory}:rows`, PAGE, PAGE);
  return (
    <>
      <View style={s.group}>
        {items.slice(0, shown).map((item, index) => render(item, index))}
      </View>
      {items.length > shown && (
        <Button label="Show more" onPress={showMore} />
      )}
    </>
  );
}

function ArtistIndex({ artists, render, memory }) {
  const { s } = useDesign();
  const [shown, showMore] = usePaged(`${memory}:artists`, PAGE, PAGE);
  return (
    <>
      {artistGroups(artists.slice(0, shown)).map((group) => (
        <Section key={group.letter}>
          <Eyebrow>{group.letter}</Eyebrow>
          <View style={s.group}>
            {group.artists.map((artist, index) => render(artist, index))}
          </View>
        </Section>
      ))}
      {artists.length > shown && (
        <Button label="Show more" onPress={showMore} />
      )}
    </>
  );
}

const resumeSeen = { current: false };

function showsOpen(library, route, wide) {
  if (!library?.tracks.size) return false;
  const tabs = musicTabs(library);
  const tab = tabs.includes(route[0]?.kind) ? route[0].kind : tabs[0];
  return tab === "podcasts" && musicPane(route, wide).level === 0;
}

function useShowOrder(library, positions, loaded, active) {
  const kept = useRef(null);
  if (!active) {
    kept.current = null;
    return null;
  }
  if (kept.current?.library !== library || kept.current.loaded !== loaded)
    kept.current = {
      library,
      loaded,
      ids: orderShows(library.showOrder.map((id) => library.shows.get(id)), library, positions).map((show) => show.id),
    };
  return kept.current.ids;
}

function ResumeCard({ item, cover, canPlay, start, more, deviceId, relative }) {
  const { s, c } = useDesign();
  const { track, row } = item;
  const where = row.device && row.device === deviceId ? "this phone" : row.name || "another device";
  const caption = [
    track.podcast ? track.artist : null,
    `stopped at ${formatDuration(row.position) || "0:00"}`,
    `${where}, ${relative(new Date(row.updated).toISOString())}`,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <RiseOnce seen={resumeSeen}>
      <View style={[s.group, s.resumeCard]} accessibilityRole="summary">
        <Cover uri={cover(track.cover, "small")} size={40} icon={track.podcast ? "podcast" : "album"} />
        <View style={[s.flex, s.stack]}>
          <Eyebrow>Pick up where you left off</Eyebrow>
          <Text numberOfLines={1} style={s.rowTitle}>
            {track.title}
          </Text>
          <Text numberOfLines={2} style={s.caption}>
            {caption}
          </Text>
          <ProgressLine value={fraction(row.position, row.duration)} />
          {canPlay && (
            <View style={s.resumeActions}>
              <Button primary size="small" label="Continue" icon="play" onPress={() => start(row.position)} />
              <Button size="small" label="Start over" icon="rotate-ccw" onPress={() => start(0)} />
            </View>
          )}
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Resume actions"
          hitSlop={4}
          onPress={more}
          style={({ pressed }) => [s.musicRowAction, pressed && s.musicPressed]}
        >
          <Icon name="more" size={20} color={c.mute} />
        </Pressable>
      </View>
    </RiseOnce>
  );
}

export function MusicLibrary({
  library,
  saved,
  error,
  hubName,
  devices,
  indexing,
  offline,
  route,
  push,
  go,
  select,
  history,
  folderId,
  cover,
  canPlay,
  play,
  playingId,
  sync,
  reconnect,
  trackActions,
  playlistActions,
  collectionActions,
  streamed = false,
  download,
  resumeActions,
  forgetResume,
  favorite,
  positions,
  loaded,
  command,
  deviceId,
  relative,
}) {
  const { s, wide, compact } = useDesign();
  const split = wide && !compact;
  const node = parseTrackNode(playingId);
  const playing = node?.track || null;
  const order = useShowOrder(library, positions, loaded, showsOpen(library, route, split));
  const place = useContext(ScrollPosition);
  const scrollKey = entryKey(folderId, route.slice(0, musicPane(route, split).level + 1));
  const leftKey = useRef(scrollKey);
  useLayoutEffect(() => {
    if (leftKey.current !== scrollKey) {
      keepScroll(leftKey.current, place?.offset() ?? 0);
      leftKey.current = scrollKey;
    }
    const y = scrollOffset(scrollKey);
    const frame = requestAnimationFrame(() => requestAnimationFrame(() => place?.scrollTo(y)));
    return () => cancelAnimationFrame(frame);
  }, [scrollKey]);
  if (!library) return <Scaffold label="Loading the library" />;
  if (!saved)
    return offline || error ? (
      <LibraryState
        kind="audio"
        state={offline ? "offline" : "failed"}
        hubName={hubName}
        error={error}
        retry={offline ? reconnect : sync}
        devices={devices}
      />
    ) : (
      <>
        <Scaffold label="Loading the library" />
        <Text style={s.caption}>
          The hub lists what this folder holds after the next sync.
        </Text>
        <Button label="Sync now" icon="refresh" ghost onPress={sync} />
      </>
    );
  if (!library.tracks.size)
    return streamed && offline ? (
      <LibraryState kind="audio" state="offline" hubName={hubName} retry={reconnect} devices={devices} />
    ) : (
      <LibraryState kind="audio" state={indexing ? "reading" : "empty"} />
    );
  const tabs = musicTabs(library);
  const tab = tabs.includes(route[0]?.kind) ? route[0].kind : tabs[0];
  const pane = musicPane(route, split);
  const top = pane.level > 0 ? route[pane.level] : { kind: tab };
  const shuffle = (context, ids) => {
    const index = Math.floor(Math.random() * ids.length);
    play(folderContext(folderId, context), library.tracks.get(ids[index]), true, index);
  };
  const everything = libraryTracks(library);
  const resumeFrom = (item) => (at) => {
    const base = trackContext(item.track);
    const list = library.shows.get(base)?.tracks || library.albums.get(base)?.tracks || [];
    const index = list.indexOf(item.track.id);
    play(folderContext(folderId, base), item.track, false, index >= 0 ? index : -1, at);
  };
  const resume =
    route.length === 1 && tab !== "podcasts"
      ? resumeCandidate(positions, library, folderId, playing)
      : null;
  const root =
    pane.level === 0 ? (
      <>
        {resume && (
          <ResumeCard
            item={resume}
            cover={cover}
            canPlay={canPlay}
            deviceId={deviceId}
            relative={relative}
            start={resumeFrom(resume)}
            more={() =>
              resumeActions({
                track: resume.track,
                row: resume.row,
                canPlay,
                start: resumeFrom(resume),
                forget: () => forgetResume(resume.row),
              })
            }
          />
        )}
        {tabs.length > 1 && (
          <View style={s.folderToolbar}>
            <View style={s.flex}>
              <SegmentedControl
                options={tabs.map((value) => ({ value, label: TAB_LABELS[value] }))}
                value={tab}
                fit
                onChange={select}
              />
            </View>
          </View>
        )}
        {canPlay && tab !== "podcasts" && everything.length > 1 && (
          <View style={s.musicActions}>
            <Button
              label="Shuffle"
              icon="shuffle"
              onPress={() => shuffle(LIBRARY_CONTEXT, everything)}
            />
          </View>
        )}
      </>
    ) : null;
  const open = (next) =>
    pane.detail ? go([...route.slice(0, pane.level + 1), next]) : push(next);
  const openAlbum = (album) => open({ kind: "album", id: album.id });
  const openPlaylist = (playlist) => open({ kind: "playlist", id: playlist.id });
  const chosen = (kind, id) => pane.detail?.kind === kind && pane.detail.id === id;
  const pin = (kind, id, label, coverKey) => ({ folder: folderId, kind, target: id, label, cover: coverKey || null });
  const hold = (kind, id, label, coverKey) => {
    const entry = pin(kind, id, label, coverKey);
    return {
      onLongPress: () => favorite.hold(entry),
      accessibilityActions: [
        { name: "favorite", label: favorite.has(entry) ? "Remove from Favorites" : "Add to Favorites" },
      ],
      onAccessibilityAction: ({ nativeEvent }) =>
        nativeEvent.actionName === "favorite" && favorite.toggle(entry),
    };
  };
  const holdAlbum = (album) => hold("album", album.id, album.title, album.cover);
  const missing = (item) => streamed && offline && !(item.ready ?? item.tracks.length);
  const playlistRow = (playlist, index, caption = playlistSummary(playlist)) => (
    <MusicRow
      key={playlist.id}
      divider={index > 0}
      icon="playlist"
      cover={cover(playlist.cover, "small")}
      title={playlist.name}
      caption={caption}
      selected={chosen("playlist", playlist.id)}
      away={missing(playlist)}
      hold={hold("playlist", playlist.id, playlist.name, playlist.cover)}
      onPress={() => openPlaylist(playlist)}
    />
  );
  const albumRow = (album, index, caption = album.artist) => (
    <MusicRow
      key={album.id}
      divider={index > 0}
      icon="album"
      cover={cover(album.cover, "small")}
      title={album.title}
      caption={caption}
      selected={chosen("album", album.id)}
      away={missing(album)}
      hold={holdAlbum(album)}
      onPress={() => openAlbum(album)}
    />
  );
  const playingRow = (row) => row.track?.id === playing;
  const albumsOf = (ids) =>
    ids.map((id) => library.albums.get(id)).filter(Boolean);
  const albums = (list, caption = (album) => album.artist, memory) =>
    pane.detail ? (
      <PagedRows memory={memory} items={list} render={(album, index) => albumRow(album, index, caption(album))} />
    ) : (
      <AlbumGrid memory={memory} albums={list} cover={cover} open={openAlbum} missing={missing} hold={holdAlbum} />
    );
  const page = (item, flat = false) => {
    const memory = entryKey(folderId, [item]);
    if (item.kind === "artists")
      return (
        <ArtistIndex
          memory={memory}
          artists={library.artists}
          render={(artist, index) => (
            <MusicRow
              key={artist.id}
              divider={index > 0}
              icon="artist"
              cover={cover(artist.cover, "small")}
              title={artist.name}
              caption={`${plural(artist.albums.length, "album", "albums")} · ${plural(artist.tracks, "track", "tracks")}`}
              away={missing(artist)}
              hold={hold("artist", artist.id, artist.name, artist.cover)}
              onPress={() => push({ kind: "artist", id: artist.id })}
            />
          )}
        />
      );
    if (item.kind === "artist") {
      const artist = library.artists.find((entry) => entry.id === item.id);
      const ids = artist ? libraryTracks(library, artist.albums) : [];
      return artist ? (
        <Section>
          {!split && (
            <View style={s.musicHeader}>
              <Cover uri={cover(artist.cover, "small")} size={72} icon="artist" />
              <View style={[s.flex, s.stack]}>
                <Text accessibilityRole="header" style={s.title}>
                  {artist.name}
                </Text>
                <Text style={s.caption}>
                  {`${plural(artist.albums.length, "album", "albums")} · ${plural(artist.tracks, "track", "tracks")}`}
                </Text>
              </View>
            </View>
          )}
          {((canPlay && ids.length > 1) || (split && streamed)) && (
            <View style={s.musicActions}>
              {canPlay && ids.length > 1 && (
                <Button
                  label="Shuffle"
                  icon="shuffle"
                  onPress={() => shuffle(artist.id, ids)}
                />
              )}
              {split && streamed && (
                <Button iconOnly label="Artist actions" icon="more" onPress={() => collectionActions({ kind: "artist", id: artist.id })} />
              )}
            </View>
          )}
          {albums(
            albumsOf(artist.albums),
            (album) => [album.year, plural(album.count, "track", "tracks")].filter(Boolean).join(" · "),
            memory,
          )}
        </Section>
      ) : null;
    }
    if (item.kind === "albums") return albums(albumsOf(library.albumOrder), undefined, memory);
    if (item.kind === "playlists")
      return (
        <PagedRows
          memory={memory}
          items={library.playlistOrder.map((id) => library.playlists.get(id))}
          render={(playlist, index) => playlistRow(playlist, index)}
        />
      );
    if (item.kind === "recent") {
      const played = recentPlayed(library, history || []);
      return played.length ? (
        <Section>
          <Eyebrow>Recently played</Eyebrow>
          <View style={s.group}>
            {played.map((entry, index) =>
              library.playlists.has(entry.id)
                ? playlistRow(entry, index, plural(entry.count, "track", "tracks"))
                : albumRow(entry, index, entry.artist),
            )}
          </View>
        </Section>
      ) : (
        <Section>
          <Eyebrow>Recently added</Eyebrow>
          <Text style={s.caption}>
            Nothing from this folder has played on this phone yet. These albums
            were added most recently.
          </Text>
          {albums(albumsOf(library.recent), undefined, memory)}
        </Section>
      );
    }
    if (item.kind === "podcasts") {
      const shows = (order || library.showOrder).map((id) => library.shows.get(id)).filter(Boolean);
      const showPin = (show) => pin("show", show.id, show.name, show.cover);
      const resumeShow = (entry) => (at) =>
        entry.track.id === playing && at > 0
          ? player
              .command("state")
              .then((state) => !isPlaying(state) && command("toggle"))
              .catch(() => {})
          : resumeFrom(entry)(at);
      return (
        <ShowGrid
          memory={memory}
          shows={shows}
          library={library}
          positions={positions}
          cover={cover}
          open={(value) => open({ kind: "show", id: value.id })}
          chosen={(id) => chosen("show", id)}
          hold={(value) => hold("show", value.id, value.name, value.cover)}
          favorite={(value) => ({
            label: favorite.has(showPin(value)) ? "Remove from Favorites" : "Add to Favorites",
            toggle: () => favorite.toggle(showPin(value)),
          })}
          split={!!pane.detail}
          missing={missing}
          canPlay={canPlay}
          resume={resumeShow}
          toggle={() => command("toggle")}
          forget={forgetResume}
          more={(show, entry) =>
            resumeActions({
              track: entry.track,
              row: entry.row,
              show,
              canPlay,
              start: resumeShow(entry),
              forget: () => forgetResume(entry.row),
              openShow: () => open({ kind: "show", id: show.id }),
              favorite: showPin(show),
            })
          }
        />
      );
    }
    if (item.kind === "show") {
      const show = library.shows.get(item.id);
      return show ? (
        <Collection
          title={show.name}
          subtitle={showSummary(show)}
          coverUri={cover(show.cover, "large")}
          icon="podcast"
          rows={showRows(library, show)}
          tracks={show.tracks}
          library={library}
          context={folderContext(folderId, show.id)}
          canPlay={canPlay}
          play={play}
          toggle={() => command("toggle")}
          isCurrent={playingRow}
          cover={cover}
          actions={(row) => trackActions({ track: row.track })}
          offline={offline}
          positions={positions}
          download={download}
          streamed={streamed}
          menu={streamed ? () => collectionActions({ kind: "show", id: show.id }) : undefined}
          menuLabel="Show actions"
          episodes
          show={show}
          flat={flat}
        />
      ) : null;
    }
    if (item.kind === "album") {
      const album = library.albums.get(item.id);
      return album ? (
        <Collection
          title={album.title}
          subtitle={albumSummary(album)}
          coverUri={cover(album.cover, "large")}
          rows={albumRows(library, album)}
          tracks={album.tracks}
          library={library}
          context={folderContext(folderId, album.id)}
          canPlay={canPlay}
          play={play}
          toggle={() => command("toggle")}
          isCurrent={playingRow}
          cover={cover}
          actions={(row) => trackActions({ track: row.track })}
          offline={offline}
          positions={positions}
          download={download}
          streamed={streamed}
          menu={streamed ? () => collectionActions({ kind: "album", id: album.id }) : undefined}
          menuLabel="Album actions"
          flat={flat}
        />
      ) : null;
    }
    const playlist = item.kind === "playlist" ? library.playlists.get(item.id) : null;
    return playlist ? (
      <Collection
        title={playlist.name}
        subtitle={playlistSummary(playlist)}
        coverUri={cover(playlist.cover, "large")}
        icon="playlist"
        rows={playlistRows(library, playlist)}
        tracks={playlist.tracks}
        library={library}
        context={folderContext(folderId, playlist.id)}
        canPlay={canPlay}
        play={play}
        toggle={() => command("toggle")}
        isCurrent={(row) =>
          playingRow(row) &&
          baseContext(node.context) === playlist.id &&
          (node.position === null || node.position === row.position)
        }
        cover={cover}
        actions={(row) =>
          trackActions({
            track: row.track,
            title: row.title,
            path: row.path,
            playlist,
            entry: row.entry,
          })
        }
        removable={playlist.editable}
        withAlbum
        offline={offline}
        positions={positions}
        download={download}
        streamed={streamed}
        menu={playlist.editable ? () => playlistActions(playlist) : undefined}
        menuLabel="Playlist actions"
        flat={flat}
      />
    ) : null;
  };
  const gone = (
    <EmptyState
      icon="music"
      title="No longer in this library"
      text="It was removed or renamed on the hub."
    />
  );
  const main = (
    <ChangeFade token={pane.level === 0 ? top.kind : `page:${pane.level}`} ms={motion.fast} style={s.musicPage}>
      {page(top) || gone}
    </ChangeFade>
  );
  return (
    <View style={s.musicPage}>
      {root}
      {pane.detail ? (
        <View style={s.musicSplit}>
          <View style={s.musicSplitList}>{main}</View>
          <View style={s.musicSplitPane}>
            <ChangeFade token={`${pane.detail.kind}:${pane.detail.id}`} ms={motion.fast} style={s.musicPage}>
              {page(pane.detail, true) || gone}
            </ChangeFade>
          </View>
        </View>
      ) : (
        main
      )}
    </View>
  );
}

function PlaylistName({ name = "", label, locked, busy, submit, error, clearError }) {
  const [value, setValue] = useState(name);
  const clean = value.trim();
  const ready = !locked && !!clean && clean !== name;
  return (
    <>
      <Field
        label="Playlist name"
        value={value}
        error={error}
        onChangeText={(next) => {
          clearError();
          setValue(next);
        }}
        autoFocus
        autoCapitalize="sentences"
        returnKeyType="done"
        editable={!locked}
        onSubmitEditing={() => ready && submit(clean)}
      />
      <SheetFooter>
        <Button primary label={label} disabled={!ready} busy={busy} onPress={() => submit(clean)} />
      </SheetFooter>
    </>
  );
}

const DOWNLOAD_ACTIONS = {
  download: ["Download", "download"],
  "cancel-download": ["Cancel download", "x"],
  "remove-download": ["Remove from this device", "phone"],
};

function DownloadActions({ names, act, divider }) {
  return names.map((name, index) => (
    <ActionRow
      key={name}
      label={DOWNLOAD_ACTIONS[name][0]}
      icon={DOWNLOAD_ACTIONS[name][1]}
      divider={divider || index > 0}
      onPress={() => act(name)}
    />
  ));
}

export function MusicSheet({ sheet, library, cover, locked, busy, open, change, remove, removeTrack, favorite, downloads, nameError, clearNameError }) {
  const { s } = useDesign();
  if (sheet.kind === "music-actions")
    return (
      <View style={s.actionGroup}>
        <DownloadActions names={downloads.actions(sheet.tracks)} act={(name) => downloads.act(name, sheet.tracks)} />
      </View>
    );
  if (sheet.kind === "track-actions") {
    const editing = sheet.track && !sheet.streamed;
    const saving = sheet.track && sheet.streamed ? downloads.actions([sheet.track], true) : [];
    return (
      <>
        <View style={s.actionGroup}>
          {editing && (
            <ActionRow
              label="Add to playlist…"
              icon="list-plus"
              disabled={locked}
              onPress={() => open({ kind: "add-to-playlist", track: sheet.track })}
            />
          )}
          {sheet.playlist?.editable && (
            <ActionRow
              label="Remove from playlist"
              icon="list-minus"
              divider={!!editing}
              disabled={locked}
              onPress={() => change("remove", sheet)}
            />
          )}
          <DownloadActions names={saving} act={(name) => downloads.act(name, [sheet.track])} divider={!!editing || !!sheet.playlist?.editable} />
        </View>
        {sheet.track && (
          <View style={s.destructiveActionGroup}>
            <ActionRow
              label="Delete…"
              icon="trash"
              danger
              disabled={locked}
              onPress={() => removeTrack(sheet.track, sheet.streamed)}
            />
          </View>
        )}
      </>
    );
  }
  if (sheet.kind === "add-to-playlist") {
    const lists = (library?.playlistOrder || [])
      .map((id) => library.playlists.get(id))
      .filter((playlist) => playlist.editable);
    return (
      <View style={s.group}>
        {lists.map((playlist, index) => (
          <MusicRow
            key={playlist.id}
            divider={index > 0}
            chevron={false}
            icon="playlist"
            cover={cover(playlist.cover, "small")}
            title={playlist.name}
            caption={plural(playlist.count, "track", "tracks")}
            onPress={() => !locked && change("add", { playlist, track: sheet.track })}
          />
        ))}
        <MusicRow
          divider={lists.length > 0}
          chevron={false}
          icon="plus"
          title="New playlist…"
          caption="Saved as a file in Playlists/"
          onPress={() => open({ kind: "new-playlist", track: sheet.track })}
        />
      </View>
    );
  }
  if (sheet.kind === "new-playlist")
    return (
      <PlaylistName
        label="Create"
        locked={locked}
        busy={busy}
        error={nameError}
        clearError={clearNameError}
        submit={(name) => change("create", { name, track: sheet.track })}
      />
    );
  if (sheet.kind === "rename-playlist")
    return (
      <PlaylistName
        name={sheet.playlist.name}
        label="Rename"
        locked={locked}
        busy={busy}
        error={nameError}
        clearError={clearNameError}
        submit={(name) => change("rename", { name, playlist: sheet.playlist })}
      />
    );
  if (sheet.kind === "resume-actions")
    return (
      <View style={s.actionGroup}>
        <ActionRow
          label="Continue"
          icon="play"
          disabled={!sheet.canPlay}
          onPress={() => {
            open(null);
            sheet.start(sheet.row.position);
          }}
        />
        <ActionRow
          label="Start over"
          icon="rotate-ccw"
          divider
          disabled={!sheet.canPlay}
          onPress={() => {
            open(null);
            sheet.start(0);
          }}
        />
        {!!sheet.forget && (
          <ActionRow
            label="Remove from Continue"
            icon="close"
            divider
            onPress={() => {
              open(null);
              sheet.forget();
            }}
          />
        )}
        {!!sheet.openShow && (
          <ActionRow
            label="Open show"
            icon="podcast"
            divider
            onPress={() => {
              open(null);
              sheet.openShow();
            }}
          />
        )}
        {!!sheet.favorite && !!favorite && (
          <ActionRow
            label={favorite.has(sheet.favorite) ? "Remove from Favorites" : "Add to Favorites"}
            icon={favorite.has(sheet.favorite) ? "star-off" : "star"}
            divider
            onPress={() => {
              open(null);
              favorite.toggle(sheet.favorite);
            }}
          />
        )}
      </View>
    );
  if (sheet.kind === "playlist-actions")
    return (
      <>
        <View style={s.actionGroup}>
          <ActionRow
            label="Rename…"
            icon="edit"
            disabled={locked}
            onPress={() => open({ kind: "rename-playlist", playlist: sheet.playlist })}
          />
        </View>
        <View style={s.destructiveActionGroup}>
          <ActionRow
            label="Delete playlist…"
            icon="trash"
            danger
            disabled={locked}
            onPress={() => remove(sheet.playlist)}
          />
        </View>
      </>
    );
  return null;
}

const playingTrack = (library, state) =>
  library?.tracks.get(parseTrackNode(state?.id)?.track);

const miniSeen = { current: false };

export function MiniPlayer({ library, cover, open, command, sleep, stream }) {
  const { s, c } = useDesign();
  const art = useRef(null);
  const [live] = useMusicPlayer(true);
  const [state, release] = useRetained(live?.id ? live : null);
  const leaving = !live?.id && !!state;
  useEffect(() => {
    if (!live?.id) miniSeen.current = false;
  }, [live?.id]);
  const now = useNow(sleep?.mode === "duration");
  if (!state?.id) return null;
  const track = playingTrack(library, state);
  const playing = isPlaying(state);
  const total = state.duration || (track?.duration || 0) * 1000;
  const at = Math.min(state.position || 0, total || 0);
  const sleeping = !!sleep && sleep.mode !== "off";
  const loading = loadingControl(state);
  const noun = playingNoun(track, state.id);
  const failure = playbackError(state, { ...stream, noun });
  const caption = track?.podcast
    ? [track.artist, total ? timeLeft((total - at) / 1000) : ""].filter(Boolean).join(" · ")
    : [track?.artist || state.artist, track?.album || state.album].filter(Boolean).join(" · ");
  return (
    <RiseOnce seen={miniSeen} leaving={leaving} onLeft={release}>
      <PressScale
        accessibilityRole="button"
        accessibilityLabel={`Now playing ${track?.title || state.title || ""}`}
        onPress={() => {
          let opened = false;
          const go = () => {
            if (opened) return;
            opened = true;
            open();
          };
          if (!art.current?.measureInWindow) return go();
          art.current.measureInWindow((x, y, width, height) => {
            putFlight("cover", { x, y, width, height });
            go();
          });
          setTimeout(go, 150);
        }}
        style={({ pressed }) => [s.miniPlayer, pressed && s.pressed]}
      >
        <View ref={art}>
          <Cover uri={cover(track?.cover, "small")} size={40} icon={track?.podcast ? "podcast" : "album"} />
        </View>
        <View style={[s.flex, s.stack]}>
          <Text numberOfLines={1} style={s.rowTitle}>
            {track?.title || state.title || (noun ? `Unknown ${noun}` : "Unknown")}
          </Text>
          {failure ? (
            <Text numberOfLines={1} style={[s.caption, s.errorText]}>
              {failure}
            </Text>
          ) : sleeping ? (
            <View style={s.miniSleep} accessibilityLabel={`Sleep timer, ${sleepLabel(sleep, now, !!track?.podcast)}`}>
              <Icon name="moon" size={14} color={c.accent} />
              <Text numberOfLines={1} style={[s.caption, s.active]}>
                {sleepLabel(sleep, now, !!track?.podcast)}
              </Text>
            </View>
          ) : (
            <Text numberOfLines={1} style={s.caption}>
              {caption}
            </Text>
          )}
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={loading ? "Loading" : playing ? "Pause" : "Play"}
          accessibilityState={{ busy: loading }}
          hitSlop={8}
          onPress={() => command("toggle")}
          style={({ pressed }) => [s.miniControl, pressed && s.musicPressed]}
        >
          <ChangeFade token={loading ? "loading" : playing ? "pause" : "play"} ms={motion.fast}>
            {loading ? <Busy color={c.ink} /> : <Icon name={playing ? "pause" : "play"} size={22} color={c.ink} />}
          </ChangeFade>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={noun ? `Next ${noun}` : "Next"}
          hitSlop={8}
          accessibilityState={{ disabled: !state.hasNext }}
          disabled={!state.hasNext}
          onPress={() => command("next")}
          style={({ pressed }) => [s.miniControl, !state.hasNext && s.disabled, pressed && s.musicPressed]}
        >
          <Icon name="skip-forward" size={22} color={c.ink} />
        </Pressable>
        {total > 0 && (
          <View style={s.miniProgress} pointerEvents="none">
            <View style={[s.progressFill, { width: `${Math.round(fraction(at, total) * 100)}%` }]} />
          </View>
        )}
      </PressScale>
    </RiseOnce>
  );
}
