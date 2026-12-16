import { nativeGallerySources, galleryDisplay, hidePhotos, settleHiddenPhotos, viewerWithout } from "./gallery-display";
import { HUB_ONLY_REASON } from "../../desktop/src/notice-contract.js";
import React, {
  memo,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Animated,
  AppState,
  Image,
  Dimensions,
  PixelRatio,
  Pressable,
  PanResponder,
  ScrollView,
  View,
} from "react-native";
import { Text } from "./Text";
import {
  Eyebrow,
  Button,
  EmptyState,
  OfflineEmpty,
  StatusRow,
  Icon,
  MediaPlaceholder,
  Scaffold,
  Sheet,
  useDesign,
} from "./components";
import { Pop, useMotion } from "./motion";
import { geometry as g, motion } from "./design-tokens.js";
import {
  PENDING_PAGE,
  attentionFirst,
  mergeTimeline,
  monthLabel,
  datedMonth,
  needsAttention,
  pendingStrip,
  pendingUploadParts,
  previewCandidates,
  railMonthLabel,
  timelineItem,
} from "./gallery-timeline";
import {
  HUB_VIEW_MS,
  cachedGalleryItems,
  cachedMonthFocus,
  hubGallery,
  folderIgnored,
  hubPhotoInfo,
  localGallery,
  NO_LOCAL_GALLERY,
  withLocalOnly,
} from "./hub-gallery";
import {
  createFlusher,
  createPreviewQueue,
  localPreviewIo,
  prepareThumbnails,
  previewProgress,
  pruneSaved,
  pendingDownloads,
  savedThumbnail,
} from "./thumbnail-cache";
import { downloadingRow } from "./media-words.js";
import { builtinExcluded } from "../../../packages/core/builtin-exclusions.js";
import { thumbnailFiles } from "./gallery-thumbnails";
import { files } from "./files";
import {
  createAccepted,
  createHubPreviews,
  hubFallback,
  replicaHash,
} from "./hub-preview";
import { isHubUnreachable } from "../../desktop/src/notice-contract.js";
import { ScrollPosition } from "./KeyboardPane";
import { PhotoViewer } from "./PhotoViewer";

import { GalleryYear } from "./GalleryYear";
import {
  compactColumns,
  pinchTracker,
  pinchCell,
  pinchGroup,
  levelColumns,
  galleryYears,
} from "./gallery-scale";
import {
  GALLERY_HEADER,
  galleryLayout,
  galleryWindow,
  hubCardSize,
  itemOffset,
  keptOffset,
  mediaAspect,
  memoryCard,
  neededMonth,
  sectionAt,
  stickyHeading,
  wallCard,
} from "./gallery-layout";
import { SHARP_IDLE_MS, keepRecent, sharpenTiles, tileSources } from "./gallery-sharp";
import {
  localMonths,
  memoryText,
  monthSections,
  galleryComplete,
  galleryCounts,
  shownMonths,
} from "./gallery-days";
import { count } from "./format";
import { tileLabel } from "./browse";
import { SELECTION_LIMIT, toggleSelection } from "./photo-selection.js";

// The counts line: what remains in the caption ink, what needs attention in the danger ink.
function PendingCounts({ parts }) {
  const { s } = useDesign();
  return (
    <>
      {parts.remaining}
      {!!parts.remaining && !!parts.attention && " · "}
      {!!parts.attention && <Text style={s.errorText}>{parts.attention}</Text>}
    </>
  );
}
const counted = (parts) => !!(parts.remaining || parts.attention);

function PendingTile({ item, size, children }) {
  const { s } = useDesign();
  const source = item && item.upload !== "lost" ? item.preview || item.poster : null;
  return (
    <View style={[s.pendingTile, { width: size, height: size }]}>
      {source ? (
        <Image source={{ uri: source }} style={s.rowThumbImage} resizeMode="cover" resizeMethod="resize" />
      ) : (
        <MediaPlaceholder size={size} video={item?.kind === "video"} />
      )}
      {children}
    </View>
  );
}

// One target for the whole queue: a row of thumbnails as wide as the card, the rest counted on its last tile.
const PendingStrip = memo(function PendingStrip({ items, total, parts, onPress }) {
  const { s, c } = useDesign();
  const [width, setWidth] = useState(0);
  const strip = pendingStrip(items, total, width, { min: g.touchHeight });
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={["Pending uploads", parts.remaining, parts.attention].filter(Boolean).join(", ")}
      accessibilityHint="Shows every pending photo"
      onPress={onPress}
      style={({ pressed }) => [s.pendingUploads, pressed && s.pressedFade]}
    >
      <View style={s.pendingHeader}>
        <View style={[s.stack, s.flex]}>
          <Text numberOfLines={1} style={s.heading}>Pending uploads</Text>
          {counted(parts) && (
            <Text style={s.caption}>
              <PendingCounts parts={parts} />
            </Text>
          )}
        </View>
        <Icon name="chevron" color={c.mute} />
      </View>
      <View style={s.pendingStrip} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
        {width > 0 &&
          strip.tiles.map((item) => (
            <PendingTile key={item.path} item={item} size={strip.size}>
              {needsAttention(item) && <View style={s.pendingDot} />}
            </PendingTile>
          ))}
        {width > 0 && !!strip.more && (
          <PendingTile item={strip.more.item} size={strip.size}>
            <View style={s.pendingMore}>
              <Text style={s.pendingMoreText}>{strip.more.label}</Text>
            </View>
          </PendingTile>
        )}
      </View>
    </Pressable>
  );
});

const PendingRow = memo(function PendingRow({ item, divider, onOpen, onRetry, onDismiss }) {
  const { s } = useDesign();
  const lost = item.upload === "lost";
  const failed = item.upload === "failed";
  const state = lost ? "No longer on this phone" : failed ? item.reason : "Uploading";
  const action = lost && onDismiss ? ["Dismiss", onDismiss] : failed && onRetry ? ["Retry", onRetry] : null;
  return (
    <View style={[s.pendingRow, divider && s.separator]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${item.name || "Photo"} · ${state}`}
        onPress={() => onOpen(item)}
        style={s.rowThumb}
      >
        {item.uri && !lost ? (
          <Image source={{ uri: item.uri }} style={s.rowThumbImage} resizeMode="cover" resizeMethod="resize" />
        ) : (
          <MediaPlaceholder size={44} video={item.kind === "video"} />
        )}
      </Pressable>
      <View style={[s.stack, s.flex]}>
        <Text numberOfLines={1} style={s.heading}>{item.name || "Photo"}</Text>
        <Text style={[s.caption, failed && s.errorText]}>{state}</Text>
      </View>
      {action && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${action[0]} ${item.name || "photo"}`}
          onPress={() => action[1](item.id)}
          hitSlop={{ top: 11, bottom: 11, left: 8, right: 8 }}
        >
          <Text style={s.infoLink}>{action[0]}</Text>
        </Pressable>
      )}
    </View>
  );
});

const StickyMonth = memo(function StickyMonth({ month, top, height, start, scrollY }) {
  const { s } = useDesign();
  const motion = useMemo(() => {
    if (!scrollY) return null;
    const stick = stickyHeading({ top, height }, start);
    return { shift: scrollY.interpolate(stick.shift), fade: scrollY.interpolate(stick.fade) };
  }, [scrollY, top, height, start]);
  return (
    <Animated.View
      pointerEvents="box-only"
      style={[
        s.galleryHeader,
        { top, height: GALLERY_HEADER, transform: [{ translateY: motion ? motion.shift : 0 }] },
      ]}
    >
      <Text numberOfLines={1} style={s.timelineMonth}>
        {monthLabel(month)}
      </Text>
      {motion && <Animated.View style={[s.galleryFade, { opacity: motion.fade }]} />}
    </Animated.View>
  );
});

const Tile = memo(function Tile({
  item,
  uri,
  fallback,
  size,
  top,
  left,
  onPress,
  onLongPress,
  selected,
  selecting,
  found,
}) {
  const { s, c } = useDesign();
  const frame = useRef(null);
  const { duration, easing } = useMotion();
  const settle = useRef(new Animated.Value(selected ? 0.94 : 1)).current;
  useEffect(() => {
    Animated.timing(settle, {
      toValue: selected ? 0.94 : 1,
      duration: duration(motion.fast),
      easing,
      useNativeDriver: true,
    }).start();
  }, [selected]);
  const glow = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!found) return;
    glow.setValue(0.7);
    Animated.timing(glow, {
      toValue: 0,
      duration: duration(motion.settle),
      easing,
      useNativeDriver: true,
    }).start();
  }, [found]);
  const sources = tileSources(uri, fallback);
  const sourceKey = sources.join("|");
  const [failed, setFailed] = useState({ key: "", count: 0 });
  const source = sources[failed.key === sourceKey ? failed.count : 0];
  return (
    <Pressable
      ref={frame}
      accessibilityRole="button"
      accessibilityLabel={
        item.upload
          ? `${item.name || "Photo"} · ${{ failed: "Needs attention", lost: "No longer on this phone" }[item.upload] || "Uploading"}`
          : tileLabel(item)
      }
      accessibilityActions={
        onLongPress
          ? [{ name: "longpress", label: selected ? "Deselect" : "Select" }]
          : undefined
      }
      onAccessibilityAction={(event) => {
        if (event.nativeEvent.actionName === "longpress") onLongPress?.(item);
      }}
      style={({ pressed }) => [
        s.photoTile,
        top !== undefined && s.galleryCell,
        pressed && s.pressedFade,
        {
          width: size,
          height: size,
          ...(top !== undefined ? { top, left } : {}),
          ...(size < 40 ? { borderRadius: 2 } : {}),
        },
      ]}
      onPress={() =>
        frame.current?.measureInWindow
          ? frame.current.measureInWindow((x, y, width, height) =>
              onPress(item, { x, y, width, height }),
            )
          : onPress(item)
      }
      onLongPress={onLongPress && (() => onLongPress(item))}
      accessibilityState={{ selected: !!selected }}
    >
      <Animated.View style={[s.galleryImage, { transform: [{ scale: settle }] }]}>
      {source ? (
        <Image
          source={{ uri: source }}
          style={s.galleryImage}
          resizeMode="cover"
          resizeMethod="resize"
          onError={() =>
            setFailed((current) => ({
              key: sourceKey,
              count: (current.key === sourceKey ? current.count : 0) + 1,
            }))
          }
        />
      ) : (
        <MediaPlaceholder size={size} video={item.kind === "video"} />
      )}
      </Animated.View>
      {found && <Animated.View pointerEvents="none" style={[s.photoFound, { opacity: glow }]} />}
      {selected && (
        <Pop style={s.photoBadge}>
          <Icon name="check" size={g.photoMarkIcon} color={c.onMedia} />
        </Pop>
      )}
      {!selected && selecting && size >= 40 && (
        <View pointerEvents="none" style={s.photoRing} />
      )}
      {!selected &&
        !selecting &&
        size >= 40 &&
        item.upload !== "lost" &&
        (item.kind === "video" || !!item.upload) && (
        <View style={s.photoBadge}>
          <Icon
            size={g.photoMarkIcon}
            color={c.onMedia}
            name={
              item.upload
                ? item.upload === "failed"
                  ? "alert"
                  : "upload"
                : "play"
            }
          />
        </View>
      )}
    </Pressable>
  );
});

// Hub rows only order the timeline; its pixels always come from files on this phone.
export function FolderGallery({
  api,
  connected,
  offline = false,
  paused = false,
  store,
  scope,
  volume,
  entries,
  loading,
  uploads,
  notice,
  ignoreText,
  refreshKey,
  onRail,
  scrollRef,
  railRef,
  onSummary,
  folderName,
  resolveVideo,
  history,
  share,
  remove,
  reconnect,
  columns = 4,
  focus = null,
  onFocused,
  onSelection,
}) {
  const { s } = useDesign();
  const { duration, easing } = useMotion();
  const linked = connected && !offline;
  const [failures, setFailures] = useState(0);
  const online = linked && failures < 2;
  const position = useContext(ScrollPosition);
  const positionRef = useRef(position);
  positionRef.current = position;
  const rootRef = useRef(null);
  const yearPositions = useRef(new Map());
  const rootTop = useRef(0);
  const rootLayout = useRef(null);
  const canvasTop = useRef(0);
  const canvasHeight = useRef(0);
  const shownLayout = useRef(null);
  const lastScrollY = useRef(0);
  const [measured, setMeasured] = useState(0);
  const [level, setLevel] = useState("base");
  const density = levelColumns(level, columns);
  const levelName = { base: "Photos", compact: "Months", years: "Years" }[level];
  const pill = useRef(new Animated.Value(0)).current;
  const [pillAt, setPillAt] = useState(null);
  const levelSeen = useRef(level);
  useEffect(() => {
    if (levelSeen.current === level) return;
    levelSeen.current = level;
    setPillAt(Math.max(0, lastScrollY.current - rootTop.current) + 12);
    pill.setValue(1);
    Animated.timing(pill, {
      toValue: 0,
      delay: duration(1000),
      duration: duration(motion.enter),
      easing,
      useNativeDriver: true,
    }).start();
  }, [level]);
  const [memories, setMemories] = useState([]);
  const [foundPath, setFoundPath] = useState(null);
  const foundTimer = useRef(null);
  useEffect(() => () => clearTimeout(foundTimer.current), []);
  const today = new Date().toDateString();
  const memoryDay = useMemo(() => {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    return { day: `${pad(now.getMonth() + 1)}-${pad(now.getDate())}`, year: String(now.getFullYear()) };
  }, [today]);
  const pinch = useRef(null),
    anchor = useRef(null),
    layoutRef = useRef(null);
  const suppressPressUntil = useRef(0);
  const [selection, setSelection] = useState([]);
  const [selectionFull, setSelectionFull] = useState(false);
  const toggle = (item) =>
    setSelection((items) => {
      const next = toggleSelection(items, item);
      if (next.full) setSelectionFull(true);
      return next.items;
    });
  useEffect(() => {
    if (selection.length < SELECTION_LIMIT) setSelectionFull(false);
  }, [selection.length]);
  const hub = useMemo(
    () => hubGallery({ api, store, scope, volume }),
    [api, store, scope, volume],
  );
  const nativeSource = useMemo(
    () =>
      uploads
        ? nativeGallerySources({
            store: uploads.store,
            media: uploads.media,
            scope,
            volume,
          })
        : undefined,
    [uploads?.store, uploads?.media, scope, volume, refreshKey],
  );
  const renderLocal = (item, size = "thumb", fallback = false) =>
    galleryDisplay(item, {
      size,
      fallback,
      nativeSource,
      localPreview: thumbnailFiles.render,
    });
  const [gallery, setGallery] = useState(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [pending, setPending] = useState([]);
  // The Pending uploads sheet: "open", "closing" while it animates out, or null; it loads a page more as it scrolls.
  const [queue, setQueue] = useState(null);
  const [pendingPages, setPendingPages] = useState(1);
  const [pendingLoaded, setPendingLoaded] = useState({ pages: 0, more: false });
  // Every accepted upload reloads the queue; a row's library lookup is kept until a refresh.
  const pendingPreviews = useRef(new Map()).current;
  useEffect(() => () => pendingPreviews.clear(), [refreshKey]);
  const [thumbnails, setThumbnails] = useState({});
  const thumbnailProgress = useRef(null);
  const [attempt, setAttempt] = useState(0);
  const [failedCount, setFailedCount] = useState(0);
  const [preparing, setPreparing] = useState(false);
  const failedPaths = useRef(new Set());
  const flusher = useRef(null);
  const dirty = useRef(false);
  const completeRef = useRef(false);
  const visiblePaths = useRef(new Set());
  const loadedRef = useRef([]);
  const [viewer, setViewer] = useState(null);
  const [hidden, setHidden] = useState(() => new Map());
  const deleting = useRef(new Map());
  const [width, setWidth] = useState(0);
  const [range, setRange] = useState({ top: -800, bottom: 2400 });
  const bucket = useRef(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  useEffect(() => {
    let active = true;
    let timer;
    let reading = false;
    const refresh = async () => {
      if (
        !active ||
        reading ||
        !linked ||
        AppState.currentState === "background"
      )
        return;
      reading = true;
      clearTimeout(timer);
      try {
        const fresh = await hub.refresh();
        if (active) {
          setGallery(fresh);
          setFailures(0);
          setError("");
        }
      } catch (e) {
        if (active) {
          setFailures((count) => count + 1);
          setError(e.message);
        }
      } finally {
        reading = false;
        if (active) timer = setTimeout(refresh, 5000);
      }
    };
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void refresh();
      else clearTimeout(timer);
    });
    (async () => {
      const cached = await hub.cached();
      if (active && cached) setGallery(cached);
      await refresh();
    })();
    return () => {
      active = false;
      clearTimeout(timer);
      subscription.remove();
    };
  }, [hub, linked, refreshKey, retry]);
  useEffect(() => {
    if (!uploads) {
      setPending([]);
      return;
    }
    let active = true;
    (async () => {
      const rows = new Map();
      let more = true;
      for (let page = 0; more && page < pendingPages; page++) {
        const next = await uploads.store.galleryPreview(scope, volume, false, PENDING_PAGE, page * PENDING_PAGE);
        for (const row of next) rows.set(row.id, row);
        more = next.length === PENDING_PAGE;
      }
      const resolved = await Promise.all(
        [...rows.values()].map(async (row) => {
          try {
            if (!pendingPreviews.has(row.id)) pendingPreviews.set(row.id, await uploads.media.preview(row.id));
            return { ...row, ...pendingPreviews.get(row.id) };
          } catch {
            return row;
          }
        }),
      );
      if (!active) return;
      for (const id of pendingPreviews.keys()) if (!rows.has(id)) pendingPreviews.delete(id);
      setPending(resolved);
      setPendingLoaded({ pages: pendingPages, more });
    })().catch(() => {
      // The next reach of the list's end asks for the page again.
      if (active) setPendingLoaded({ pages: pendingPages, more: true });
    });
    return () => {
      active = false;
    };
  }, [
    uploads?.store,
    uploads?.media,
    scope,
    volume,
    uploads?.summary?.pending,
    uploads?.summary?.failed,
    uploads?.scannedAt,
    refreshKey,
    pendingPages,
  ]);
  const entryByPath = useMemo(
    () =>
      new Map(
        entries
          .filter((entry) => !entry.directory)
          .map((entry) => [entry.path, entry]),
      ),
    [entries],
  );
  const [known, setKnown] = useState(null);
  useEffect(() => {
    let active = true;
    store
      .knownFiles(scope, volume)
      .then(
        (files) =>
          active &&
          setKnown((held) =>
            held?.size === files.size &&
            [...files].every(
              ([path, row]) =>
                held.get(path)?.rev === row.rev &&
                held.get(path)?.hash === row.hash &&
                held.get(path)?.size === row.size &&
                held.get(path)?.deleted === row.deleted,
            )
              ? held
              : files,
          ),
      )
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [store, scope, volume, entries, refreshKey]);
  const local = useMemo(
    () =>
      online
        ? NO_LOCAL_GALLERY
        : localGallery(entries, { cached: gallery, rows: known }),
    [online, entries, gallery, known],
  );
  const base = gallery && (online || !local.total) ? gallery : local;
  const ignored = useMemo(() => folderIgnored(ignoreText), [ignoreText]);
  const source = useMemo(
    () => (base.local ? base : withLocalOnly(base, entries, known, ignored)),
    [base, entries, known, ignored],
  );
  const monthCache = useRef(new Map());
  const hubMonths = useMemo(() => {
    const view = new Map();
    for (const [month, entry] of Object.entries(source.months)) {
      const known = monthCache.current.get(month);
      if (
        known?.entry === entry &&
        known.byPath === entryByPath &&
        known.hidden === hidden
      ) {
        view.set(month, known.items);
        continue;
      }
      const items = entry.items
        .map((row) =>
          source.local ? row : timelineItem(row, entryByPath.get(row.path)),
        )
        .filter(
          (item) =>
            item &&
            (!hidden.has(item.path) || Number(item.rev) > hidden.get(item.path)),
        );
      monthCache.current.set(month, {
        entry,
        byPath: entryByPath,
        hidden,
        items,
      });
      view.set(month, items);
    }
    return view;
  }, [source, entryByPath, hidden]);
  const months = useMemo(() => localMonths(hubMonths), [hubMonths]);
  const shown = useMemo(() => shownMonths(source, months), [source, months]);
  const sections = useMemo(
    () => monthSections(source, months, shown),
    [source, months, shown],
  );
  useEffect(() => {
    if (!online || level !== "base") return setMemories([]);
    let live = true;
    api(
      `/v1/gallery/memories?${new URLSearchParams({ volume, ...memoryDay })}`,
      undefined,
      { timeout: HUB_VIEW_MS },
    )
      .then((result) => live && setMemories((result?.memories || []).slice(0, 3)))
      .catch(() => live && setMemories([]));
    return () => {
      live = false;
    };
  }, [online, level, volume, api, memoryDay]);
  const years = useMemo(() => galleryYears(source.timeline), [source.timeline]);
  const layout = useMemo(
    () =>
      galleryLayout(
        sections,
        width,
        density === "years" ? compactColumns(columns) : density,
      ),
    [sections, width, density, columns],
  );
  const rows = useMemo(
    () =>
      density === "years" ? [] : galleryWindow(layout, range.top, range.bottom),
    [layout, range, density],
  );
  const cells = useMemo(() => {
    const list = [];
    for (const { section, first, last } of rows) {
      const items = months.get(section.month) || [];
      for (let row = first; row <= last; row++)
        for (let column = 0; column < layout.columns; column++) {
          const index = row * layout.columns + column;
          if (index >= section.count) break;
          list.push({
            month: section.month,
            index,
            item: items[index],
            top: section.gridTop + row * layout.step,
            left: column * layout.step,
          });
        }
    }
    return list;
  }, [rows, months, layout]);
  const visibleItems = useMemo(
    () => cells.map((cell) => cell.item).filter(Boolean),
    [cells],
  );
  const visibleKey = useMemo(
    () =>
      visibleItems.map((item) => `${item.path}:${item.signature}`).join("\n"),
    [visibleItems],
  );
  const loaded = useMemo(() => {
    const seen = new Set();
    return sections
      .flatMap((section) => months.get(section.month) || [])
      .filter((item) => !seen.has(item.path) && seen.add(item.path));
  }, [sections, months]);
  const complete = galleryComplete(source);
  const native = useRef({ resolver: null, values: {} });
  const [, setNativeVersion] = useState(0);
  useEffect(() => {
    if (!nativeSource) return;
    let active = true;
    if (native.current.resolver !== nativeSource)
      native.current = { resolver: nativeSource, values: {} };
    (async () => {
      const found = {};
      for (const item of visibleItems) {
        if (!active) return;
        const key = `${item.path}:${item.hash}`;
        if (item.uri || key in native.current.values) continue;
        found[key] = (await nativeSource(item)) || null;
      }
      if (!active || !Object.keys(found).length) return;
      Object.assign(native.current.values, found);
      setNativeVersion((value) => value + 1);
    })().catch(() => {});
    return () => {
      active = false;
    };
  }, [visibleKey, nativeSource]);
  const withNative = (item) => {
    const uri =
      native.current.resolver === nativeSource &&
      native.current.values[`${item.path}:${item.hash}`];
    return uri && !item.uri ? { ...item, uri, nativeSource: true } : item;
  };
  const counts = useMemo(() => galleryCounts(source, loaded), [source, loaded]);
  useEffect(() => {
    onSummary?.({ photos: counts.photos, videos: counts.videos });
  }, [counts.photos, counts.videos]);
  const loadingRef = useRef(loading);
  loadingRef.current = loading;
  const previews = useMemo(
    () =>
      createHubPreviews({
        api,
        save: (item, variant, load, background) =>
          thumbnailFiles.fromHub(item, variant, load, background),
        unreachable: isHubUnreachable,
        busy: (error) => [409, 429].includes(error.status),
      }),
    [api],
  );
  const accepted = useMemo(
    () =>
      createAccepted({
        hashFile: (uri) => files.hash(uri),
        verifiedHash: replicaHash({
          cachedHash: (key) => store.cachedHash(key),
          keysOf: (item) => [files.work(scope, volume, item.path), item.uri],
        }),
      }),
    [store, scope, volume],
  );
  const hubContext = useRef(null);
  hubContext.current = { linked: online, volume, known };
  const withHub = useMemo(
    () =>
      hubFallback({
        previews,
        context: () => ({
          linked: hubContext.current.linked,
          volume: hubContext.current.volume,
          hashOf: (item, urgent) =>
            accepted(hubContext.current.known, item, urgent),
        }),
      }),
    [previews, accepted],
  );
  const withHubBackground = useMemo(
    () =>
      hubFallback({
        previews,
        context: () => ({
          linked: hubContext.current.linked,
          volume: hubContext.current.volume,
          background: true,
          hashOf: (item) => accepted(hubContext.current.known, item, false),
        }),
      }),
    [previews, accepted],
  );
  const withHubBackgroundRef = useRef(withHubBackground);
  withHubBackgroundRef.current = withHubBackground;
  const display = (item, size = "thumb", fallback = false, hubSize = size) =>
    size === "thumb"
      ? renderLocal(item, size, fallback)
      : withHub(renderLocal, hubSize)(item, size, fallback);
  const displayRef = useRef(display);
  displayRef.current = display;
  const io = useMemo(
    () => ({
      exists: thumbnailFiles.exists,
      render: withHub((item) =>
        item.kind === "video"
          ? thumbnailFiles.poster(item)
          : displayRef.current(item),
      ),
    }),
    [withHub],
  );
  const card = useMemo(() => memoryCard(layout, PixelRatio.get()), [layout.tile]);
  const [memoryCovers, setMemoryCovers] = useState({});
  useEffect(() => {
    if (!memories.length || !card.height) return;
    let active = true;
    (async () => {
      const found = {};
      for (const memory of memories) {
        const item = timelineItem(memory, entryByPath.get(memory.path));
        if (!item) continue;
        try {
          found[memory.path] =
            card.size !== "thumb" && item.kind !== "video"
              ? await displayRef.current(
                  item,
                  card.size,
                  true,
                  hubCardSize(card, mediaAspect(item)),
                )
              : await io.render(item);
        } catch {
          found[memory.path] = null;
        }
      }
      if (active) setMemoryCovers(found);
    })();
    return () => {
      active = false;
    };
  }, [memories, card.size, card.width, !card.height, io, entryByPath]);
  const wall = useMemo(() => wallCard(layout, PixelRatio.get()), [layout.tile]);
  const sharpKey = (item) => `${item.path}:${item.signature}`;
  const [sharp, setSharp] = useState({});
  const sharpFailed = useRef(new Set());
  const sharpRef = useRef(sharp);
  sharpRef.current = sharp;
  useEffect(() => {
    sharpFailed.current = new Set();
    sharpRef.current = {};
    setSharp((current) => (Object.keys(current).length ? {} : current));
  }, [scope, volume, wall.size]);
  useEffect(() => {
    sharpFailed.current = new Set();
  }, [attempt]);
  useEffect(() => {
    if (wall.size === "thumb" || density === "years" || !layout.tile) return;
    let active = true;
    const timer = setTimeout(
      () =>
        sharpenTiles({
          items: visibleItems.map((item) => ({ ...withNative(item), key: sharpKey(item) })),
          known: sharpRef.current,
          failed: sharpFailed.current,
          render: (item) => displayRef.current(item, wall.size, true, wall.size),
          active: () => active,
          done: (found) => setSharp((current) => keepRecent({ ...current, ...found })),
        }),
      SHARP_IDLE_MS,
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [visibleKey, wall.size, wall.pixels.width, density, scope, volume, attempt]);
  const backgroundIo = useMemo(() => {
    const local = localPreviewIo(thumbnailFiles);
    return {
      exists: local.exists,
      render: (item, ...rest) =>
          withHubBackgroundRef.current(local.render)(item, ...rest),
    };
  }, []);
  const candidates = useMemo(
    () =>
      previewCandidates(
        entries,
        (path) => builtinExcluded(path) || (online && !!ignored?.(path)),
      ),
    [entries, online, ignored],
  );
  const candidateKey = useMemo(
    () => candidates.map((item) => `${item.path}:${item.signature}`).join("\n"),
    [candidates],
  );
  visiblePaths.current = new Set(visibleItems.map((item) => item.path));
  loadedRef.current = loaded;
  completeRef.current = complete;
  const flush = () => {
    setThumbnails({ ...thumbnailProgress.current.value });
    setFailedCount(failedPaths.current.size);
  };
  flusher.current ||= createFlusher(flush);
  const queueFlush = (delay = 2000) => flusher.current.queue(delay);
  const commit = (key, delta) => {
    const value = thumbnailProgress.current?.value || {};
    let seen = false;
    for (const [path, saved] of Object.entries(delta)) {
      if (saved) value[path] = saved;
      else delete value[path];
      if (visiblePaths.current.has(path)) seen = true;
    }
    thumbnailProgress.current = { key, value };
    dirty.current = true;
    queueFlush(seen ? 250 : 2000);
  };
  const save = (key) => {
    if (!dirty.current || loadingRef.current) return Promise.resolve();
    dirty.current = false;
    return store.set(key, thumbnailProgress.current.value).catch(() => {});
  };
  useEffect(
    () => () => {
      flusher.current.cancel();
    },
    [],
  );
  useEffect(() => {
    let active = true;
    if (density === "years") return;
    const key = `gallery-thumbnails:${scope}:${volume}`;
    (async () => {
      const cached =
        thumbnailProgress.current?.key === key
          ? thumbnailProgress.current.value
          : await store.get(key, {}).catch(() => ({}));
      if (!active) return;
      const first = thumbnailProgress.current?.key !== key;
      thumbnailProgress.current = { key, value: cached };
      if (first) setThumbnails({ ...cached });
      else if (flusher.current.pending) flusher.current.now();
      await prepareThumbnails(
        visibleItems
          .filter((item) => !item.upload)
          .map(withNative)
          .sort((a, b) => (a.kind === "video") - (b.kind === "video")),
        cached,
        io,
        () => active,
        (delta) => {
          if (!active) return;
          commit(key, delta);
        },
        complete
          ? loaded
          : [...loaded, ...Object.keys(cached).map((path) => ({ path }))],
        3,
        undefined,
        true,
      );
      if (active) await save(key);
    })().catch(() => {});
    return () => {
      active = false;
    };
  }, [visibleKey, store, scope, volume, io, density]);
  const previewQueue = useRef(null);
  const candidatesRef = useRef(candidates);
  candidatesRef.current = candidates;
  useEffect(() => {
    if (density === "years") {
      setPreparing(false);
      return;
    }
    let active = true;
    const key = `gallery-thumbnails:${scope}:${volume}`;
    const queue = createPreviewQueue({
      io: backgroundIo,
      saved: () =>
        thumbnailProgress.current?.key === key
          ? thumbnailProgress.current.value
          : {},
      changed: (delta) => {
        if (active) commit(key, delta);
      },
      failed: (entry) => {
        if (!active) return;
        failedPaths.current.add(entry.path);
        queueFlush();
      },
      idle: (idle) => {
        if (!active) return;
        setPreparing(!idle);
        if (!idle) return;
        const present = new Set(candidatesRef.current.map((item) => item.path));
        failedPaths.current = new Set(
          [...failedPaths.current].filter((path) => present.has(path)),
        );
        if (completeRef.current && !loadingRef.current) {
          const kept = pruneSaved(
            thumbnailProgress.current.value,
            new Set([...present, ...loadedRef.current.map((item) => item.path)]),
          );
          if (
            Object.keys(kept).length !==
            Object.keys(thumbnailProgress.current.value).length
          )
            dirty.current = true;
          thumbnailProgress.current = { key, value: kept };
        }
        flusher.current.now();
        void save(key);
      },
    });
    previewQueue.current = queue;
    queue.update(candidatesRef.current);
    (async () => {
      const cached =
        thumbnailProgress.current?.key === key
          ? thumbnailProgress.current.value
          : await store.get(key, {}).catch(() => ({}));
      if (!active) return;
      if (thumbnailProgress.current?.key !== key) {
        thumbnailProgress.current = { key, value: cached };
        setThumbnails({ ...cached });
      }
      queue.start();
    })().catch(() => {});
    return () => {
      active = false;
      queue.stop();
      if (previewQueue.current === queue) previewQueue.current = null;
    };
  }, [store, scope, volume, density, backgroundIo]);
  useEffect(() => {
    previewQueue.current?.update(candidates);
  }, [candidateKey]);
  useEffect(() => {
    if (attempt) previewQueue.current?.retry();
  }, [attempt]);
  useEffect(() => {
    if (online && known && failedPaths.current.size) setAttempt((v) => v + 1);
  }, [online, known]);
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        previews.clear();
        accepted.clear();
      }
      if (state === "active" && failedPaths.current.size)
        setAttempt((value) => value + 1);
    });
    return () => subscription.remove();
  }, [previews, accepted]);
  const progress = useMemo(
    () => previewProgress(candidates, thumbnails, failedPaths.current),
    [candidates, thumbnails, failedCount],
  );
  const downloading = useMemo(
    () =>
      source.local
        ? []
        : pendingDownloads(
            loaded,
            (path) => builtinExcluded(path) || !!ignored?.(path),
            known,
          ),
    [source.local, loaded, ignored, known],
  );
  const retryPreviews = () => {
    thumbnailFiles.retry();
    previews.clear();
    accepted.clear();
    failedPaths.current = new Set();
    setFailedCount(0);
    setAttempt((value) => value + 1);
  };
  const followTimer = useRef(null),
    followedAt = useRef(0);
  const follow = (y) => {
    lastScrollY.current = y;
    if (scrubbing.current) {
      const wait = 100 - (Date.now() - followedAt.current);
      clearTimeout(followTimer.current);
      if (wait > 0) {
        followTimer.current = setTimeout(
          () => followRef.current(lastScrollY.current),
          wait,
        );
        return;
      }
    }
    followedAt.current = Date.now();
    const half = Math.max(200, (positionRef.current?.viewport.height || 800) / 2);
    const next = Math.floor(
      (y - rootTop.current - canvasTop.current) / half,
    );
    if (next === bucket.current) return;
    bucket.current = next;
    setRange({ top: (next - 1) * half, bottom: (next + 4) * half });
  };
  const followRef = useRef(follow);
  followRef.current = follow;
  useEffect(() => {
    if (!scrollRef) return;
    scrollRef.current = (y, reveal = true) => {
      followRef.current(y);
      if (reveal) railRef?.current?.reveal(y);
    };
    return () => {
      scrollRef.current = null;
    };
  }, [scrollRef, railRef]);
  const remeasured = () => {
    bucket.current = null;
    follow(lastScrollY.current);
    setMeasured((value) => value + 1);
  };
  const pumping = useRef(false),
    scrubbing = useRef(0),
    scrubTimer = useRef(null),
    failedAt = useRef(0);
  const loader = useRef(null);
  loader.current = { gallery, source, shownMonths: shown, layout, range, online, density };
  const pump = async () => {
    const current = loader.current;
    if (
      pumping.current ||
      Date.now() - scrubbing.current < 250 ||
      !live.current ||
      !current.online ||
      !current.gallery ||
      current.density === "years" ||
      Date.now() - failedAt.current < 3000
    )
      return;
    const top = lastScrollY.current - rootTop.current - canvasTop.current;
    const month = neededMonth(
      current.layout,
      current.shownMonths,
      current.range.top,
      current.range.bottom,
      top,
      top + (positionRef.current?.viewport.height || 800),
    );
    if (!month) return;
    pumping.current = true;
    let next = null;
    try {
      next = await hub.load(month);
    } catch {
      failedAt.current = Date.now();
    }
    pumping.current = false;
    if (!live.current) return;
    if (next) setGallery(next);
    else setTimeout(() => void pumpRef.current(), 3100);
  };
  const pumpRef = useRef(pump);
  pumpRef.current = pump;
  useEffect(() => {
    void pumpRef.current();
  }, [gallery, layout, range, online, density]);
  layoutRef.current = { layout, years, density, level, columns, width };
  const applyAnchor = () => {
    const target = anchor.current,
      current = layoutRef.current;
    if (!target || current.density === "years" || !current.layout.step)
      return false;
    anchor.current = null;
    const offset = itemOffset(current.layout, target.month, target.index);
    if (offset === null) return false;
    const y = Math.max(
      0,
      rootTop.current + canvasTop.current + offset - target.viewportY,
    );
    positionRef.current?.scrollTo(y);
    follow(y);
    return true;
  };
  useEffect(() => {
    if (anchor.current && layout.height === canvasHeight.current)
      applyAnchor();
  }, [layout]);
  const keepPlace = (previous, previousTop) => {
    const offset = keptOffset(
      previous,
      layoutRef.current.layout,
      lastScrollY.current - rootTop.current - previousTop,
    );
    if (offset === null) return false;
    const y = rootTop.current + canvasTop.current + offset;
    if (Math.abs(y - lastScrollY.current) < 1) return false;
    positionRef.current?.scrollTo(y);
    follow(y);
    return true;
  };
  if (density === "years") shownLayout.current = null;
  const railShape = useMemo(
    () =>
      layout.sections.map((section) => `${section.month}:${section.top}`).join(","),
    [layout],
  );
  useEffect(() => {
    if (!onRail) return;
    const viewport = position?.viewport.height || 0;
    const start = rootTop.current + (density === "years" ? 0 : canvasTop.current);
    onRail({
      annual: density === "years",
      start,
      end: Math.max(start, (position?.contentSize.height || 0) - viewport),
      viewport,
      offset: () => lastScrollY.current,
      sections:
        density === "years"
          ? years
              .filter((year) => yearPositions.current.has(year.month))
              .map((year) => ({
                key: year.month,
                label: year.year,
                year: year.year,
                offset:
                  rootTop.current + yearPositions.current.get(year.month).top,
              }))
          : layout.sections.map((section) => ({
              key: section.month,
              label: railMonthLabel(section.month),
              year: datedMonth(section.month)
                ? section.month.slice(0, 4)
                : "",
              offset: start + section.top,
            })),
      scrollTo: (y) => {
        positionRef.current?.scrollTo(y);
        followRef.current(y);
        if (!scrubbing.current) return;
        scrubbing.current = Date.now();
        clearTimeout(scrubTimer.current);
        scrubTimer.current = setTimeout(() => void pumpRef.current(), 260);
      },
      scrub: (active) => {
        scrubbing.current = active ? Date.now() : 0;
        if (!active) void pumpRef.current();
      },
    });
  }, [
    onRail,
    railShape,
    density,
    years,
    measured,
    position?.contentSize.height,
    position?.viewport.height,
  ]);
  useEffect(
    () => () => {
      clearTimeout(scrubTimer.current);
      clearTimeout(followTimer.current);
      onRail?.(null);
    },
    [onRail],
  );
  const pinchResponder = useMemo(() => {
    const tracker = pinchTracker({
      lock: (active) => positionRef.current?.setGestureActive(active),
      level: () => layoutRef.current.level,
      change: (nextLevel, gesture, from) => {
        const state = layoutRef.current;
        const held = gesture.anchor || null;
        if (from === "years") {
          anchor.current = held && { ...held, index: 0 };
          setLevel("compact");
          return;
        }
        const year =
          held &&
          state.years.find((item) => item.year === held.month.slice(0, 4));
        anchor.current =
          levelColumns(nextLevel, state.columns) !== "years"
            ? held
            : year
              ? { ...held, month: year.month, index: 0 }
              : null;
        yearPositions.current.clear();
        setLevel(nextLevel);
      },
    });
    const finish = () => {
      pinch.current = null;
      suppressPressUntil.current = Date.now() + 300;
      tracker.end();
    };
    return PanResponder.create({
      onStartShouldSetPanResponderCapture: tracker.claims,
      onMoveShouldSetPanResponderCapture: tracker.claims,
      onPanResponderTerminationRequest: () => false,
      onPanResponderReject: finish,
      onPanResponderGrant: (event) => {
        const gesture = tracker.begin(event);
        if (!gesture) return;
        const touches = event.nativeEvent.touches;
        pinch.current = gesture;
        suppressPressUntil.current = Infinity;
        const pageY = (touches[0].pageY + touches[1].pageY) / 2;
        const pageX = (touches[0].pageX + touches[1].pageX) / 2;
        rootRef.current?.measureInWindow((x, top) => {
          if (pinch.current !== gesture) return;
          const localY = pageY - top;
          const state = layoutRef.current;
          if (state.density === "years") {
            const group = pinchGroup(
              state.years,
              yearPositions.current,
              localY,
            );
            if (!group) return;
            gesture.anchor = {
              month: group.month,
              index: 0,
              viewportY:
                rootTop.current +
                (yearPositions.current.get(group.month)?.top || 0) -
                lastScrollY.current,
            };
            return;
          }
          const grid = state.layout;
          const y = localY - canvasTop.current;
          const section = grid.sections[sectionAt(grid, y)];
          if (!section) return;
          const cell = pinchCell(
            section.count,
            grid.columns,
            grid.step,
            pageX - x,
            y - section.gridTop,
          );
          gesture.anchor = {
            month: section.month,
            index: cell.index,
            viewportY:
              rootTop.current +
              canvasTop.current +
              section.gridTop +
              cell.row * grid.step -
              lastScrollY.current,
          };
        });
      },
      onPanResponderMove: tracker.move,
      onPanResponderRelease: finish,
      onPanResponderTerminate: finish,
    });
  }, []);
  useEffect(() => () => positionRef.current?.setGestureActive(false), []);
  const pendingItems = useMemo(
    () => attentionFirst(mergeTimeline({ uploads: pending })),
    [pending],
  );
  const thumb = (item) =>
    savedThumbnail(thumbnails, item) ||
    (item.upload && item.upload !== "lost" ? item.uri : null);
  const shownPhoto = (item) => {
    const preview = thumb(item);
    return item.kind === "video"
      ? { ...item, poster: preview }
      : { ...item, preview };
  };
  const photos = useMemo(
    () => [...pendingItems, ...loaded].map(shownPhoto),
    [pendingItems, loaded, thumbnails],
  );
  const actions = useRef({});
  actions.current = {
    open: (item, rect) => {
      const index = photos.findIndex((photo) => photo.path === item.path);
      setViewer({
        items: photos,
        index,
        origin: rect ? { rect, path: item.path, window: Dimensions.get("window") } : undefined,
      });
    },
    press: (item, rect) => {
      if (Date.now() <= suppressPressUntil.current) return;
      if (selection.length) toggle(item);
      else actions.current.open(item, rect);
    },
    select: (item) => {
      if (Date.now() > suppressPressUntil.current) toggle(item);
    },
  };
  const focusing = useRef(null);
  const [focusTick, setFocusTick] = useState(0);
  useEffect(() => {
    if (!focus) return;
    const item = focus.path ? photos.find((photo) => photo.path === focus.path) : null;
    if (item) {
      actions.current.open(item);
      onFocused?.();
      return;
    }
    if (!focus.path && focus.month && layout.sections?.some((section) => section.month === focus.month)) {
      anchor.current = { month: focus.month, index: 0, viewportY: 0 };
      if (applyAnchor()) onFocused?.();
      return;
    }
    if (!gallery) return;
    if (focusing.current?.focus === focus) {
      if (focusing.current.done) onFocused?.();
      return;
    }
    const attempt = (focusing.current = { focus, done: false });
    if (!online && focus.path) {
      cachedGalleryItems(store, scope, volume)
        .then((items) => {
          const found = cachedMonthFocus(items, focus.path);
          if (live.current && found)
            setViewer({ items: found.items.map(shownPhoto), index: found.index });
        })
        .catch(() => {})
        .finally(() => {
          attempt.done = true;
          if (live.current) onFocused?.();
        });
      return;
    }
    if (!focus.month || !online) {
      onFocused?.();
      return;
    }
    hub
      .load(focus.month)
      .then(
        (next) => live.current && next && setGallery(next),
        () => {},
      )
      .finally(() => {
        attempt.done = true;
        if (live.current) setFocusTick((value) => value + 1);
      });
  }, [focus, photos, layout, gallery, focusTick]);
  const handlers = useRef({
    open: (item) => actions.current.open(item),
    press: (item, rect) => actions.current.press(item, rect),
    select: (item) => actions.current.select(item),
  }).current;
  const pendingParts = useMemo(
    () => pendingUploadParts(pendingItems, uploads?.summary),
    [pendingItems, uploads?.summary?.pending, uploads?.summary?.failed, uploads?.summary?.lost],
  );
  const pendingPhotos = useMemo(() => pendingItems.map(shownPhoto), [pendingItems, thumbnails]);
  const queueRef = useRef({});
  queueRef.current = { uploads, pendingPages, pendingLoaded };
  const openQueue = useRef(() => setQueue("open")).current;
  const closeQueue = useRef(() => setQueue("closing")).current;
  const pendingOpen = useRef(null);
  const leftQueue = useRef(() => {
    const item = pendingOpen.current;
    pendingOpen.current = null;
    setQueue(null);
    // iOS refuses a second modal while the sheet is still presented; the pages stay loaded until the viewer has its row.
    requestAnimationFrame(() => {
      if (item) actions.current.open(item);
      setPendingPages(1);
    });
  }).current;
  const morePending = useRef(() => {
    const { pendingPages: pages, pendingLoaded: loaded } = queueRef.current;
    if (loaded.more && loaded.pages === pages) setPendingPages(pages + 1);
  }).current;
  const openPending = useRef((item) => {
    pendingOpen.current = item;
    setQueue("closing");
  }).current;
  // A refused Retry or Dismiss reports in the folder's notice, which the sheet would cover.
  const actPending = (name) => async (id) => {
    if ((await queueRef.current.uploads?.[name]?.(id)) !== true) setQueue("closing");
  };
  const retryPending = useRef(actPending("retry")).current;
  const dismissPending = useRef(actPending("dismissLost")).current;
  useEffect(() => {
    if (queue === "open" && !pendingItems.length) setQueue("closing");
  }, [queue, pendingItems.length]);
  const leave = (action) => (item) => {
    setViewer(null);
    action(item);
  };
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const deleteRef = useRef(null);
  useEffect(() => {
    onSelection?.(
      selection.length
        ? {
            count: selection.length,
            full: selectionFull,
            clear: () => setSelection([]),
            remove: () => deleteRef.current(selectionRef.current),
          }
        : null,
    );
  }, [selection.length, selectionFull]);
  useEffect(() => () => onSelection?.(null), []);
  async function deleteItems(item) {
    const chosen = Array.isArray(item) ? item : [item];
    let confirmed = false;
    const result = await remove(item, () => {
      confirmed = true;
      for (const photo of chosen)
        deleting.current.set(photo.path, (deleting.current.get(photo.path) || 0) + 1);
      setHidden((value) => hidePhotos(value, chosen));
      setViewer((value) => viewerWithout(value, chosen));
    });
    if (confirmed)
      for (const photo of chosen) {
        const left = deleting.current.get(photo.path) - 1;
        if (left) deleting.current.set(photo.path, left);
        else deleting.current.delete(photo.path);
      }
    const pending = new Set(deleting.current.keys());
    setHidden((value) => settleHiddenPhotos(value, chosen, result || [], pending));
    if (!result) return;
    setSelection((items) =>
      items.filter((photo) => !result.some((row) => row.path === photo.path)),
    );
    for (const row of result) void hub.forget(row.path).catch(() => {});
    setViewer((value) => viewerWithout(value, result));
  }
  deleteRef.current = deleteItems;
  return (
    <View
      ref={rootRef}
      {...pinchResponder.panHandlers}
      style={s.timeline}
      accessibilityActions={[
        { name: "photos", label: "Show photos" },
        { name: "months", label: "Show months" },
        { name: "years", label: "Show years" },
      ]}
      onAccessibilityAction={(event) => {
        anchor.current = null;
        yearPositions.current.clear();
        setLevel(
          { photos: "base", months: "compact", years: "years" }[event.nativeEvent.actionName] || level,
        );
      }}
      onLayout={(event) => {
        const { y, width } = event.nativeEvent.layout;
        setWidth(width);
        // Zoom height changes can clamp scrolling before its offset event; never remeasure the unchanged root.
        if (rootLayout.current?.y === y && rootLayout.current?.width === width)
          return;
        rootLayout.current = { y, width };
        position?.measure(rootRef.current, ({ top }) => {
          rootTop.current = top;
          remeasured();
        });
      }}
    >
      {!!notice && <Text style={s.caption}>{notice}</Text>}
      {pillAt !== null && (
        <Animated.View
          pointerEvents="none"
          style={[s.levelPill, { top: pillAt, opacity: pill }]}
        >
          <Text style={s.levelPillText}>{levelName}</Text>
        </Animated.View>
      )}
      {!!memories.length && level === "base" && !!card.height && (
        <View style={s.memories}>
          <Eyebrow>On this day</Eyebrow>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.memoryRow}>
            {memories.map((memory) => {
              const text = memoryText(memory, memoryDay.day, Number(memoryDay.year));
              const cover = memoryCovers[memory.path];
              return (
              <Pressable
                key={memory.year}
                accessibilityRole="button"
                accessibilityLabel={`On this day in ${memory.year}, ${count(memory.count, "photo", "photos")}`}
                style={({ pressed }) => [s.memoryCard, { width: card.width, height: card.height }, pressed && s.pressedFade]}
                onPress={() => {
                  const month = `${memory.year}-${memoryDay.day.slice(0, 2)}`;
                  const section = layout.sections.find((item) => item.month === month);
                  if (!section) return;
                  const index = (months.get(month) || []).findIndex((item) => item.path === memory.path);
                  const offset = index >= 0 ? itemOffset(layout, month, index) : null;
                  const y =
                    rootTop.current +
                    canvasTop.current +
                    (offset === null
                      ? section.top
                      : Math.max(section.top, offset - (positionRef.current?.viewport.height || 800) / 3));
                  positionRef.current?.scrollTo(y);
                  followRef.current(y);
                  if (offset === null) return;
                  clearTimeout(foundTimer.current);
                  setFoundPath(memory.path);
                  foundTimer.current = setTimeout(() => setFoundPath(null), motion.settle);
                }}
              >
                {cover ? (
                  <Image
                    source={{ uri: cover }}
                    style={s.memoryCover}
                    resizeMode="cover"
                    resizeMethod="resize"
                    onError={() => setMemoryCovers((covers) => ({ ...covers, [memory.path]: null }))}
                  />
                ) : (
                  <View style={s.memoryCover}>
                    <MediaPlaceholder size={card.height} video={memory.kind === "video"} />
                  </View>
                )}
                <View style={s.memoryShade} />
                <Text numberOfLines={1} style={s.memoryTitle}>{text.title}</Text>
                <Text numberOfLines={1} style={s.memoryCaption}>{text.caption}</Text>
              </Pressable>
              );
            })}
          </ScrollView>
        </View>
      )}

      {!!pendingItems.length && (
        <PendingStrip
          items={pendingPhotos}
          total={uploads?.summary?.pending}
          parts={pendingParts}
          onPress={openQueue}
        />
      )}
      {!!queue && (
        <Sheet
          title="Pending uploads"
          subtitle={counted(pendingParts) ? <PendingCounts parts={pendingParts} /> : undefined}
          icon="upload"
          closing={queue === "closing"}
          onClose={closeQueue}
          onExited={leftQueue}
          onEndReached={morePending}
        >
          <View style={s.group}>
            {pendingItems.map((item, index) => (
              <PendingRow
                key={item.path}
                item={item}
                divider={index > 0}
                onOpen={openPending}
                onRetry={uploads?.retry && retryPending}
                onDismiss={uploads?.dismissLost && dismissPending}
              />
            ))}
          </View>
        </Sheet>
      )}
      {!!candidates.length &&
        density !== "years" &&
        preparing &&
        progress.waiting > 0 && (
          <StatusRow
            busy
            title="Preparing previews"
            caption={`${progress.done.toLocaleString("en")} of ${progress.total.toLocaleString("en")} ${progress.total === 1 ? "photo" : "photos"} on this phone`}
          />
        )}
      {downloading.length > 0 && density !== "years" && (
        <StatusRow {...downloadingRow(downloading, paused)} />
      )}
      {!!candidates.length &&
        density !== "years" &&
        progress.failed > 0 && (
          <StatusRow
            icon="image"
            title={`${progress.failed.toLocaleString("en")} ${progress.failed === 1 ? "preview" : "previews"} could not be made`}
            caption="The photos are on this phone."
            action={
              <Button label="Retry" icon="refresh" onPress={retryPreviews} />
            }
          />
        )}
      {!!error && linked && !sections.length && (
        <View style={s.stack}>
          <Text style={s.caption}>{error}</Text>
          <Button
            label="Retry"
            onPress={() => {
              setError("");
              setRetry((value) => value + 1);
            }}
          />
        </View>
      )}
      {density === "years" &&
        years.map((year) => (
          <GalleryYear
            key={year.year}
            year={year}
            api={api}
            connected={online}
            store={store}
            scope={scope}
            volume={volume}
            entries={entries}
            io={io}
            width={width}
            onPress={() => {
              if (Date.now() <= suppressPressUntil.current) return;
              anchor.current = {
                month: year.month,
                index: 0,
                viewportY: GALLERY_HEADER + 8,
              };
              setLevel("compact");
            }}
            onLayout={(event) => {
              const { y, height } = event.nativeEvent.layout;
              yearPositions.current.set(year.month, { top: y, height });
              if (anchor.current?.month === year.month) {
                positionRef.current?.scrollTo(
                  Math.max(0, rootTop.current + y - anchor.current.viewportY),
                );
                anchor.current = null;
              }
              setMeasured((value) => value + 1);
            }}
          />
        ))}
      {density !== "years" && !!layout.tile && !!sections.length && (
        <View
          style={[s.galleryCanvas, { height: layout.height }]}
          onLayout={(event) => {
            const { y, height } = event.nativeEvent.layout;
            const previous = shownLayout.current,
              previousTop = canvasTop.current;
            canvasTop.current = y;
            canvasHeight.current = height;
            shownLayout.current = layoutRef.current.layout;
            if (y !== previousTop) setMeasured((value) => value + 1);
            if (applyAnchor() || keepPlace(previous, previousTop)) return;
            if (y !== previousTop) remeasured();
          }}
        >
          {rows.map(({ section }) => (
            <StickyMonth
              key={`month:${section.month}`}
              month={section.month}
              top={section.top}
              height={section.height}
              start={rootTop.current + canvasTop.current}
              scrollY={position?.scrollY}
            />
          ))}
          {cells.map((cell) => {
            const item = cell.item && withNative(cell.item);
            return item ? (
              <Tile
                key={`${cell.month}:${item.path}`}
                item={item}
                size={layout.tile}
                top={cell.top}
                left={cell.left}
                uri={sharp[sharpKey(item)] || thumb(item)}
                fallback={thumb(item)}
                selected={selection.some((photo) => photo.path === item.path)}
                selecting={!!selection.length}
                found={item.path === foundPath}
                onPress={handlers.press}
                onLongPress={
                  remove && Number.isSafeInteger(item.rev)
                    ? handlers.select
                    : undefined
                }
              />
            ) : (
              <View
                key={`${cell.month}:${cell.index}`}
                style={[
                  s.photoTile,
                  s.galleryCell,
                  {
                    top: cell.top,
                    left: cell.left,
                    width: layout.tile,
                    height: layout.tile,
                  },
                ]}
              >
                <MediaPlaceholder size={layout.tile} />
              </View>
            );
          })}
        </View>
      )}
      {density !== "years" &&
        !sections.length &&
        !pendingItems.length &&
        !(error && linked) &&
        (loading || (!gallery && linked) ? (
          <Scaffold label="Loading photos" />
        ) : connected && offline ? (
          <OfflineEmpty
            icon="image"
            title="Nothing saved on this phone"
            text="You are offline. Photos from this folder appear here once they have downloaded."
            retry={() => {
              reconnect?.();
              setError("");
              setRetry((value) => value + 1);
            }}
          />
        ) : (
          <EmptyState
            icon="arca"
            title="No photos yet"
            text={
              uploads
                ? "Photos from this phone appear here as they upload."
                : "Photos added to this folder appear here."
            }
          />
        ))}
      <PhotoViewer
        items={viewer ? viewer.items.map(withNative) : photos}
        index={viewer?.index ?? null}
        origin={viewer?.origin}
        onClose={() => setViewer(null)}
        onIndexChange={(index) =>
          setViewer((value) => value && { ...value, index })
        }
        resolveLarge={(item, fallback = false) => display(item, "large", fallback)}
        info={(item) => hubPhotoInfo({ api, linked, volume, item })}
        folderName={folderName}
        paused={paused}
        resolveVideo={resolveVideo}
        history={leave(history)}
        share={leave(share)}
        deletable={!!remove && linked}
        deleteReason={linked ? undefined : HUB_ONLY_REASON}
        remove={deleteItems}
      />
    </View>
  );
}
