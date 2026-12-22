import React, { useEffect, useMemo, useRef, useState } from "react";
import { Animated, Image, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, TextInput, View } from "react-native";
import { Text } from "./Text";
import { SafeAreaView } from "react-native-safe-area-context";
import { ActionRow, Button, Eyebrow, Icon, Scaffold, Sheet, useDesign } from "./components";
import { FilePreview } from "./FilePreview";
import { ErrorNotice } from "./Notice";
import { fileIcon } from "../../desktop/src/file-icons.js";
import { formatDay } from "./music-library";
import { useMotion, useRetained } from "./motion";
import { motion } from "./design-tokens.js";
import { SEARCH_COVERS, SEARCH_LABELS, searchCanReveal, searchKey, searchPending, searchItems, searchSubtitle, searchTitle, searchVerb, searchViewAction } from "./search-local";

const AnimatedKeyboardView = Animated.createAnimatedComponent(KeyboardAvoidingView);
const LEAD = { recent: "clock", folder: "folders", song: "music", album: "album", artist: "artist", show: "podcast", episode: "podcast", playlist: "playlist", video: "clapperboard", period: "gallery", more: "more", page: "more" };

function Lead({ item, cover }) {
  const { s, c } = useDesign();
  const art = cover && ["song", "album", "artist", "show", "episode"].includes(item.type) && item.cover ? cover(item.cover) : null;
  if (art) return <Image source={{ uri: art }} resizeMethod="resize" style={s.searchCover} />;
  return (
    <View style={s.tile}>
      <Icon name={LEAD[item.type] || item.icon || fileIcon(item.path || "")} size={16} color={c.accent} />
    </View>
  );
}

function useDerived(load, key) {
  const [uri, setUri] = useState(null);
  useEffect(() => {
    let live = true;
    setUri(null);
    Promise.resolve(load())
      .then((found) => live && setUri(found || null))
      .catch(() => live && setUri(null));
    return () => {
      live = false;
    };
  }, [key]);
  return uri;
}

function SearchThumb({ item, thumbnail }) {
  const { s, c } = useDesign();
  const source = useDerived(() => thumbnail(item), `${item.volume}:${item.path}:${item.rev}`);
  return source ? <Image source={{ uri: source }} resizeMethod="resize" style={s.searchThumbImage} /> : <Icon name={item.kind === "video" ? "play" : "gallery"} color={c.mute} />;
}

function PanePreview({ item, preview, files }) {
  const source = useDerived(() => preview(item), `${item.volume}:${item.path}:${item.rev}`);
  if (!source) return null;
  return <FilePreview entry={{ path: source, uri: source, size: item.size }} label={item.path.split("/").pop()} files={files} />;
}

function Row({ item, subtitle, active, grouped, divider, onPress, onLongPress, trailing, cover }) {
  const { s, c } = useDesign();
  const title = searchTitle(item);
  const kind = SEARCH_LABELS[item.of]?.[2] || "";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[item.type === "more" || item.type === "page" ? "" : kind, title, subtitle].filter(Boolean).join(", ")}
      onPress={onPress}
      onLongPress={onLongPress}
      style={({ pressed }) => [s.folderRow, grouped && s.groupedFolderRow, divider && s.separator, active && s.historyRowChosen, pressed && s.pressed]}
    >
      <Lead item={item} cover={cover} />
      <View style={[s.flex, s.stack]}>
        <Text numberOfLines={1} style={s.rowTitle}>
          {title}
        </Text>
        {!!subtitle && (
          <Text numberOfLines={1} style={s.caption}>
            {subtitle}
          </Text>
        )}
      </View>
      {trailing === undefined ? <Icon name="chevron" size={20} color={c.mute} /> : trailing}
    </Pressable>
  );
}

export function GlobalSearch({ visible, twoPane, search, recents, onForget, actions, onOpen, onClose, uri, thumbnail, preview, cover, files, folderFiles, timeLeft, describe }) {
  const { s, c } = useDesign();
  const [query, setQuery] = useState("");
  const [type, setType] = useState("");
  const [results, setResults] = useState(null);
  const [selected, setSelected] = useState(0);
  const [held, setHeld] = useState(null);
  const [shownHeld, releaseHeld] = useRetained(held);
  const [failure, setFailure] = useState("");
  const [moreFailure, setMoreFailure] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [settled, setSettled] = useState("");
  const { duration, easing, enterEasing } = useMotion();
  const fade = useRef(new Animated.Value(0)).current;
  const [mounted, setMounted] = useState(visible);
  useEffect(() => {
    if (visible) setMounted(true);
    Animated.timing(fade, {
      toValue: visible ? 1 : 0,
      duration: duration(visible ? motion.enter : motion.exit),
      easing: visible ? enterEasing : easing,
      useNativeDriver: true,
    }).start(({ finished }) => finished && !visible && setMounted(false));
  }, [visible]);
  useEffect(() => {
    if (!mounted) {
      setQuery("");
      setType("");
      setResults(null);
      setSelected(0);
      setHeld(null);
      setFailure("");
      setMoreFailure("");
      setSettled("");
      setAttempt(0);
    }
  }, [mounted]);
  useEffect(() => {
    if (!visible) return;
    setFailure("");
    setMoreFailure("");
    if (!query.trim()) {
      setResults(null);
      return;
    }
    let live = true;
    const key = searchKey(query, type, attempt);
    const timer = setTimeout(async () => {
      try {
        const found = await search(query, type, 0);
        if (live) {
          setResults(found);
          setSelected(0);
        }
      } catch (error) {
        if (live) {
          setResults(null);
          setFailure(error?.message || "Search could not finish.");
        }
      } finally {
        if (live) setSettled(key);
      }
    }, 120);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query, type, visible, attempt]);
  const items = useMemo(() => searchItems(results, type), [results, type]);
  const pending = searchPending(query, settled, searchKey(query, type, attempt));
  const subtitle = (item) => searchSubtitle(item, { files: folderFiles(item.id), left: item.type === "episode" ? timeLeft(item) : null });
  const chosen = items[selected];
  const quickActions = query.trim().length >= 2 && !type ? actions.filter((a) => a.label.toLowerCase().includes(query.trim().toLowerCase())) : [];
  const more = async () => {
    const loaded = results?.groups?.[0];
    if (!loaded) return;
    setMoreFailure("");
    try {
      const page = (await search(query, type, loaded.rows.length))?.groups?.[0];
      if (page) setResults({ groups: [{ ...page, rows: [...loaded.rows, ...page.rows] }] });
    } catch {
      setMoreFailure("Could not load more results.");
    }
  };
  const open = (item, mode = "default") => {
    if (item.type === "more") {
      setType(item.of);
      return;
    }
    if (item.type === "page") return void more();
    setHeld(null);
    releaseHeld();
    onOpen(item, query, mode);
  };
  const press = (item, index) => {
    if (twoPane && !["song", "episode", "more", "page"].includes(item.type)) setSelected(index);
    else open(item);
  };
  const hold = (item) => {
    if (item.type !== "more" && item.type !== "page") setHeld(item);
  };
  const groups = [];
  items.forEach((item, index) => {
    if (groups.at(-1)?.label !== item.group) groups.push({ label: item.group, count: item.count, entries: [] });
    groups.at(-1).entries.push([item, index]);
  });
  const header = (label, count) => (
    <View style={[s.searchLabel, twoPane && s.searchLabelFlat]}>
      <Eyebrow>{label}</Eyebrow>
      {!!count && <Text style={s.eyebrow}>{count}</Text>}
    </View>
  );
  const grouped = !twoPane;
  const surface = (entries, render) => {
    const rows = entries.map((entry, at) => render(entry, grouped && at > 0));
    return grouped && rows.length ? <View style={s.group}>{rows}</View> : rows;
  };
  const section = twoPane ? s.searchGroup : s.section;
  const actionRow = (action, divider) => (
    <Row
      key={action.name}
      item={{ type: "action", title: action.label, icon: action.icon }}
      grouped={grouped}
      divider={divider}
      trailing={null}
      onPress={() => onOpen({ type: "action", ...action }, "")}
    />
  );
  const resultRow = ([item, index], divider) =>
    item.type === "more" || item.type === "page" ? (
      <Row key={item.type} item={item} cover={cover} grouped={grouped} divider={divider} trailing={null} onPress={() => open(item)} />
    ) : (
      <Row
        key={`${item.type}:${item.volume || ""}:${item.id || item.path || item.month}`}
        item={item}
        subtitle={subtitle(item)}
        cover={cover}
        grouped={grouped}
        divider={divider}
        active={twoPane && selected === index}
        trailing={item.type === "song" || item.type === "episode" ? <Icon name="play" size={twoPane ? 16 : 20} color={c.accent} /> : undefined}
        onPress={() => press(item, index)}
        onLongPress={() => hold(item)}
      />
    );
  const list = (
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={twoPane ? s.searchBody : s.searchSections}>
      {!query.trim() && !type && (
        <>
          {!!recents.length && (
            <View style={section}>
              {header("Recent searches", 0)}
              {surface(recents, (text, divider) => (
                <Row
                  key={text}
                  item={{ type: "recent", title: text }}
                  grouped={grouped}
                  divider={divider}
                  onPress={() => setQuery(text)}
                  trailing={
                    <Pressable accessibilityRole="button" accessibilityLabel={`Remove ${text}`} onPress={() => onForget(text)} style={({ pressed }) => [s.searchForget, pressed && s.pressedRound]}>
                      <Icon name="close" size={16} color={c.mute} />
                    </Pressable>
                  }
                />
              ))}
            </View>
          )}
          <View style={section}>
            {header("Actions", 0)}
            {surface(actions, actionRow)}
          </View>
        </>
      )}
      {!!failure && <ErrorNotice error={failure} retry={() => setAttempt((value) => value + 1)} />}
      {!!moreFailure && <ErrorNotice error={moreFailure} retry={more} />}
      {pending && !failure && !items.length && (
        <View accessible accessibilityRole="progressbar" accessibilityLabel="Searching" style={grouped ? [section, s.group] : section}>
          {[0, 1, 2].map((row) => (
            <Scaffold key={row} grouped={grouped} label="Searching" />
          ))}
        </View>
      )}
      {!pending && !!query.trim() && results && !failure && !items.length && !quickActions.length && (
        <View style={s.searchEmpty}>
          <Icon name="search" size={24} color={c.mute} />
          <Text style={s.heading}>{`No matches for “${query.trim()}”`}</Text>
          <Text style={s.caption}>{SEARCH_COVERS}</Text>
        </View>
      )}
      {groups.map((group) => {
        const cells = group.entries.filter(([item]) => item.type === "photo");
        const paging = group.entries.filter(([item]) => item.type === "more" || item.type === "page");
        const lines = group.entries.filter((entry) => !cells.includes(entry) && !paging.includes(entry));
        return (
          <View key={group.label} style={section}>
            {header(group.label, group.count)}
            {surface(cells.length ? lines : [...lines, ...paging], resultRow)}
            {!!cells.length && (
              <View style={[s.searchThumbs, twoPane && s.searchThumbsFlat]}>
                {cells.map(([item, index]) => {
                  const day = formatDay((item.date || "").slice(0, 10));
                  return (
                    <Pressable
                      key={`${item.volume}:${item.path}`}
                      accessibilityRole="button"
                      accessibilityLabel={["Photo", day || item.name, item.folder].join(", ")}
                      onPress={() => press(item, index)}
                      onLongPress={() => hold(item)}
                      style={({ pressed }) => [s.searchCell, pressed && s.pressedFade]}
                    >
                      <View style={[s.searchThumb, twoPane && selected === index && s.searchThumbChosen]}>
                        <SearchThumb item={item} thumbnail={thumbnail} />
                      </View>
                      <Text numberOfLines={1} style={s.caption}>
                        {day || item.name}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            )}
            {!!cells.length && surface(paging, resultRow)}
          </View>
        );
      })}
      {!!quickActions.length && (
        <View style={section}>
          {header("Actions", 0)}
          {surface(quickActions, actionRow)}
        </View>
      )}
    </ScrollView>
  );
  const shown = twoPane && chosen && !["more", "page"].includes(chosen.type) ? chosen : null;
  const about = shown && ["album", "show", "playlist", "artist"].includes(shown.type) ? describe(shown) : null;
  const pane = shown ? (
    <View style={s.searchPane}>
      {shown.type === "photo" ? (
        <PanePreview item={shown} preview={preview} files={files} />
      ) : shown.type === "file" ? (
        <FilePreview entry={{ path: shown.path, uri: uri(shown), size: shown.size }} files={files} />
      ) : about ? (
        <Image source={{ uri: about.cover || undefined }} resizeMethod="resize" style={s.searchPaneCover} />
      ) : null}
      <Text style={s.heading}>{searchTitle(shown)}</Text>
      <Text style={s.caption}>{subtitle(shown)}</Text>
      {about?.rows.slice(0, 6).map((row) => (
        <View key={row.key} style={s.searchPaneRow}>
          <Text style={s.caption}>{row.number}</Text>
          <Text numberOfLines={1} style={[s.text, s.flex]}>
            {row.title}
          </Text>
          <Text style={s.caption}>{row.length}</Text>
        </View>
      ))}
      <Button primary label={searchVerb(shown)} onPress={() => open(shown)} />
      {(shown.type === "album" || shown.type === "show" || shown.type === "playlist") && <Button label="Play" icon="play" onPress={() => open(shown, "play")} />}
      {searchCanReveal(shown) && <Button label="Show in folder" icon="folder-open" onPress={() => open(shown, "reveal")} />}
    </View>
  ) : null;
  const sheet = shownHeld ? (
    <Sheet
      title={searchTitle(shownHeld)}
      subtitle={subtitle(shownHeld)}
      lead={<Lead item={shownHeld} cover={cover} />}
      menu
      closing={!held}
      onClose={() => setHeld(null)}
      onExited={releaseHeld}
    >
      <View style={s.actionGroup}>
        <ActionRow label={searchVerb(shownHeld, !!timeLeft(shownHeld))} icon={shownHeld.type === "song" || shownHeld.type === "episode" ? "play" : "chevron"} onPress={() => open(shownHeld)} />
        {!!searchViewAction(shownHeld) && <ActionRow label={searchViewAction(shownHeld)} icon={shownHeld.type === "song" ? "album" : "podcast"} onPress={() => open(shownHeld, "view")} />}
        {searchCanReveal(shownHeld) && <ActionRow label="Show in folder" icon="folder-open" onPress={() => open(shownHeld, "reveal")} />}
      </View>
    </Sheet>
  ) : null;
  return (
    <Modal visible={mounted} animationType="none" transparent onRequestClose={() => (held ? setHeld(null) : onClose())}>
      <Animated.View style={[s.flex, { opacity: fade }]} pointerEvents={visible ? "auto" : "none"}>
      <SafeAreaView style={twoPane ? s.searchBackdrop : s.searchScreen}>
        <AnimatedKeyboardView
          behavior={Platform.OS === "ios" ? "padding" : undefined}
          style={[
            twoPane ? s.searchDialog : s.searchFull,
            {
              transform: twoPane
                ? [{ scale: fade.interpolate({ inputRange: [0, 1], outputRange: [motion.dialogScale, 1] }) }]
                : [{ translateY: fade.interpolate({ inputRange: [0, 1], outputRange: [motion.distance, 0] }) }],
            },
          ]}
        >
          <View style={s.searchField}>
            <Icon name="search" color={c.mute} />
            {!!type && (
              <View style={s.searchChip}>
                <Text style={s.searchChipText}>{SEARCH_LABELS[type][0]}</Text>
                <Pressable accessibilityRole="button" accessibilityLabel={`Remove ${SEARCH_LABELS[type][0]} filter`} onPress={() => setType("")} style={({ pressed }) => [s.searchChipRemove, pressed && s.pressedFade]}>
                  <Icon name="close" size={14} color={c.okFg} />
                </Pressable>
              </View>
            )}
            <TextInput
              autoFocus
              value={query}
              onChangeText={setQuery}
              onKeyPress={(event) => {
                if (event.nativeEvent.key === "Backspace" && !query && type) setType("");
              }}
              placeholder="Search"
              placeholderTextColor={c.mute}
              accessibilityLabel="Search"
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="search"
              style={s.searchInput}
            />
            {!!query && (
              <Pressable accessibilityRole="button" accessibilityLabel="Clear search" onPress={() => setQuery("")} style={({ pressed }) => [s.searchForget, pressed && s.pressedRound]}>
                <Icon name="close" size={16} color={c.mute} />
              </Pressable>
            )}
            <Pressable accessibilityRole="button" accessibilityLabel="Cancel search" onPress={onClose} style={({ pressed }) => [s.searchCancel, pressed && s.pressedFade]}>
              <Text style={s.heading}>Cancel</Text>
            </Pressable>
          </View>
          <View style={twoPane ? s.searchSplit : s.flex}>
            <View style={s.flex}>{list}</View>
            {pane}
          </View>
          {sheet}
        </AnimatedKeyboardView>
      </SafeAreaView>
      </Animated.View>
    </Modal>
  );
}
