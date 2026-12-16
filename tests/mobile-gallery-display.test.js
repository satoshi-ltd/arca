import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { Gallery } from "../apps/mobile/src/gallery.js";
import {
  galleryDisplay,
  hidePhotos,
  nativeGallerySources,
  settleHiddenPhotos,
  viewerWithout,
} from "../apps/mobile/src/gallery-display.js";

test("replicas show only files on this phone, falling back to a local derivative, never the hub", async () => {
  const photo = {
    path: "Camera/photo.heic",
    hash: "current",
    uri: "file:replica.heic",
  };
  const calls = [];
  const options = {
    size: "large",
    localPreview: async (item, size) => {
      calls.push(`${item.uri}:${size}`);
      return "file:local.jpg";
    },
  };
  assert.equal(
    await galleryDisplay(photo, {
      ...options,
      nativeSource: async () => "content:native",
    }),
    "file:local.jpg",
  );
  assert.deepEqual(calls, ["file:replica.heic:large"]);
  const jpeg = { path: "Camera/photo.jpg", hash: "h", uri: "file:photo.jpg" };
  assert.equal(await galleryDisplay(jpeg, options), "file:photo.jpg");
  assert.equal(
    await galleryDisplay(jpeg, { ...options, fallback: true }),
    "file:local.jpg",
    "a file the viewer cannot show is decoded locally",
  );
  assert.equal(
    await galleryDisplay(
      { path: "upload:1", uri: "content:pending", upload: "pending" },
      options,
    ),
    "content:pending",
  );
  await assert.rejects(
    galleryDisplay({ path: "hub-only.jpg", hash: "h" }, options),
    /not on this phone yet/,
  );
  calls.length = 0;
  assert.equal(await galleryDisplay(jpeg, { ...options, size: "medium" }), "file:local.jpg", "a medium tile never decodes the original");
  assert.equal(
    await galleryDisplay({ path: "a.jpg", hash: "h", uri: "content:pending", upload: "pending" }, { ...options, size: "medium" }),
    "file:local.jpg",
  );
  assert.deepEqual(calls, ["file:photo.jpg:medium", "content:pending:medium"]);
});

test("native resolution uses scoped receipts, deduplicates reads and rejects changed or missing originals", async () => {
  let reads = 0;
  const store = {
    galleryNativeAsset: async (...args) => {
      reads++;
      assert.deepEqual(args, ["scope", "volume", "a.heic", "hash"]);
      return { id: "native-id", modificationTime: 10 };
    },
  };
  const item = { path: "a.heic", hash: "hash" };
  const resolver = (preview) =>
    nativeGallerySources({
      store,
      media: { preview },
      scope: "scope",
      volume: "volume",
    });
  const source = resolver(async () => ({
    uri: "content:photo",
    modificationTime: 10,
  }));
  assert.deepEqual(await Promise.all([source(item), source(item)]), [
    "content:photo",
    "content:photo",
  ]);
  assert.equal(reads, 1);
  assert.equal(
    await resolver(async () => ({
      uri: "content:edited",
      modificationTime: 11,
    }))(item),
    null,
  );
  assert.equal(
    await resolver(async () => {
      throw new Error("Permission revoked");
    })(item),
    null,
  );
  const foreign = nativeGallerySources({
    store: { galleryNativeAsset: async () => null },
    media: {
      preview: () => assert.fail("Foreign photo must not access Photos"),
    },
    scope: "s",
    volume: "v",
  });
  assert.equal(await foreign(item), null);
});

test("a failing local decode falls back to this phone's library asset, then reports the local error", async () => {
  const item = { path: "a.heic", hash: "h", uri: "file:a.heic" };
  const before = { ...item };
  const decoded = [];
  const options = {
    nativeSource: async () => "content:original",
    localPreview: async (entry) => {
      decoded.push(entry.uri);
      if (entry.uri === "file:a.heic") throw new Error("No native decoder");
      return "file:from-library.jpg";
    },
  };
  assert.equal(await galleryDisplay(item, options), "file:from-library.jpg");
  assert.deepEqual(decoded, ["file:a.heic", "content:original"]);
  await assert.rejects(
    galleryDisplay(item, { ...options, nativeSource: undefined }),
    /No native decoder/,
  );
  assert.deepEqual(item, before);
});

test("a downloaded image opens offline without consulting the native library or hub", async () => {
  const unavailable = async () => {
    throw new Error("offline");
  };
  assert.equal(
    await galleryDisplay(
      {
        path: "other-phone.jpg",
        hash: "hash",
        uri: "file:///arca/other-phone.jpg",
      },
      {
        size: "large",
        nativeSource: unavailable,
        localPreview: unavailable,
        hubPreview: unavailable,
      },
    ),
    "file:///arca/other-phone.jpg",
  );
});

test("pending uploads are one strip that opens a sheet of rows: a thumbnail, a one-line state and one action, Retry for failed, Dismiss for lost, none while uploading", () => {
  const read = (file) =>
    fs.readFileSync(new URL(`../apps/mobile/src/${file}`, import.meta.url), "utf8");
  const gallery = read("FolderGallery.jsx");
  assert.match(
    gallery,
    /\{!!pendingItems\.length && \(\s+<PendingStrip\s+items=\{pendingPhotos\}\s+total=\{uploads\?\.summary\?\.pending\}\s+parts=\{pendingParts\}\s+onPress=\{openQueue\}\s+\/>/,
    "the card is the strip alone, whatever the queue holds",
  );
  assert.match(
    gallery,
    /<Sheet\s+title="Pending uploads"\s+subtitle=\{counted\(pendingParts\) \? <PendingCounts parts=\{pendingParts\} \/> : undefined\}\s+icon="upload"\s+closing=\{queue === "closing"\}\s+onClose=\{closeQueue\}\s+onExited=\{leftQueue\}\s+onEndReached=\{morePending\}\s+>\s+<View style=\{s\.group\}>\s+\{pendingItems\.map\(\(item, index\) => \(\s+<PendingRow[\s\S]{0,160}onOpen=\{openPending\}\s+onRetry=\{uploads\?\.retry && retryPending\}\s+onDismiss=\{uploads\?\.dismissLost && dismissPending\}/,
    "the rows live in the sheet, on one grouped surface, with no footer",
  );
  assert.match(
    gallery,
    /<Pressable\s+accessibilityRole="button"\s+accessibilityLabel=\{\["Pending uploads", parts\.remaining, parts\.attention\]\.filter\(Boolean\)\.join\(", "\)\}[\s\S]{0,120}onPress=\{onPress\}\s+style=\{\(\{ pressed \}\) => \[s\.pendingUploads, pressed && s\.pressedFade\]\}/,
    "the whole card is one target named with its counts",
  );
  assert.match(gallery, /pendingStrip\(items, total, width, \{ min: g\.touchHeight \}\)/, "tiles are never smaller than the 44 dp lead slot");
  assert.match(gallery, /\{needsAttention\(item\) && <View style=\{s\.pendingDot\} \/>\}/, "only a photo that needs attention carries the dot");
  assert.match(gallery, /<View style=\{s\.pendingMore\}>\s+<Text style=\{s\.pendingMoreText\}>\{strip\.more\.label\}<\/Text>/, "the last tile counts the rest over the scrim");
  assert.match(gallery, /\{!!parts\.attention && <Text style=\{s\.errorText\}>\{parts\.attention\}<\/Text>\}/, "only the part that needs attention takes the danger ink");
  assert.match(gallery, /attentionFirst\(mergeTimeline\(\{ uploads: pending \}\)\)/);
  assert.match(gallery, /galleryPreview\(scope, volume, false, PENDING_PAGE, page \* PENDING_PAGE\)/, "the sheet pages the queue");
  assert.match(gallery, /if \(loaded\.more && loaded\.pages === pages\) setPendingPages\(pages \+ 1\);/, "one more page per reach, never two at once");
  assert.match(gallery, /if \(queue === "open" && !pendingItems\.length\) setQueue\("closing"\);/, "the sheet leaves with the queue");
  assert.match(gallery, /\{counted\(parts\) && \(\s+<Text style=\{s\.caption\}>\s+<PendingCounts parts=\{parts\} \/>/, "a queue of lost photos alone draws no counts line");
  assert.match(
    gallery,
    /const openPending = useRef\(\(item\) => \{\s+pendingOpen\.current = item;\s+setQueue\("closing"\);\s+\}\)\.current;/,
    "a thumbnail only asks the sheet to leave",
  );
  assert.match(
    gallery,
    /const leftQueue = useRef\(\(\) => \{\s+const item = pendingOpen\.current;\s+pendingOpen\.current = null;\s+setQueue\(null\);[\s\S]{0,140}requestAnimationFrame\(\(\) => \{\s+if \(item\) actions\.current\.open\(item\);\s+setPendingPages\(1\);\s+\}\);/,
    "the viewer opens once the sheet has left, never while its modal is still presented",
  );
  assert.match(
    gallery,
    /if \(!pendingPreviews\.has\(row\.id\)\) pendingPreviews\.set\(row\.id, await uploads\.media\.preview\(row\.id\)\);/,
    "an accepted upload reloads the queue without asking the library for every row again",
  );
  assert.match(gallery, /if \(active\) setPendingLoaded\(\{ pages: pendingPages, more: true \}\);/, "a failed page can be asked for again");
  assert.match(gallery, /if \(\(await queueRef\.current\.uploads\?\.\[name\]\?\.\(id\)\) !== true\) setQueue\("closing"\);/, "a refused action closes the sheet so the folder's notice shows");
  assert.match(read("App.jsx"), /await work\(\);\s+if \(options\.success\) setSuccess\(options\.success\);\s+return true;/, "run tells its caller the action went through");
  assert.match(
    read("components.jsx"),
    /if \(contentOffset\.y \+ layoutMeasurement\.height >= contentSize\.height - SHEET_END_REACH\)\s+onEndReached\(\);/,
  );
  const theme = read("theme.js");
  assert.match(theme, /pendingDot: \{[^}]*width: 12,\s+height: 12,[^}]*borderWidth: 2,\s+borderColor: c\.surface,\s+backgroundColor: c\.dangerFill,/, "an 8 dp danger dot inside a 2 dp surface ring");
  assert.match(theme, /pendingMore: \{[^}]*backgroundColor: c\.mediaScrim,/);
  assert.match(theme, /pendingMoreText: \{[^}]*fontSize: g\.pillFont,[^}]*fontVariant: \["tabular-nums"\],/);
  assert.match(theme, /pendingTile: \{\s+borderRadius: r\.small,/);
  assert.match(gallery, /lost \? "No longer on this phone" : failed \? item\.reason : "Uploading"/);
  assert.match(gallery, /lost && onDismiss \? \["Dismiss", onDismiss\] : failed && onRetry \? \["Retry", onRetry\] : null/);
  assert.match(gallery, /\[s\.caption, failed && s\.errorText\]/, "only a failed state is red");
  assert.doesNotMatch(gallery, /pendingUploadStrip|Dismiss \{lostCount\}|Pick \{lostCount/, "the strip and the header Dismiss are gone");
  assert.match(gallery, /hitSlop=\{\{ top: 11, bottom: 11, left: 8, right: 8 \}\}/, "the link keeps a 44 dp target");
  assert.match(gallery, /item\.uri && !lost \?/, "a lost row never loads its missing file");
  assert.match(read("PhotoViewer.jsx"), /lost: "No longer on this phone"/, "the viewer names a lost photo instead of calling it Uploading");
  const app = read("App.jsx");
  assert.match(app, /dismissLost: \(id\) =>\s+run\(\(\) => engine\.current\.gallery\.dismissLost\(folder\.id, id\)\)/);
  assert.match(app, /retry: \(id\) =>\s+run\(async \(\) => \{\s+await engine\.current\.gallery\.retryUpload\(folder\.id, id\);\s+startSync\(\);/);
});

test("a failed Add photos whose picks are journaled retries by syncing, not by reopening the picker", () => {
  const app = fs.readFileSync(new URL("../apps/mobile/src/App.jsx", import.meta.url), "utf8");
  assert.match(
    app,
    /retryAction\.current = e\.journaled\s+\? \(\) => \{\s+if \(engine\.current\?\.paused\) return;\s+setError\(""\);\s+startSync\(\);\s+\}\s+: \(\) => run\(work, options\);/,
  );
});

test("Photo uploads lets the user tick any number of albums and summarizes the choice", () => {
  const read = (file) =>
    fs.readFileSync(new URL(`../apps/mobile/src/${file}`, import.meta.url), "utf8");
  const setup = read("GallerySource.jsx");
  assert.match(setup, /const \[albums, setAlbums\] = useState\(sourceAlbums\(source\)\)/);
  assert.match(setup, /Choose albums/);
  assert.match(setup, /selected=\{albums\.some\(\(held\) => held\.id === a\.id\)\}/);
  assert.match(setup, /onPress=\{\(\) => toggle\(\{ id: a\.id, title: a\.title \}\)\}/, "an album is ticked or cleared without leaving the list");
  assert.match(setup, /selected=\{!albums\.length\}[\s\S]{0,160}onPress=\{\(\) => setAlbums\(\[\]\)\}/, "All photos clears the selection");
  assert.match(setup, /count\(albums\.length, "album", "albums"\)/);
  assert.match(setup, /onPress=\{\(\) => enable\(\{ albums, videos \}, \{ count: libraryCount, limited \}\)\}/);
  assert.doesNotMatch(setup, /albumId: album\?\.id/, "the single-album save is gone");
  assert.match(setup, /description="Unavailable"[\s\S]{0,120}onPress=\{\(\) => toggle\(held\)\}/, "a selected album that is gone can be unticked");
  assert.match(read("App.jsx"), /Object\.keys\(galleryConfig\(f\)\.cursors \|\| \{\}\)\.length/, "the folder status reads the per-album cursors");
});

test("under limited photo access Photo uploads offers Open settings below the warning and reloads when the person returns", () => {
  const read = (file) =>
    fs.readFileSync(new URL(`../apps/mobile/src/${file}`, import.meta.url), "utf8");
  const setup = read("GallerySource.jsx");
  assert.match(setup, /\{limited && \(\s+<>\s+<InlineMessage tone="warning">\s+Limited photo access: only selected photos are accessible\.\s+<\/InlineMessage>\s+<Button label="Open settings" onPress=\{\(\) => gallery\.media\.allowMore\(\)\.catch\(\(\) => \{\}\)\} \/>/);
  assert.doesNotMatch(setup, /Allow\s+more in system settings/);
  assert.match(setup, /if \(!limited\) return;\s+let timer;\s+const refresh = \(\) => \{\s+clearTimeout\(timer\);\s+timer = setTimeout\(\(\) => reload\.current\(undefined, false\), 500\);\s+\};\s+const app = AppState\.addEventListener\("change", \(state\) => state === "active" && refresh\(\)\);\s+const library = gallery\.media\.changes\(refresh\);/, "returning from settings or the system picker reloads the count, debounced and without asking again");
  assert.match(setup, /clearTimeout\(timer\);\s+app\.remove\(\);\s+library\.remove\(\);/);
  assert.match(setup, /const next = await gallery\.options\(includeVideos, request\);\s+if \(id !== loads\.current\) return;/, "a superseded load never lands");
  assert.match(setup, /if \(id !== loads\.current\) return;\s+const refused = error\.code === "PHOTO_PERMISSION";[\s\S]{0,120}if \(refused\) setOptions\(null\);/, "access refused on return leaves only the refused state");
  assert.match(setup, /const reload = useRef\(load\);\s+reload\.current = load;/);
  const media = read("media-library.js");
  assert.match(media, /allowMore: \(\) =>\s+Platform\.OS === "ios"\s+\? MediaLibrary\.presentPermissionsPickerAsync\(\)\s+: Linking\.openSettings\(\),/, "iPhone opens the system photo selection, Android the app settings");
  assert.match(media, /changes: \(listener\) => MediaLibrary\.addListener\(listener\),/);
  assert.match(media, /sortBy: \[\[source\.recent \? "modificationTime" : "creationTime", false\]\],/, "a quick pass reads the most recently changed first, so a photo without a capture date is seen");
});

test("refreshing Photo uploads only reads the photo permission, so Android never reopens its picker in a loop", async () => {
  const asked = [];
  const media = {
    permission: async (videos, request) => {
      asked.push(request);
      return { granted: false, accessPrivileges: "limited" };
    },
    albums: async () => [],
  };
  const gallery = new Gallery({}, media);
  await gallery.options(false, false);
  await gallery.options(true);
  assert.deepEqual(asked, [false, true]);
});

test("a confirmed delete hides photos at once, keeps only what the hub deleted and never un-hides a photo another delete still holds", () => {
  const a = { path: "a.jpg", rev: 3 },
    b = { path: "b.jpg", rev: 5 },
    c = { path: "c.jpg", rev: 7 };
  const hidden = hidePhotos(new Map(), [a, b]);
  assert.deepEqual([...hidden], [["a.jpg", 3], ["b.jpg", 5]]);
  const partial = settleHiddenPhotos(hidden, [a, b], [{ path: "a.jpg", rev: 4 }], new Set());
  assert.deepEqual([...partial], [["a.jpg", 4]], "the hub's tombstone replaces the hide and the refused photo comes back");
  const paired = settleHiddenPhotos(hidden, [a], [{ path: "a.jpg", rev: 4 }, { path: "a.mov", rev: 2 }], new Set());
  assert.equal(paired.get("a.mov"), 2, "a paired resource the hub deleted with it is hidden too");
  const failed = settleHiddenPhotos(hidePhotos(new Map(), [c]), [c], [], new Set());
  assert.equal(failed.size, 0);
  const overlapping = settleHiddenPhotos(hidePhotos(new Map(), [c]), [c], [], new Set(["c.jpg"]));
  assert.deepEqual([...overlapping], [["c.jpg", 7]], "a second delete that was cancelled leaves the first one's hide");
  const newer = settleHiddenPhotos(new Map([["a.jpg", 9]]), [a], [], new Set());
  assert.deepEqual([...newer], [["a.jpg", 9]], "a hide from a later version is not touched");
  assert.deepEqual(viewerWithout({ items: [a, b, c], index: 2 }, [c]), { items: [a, b], index: 1 });
  assert.equal(viewerWithout({ items: [a], index: 0 }, [a]), null);
  assert.equal(viewerWithout(null, [a]), null);
});
