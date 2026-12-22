import React, { useEffect, useMemo, useRef, useState } from "react";
import { Animated, Modal, PanResponder, Platform, Pressable, ScrollView, View, useWindowDimensions } from "react-native";
import { Text } from "./Text";
import { SafeAreaView } from "react-native-safe-area-context";
import { Busy, Button, EmptyState, Eyebrow, Icon, InlineMessage, PressScale, Scrub, Sheet, useDesign } from "./components";
import { Cover, NowGlyph, RowMeta } from "./MusicLibrary";
import { artistFor, episodeCaption, formatDay, formatDuration, nextRepeat, parseTrackNode, upNext } from "./music-library.js";
import { ChangeFade, useFlight, useMotion, useRetained } from "./motion";
import { geometry as g, motion } from "./design-tokens.js";
import { hasFlight } from "./flight.js";
import { player, useMusicPlayer } from "./music-player";
import { savedPosition } from "./audio-positions.js";
import { sleepLabel, sleepOptions } from "./sleep-timer.js";
import { useNow } from "./audio-session.js";
import { loadingControl, playbackError } from "./stream-state.js";
import { touchSlop } from "./touch-target.js";

const OUTPUT_ICONS = { bluetooth: "bluetooth", headphones: "headphones", car: "car", phone: "phone", speaker: "speaker" };
const isPlaying = (state) => !!state && (state.playing || (state.playWhenReady && !state.ended && !state.error));
const clock = (ms) =>
  new Date(ms).toLocaleTimeString("en", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

function Row({ track, current, saved, onPress }) {
  const { s, c } = useDesign();
  const caption = track.podcast ? episodeCaption(track, false, current || !!saved) : track.artist;
  return (
    <ChangeFade token={current ? track.id : "row"} ms={motion.fast}>
      <PressScale
        accessibilityRole={current ? "text" : "button"}
        accessibilityLabel={`${track.title}, ${track.artist}${current ? ", playing" : ""}`}
        accessibilityState={{ selected: current }}
        disabled={current}
        onPress={onPress}
        style={({ pressed }) => [s.musicTrack, s.musicTrackTall, current && s.historyRowChosen, pressed && s.pressed]}
      >
        {current ? <NowGlyph /> : <Icon name={track.podcast ? "podcast" : "music"} size={16} color={c.mute} />}
        <View style={[s.flex, s.stack]}>
          <Text numberOfLines={1} style={[s.rowTitle, current && s.active]}>
            {track.title}
          </Text>
          <RowMeta track={track} caption={caption} saved={saved} live={current} style={s.caption} />
        </View>
        {!track.podcast && !current && !saved && !!track.duration && <Text style={s.caption}>{formatDuration(track.duration)}</Text>}
      </PressScale>
    </ChangeFade>
  );
}

function SleepButton({ sleep, podcast, onPress }) {
  const { s, c } = useDesign();
  const active = !!sleep && sleep.mode !== "off";
  const now = useNow(sleep?.mode === "duration");
  if (!active)
    return (
      <Pressable accessibilityRole="button" accessibilityLabel="Sleep timer" onPress={onPress} style={({ pressed }) => [s.viewerIconButtonDark, pressed && s.pressedRound]}>
        <Icon name="moon" color={c.ink} />
      </Pressable>
    );
  const label = sleepLabel(sleep, now, podcast);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`Sleep timer, ${label}`} hitSlop={touchSlop(Platform.OS, g.buttonSmallHeight)} onPress={onPress} style={({ pressed }) => [s.sleepChip, pressed && s.pressedFade]}>
      <Icon name="moon" size={g.chipIcon} color={c.ink} />
      <Text style={s.sleepChipText}>{label}</Text>
    </Pressable>
  );
}

function SleepSheet({ sleep, podcast, choose, closing, onClose, onExited }) {
  const { s, c } = useDesign();
  const active = !!sleep && sleep.mode !== "off";
  const options = [...sleepOptions(podcast), ...(active ? [{ value: "off", label: "Off" }] : [])];
  return (
    <Sheet
      title="Sleep timer"
      icon="moon"
      subtitle={sleep?.mode === "duration" ? `Stops at ${clock(sleep.endsAt)}` : "Stops playback on this device"}
      menu
      closing={closing}
      onClose={onClose}
      onExited={onExited}
    >
      <View style={s.actionGroup}>
        {options.map((option, index) => {
          const checked = active ? option.value === sleep.value : false;
          return (
            <PressScale
              key={option.value}
              accessibilityRole="radio"
              accessibilityLabel={option.label}
              accessibilityState={{ checked }}
              onPress={() => choose(option.value)}
              style={({ pressed }) => [s.sleepRow, index > 0 && s.separator, pressed && s.pressed]}
            >
              <Text style={[s.buttonLabel, s.flex]}>{option.label}</Text>
              {checked && <Icon name="check" size={20} color={c.accent} />}
            </PressScale>
          );
        })}
      </View>
    </Sheet>
  );
}

export function NowPlayingPage({ visible, library, stream, cover, command, play, openAlbum, openArtist, openShow, onClose, sleep, setSleep, positions }) {
  const { s, c, wide } = useDesign();
  const { width, height } = useWindowDimensions();
  const { duration: ms, easing, enterEasing } = useMotion();
  const twoPane = wide;
  const [state] = useMusicPlayer(visible);
  const [sleepOpen, setSleepOpen] = useState(false);
  const [shownSleep, releaseSleep] = useRetained(sleepOpen ? "open" : null);
  const slide = useRef(new Animated.Value(0)).current;
  const lastVisible = useRef(visible);
  const flying = useRef(false);
  if (visible !== lastVisible.current) {
    lastVisible.current = visible;
    flying.current = visible && hasFlight("cover");
  }
  const lift = flying.current ? 0 : height * 0.2;
  const flight = useFlight("cover", visible);
  const [mounted, setMounted] = useState(visible);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    setSleepOpen(false);
    if (visible) {
      setMounted(true);
      slide.setValue(0);
      Animated.timing(slide, { toValue: 1, duration: ms(motion.enter), easing: enterEasing, useNativeDriver: true }).start();
    } else
      Animated.timing(slide, { toValue: 0, duration: ms(motion.exit), easing, useNativeDriver: true }).start(({ finished }) => {
        if (finished) setMounted(false);
      });
  }, [visible]);
  const swipe = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_, g) => g.dy > 12 && g.dy > Math.abs(g.dx) * 1.5,
        onPanResponderRelease: (_, g) => {
          if (g.dy > 80 || g.vy > 1) closeRef.current();
        },
      }),
    [],
  );
  const track = state?.id && library ? library.tracks.get(parseTrackNode(state.id)?.track) : null;
  const queue = useMemo(() => upNext(library, state), [library, state?.id, state?.shuffle]);
  const playing = isPlaying(state);
  const total = state?.duration || (track?.duration ? track.duration * 1000 : 0);
  const position = Math.min(state?.position || 0, total || Infinity);
  const artist = artistFor(library, track);
  const podcast = !!track?.podcast;
  const loading = loadingControl(state);
  const failure = playbackError(state, { ...stream, podcast });
  const retry = () => {
    if (!track) return command("toggle");
    play(queue.context, track, parseTrackNode(state.id)?.position ?? -1, (state.position || 0) / 1000, !!state.shuffle);
  };
  const seek = (ms) => {
    command("seek", Math.max(0, Math.min(total || Infinity, ms)));
  };
  const bothLinks = !podcast && !!(track?.artist || state?.artist) && !!(track?.album || state?.album);
  // Side by side, the links only grow up and down, so neither takes the other's taps.
  const linkSlop = touchSlop(Platform.OS, g.touchBodyLine);
  const control = (label, icon, onPress, active = false, primary = false, busy = false, disabled = false) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={active ? { selected: true } : busy ? { busy: true } : disabled ? { disabled } : undefined}
      hitSlop={8}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [primary ? s.playButton : s.playerControl, pressed && s.musicPressed, disabled && s.disabled]}
    >
      {busy ? <Busy color={c.onAccent} /> : <Icon name={icon} size={primary ? 28 : 24} color={primary ? c.onAccent : active ? c.accent : c.ink} />}
    </Pressable>
  );
  const rows = queue.rows.map((entry) => {
    const saved = savedPosition(positions, entry.track);
    return (
      <Row
        key={`${entry.position}:${entry.track.id}`}
        track={entry.track}
        current={false}
        saved={saved}
        onPress={() => play(queue.context, entry.track, entry.position, saved?.position || 0)}
      />
    );
  });
  const queueRows = (
    <>
      {!!track && <Row track={track} current />}
      {rows}
      {!rows.length && (
        <Text style={s.caption}>{queue.shuffled ? "Shuffling: the order is chosen as you go." : podcast ? "Nothing after this episode." : "Nothing after this track."}</Text>
      )}
    </>
  );
  const list = (
    <ScrollView style={s.flex} contentContainerStyle={s.searchBody}>
      <Eyebrow>Up next</Eyebrow>
      {queueRows}
    </ScrollView>
  );
  const output = state?.output;
  const main = !state?.id ? (
    <EmptyState icon="music" title="Nothing playing" text="Pick a track in a music folder to play it here." />
  ) : (
    <View style={s.nowPage}>
      <View style={[s.nowCoverSlot, { maxHeight: twoPane ? 360 : Math.min(width - 32, 360) }]}>
        <Animated.View ref={flight.frame} style={[s.nowCover, flight.style]}>
          <Cover uri={cover(track?.cover, "large")} icon={podcast ? "podcast" : "album"} />
        </Animated.View>
      </View>
      <View style={[s.stack, s.nowPlayingText]}>
        <Text numberOfLines={2} style={s.title}>
          {track?.title || state.title || (podcast ? "Unknown episode" : "Unknown track")}
        </Text>
        <View style={s.nowLinks}>
          {podcast && (
            <Pressable accessibilityRole="link" accessibilityLabel={`Show ${track.artist}`} hitSlop={linkSlop} onPress={() => openShow(track)} style={({ pressed }) => pressed && s.pressedFade}>
              <Text numberOfLines={1} style={s.text}>
                {[track.artist, formatDay(track.date)].filter(Boolean).join(" · ")}
              </Text>
            </Pressable>
          )}
          {!podcast && !!(track?.artist || state.artist) && (
            <Pressable accessibilityRole="link" accessibilityLabel={`Artist ${track?.artist || state.artist}`} disabled={!artist} onPress={() => artist && openArtist(artist)} hitSlop={linkSlop} style={({ pressed }) => pressed && s.pressedFade}>
              <Text numberOfLines={1} style={s.text}>
                {track?.artist || state.artist}
              </Text>
            </Pressable>
          )}
          {bothLinks && <Text style={s.text}>·</Text>}
          {!podcast && !!(track?.album || state.album) && (
            <Pressable accessibilityRole="link" accessibilityLabel={`Album ${track?.album || state.album}`} disabled={!track} onPress={() => track && openAlbum(track)} hitSlop={linkSlop} style={({ pressed }) => pressed && s.pressedFade}>
              <Text numberOfLines={1} style={s.text}>
                {track?.album || state.album}
              </Text>
            </Pressable>
          )}
        </View>
        {!!failure && (
          <View style={s.nowError}>
            <InlineMessage tone="error">{failure}</InlineMessage>
            <Button size="small" icon="refresh" label="Try again" onPress={retry} />
          </View>
        )}
      </View>
      <View style={s.playerProgressArea}>
        <Scrub
          key={state.id}
          position={position}
          duration={total}
          seek={seek}
          near={1000}
          accessibility={{
            accessibilityRole: "adjustable",
            accessibilityLabel: "Position",
            accessibilityValue: { min: 0, max: Math.round(total / 1000), now: Math.round(position / 1000), text: `${formatDuration(position / 1000) || "0:00"} of ${formatDuration(total / 1000) || "unknown"}` },
            accessibilityActions: [{ name: "increment" }, { name: "decrement" }],
            onAccessibilityAction: (event) => seek(position + (event.nativeEvent.actionName === "increment" ? 15000 : -15000)),
          }}
          strip={s.playerTrackArea}
          track={s.playerTrack}
          fill={s.playerFill}
          knob={s.playerKnob}
          times={(shown) => (
            <View style={s.playerTimes}>
              <Text style={s.mono}>{formatDuration(shown / 1000) || "0:00"}</Text>
              <Text style={s.mono}>{formatDuration(total / 1000) || "—"}</Text>
            </View>
          )}
        />
      </View>
      <View style={s.playerControls}>
        {podcast
          ? control("Back 15 seconds", "rotate-ccw", () => seek(position - 15000))
          : control("Shuffle", "shuffle", () => command("shuffle", state.shuffle ? 0 : 1), state.shuffle)}
        {control(podcast ? "Previous episode" : "Previous track", "skip-back", () => command("previous"))}
        {control(loading ? "Loading" : playing ? "Pause" : "Play", playing ? "pause" : "play", () => command("toggle"), false, true, loading)}
        {control(podcast ? "Next episode" : "Next track", "skip-forward", () => command("next"), false, false, false, !state.hasNext)}
        {podcast
          ? control("Forward 30 seconds", "rotate-cw", () => seek(position + 30000))
          : control(
              state.repeat === "one" ? "Repeat one" : state.repeat === "all" ? "Repeat all" : "Repeat off",
              state.repeat === "one" ? "repeat-one" : "repeat",
              () => command("repeat", nextRepeat(state.repeat)),
              state.repeat !== "off",
            )}
      </View>
      {!!output?.name && (
        <Pressable accessibilityRole="button" accessibilityLabel={`Playing on ${output.name}, change output`} hitSlop={8} onPress={() => player.outputs().catch(() => {})} style={({ pressed }) => [s.nowOutput, pressed && s.musicPressed]}>
          <Icon name={OUTPUT_ICONS[output.kind] || "speaker"} color={c.accent} size={16} />
          <Text numberOfLines={1} style={[s.text, s.nowOutputName]}>
            {output.name}
          </Text>
        </Pressable>
      )}
    </View>
  );
  return (
    <Modal visible={mounted} transparent animationType="none" statusBarTranslucent supportedOrientations={["portrait", "landscape-left", "landscape-right"]} onRequestClose={onClose}>
      <Animated.View
        pointerEvents={visible ? "auto" : "none"}
        style={[
          s.nowRoot,
          {
            opacity: slide,
            transform: [{ translateY: slide.interpolate({ inputRange: [0, 1], outputRange: [lift, 0] }) }],
          },
        ]}
      >
        <SafeAreaView style={s.flex}>
          <View style={s.nowHeader} {...swipe.panHandlers}>
            <Pressable accessibilityRole="button" accessibilityLabel="Close now playing" onPress={onClose} style={({ pressed }) => [s.viewerIconButtonDark, pressed && s.pressedRound]}>
              <Icon name="chevron-down" color={c.ink} />
            </Pressable>
            <View style={s.nowFrom}>
              <Eyebrow>Playing from</Eyebrow>
              <Text numberOfLines={1} style={s.rowTitle}>
                {queue.name && queue.name !== "Library" ? queue.name : podcast ? "Podcast" : queue.name || "Music"}
              </Text>
            </View>
            {!!state?.id && <SleepButton sleep={sleep} podcast={podcast} onPress={() => setSleepOpen(true)} />}
          </View>
          <View style={twoPane ? s.nowSplit : s.flex}>
            <ScrollView style={s.flex} contentContainerStyle={s.nowScroll}>
              {main}
            </ScrollView>
            {twoPane && !!state?.id && <View style={s.nowQueue}>{list}</View>}
          </View>
        </SafeAreaView>
      </Animated.View>
      {shownSleep && (
        <SleepSheet
          sleep={sleep}
          podcast={podcast}
          closing={!sleepOpen}
          onClose={() => setSleepOpen(false)}
          onExited={releaseSleep}
          choose={(value) => {
            setSleep(value);
            setSleepOpen(false);
          }}
        />
      )}
    </Modal>
  );
}
