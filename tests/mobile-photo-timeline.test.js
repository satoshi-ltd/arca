import fs from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import {
  dateLabel,
  mediaDate,
  mergeTimeline,
  monthLabel,
} from "../apps/mobile/src/gallery-timeline.js";
import {
  clampOffset,
  clampScale,
  toggleZoom,
  zoomAround,
} from "../apps/mobile/src/viewer-gestures.js";
import { folderIgnored, hubGallery, hubPhotoInfo, localGallery, withLocalOnly } from "../apps/mobile/src/hub-gallery.js";
import {
  galleryLayout,
  galleryWindow,
  itemOffset,
  keptOffset,
  neededMonth,
  scrubYears,
  sectionAt,
} from "../apps/mobile/src/gallery-layout.js";
import { prepareThumbnails } from "../apps/mobile/src/thumbnail-cache.js";
import { galleryDate, mediaKind } from "../packages/core/gallery-date.js";

test("the saved gallery index never waits behind a hub read that hangs, and every hub read has a deadline", async () => {
  const seen = [];
  let release;
  const hung = new Promise((resolve) => {
    release = resolve;
  });
  const api = (route, body, options) => {
    seen.push([route.split("?")[0], options?.timeout]);
    return hung;
  };
  const saved = { timeline: [{ month: "2026-09", count: 1 }], undated: 0, undatedRev: 0, total: 1, months: { "2026-09": { items: [{ path: "a.jpg", hash: "a", date: "2026-09-01" }], fresh: 1, complete: true, next: null } } };
  const gallery = hubGallery({ api, store: { get: async () => saved, set: async () => {} }, scope: "s", volume: "v" });
  const refreshing = gallery.refresh();
  const cached = await Promise.race([gallery.cached(), new Promise((resolve) => setTimeout(() => resolve("waited"), 200))]);
  assert.notEqual(cached, "waited", "the saved index answers while a refresh hangs");
  assert.equal(cached.total, 1);
  void hubPhotoInfo({ api, linked: true, volume: "v", item: { path: "a.jpg", hash: "a" } }).catch(() => {});
  assert.deepEqual(seen, [["/v1/gallery", 8000], ["/v1/gallery/info", 8000]]);
  release({ items: [], timeline: [], undated: 0 });
  await refreshing.catch(() => {});
});

test("timeline orders newest first from hub dates, fills local copies and leads with pending uploads", () => {
  const index = [
    {
      path: "Machine-a/2026/09/IMG_1.jpg",
      hash: "h1",
      size: 10,
      date: "2026-09-20T10:00:00",
      kind: "image",
    },
    {
      path: "Machine-b/2026/08/clip.mov",
      hash: "h2",
      size: 20,
      date: "2026-08-02",
      kind: "video",
    },
    { path: "notes.txt", hash: "h3", size: 1, date: "2026-09-21" },
  ];
  const entries = [
    {
      path: "Machine-a/2026/09/IMG_1.jpg",
      uri: "file:///a.jpg",
      size: 10,
      mtime: 5,
    },
    {
      path: "Machine-b/2026/09/IMG_20260915_120000.jpg",
      uri: "file:///b.jpg",
      size: 7,
      mtime: 9,
    },
    { path: "album", directory: true },
    { path: "readme.md", uri: "file:///r.md", size: 3 },
    {
      path: "loose.png",
      uri: "file:///c.png",
      size: 4,
      mtime: Date.UTC(2025, 0, 2),
    },
  ];
  const uploads = [
    {
      id: "u1",
      state: "uploading",
      uri: "file:///u1.jpg",
      creationTime: 1,
      name: "one.jpg",
    },
    { id: "u2", state: "failed", uri: null, creationTime: 2, video: true },
    { id: "u3", state: "accepted", uri: "file:///u3.jpg", creationTime: 3 },
  ];
  const items = mergeTimeline({ index, entries, uploads });
  assert.deepEqual(
    items.map((item) => item.path),
    [
      "upload:u2",
      "upload:u1",
      "Machine-a/2026/09/IMG_1.jpg",
      "Machine-b/2026/09/IMG_20260915_120000.jpg",
      "Machine-b/2026/08/clip.mov",
      "loose.png",
    ],
  );
  assert.equal(items[0].upload, "failed");
  assert.equal(items[0].kind, "video");
  assert.equal(items[2].uri, "file:///a.jpg");
  assert.equal(items[2].hash, "h1");
  assert.equal(items[2].signature, "10:5");
  assert.equal(items[3].date, "2026-09-15");
  assert.equal(items[4].uri, null);
  assert.equal(items[4].signature, "h2");
  assert.equal(items[5].date, "2025-01-02");
  assert.equal(items[4].kind, "video");
  assert.deepEqual(mergeTimeline({}), []);
  assert.equal(mediaDate("Machine-ab12/2024/03/x.jpg"), "2024-03");
  assert.equal(mediaDate("x.jpg"), null);
});

test("folder sizes read naturally for one file, many files and no count yet", async () => {
  const { folderSize } = await import("../apps/mobile/src/format.js");
  assert.equal(folderSize({ files: 1, bytes: 512 }), "1\u00a0file ·\u00a0512\u00a0B");
  assert.equal(folderSize({ files: 3598, bytes: 27946137488 }), "3,598\u00a0files ·\u00a026.0\u00a0GB");
  assert.equal(folderSize({ files: null, bytes: null }), "Not counted yet");
  assert.equal(folderSize({}), "Not counted yet");
});

test("month and date labels stay readable for undated photos", () => {
  assert.equal(monthLabel("2026-09"), "September 2026");
  assert.equal(monthLabel("undated"), "Date unknown");
  assert.equal(dateLabel("2026-08"), "August 2026");
  assert.match(dateLabel("2026-09-15"), /Sep 15, 2026/);
  assert.match(dateLabel("2026-09-15T10:12:00"), /Sep 15, 2026/);
  assert.match(dateLabel("2026-09-15T10:12:00"), /10:12/);
  assert.equal(dateLabel(""), "");
  assert.equal(dateLabel("garbage"), "");
});

test("shared gallery date and media kind match the hub", () => {
  assert.equal(mediaKind("a/b.HEIC"), "image");
  assert.equal(mediaKind("clip.webm"), "video");
  assert.equal(mediaKind("notes.txt"), null);
  assert.equal(mediaKind(".hidden"), null);
  assert.deepEqual(galleryDate("x.jpg", "2026-01-01T00:00:00", "added"), {
    date: "2026-01-01T00:00:00",
    source: "metadata",
  });
  assert.deepEqual(galleryDate("Screenshot_2026-02-30.png", null, "2026-04-02T10:00:00.000Z"), {
    date: "2026-04-02T10:00:00.000Z",
    source: "date added",
  });
  for (const epoch of ["1970-01-01T00:00:00", "1970-01-01T00:00:00.000Z", "1969-12-31T23:00:00", "0000-00-00T00:00:00", "garbage"])
    assert.deepEqual(galleryDate("x.jpg", epoch, "2026-04-02T10:00:00.000Z"), {
      date: "2026-04-02T10:00:00.000Z",
      source: "date added",
    }, `${epoch} is a missing capture date`);
  assert.deepEqual(galleryDate("x.jpg", "1970-01-01T00:00:00", "2026-04-02T10:00:00.000Z", "1970-01-01T00:00:00.000Z"), {
    date: "2026-04-02T10:00:00.000Z",
    source: "date added",
  }, "an epoch file date is missing too");
  assert.deepEqual(galleryDate("x.jpg", null, "1970-01-01"), { date: null, source: null }, "an epoch modification time leaves the photo undated");
  assert.deepEqual(galleryDate("x.jpg", null, null), { date: null, source: null }, "an undated photo names no date source");
  assert.deepEqual(galleryDate("x.jpg", "1971-01-01T00:00:00", null).source, "metadata");
  assert.deepEqual(galleryDate("PXL_20260301_1.jpg", null, null), {
    date: "2026-03-01",
    source: "filename",
  });
});

test("viewer zoom keeps the focal point fixed and clamps offsets to the page", () => {
  const viewport = { width: 400, height: 800 };
  assert.equal(clampScale(0.5), 1);
  assert.equal(clampScale(9), 4);
  const zoomed = zoomAround(
    { scale: 1, x: 0, y: 0 },
    2,
    { x: 100, y: -200 },
    viewport,
  );
  assert.equal(zoomed.scale, 2);
  const content = (state, focal) => ({
    x: (focal.x - state.x) / state.scale,
    y: (focal.y - state.y) / state.scale,
  });
  assert.deepEqual(content(zoomed, { x: 100, y: -200 }), { x: 100, y: -200 });
  assert.deepEqual(clampOffset({ x: 500, y: -900 }, 2, viewport), {
    x: 200,
    y: -400,
  });
  assert.deepEqual(clampOffset({ x: 30, y: 30 }, 1, viewport), { x: 0, y: 0 });
  const doubled = toggleZoom(
    { scale: 1, x: 0, y: 0 },
    { x: 0, y: 0 },
    viewport,
  );
  assert.equal(doubled.scale, 2.5);
  assert.deepEqual(toggleZoom(doubled, { x: 50, y: 50 }, viewport), {
    scale: 1,
    x: 0,
    y: 0,
  });
});

function fakeHub(rows, size = 3) {
  const calls = [];
  let inflight = 0;
  const cursor = (row) => `${row.date || "!"}|${row.path}`;
  const api = async (route) => {
    const query = new URL("http://hub" + route).searchParams;
    calls.push(Object.fromEntries(query));
    inflight++;
    api.overlap = Math.max(api.overlap || 0, inflight);
    await new Promise((resolve) => setTimeout(resolve, 1));
    inflight--;
    if (api.fail) throw new TypeError("Network request failed");
    const after =
      query.get("after") || (query.get("month") ? `${query.get("month")}~` : "");
    const list = [...rows]
      .sort((a, b) => (cursor(a) < cursor(b) ? 1 : -1))
      .filter((row) => !after || cursor(row) < after);
    const page = list.slice(0, size);
    const months = new Map();
    for (const row of rows)
      if (row.date) {
        const month = months.get(row.date.slice(0, 7)) || { count: 0, rev: 0 };
        months.set(row.date.slice(0, 7), { count: month.count + 1, rev: Math.max(month.rev, row.rev || 0) });
      }
    return {
      items: page.map((row) => ({ kind: "image", size: 1, ...row })),
      undated: {
        count: rows.filter((row) => !row.date).length,
        videos: 0,
        rev: Math.max(0, ...rows.filter((row) => !row.date).map((row) => row.rev || 0)),
      },
      next: list.length > size ? cursor(page[page.length - 1]) : null,
      timeline: [...months]
        .map(([month, value]) => ({ month, ...value }))
        .sort((a, b) => b.month.localeCompare(a.month)),
    };
  };
  return { api, calls };
}
function memoryStore() {
  const saved = {};
  return {
    saved,
    get: async (key, fallback) => saved[key] ?? fallback,
    set: async (key, value) => {
      saved[key] = value;
    },
  };
}
const paths = (entry) => entry.items.map((item) => item.path);

test("the first page fills the newest months and a month continues from its own cursor", async () => {
  const rows = [
    { path: "u.jpg", hash: "u", date: null },
    { path: "a.jpg", hash: "a", date: "2026-09-03", rev: 9 },
    { path: "b.jpg", hash: "b", date: "2026-09-02" },
    { path: "c.jpg", hash: "c", date: "2026-09-01" },
    { path: "d.jpg", hash: "d", date: "2026-08-15" },
  ];
  const { api, calls } = fakeHub(rows);
  const store = memoryStore();
  const gallery = hubGallery({ api, store, scope: "s", volume: "v" });
  assert.equal(await gallery.cached(), null);
  const first = await gallery.refresh();
  assert.deepEqual(calls[0], { volume: "v" });
  assert.equal(first.total, 5, "the undated photo counts in the total");
  assert.equal(first.undated, 1);
  assert.equal(first.months.undated, undefined, "undated photos page after every dated month");
  assert.deepEqual(paths(first.months["2026-09"]), ["a.jpg", "b.jpg", "c.jpg"]);
  assert.equal(first.months["2026-09"].complete, false);
  assert.equal(first.months["2026-09"].items[0].rev, 9);
  assert.equal(first.months["2026-08"], undefined);
  const more = await gallery.load("2026-09");
  assert.deepEqual(calls[1], { volume: "v", after: "2026-09-01|c.jpg" });
  assert.deepEqual(paths(more.months["2026-09"]), ["a.jpg", "b.jpg", "c.jpg"]);
  assert.equal(more.months["2026-09"].complete, true);
  assert.deepEqual(paths(more.months["2026-08"]), ["d.jpg"]);
  assert.equal(more.months["2026-08"].complete, true);
  assert.deepEqual(paths(more.months.undated), ["u.jpg"]);
  assert.equal(more.months.undated.complete, true);
  assert.equal(await gallery.load("2026-09"), more);
  assert.equal(calls.length, 2);
  const reopened = hubGallery({ api, store, scope: "s", volume: "v" });
  const cached = await reopened.cached();
  assert.deepEqual(paths(cached.months["2026-08"]), ["d.jpg"]);
  assert.equal(cached.total, 5, "the saved gallery keeps the undated count");
  const forgotten = await reopened.forget("u.jpg");
  assert.equal(forgotten.undated, 0);
  assert.equal(forgotten.total, 4);
});

test("undated photos load from their own top below every dated month", async () => {
  const rows = [
    ...Array.from({ length: 4 }, (_, n) => ({ path: `d-${n}.jpg`, date: `2026-09-0${n + 1}` })),
    { path: "u-a.jpg", date: null },
    { path: "u-b.jpg", date: null },
  ];
  const { api, calls } = fakeHub(rows, 3);
  const gallery = hubGallery({ api, store: memoryStore(), scope: "s", volume: "v" });
  const first = await gallery.refresh();
  assert.deepEqual(paths(first.months["2026-09"]), ["d-3.jpg", "d-2.jpg", "d-1.jpg"]);
  assert.equal(first.months.undated, undefined);
  const undated = await gallery.load("undated");
  assert.deepEqual(calls.at(-1), { volume: "v", after: "!~" });
  assert.deepEqual(paths(undated.months.undated), ["u-b.jpg", "u-a.jpg"]);
  assert.equal(undated.months.undated.complete, true);
  assert.deepEqual(paths(undated.months["2026-09"]), ["d-3.jpg", "d-2.jpg", "d-1.jpg"], "an undated page claims no dated month");
  assert.equal(undated.months["2026-09"].complete, false);
});

test("a gallery saved before undated photos were counted loads, forgets and refreshes to the right total", async () => {
  const rows = [
    { path: "a.jpg", date: "2026-09-03" },
    { path: "u.jpg", date: null },
  ];
  const old = {
    timeline: [{ month: "2026-09", count: 1 }],
    total: 1,
    months: { undated: { items: [{ path: "u.jpg", date: null }], fresh: 1, complete: true, next: null } },
  };
  const { api } = fakeHub(rows);
  const loaded = hubGallery({ api, store: { get: async () => old, set: async () => {} }, scope: "s", volume: "v" });
  assert.equal((await loaded.cached()).undated, 0);
  assert.equal((await loaded.refresh()).total, 2, "refresh repairs the total");
  const early = hubGallery({ api, store: { get: async () => old, set: async () => {} }, scope: "s", volume: "v" });
  const forgotten = await early.forget("u.jpg");
  assert.equal(forgotten.undated, 0);
  assert.equal(forgotten.total, 0);
  assert.equal((await early.forget("u.jpg")).total, 0, "forgetting twice changes nothing");
  const bare = { items: [], next: null, timeline: [{ month: "2026-09", count: 1 }] };
  const silent = hubGallery({ api: async () => bare, store: memoryStore(), scope: "s", volume: "v" });
  const state = await silent.refresh();
  assert.equal(state.undated, 0);
  assert.equal(state.total, 1, "a hub that omits undated adds nothing");
});

test("a hub that gains an undated photo raises the total without a month changing", async () => {
  const rows = [{ path: "a.jpg", date: "2026-09-03" }];
  const { api } = fakeHub(rows);
  const gallery = hubGallery({ api, store: memoryStore(), scope: "s", volume: "v" });
  assert.equal((await gallery.refresh()).total, 1);
  rows.push({ path: "u.jpg", date: null });
  const after = await gallery.refresh();
  assert.equal(after.undated, 1);
  assert.equal(after.total, 2);
});

test("photos only on the phone without a date count in the local total", () => {
  const hub = { timeline: [], undated: 1, total: 1, months: {}, indexing: false };
  const merged = withLocalOnly(hub, [{ path: "x.jpg", size: 1 }], new Set());
  assert.equal(merged.undated, 2);
  assert.equal(merged.total, 2);
});

test("an old month loads from its own top without claiming the newer months", async () => {
  const rows = [
    ...Array.from({ length: 5 }, (_, n) => ({ path: `new-${n}.jpg`, date: "2026-09-10" })),
    { path: "old.jpg", date: "2014-05-01" },
  ];
  const { api, calls } = fakeHub(rows);
  const gallery = hubGallery({ api, store: memoryStore(), scope: "s", volume: "v" });
  const state = await gallery.load("2014-05");
  assert.deepEqual(calls, [{ volume: "v", month: "2014-05" }]);
  assert.deepEqual(paths(state.months["2014-05"]), ["old.jpg"]);
  assert.equal(state.months["2014-05"].complete, true);
  assert.equal(state.months["2026-09"], undefined);
  assert.deepEqual(state.months.undated, { items: [], fresh: 0, complete: true, next: null }, "the last page proves nothing undated sits below it");
  await assert.rejects(gallery.load("2014-99"), /Invalid gallery month/);
});

test("a month whose count changes reloads while unchanged months keep their rows", async () => {
  const rows = [
    { path: "a.jpg", date: "2026-09-03" },
    { path: "b.jpg", date: "2026-08-03" },
    { path: "c.jpg", date: "2026-08-02" },
  ];
  const { api } = fakeHub(rows, 2);
  const gallery = hubGallery({ api, store: memoryStore(), scope: "s", volume: "v" });
  const before = await gallery.refresh();
  assert.equal(await gallery.refresh(), before);
  rows.push({ path: "d.jpg", date: "2026-08-01" });
  const after = await gallery.refresh();
  assert.equal(after.months["2026-09"], before.months["2026-09"]);
  assert.deepEqual(paths(after.months["2026-08"]), ["b.jpg"]);
  assert.equal(after.months["2026-08"].complete, false);
  const reloaded = await gallery.load("2026-08");
  assert.deepEqual(paths(reloaded.months["2026-08"]), ["b.jpg", "c.jpg", "d.jpg"]);
  assert.equal(reloaded.months["2026-08"].complete, true);
});

test("a continuation into a month that changed restarts it from its new top", async () => {
  const rows = Array.from({ length: 5 }, (_, n) => ({
    path: `${n}.jpg`,
    date: `2026-09-0${5 - n}`,
  }));
  const { api, calls } = fakeHub(rows);
  const gallery = hubGallery({ api, store: memoryStore(), scope: "s", volume: "v" });
  await gallery.refresh();
  rows.push({ path: "newest.jpg", date: "2026-09-09" });
  const discarded = await gallery.load("2026-09");
  assert.deepEqual(paths(discarded.months["2026-09"]), ["0.jpg", "1.jpg", "2.jpg"], "stale rows stay visible");
  assert.equal(discarded.months["2026-09"].fresh, 0);
  const restarted = await gallery.load("2026-09");
  assert.deepEqual(calls.at(-1), { volume: "v", month: "2026-09" });
  assert.deepEqual(paths(restarted.months["2026-09"]), ["newest.jpg", "0.jpg", "1.jpg", "2.jpg"]);
  assert.equal(restarted.months["2026-09"].fresh, 3, "the unverified tail stays visible after the fresh prefix");
});

test("a page replaces edited, deleted and renamed rows across the range it covers", async () => {
  const rows = [
    { path: "a.jpg", hash: "h1", rev: 1, date: "2026-09-03" },
    { path: "b.jpg", hash: "h2", rev: 2, date: "2026-09-02" },
    { path: "u.jpg", hash: "u1", rev: 3, date: null },
  ];
  const { api } = fakeHub(rows, 10);
  const gallery = hubGallery({ api, store: memoryStore(), scope: "s", volume: "v" });
  await gallery.refresh();
  rows[0] = { path: "a.jpg", hash: "h9", rev: 9, date: "2026-09-03" };
  rows[1] = { path: "c.jpg", hash: "h3", rev: 10, date: "2026-09-01" };
  rows.pop();
  const state = await gallery.refresh();
  assert.deepEqual(
    state.months["2026-09"].items.map((item) => [item.path, item.hash, item.rev]),
    [
      ["a.jpg", "h9", 9],
      ["c.jpg", "h3", 10],
    ],
  );
  assert.deepEqual(state.months.undated.items, []);
});

test("a changed month deeper than the first page stays visible until its fresh rows arrive", async () => {
  const rows = [
    { path: "new.jpg", rev: 1, date: "2026-09-03" },
    { path: "old-a.jpg", hash: "h1", rev: 2, date: "2019-05-03" },
    { path: "old-b.jpg", rev: 3, date: "2019-05-02" },
  ];
  const { api } = fakeHub(rows, 1);
  const gallery = hubGallery({ api, store: memoryStore(), scope: "s", volume: "v" });
  await gallery.refresh();
  await gallery.load("2019-05");
  const before = await gallery.load("2019-05");
  assert.equal(before.months["2019-05"].complete, true);
  rows[1] = { path: "old-a.jpg", hash: "h7", rev: 7, date: "2019-05-03" };
  const stale = await gallery.refresh();
  assert.deepEqual(paths(stale.months["2019-05"]), ["old-a.jpg", "old-b.jpg"]);
  assert.equal(stale.months["2019-05"].fresh, 0);
  assert.equal(stale.months["2019-05"].complete, false);
  const fresh = await gallery.load("2019-05");
  assert.deepEqual(
    fresh.months["2019-05"].items.map((item) => [item.path, item.hash]),
    [
      ["old-a.jpg", "h7"],
      ["old-b.jpg", undefined],
    ],
  );
  assert.equal(fresh.months["2019-05"].fresh, 1);
});

test("an unchanged refresh keeps a fully loaded newest month and the same state", async () => {
  const rows = Array.from({ length: 130 }, (_, n) => ({
    path: `${String(n).padStart(3, "0")}.jpg`,
    rev: n + 1,
    date: "2026-09-01",
  }));
  const { api, calls } = fakeHub(rows, 60);
  const gallery = hubGallery({ api, store: memoryStore(), scope: "s", volume: "v" });
  await gallery.refresh();
  await gallery.load("2026-09");
  const loaded = await gallery.load("2026-09");
  assert.equal(loaded.months["2026-09"].fresh, 130);
  assert.equal(loaded.months["2026-09"].complete, true);
  const requests = calls.length;
  assert.equal(await gallery.refresh(), loaded);
  assert.equal(calls.length, requests + 1, "a refresh reads one page");
});

test("the offline cache keeps a bounded prefix that resumes from its last kept row", async () => {
  const rows = Array.from({ length: 700 }, (_, n) => ({
    path: `${String(n).padStart(3, "0")}.jpg`,
    date: "2026-09-01",
  }));
  const { api, calls } = fakeHub(rows, 1000);
  const store = memoryStore();
  const gallery = hubGallery({ api, store, scope: "s", volume: "v" });
  assert.equal((await gallery.refresh()).months["2026-09"].items.length, 700);
  const reopened = hubGallery({ api, store, scope: "s", volume: "v" });
  const cached = (await reopened.cached()).months["2026-09"];
  assert.equal(cached.items.length, 600);
  assert.equal(cached.complete, false);
  const complete = await reopened.load("2026-09");
  assert.deepEqual(calls.at(-1), { volume: "v", after: `2026-09-01|${cached.items[599].path}` });
  assert.equal(new Set(paths(complete.months["2026-09"])).size, 700);
  assert.equal(complete.months["2026-09"].complete, true);
});

test("revisions survive the offline cache and forgetting a photo shrinks its month", async () => {
  const rows = [{ path: "phone/a.heic", hash: "cached", rev: 42, date: "2026-09-01" }];
  const { api } = fakeHub(rows);
  const store = memoryStore();
  const gallery = hubGallery({ api, store, scope: "s", volume: "v" });
  await gallery.refresh();
  const reopened = hubGallery({ api, store, scope: "s", volume: "v" });
  assert.equal((await reopened.cached()).months["2026-09"].items[0].rev, 42);
  const forgotten = await gallery.forget("phone/a.heic");
  assert.deepEqual(forgotten.months["2026-09"].items, []);
  assert.deepEqual(forgotten.timeline, []);
  assert.equal(forgotten.total, 0);
  const afterDeletion = hubGallery({ api, store, scope: "s", volume: "v" });
  assert.deepEqual((await afterDeletion.cached()).timeline, []);
});

test("loads and refreshes never overlap and a failing hub keeps the cached gallery", async () => {
  const rows = Array.from({ length: 7 }, (_, n) => ({ path: `${n}.jpg`, date: "2026-09-01" }));
  const { api } = fakeHub(rows);
  const store = memoryStore();
  const gallery = hubGallery({ api, store, scope: "s", volume: "v" });
  await Promise.all([gallery.refresh(), gallery.load("2026-09"), gallery.refresh()]);
  assert.equal(api.overlap, 1);
  api.fail = true;
  const offline = hubGallery({ api, store, scope: "s", volume: "v" });
  await assert.rejects(offline.refresh(), /Network request failed/);
  assert.ok((await offline.cached()).months["2026-09"].items.length >= 3);
});

test("without a hub index the phone's own files form a complete local gallery", () => {
  const day = (value) => Date.parse(`${value}T12:00:00Z`);
  const state = localGallery([
    { path: "a.jpg", uri: "file:a", size: 1, mtime: day("2026-09-10") },
    { path: "b.jpg", uri: "file:b", size: 1, mtime: day("2026-08-10") },
    { path: "notes.txt", size: 1, mtime: day("2026-08-10") },
    { path: "album", directory: true },
  ]);
  assert.equal(state.local, true);
  assert.deepEqual(state.timeline, [
    { month: "2026-09", count: 1, videos: 0 },
    { month: "2026-08", count: 1, videos: 0 },
  ]);
  assert.equal(state.months["2026-09"].complete, true);
  assert.equal(state.months["2026-09"].items[0].uri, "file:a");
  assert.equal(state.total, 2);
  assert.equal(state.undated, 0);
  const loose = localGallery([{ path: "untitled.jpg", uri: "file:u", size: 1 }]);
  assert.equal(loose.undated, 1);
  assert.equal(loose.total, 1);
});

test("the gallery layout places every month by its count and windows only nearby rows", () => {
  const layout = galleryLayout(
    [
      { month: "2026-09", count: 10 },
      { month: "2026-08", count: 4 },
    ],
    400,
    4,
  );
  assert.equal(layout.step, 101);
  const [september, august] = layout.sections;
  assert.equal(september.rows, 3);
  assert.equal(september.gridTop, 30);
  assert.equal(september.height, 30 + 3 * 101 - 4);
  assert.equal(august.top, september.height + 20);
  assert.equal(layout.height, august.top + august.height);
  assert.equal(sectionAt(layout, -50), 0);
  assert.equal(sectionAt(layout, august.top - 1), 0);
  assert.equal(sectionAt(layout, august.top), 1);
  assert.deepEqual(
    galleryWindow(layout, 140, 200).map(({ section, first, last }) => [
      section.month,
      first,
      last,
    ]),
    [["2026-09", 1, 1]],
  );
  assert.deepEqual(
    galleryWindow(layout, 0, layout.height).map(({ section, first, last }) => [section.month, first, last]),
    [
      ["2026-09", 0, 2],
      ["2026-08", 0, 0],
    ],
  );
  assert.equal(itemOffset(layout, "2026-08", 5), august.gridTop + 101);
  assert.equal(itemOffset(layout, "1999-01", 0), null);
  assert.deepEqual(galleryLayout([], 400, 4).height, 0);
});

test("new rows above the viewport keep the photos on screen in place", () => {
  const before = galleryLayout(
    [
      { month: "2026-09", count: 4 },
      { month: "2019-05", count: 8 },
    ],
    400,
    4,
  );
  const after = galleryLayout(
    [
      { month: "2026-09", count: 12 },
      { month: "2019-05", count: 8 },
    ],
    400,
    4,
  );
  const view = before.sections[1].top + 50;
  assert.equal(keptOffset(before, after, view), after.sections[1].top + 50);
  assert.equal(keptOffset(before, after, view) - view, 2 * 101);
  assert.equal(keptOffset(before, after, 0), null, "at the top new photos appear above");
  assert.equal(keptOffset(before, galleryLayout([{ month: "2026-09", count: 12 }], 400, 4), view), null);
  assert.equal(keptOffset(before, galleryLayout([{ month: "2019-05", count: 8 }], 400, 10), view), null);
});

test("visible months load first and complete or sufficiently loaded months are skipped", () => {
  const layout = galleryLayout(
    [
      { month: "2026-09", count: 8 },
      { month: "2026-08", count: 8 },
    ],
    400,
    4,
  );
  const august = layout.sections[1];
  const eight = Array.from({ length: 8 }, () => ({}));
  const loaded = (fresh) => ({ items: eight, fresh, complete: false });
  assert.equal(
    neededMonth(layout, { "2026-09": loaded(0) }, 0, layout.height, august.top, august.top + 50),
    "2026-08",
  );
  assert.equal(neededMonth(layout, { "2026-09": loaded(8) }, 0, layout.height, 0, 50), "2026-08");
  assert.equal(
    neededMonth(
      layout,
      { "2026-09": loaded(8), "2026-08": { items: [], fresh: 0, complete: true } },
      0,
      layout.height,
      0,
      50,
    ),
    null,
  );
  assert.equal(neededMonth(layout, { "2026-09": loaded(4) }, 0, 60, 0, 60), null);
  assert.equal(
    neededMonth(layout, { "2026-09": loaded(0) }, 0, 60, 0, 60),
    "2026-09",
    "stale rows on screen are verified again",
  );
});

test("the scrubber shows sparse years and keeps the older one when two collide", () => {
  const sections = [
    { key: "2026-09", year: "2026", offset: 100 },
    { key: "2026-01", year: "2026", offset: 300 },
    { key: "2025-06", year: "2025", offset: 310 },
    { key: "2024-02", year: "2024", offset: 320 },
    { key: "undated", year: "", offset: 900 },
    { key: "2014-05", year: "2014", offset: 1100 },
  ];
  const years = scrubYears(sections, 100, 1100, 500);
  assert.deepEqual(
    years.map((year) => year.year),
    ["2026", "2024", "2014"],
  );
  assert.equal(years[0].top, 24);
  assert.equal(years[2].top, 524);
});

test("thumbnail preparation renders only the shown slice and keeps cached items still in the timeline", async () => {
  const rendered = [];
  const io = {
    exists: async () => true,
    render: async (item) => {
      rendered.push(item.path);
      return `cache://${item.path}`;
    },
  };
  const all = [
    { path: "a.jpg", signature: "h1" },
    { path: "b.jpg", signature: "h2" },
    { path: "c.mov", signature: "h3" },
    { path: "notes.txt", signature: "h4" },
  ];
  const previous = {
    "b.jpg": { signature: "h2", uri: "cache://b.jpg" },
    "gone.jpg": { signature: "x", uri: "cache://gone" },
  };
  const next = await prepareThumbnails(
    all.slice(0, 1),
    previous,
    io,
    () => true,
    () => {},
    all,
  );
  assert.deepEqual(rendered, ["a.jpg"]);
  assert.deepEqual(Object.keys(next).sort(), ["a.jpg", "b.jpg"]);
  const posters = await prepareThumbnails(all.slice(2), {}, io);
  assert.deepEqual(Object.keys(posters), ["c.mov"]);
});

test("photo info mirrors the desktop Info panel and degrades without hub metadata", async () => {
  const { photoInfo, photoDate } =
    await import("../apps/mobile/src/photo-info.js");
  const { bytes } = await import("../apps/mobile/src/format.js");
  const item = {
    path: "Machine-a8bc/2026/08/20260830_073054-aa8d.jpg",
    size: 6800000,
    date: "2026-08-30T07:30:54",
    hash: "h1",
  };
  const meta = {
    width: 4000,
    height: 3000,
    format: "JPEG",
    make: "samsung",
    model: "Galaxy Z Fold8",
    lens: "Galaxy Z Fold8 Wide-angle lens 5.400mm f/1.80",
    aperture: 1.8,
    exposure: 1 / 871,
    iso: 25,
    focalLength: 5.4,
    captured: "2026-08-30T07:30:54",
    offset: "+07:00",
    location: { latitude: 12.5225221, longitude: 99.9820919 },
    accepted: { date: "2026-08-30T01:00:00Z", machine: "Casa", revision: 12 },
    hasHistory: true,
  };
  const info = photoInfo(item, meta, "photos-demo");
  assert.equal(info.name, "20260830_073054-aa8d.jpg");
  assert.equal(info.summary, `${bytes(6800000)} · 4000 × 3000 · 12 MP · JPEG`);
  assert.deepEqual(
    info.capture.map((row) => [row.icon, row.label, row.detail]),
    [
      ["calendar", "Taken", "UTC+07:00"],
      ["camera", "Camera", "Galaxy Z Fold8 Wide-angle lens 5.400mm f/1.80"],
    ],
  );
  assert.match(info.capture[0].value, /August 30, 2026/);
  assert.match(info.capture[0].value, /07:30/);
  assert.equal(info.capture[1].value, "samsung Galaxy Z Fold8");
  assert.deepEqual(info.metrics, [
    ["Aperture", "f/1.8"],
    ["Shutter", "1/871 s"],
    ["ISO", "25"],
    ["Focal", "5.4 mm"],
  ]);
  assert.equal(info.location.text, "12.522522, 99.982092");
  assert.equal(
    info.location.url,
    "https://maps.google.com/?q=12.522522%2C%2099.982092",
  );
  assert.equal(
    info.arca[0].value,
    "photos-demo/Machine-a8bc/2026/08/20260830_073054-aa8d.jpg",
  );
  assert.equal(info.arca[1].detail, "From Casa · rev 12");
  assert.equal(info.hasHistory, true);
  assert.equal(
    photoInfo(item, { make: "Apple", model: "Apple iPhone" }).capture[1].value,
    "Apple iPhone",
  );
  const bare = photoInfo({ path: "loose.png", size: 0, date: "2026-09" }, null);
  assert.equal(bare.summary, "");
  assert.deepEqual(
    bare.capture.map((row) => [row.label, row.value]),
    [["Date", "September 2026"]],
  );
  assert.deepEqual(bare.metrics, []);
  assert.equal(bare.location, null);
  assert.deepEqual(
    bare.arca.map((row) => row.value),
    ["loose.png"],
  );
  assert.equal(bare.hasHistory, false);
  assert.equal(photoDate("2026-09-15"), "September 15, 2026");
  assert.equal(photoDate("garbage"), "garbage");
  assert.equal(photoDate(""), "");
});

const tiff = (little, fields) => {
  const order = little ? "II" : "MM";
  const entries = { ifd0: [], exif: [], gps: [] };
  const blobs = [];
  let blobOffset = 0;
  const heap = (bytes) => {
    const at = blobOffset;
    blobs.push(bytes);
    blobOffset += bytes.length + (bytes.length % 2);
    return at;
  };
  const number = (value, size) => {
    const out = new Uint8Array(size);
    const view = new DataView(out.buffer);
    if (size === 2) view.setUint16(0, value, little);
    else view.setUint32(0, value >>> 0, little);
    return out;
  };
  const rational = (values) =>
    values.flatMap(([n, d]) => [...number(n, 4), ...number(d, 4)]);
  const ascii = (text) => [...new TextEncoder().encode(text + "\0")];
  for (const [table, tag, type, payload] of fields)
    entries[table].push({ tag, type, payload: new Uint8Array(payload) });
  const layout = () => {
    const header = 8;
    const size = (list) => 2 + list.length * 12 + 4;
    const ifd0At = header;
    const exifAt = ifd0At + size(entries.ifd0) + 24;
    const gpsAt = exifAt + size(entries.exif);
    const dataAt = gpsAt + size(entries.gps);
    return { ifd0At, exifAt, gpsAt, dataAt };
  };
  const { ifd0At, exifAt, gpsAt, dataAt } = layout();
  const counts = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 10: 8 };
  const encode = (list, extra = []) => {
    const rows = [...list, ...extra].sort((a, b) => a.tag - b.tag);
    const out = [...number(rows.length, 2)];
    for (const row of rows) {
      const count = row.payload.length / counts[row.type];
      out.push(
        ...number(row.tag, 2),
        ...number(row.type, 2),
        ...number(count, 4),
      );
      if (row.payload.length <= 4) {
        const cell = new Uint8Array(4);
        cell.set(row.payload);
        out.push(...cell);
      } else out.push(...number(dataAt + heap(row.payload), 4));
    }
    out.push(...number(0, 4));
    return out;
  };
  const ifd0 = encode(entries.ifd0, [
    { tag: 0x8769, type: 4, payload: number(exifAt, 4) },
    { tag: 0x8825, type: 4, payload: number(gpsAt, 4) },
  ]);
  const exif = encode(entries.exif);
  const gps = encode(entries.gps);
  const pad = new Uint8Array(exifAt - ifd0At - ifd0.length);
  const body = [
    ...new TextEncoder().encode(order),
    ...number(42, 2),
    ...number(ifd0At, 4),
    ...ifd0,
    ...pad,
    ...exif,
    ...gps,
  ];
  for (const blob of blobs) {
    body.push(...blob);
    if (blob.length % 2) body.push(0);
  }
  return { bytes: new Uint8Array(body), rational, ascii };
};
const jpeg = (exif) => {
  const segment = (marker, payload) => [
    0xff,
    marker,
    ...[(payload.length + 2) >> 8, (payload.length + 2) & 0xff],
    ...payload,
  ];
  const app1 = [...new TextEncoder().encode("Exif\0\0"), ...exif];
  return new Uint8Array([
    0xff,
    0xd8,
    ...segment(0xe0, [
      ...new TextEncoder().encode("JFIF\0"),
      1,
      1,
      0,
      0,
      1,
      0,
      1,
      0,
      0,
    ]),
    ...segment(0xe1, app1),
    ...segment(0xdb, new Array(67).fill(1)),
    ...segment(0xda, [1, 1, 0, 0, 63, 0]),
    0x12,
    0x34,
    0xff,
    0xd9,
  ]);
};

test("a zeroed or epoch EXIF capture time is no capture time on the phone", async () => {
  const { parseTiff } = await import("../apps/mobile/src/exif.js");
  for (const raw of ["0000:00:00 00:00:00", "1970:01:01 00:00:00"]) {
    const helpers = tiff(true, []);
    const parsed = parseTiff(tiff(true, [["exif", 0x9003, 2, helpers.ascii(raw)]]).bytes);
    assert.equal(parsed.captured, undefined, raw);
  }
  const helpers = tiff(true, []);
  const old = parseTiff(tiff(true, [["exif", 0x9003, 2, helpers.ascii("1956:07:14 10:15:00")]]).bytes);
  assert.equal(old.captured, "1956-07-14T10:15:00", "a real date before 1970 stays");
});

test("a phone asset with an epoch creation time files under Undated, never 1970/01", async () => {
  const { galleryPath } = await import("../apps/mobile/src/gallery.js");
  const resource = { name: "IMG_1.jpg", key: "original" };
  for (const creationTime of [0, -3600000, 5000, undefined])
    assert.match(galleryPath("Phone-ab12", { id: "a", creationTime }, resource), /^Phone-ab12\/Undated\//, String(creationTime));
  assert.match(galleryPath("Phone-ab12", { id: "a", creationTime: Date.UTC(1956, 6, 14) }, resource), /^Phone-ab12\/1956\/07\//);
  assert.match(galleryPath("Phone-ab12", { id: "a", creationTime: Date.UTC(1970, 1, 3) }, resource), /^Phone-ab12\/1970\/02\//);
});

test("local EXIF reader decodes the hub's tag set in both byte orders and agrees with exifr", async () => {
  const { readExif, parseTiff } = await import("../apps/mobile/src/exif.js");
  const exifr = (await import("exifr")).default;
  for (const little of [true, false]) {
    const helpers = tiff(little, []);
    const { bytes } = tiff(little, [
      ["ifd0", 0x010f, 2, helpers.ascii("samsung")],
      ["ifd0", 0x0110, 2, helpers.ascii("Galaxy Z Fold8")],
      ["ifd0", 0x0112, 3, [...(little ? [6, 0] : [0, 6])]],
      ["exif", 0x829d, 5, helpers.rational([[18, 10]])],
      ["exif", 0x829a, 5, helpers.rational([[1, 871]])],
      ["exif", 0x8827, 3, [...(little ? [25, 0] : [0, 25])]],
      ["exif", 0x920a, 5, helpers.rational([[54, 10]])],
      ["exif", 0x9003, 2, helpers.ascii("2026:08:30 07:30:54")],
      ["exif", 0x9011, 2, helpers.ascii("+07:00")],
      ["exif", 0xa434, 2, helpers.ascii("Wide-angle lens 5.400mm f/1.80")],
      ["gps", 0x0001, 2, helpers.ascii("N")],
      [
        "gps",
        0x0002,
        5,
        helpers.rational([
          [12, 1],
          [31, 1],
          [2108, 100],
        ]),
      ],
      ["gps", 0x0003, 2, helpers.ascii("W")],
      [
        "gps",
        0x0004,
        5,
        helpers.rational([
          [99, 1],
          [58, 1],
          [5553, 100],
        ]),
      ],
    ]);
    const parsed = parseTiff(bytes);
    assert.equal(parsed.make, "samsung");
    assert.equal(parsed.model, "Galaxy Z Fold8");
    assert.equal(parsed.orientation, 6);
    assert.equal(parsed.lens, "Wide-angle lens 5.400mm f/1.80");
    assert.equal(parsed.aperture, 1.8);
    assert.ok(Math.abs(parsed.exposure - 1 / 871) < 1e-9);
    assert.equal(parsed.iso, 25);
    assert.equal(parsed.focalLength, 5.4);
    assert.equal(parsed.captured, "2026-08-30T07:30:54");
    assert.equal(parsed.offset, "+07:00");
    assert.ok(Math.abs(parsed.location.latitude - 12.522522) < 1e-6);
    assert.ok(Math.abs(parsed.location.longitude + 99.982092) < 1e-6);
    const file = jpeg(bytes);
    const reference = await exifr.parse(file, {
      pick: [
        "Make",
        "Model",
        "FNumber",
        "ExposureTime",
        "ISO",
        "FocalLength",
        "DateTimeOriginal",
        "GPSLatitude",
      ],
      reviveValues: false,
    });
    assert.equal(reference.Make, "samsung");
    assert.equal(reference.FNumber, 1.8);
    assert.equal(reference.ISO, 25);
    assert.equal(reference.FocalLength, 5.4);
    assert.equal(reference.DateTimeOriginal, "2026:08:30 07:30:54");
    const reads = [];
    const chunked = await readExif(async (offset, length) => {
      reads.push([offset, length]);
      return file.subarray(
        offset,
        Math.min(file.length, offset + Math.min(length, 16)),
      );
    });
    assert.deepEqual(chunked, parsed);
    assert.ok(reads.length > 3);
    assert.deepEqual(
      await readExif(async (offset, length) =>
        file.subarray(offset, offset + length),
      ),
      parsed,
    );
  }
  assert.equal(
    await readExif(async () => new Uint8Array([0x89, 0x50, 0x4e, 0x47])),
    null,
  );
  const plain = jpeg(new Uint8Array(0));
  assert.equal(
    await readExif(async (offset, length) =>
      plain.subarray(offset, offset + length),
    ),
    null,
  );
  assert.equal(
    parseTiff(new Uint8Array([0x49, 0x49, 43, 0, 8, 0, 0, 0])),
    null,
  );
  assert.deepEqual(
    parseTiff(
      tiff(true, [["exif", 0x9003, 2, tiff(true, []).ascii("garbage")]]).bytes,
    ),
    {},
  );
});

test("mobile gallery retains the hub revision when a deleted local copy disappears or is restored", () => {
  const photo = { path: "a.heic", hash: "same-bytes", rev: 42 };
  const local = { path: photo.path, uri: "file:a.heic", size: 100, mtime: 1 };
  const [before] = mergeTimeline({ index: [photo], entries: [local] });
  const [stale] = mergeTimeline({ index: [photo] });
  const [restored] = mergeTimeline({ index: [{ ...photo, rev: 44 }] });
  assert.equal(before.rev, stale.rev);
  assert.ok(restored.rev > before.rev);
});

test("thumbnail progress is visible before eight images finish, even if refresh interrupts", async () => {
  const entries = Array.from({ length: 12 }, (_, n) => ({
    path: `${n}.jpg`,
    signature: `${n}`,
  }));
  let active = true,
    renders = 0,
    visible = {};
  const result = await prepareThumbnails(
    entries,
    {},
    {
      exists: async () => false,
      render: async (item) => {
        if (++renders === 6) active = false;
        return `cache://${item.path}`;
      },
    },
    () => active,
    (value) => {
      visible = value;
    },
  );
  assert.equal(result, null);
  assert.equal(Object.keys(visible).length, 5);
});

test("pinching moves between base, compact and years levels, sized by the current layout", async () => {
  const { pinchLevel, levelColumns, galleryTileSize } =
    await import("../apps/mobile/src/gallery-scale.js");
  assert.equal(pinchLevel("base", 0.7), "compact");
  assert.equal(pinchLevel("compact", 0.5), "years");
  assert.equal(pinchLevel("years", 0.5), "years");
  assert.equal(pinchLevel("years", 1.4), "compact");
  assert.equal(pinchLevel("compact", 1.4), "base");
  assert.equal(pinchLevel("base", 2), "base");
  assert.equal(pinchLevel("base", 1.1), "base");
  assert.equal(levelColumns("base", 4), 4);
  assert.equal(levelColumns("compact", 4), 10);
  assert.equal(levelColumns("base", 6), 6);
  assert.equal(levelColumns("compact", 6), 12);
  assert.equal(levelColumns("years", 6), "years");
  assert.equal(galleryTileSize(0, 4).size, 0);
  for (const [width, columns] of [[320, 10], [400, 10], [800, 12]]) {
    const { size, gap } = galleryTileSize(width, columns);
    assert.ok(size > 0 && size < width / columns);
    assert.ok(size * columns + gap * (columns - 1) <= width);
  }
});

test("a pinch below the last year still anchors to a year so Years can zoom back", async () => {
  const { pinchGroup } = await import("../apps/mobile/src/gallery-scale.js");
  const years = [{ month: "2026-09" }, { month: "2025-12" }];
  const positions = new Map([
    ["2026-09", { top: 0, height: 300 }],
    ["2025-12", { top: 300, height: 300 }],
  ]);
  assert.equal(pinchGroup(years, positions, 120).month, "2026-09");
  assert.equal(pinchGroup(years, positions, 450).month, "2025-12");
  assert.equal(pinchGroup(years, positions, 1400).month, "2025-12");
  assert.equal(pinchGroup(years, new Map(), 50).month, "2026-09");
  assert.equal(pinchGroup([], new Map(), 50), null);
});

test("a grid pinch below a month's last row anchors to a tile that exists", async () => {
  const { pinchCell } = await import("../apps/mobile/src/gallery-scale.js");
  assert.deepEqual(pinchCell(10, 4, 100, 150, 120), { row: 1, index: 5 });
  assert.deepEqual(pinchCell(10, 4, 100, 350, 5000), { row: 2, index: 9 });
  assert.deepEqual(pinchCell(10, 4, 100, 50, 5000), { row: 2, index: 8 });
  assert.deepEqual(pinchCell(10, 4, 100, -20, -40), { row: 0, index: 0 });
});

test("a two-finger pinch locks the page scroll on its first event and changes the level once, anchor or not", async () => {
  const { pinchTracker } = await import("../apps/mobile/src/gallery-scale.js");
  const touch = (...points) => ({ nativeEvent: { touches: points.map(([pageX, pageY]) => ({ pageX, pageY })) } });
  const locks = [];
  const changes = [];
  let level = "base";
  const tracker = pinchTracker({
    lock: (active) => locks.push(active),
    level: () => level,
    change: (next, gesture, from) => {
      changes.push([from, next, gesture.anchor ?? null]);
      level = next;
    },
  });
  assert.equal(tracker.claims(touch([0, 0])), false);
  assert.equal(tracker.claims(touch([0, 0], [100, 0])), true);
  assert.equal(tracker.begin(touch([0, 0])), null);
  assert.deepEqual(locks, []);
  tracker.begin(touch([100, 100], [300, 100]));
  assert.deepEqual(locks, [true], "the scroll is locked before any move can reach the native scroll view");
  tracker.move(touch([110, 100], [290, 100]));
  assert.deepEqual(changes, []);
  tracker.move(touch([150, 100], [250, 100]));
  assert.deepEqual(changes, [["base", "compact", null]], "an unmeasured anchor never blocks the level change");
  tracker.move(touch([190, 100], [210, 100]));
  assert.equal(changes.length, 1, "one level per gesture");
  tracker.end();
  assert.deepEqual(locks, [true, false]);
  tracker.move(touch([0, 100], [400, 100]));
  assert.equal(changes.length, 1, "no gesture, no change");
  tracker.begin(touch([150, 100], [250, 100]));
  tracker.move(touch([100, 100], [300, 100]));
  assert.deepEqual(changes.at(-1), ["compact", "base", null]);
  tracker.end();
});

test("the gallery pinch is wired to the grid root and to a synchronous native scroll lock", () => {
  const gallery = fs.readFileSync(new URL("../apps/mobile/src/FolderGallery.jsx", import.meta.url), "utf8");
  const pane = fs.readFileSync(new URL("../apps/mobile/src/KeyboardPane.jsx", import.meta.url), "utf8");
  assert.match(gallery, /<View\s+ref=\{rootRef\}\s+\{\.\.\.pinchResponder\.panHandlers\}/);
  assert.match(gallery, /pinchTracker\(\{\s+lock: \(active\) => positionRef\.current\?\.setGestureActive\(active\)/);
  assert.match(gallery, /onStartShouldSetPanResponderCapture: tracker\.claims/);
  assert.match(gallery, /onMoveShouldSetPanResponderCapture: tracker\.claims/);
  assert.match(gallery, /onPanResponderMove: tracker\.move/);
  for (const end of ["Release", "Terminate", "Reject"])
    assert.match(gallery, new RegExp(`onPanResponder${end}: finish`));
  assert.match(gallery, /change: \(nextLevel, gesture, from\) => \{[\s\S]*?setLevel\(nextLevel\);/);
  assert.match(pane, /setGestureActive: \(active\) => \{\s+scroll\.current\?\.setNativeProps\?\.\(\{\s+scrollEnabled: scrollable\.current && !active,\s+\}\);\s+setGestureActive\(active\);/);
  assert.match(pane, /scrollEnabled=\{props\.scrollEnabled !== false && !gestureActive\}/);
});

test("pending uploads separate waiting photos from failed ones", async () => {
  const { pendingUploadParts } = await import("../apps/mobile/src/gallery-timeline.js");
  const pendingUploadLabel = (items, summary) => {
    const { remaining, attention } = pendingUploadParts(items, summary);
    return [remaining, attention].filter(Boolean).join(" · ");
  };
  assert.equal(pendingUploadLabel([{ upload: "failed" }], { pending: 1, failed: 1 }), "1 needs attention");
  assert.equal(pendingUploadLabel([{ upload: "pending" }], { pending: 3, failed: 0 }), "3 remaining");
  assert.equal(
    pendingUploadLabel([{ upload: "pending" }, { upload: "failed" }], { pending: 5, failed: 2 }),
    "3 remaining · 2 need attention",
  );
  assert.equal(
    pendingUploadLabel([{ upload: "uploading" }, { upload: "lost" }, { upload: "lost" }], { pending: 3, failed: 2 }),
    "1 remaining",
    "lost photos are dismissed, not counted as waiting or as needing attention",
  );
  assert.equal(
    pendingUploadLabel([{ upload: "lost" }, { upload: "failed" }], { pending: 2, failed: 2 }),
    "1 needs attention",
  );
  assert.deepEqual(
    pendingUploadParts([{ upload: "lost" }], { pending: 1, failed: 1 }),
    { remaining: "", attention: "" },
    "a queue of lost photos has no counts line",
  );
  assert.equal(pendingUploadParts([], { pending: 4209, failed: 0 }).remaining, "4,209 remaining", "thousands are grouped");
  assert.equal(
    pendingUploadLabel([{ upload: "pending" }], { pending: 30, failed: 1, lost: 1 }),
    "29 remaining",
    "a lost photo no page has loaded yet is left out as well",
  );
});

test("the pending strip fills one row with tiles of at least 44 dp and counts the rest on its last tile", async () => {
  const { pendingStrip } = await import("../apps/mobile/src/gallery-timeline.js");
  const items = Array.from({ length: 24 }, (_, index) => ({ path: `upload:${index}` }));
  const phone = pendingStrip(items, 25, 316);
  assert.equal(phone.columns, 6, "six 44 dp tiles and five 4 dp gaps fit 316 dp");
  assert.equal(phone.tiles.length, 5);
  assert.deepEqual(phone.more, { item: items[5], label: "+20" }, "the thumbnails and the count add up to the total");
  assert.ok(Math.abs(phone.size * 6 + 4 * 5 - 316) < 1e-9, "the tiles stretch to fill the row");
  assert.ok(phone.size >= 44);
  const fold = pendingStrip(items, 5412, 616);
  assert.equal(fold.columns, 12);
  assert.equal(fold.tiles.length, 11);
  assert.equal(fold.more.label, "+5,401", "thousands are grouped");
  const few = pendingStrip(items.slice(0, 3), 3, 316);
  assert.equal(few.tiles.length, 3);
  assert.equal(few.more, null, "no tile counts when every photo fits");
  assert.equal(few.size, phone.size, "fewer tiles keep their size");
  const exact = pendingStrip(items.slice(0, 6), 6, 316);
  assert.equal(exact.tiles.length, 6);
  assert.equal(exact.more, null, "a queue that fits exactly shows every photo");
  const stale = pendingStrip(items.slice(0, 8), 2, 316);
  assert.equal(stale.more.label, "+3", "a summary behind the loaded rows never counts below them");
  const wide = pendingStrip(items, 5000, 1500);
  assert.equal(wide.tiles.length, 24, "a row wider than the loaded page shows what is loaded");
  assert.deepEqual(wide.more, { item: null, label: "+4,976" });
  const narrow = pendingStrip(items, 25, 30);
  assert.equal(narrow.columns, 1);
  assert.deepEqual(narrow.tiles, []);
  assert.equal(narrow.more.label, "+25");
  assert.deepEqual(pendingStrip([], 0, 0).tiles, [], "an unmeasured row draws nothing");
});

test("photos that need attention lead the pending queue and the counts line splits in two", async () => {
  const { attentionFirst, mergeTimeline, needsAttention, pendingUploadParts } = await import(
    "../apps/mobile/src/gallery-timeline.js"
  );
  const items = attentionFirst(
    mergeTimeline({
      uploads: [
        { id: "a", state: "pending", creationTime: 4, name: "newest.jpg" },
        { id: "b", state: "failed", creationTime: 3, issue: "x", name: "failed.jpg" },
        { id: "c", state: "uploading", creationTime: 2, name: "going.jpg" },
        { id: "d", state: "failed", lost: true, creationTime: 1, name: "lost.jpg" },
      ],
    }),
  );
  assert.deepEqual(
    items.map((item) => item.name),
    ["failed.jpg", "newest.jpg", "going.jpg", "lost.jpg"],
    "what can be retried first, then newest first, and a stored asset's own name is shown",
  );
  assert.deepEqual(items.map(needsAttention), [true, false, false, false], "a lost photo is dismissed, not marked");
  assert.deepEqual(pendingUploadParts(items, { pending: 25, failed: 2 }), {
    remaining: "23 remaining",
    attention: "1 needs attention",
  });
  assert.deepEqual(pendingUploadParts([{ upload: "pending" }], { pending: 3, failed: 0 }), { remaining: "3 remaining", attention: "" });
});

test("the pending queue pages in the order the sheet shows it, so a later page lands after the rows already shown", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const { ReplicaStore } = await import("../apps/mobile/src/replica-store.js");
  const { attentionFirst, mergeTimeline, PENDING_PAGE } = await import("../apps/mobile/src/gallery-timeline.js");
  const db = new DatabaseSync(":memory:");
  const store = new ReplicaStore({
    execAsync: async (sql) => db.exec(sql),
    runAsync: async (sql, ...values) => db.prepare(sql).run(...values),
    getFirstAsync: async (sql, ...values) => db.prepare(sql).get(...values),
    getAllAsync: async (sql, ...values) => db.prepare(sql).all(...values),
  });
  await store.init();
  // MediaStore ids grow with time: paging by id alone would bring newer photos on every later page.
  for (let index = 0; index < 60; index++)
    await store.putGalleryAsset("hub", "album", {
      id: String(1000 + index),
      name: `IMG_${1000 + index}.jpg`,
      creationTime: 1750000000000 + index * 1000,
      state: index === 7 || index === 40 ? "failed" : index === 3 ? "uploading" : "pending",
      ...(index === 40 ? { lost: true } : {}),
    });
  const shown = (rows) => attentionFirst(mergeTimeline({ uploads: rows })).map((item) => item.id);
  const first = await store.galleryPreview("hub", "album", false, PENDING_PAGE, 0);
  const second = await store.galleryPreview("hub", "album", false, PENDING_PAGE, PENDING_PAGE);
  const third = await store.galleryPreview("hub", "album", false, PENDING_PAGE, 2 * PENDING_PAGE);
  assert.equal(first.length, PENDING_PAGE, "the store serves a whole page");
  assert.equal(third.length, 60 - 2 * PENDING_PAGE);
  assert.equal(first[0].id, "1007", "the photo to retry leads the first page");
  assert.deepEqual(shown([...first, ...second]).slice(0, PENDING_PAGE), shown(first), "page two adds nothing above page one");
  assert.deepEqual(
    shown([...first, ...second, ...third]),
    [...first, ...second, ...third].map((row) => row.id),
    "the sheet shows the rows in the order the pages bring them",
  );
  assert.equal(shown([...first, ...second, ...third]).indexOf("1040"), 1 + (59 - 40) - 0, "a lost photo keeps its place by date");
  // A picked photo has no capture date, so a lost one is on the last page: the summary counts it before that page loads.
  await store.putGalleryAsset("hub", "album", { id: "picked-1", name: "picked.jpg", state: "failed", lost: true });
  const summary = await store.gallerySummary("hub", "album");
  assert.deepEqual([summary.pending, summary.failed, summary.lost], [61, 3, 2]);
  const { pendingUploadParts } = await import("../apps/mobile/src/gallery-timeline.js");
  const loaded = mergeTimeline({ uploads: await store.galleryPreview("hub", "album", false, PENDING_PAGE, 0) });
  assert.deepEqual(loaded.filter((item) => item.upload === "lost").map((item) => item.id), ["1040"], "the lost pick is not on the first page");
  assert.deepEqual(pendingUploadParts(loaded, summary), { remaining: "58 remaining", attention: "1 needs attention" });
  db.close();
});

test("a pending upload whose saved copy is gone is marked lost for the strip", async () => {
  const { mergeTimeline } = await import("../apps/mobile/src/gallery-timeline.js");
  const items = mergeTimeline({
    uploads: [
      { id: "a", state: "failed", lost: true, name: "lost.jpg" },
      { id: "b", state: "failed", name: "refused.jpg" },
      { id: "c", state: "uploading", name: "going.jpg" },
    ],
  });
  assert.deepEqual(
    Object.fromEntries(items.map((item) => [item.name, item.upload])),
    { "lost.jpg": "lost", "refused.jpg": "failed", "going.jpg": "uploading" },
  );
});

test("a failed upload names its reason from the real error paths and never invents one", async () => {
  const { mergeTimeline } = await import("../apps/mobile/src/gallery-timeline.js");
  const { uploadReason } = await import("../apps/mobile/src/upload-reasons.js");
  const cases = [
    ["Not enough storage. Free space to continue.", "Not enough space on this phone"],
    ["Photo is no longer accessible. Check photo permissions.", "No longer accessible in Photos"],
    ["Excluded by .arcaignore: Camera/IMG_1.HEIC", "Excluded by this folder’s .arcaignore"],
    ["This photo was deleted on the hub. Restore it there before uploading edits.", "Deleted on the hub"],
    ["Original changed during a pending upload. Restore the original in Photos and retry.", "The original changed in Photos"],
    ["An original resource is unavailable. Restore it in Photos and retry.", "The original is unavailable in Photos"],
    ["No original photo or video resources are available.", "The original is unavailable in Photos"],
    ["The previous photo version could not be verified.", "The earlier version could not be verified"],
    ["The hub has not confirmed this gallery resource. Retry synchronization.", "The hub has not confirmed it"],
    ["Unsupported gallery resource size", "The file size is not supported"],
    ["socket closed", "The upload failed"],
    [undefined, "The upload failed"],
  ];
  for (const [issue, reason] of cases) assert.equal(uploadReason(issue), reason, String(issue));
  const items = mergeTimeline({
    uploads: [
      { id: "a", state: "failed", lost: true, name: "lost.jpg", issue: "The picked photo is no longer available." },
      { id: "b", state: "failed", name: "big.jpg", issue: "Not enough storage. Free space to continue." },
      { id: "c", state: "uploading", name: "going.jpg" },
    ],
  });
  const byName = Object.fromEntries(items.map((item) => [item.name, item]));
  assert.equal(byName["big.jpg"].reason, "Not enough space on this phone");
  assert.equal(byName["big.jpg"].id, "b");
  assert.equal(byName["lost.jpg"].reason, undefined, "a lost photo has a state, not a failure reason");
  assert.equal(byName["going.jpg"].reason, undefined);
});

test("the rail labels undated photos instead of an invalid date", async () => {
  const { railMonthLabel } = await import("../apps/mobile/src/gallery-timeline.js");
  assert.equal(railMonthLabel("undated"), "Date unknown");
  assert.match(railMonthLabel("2026-09"), /2026/);
  assert.doesNotMatch(railMonthLabel("2026-09"), /Invalid/);
});

test("year mosaics aggregate the full timeline and open the newest populated month", async () => {
  const { galleryYears } = await import("../apps/mobile/src/gallery-scale.js");
  assert.deepEqual(
    galleryYears([
      { month: "2024-02", count: 7 },
      { month: "2026-09", count: 200 },
      { month: "2024-11", count: 3 },
    ]),
    [
      { year: "2026", month: "2026-09", count: 200, videos: 0, annual: true },
      { year: "2024", month: "2024-11", count: 10, videos: 0, annual: true },
    ],
  );
  assert.deepEqual(galleryYears([]), []);
});

test("the phone's derivative cache is flat, so older nested caches are never reused", async () => {
  const { isFlatCacheFile } = await import("../apps/mobile/src/thumbnail-cache.js");
  const root = "file:///data/cache/arca-gallery/";
  assert.equal(isFlatCacheFile(`${root}abc.jpg`, root), true);
  assert.equal(isFlatCacheFile(`${root}abc.jpg`, root.slice(0, -1)), true);
  assert.equal(isFlatCacheFile(`${root}hub/abc-thumb.jpg`, root), false);
  assert.equal(isFlatCacheFile("file:///data/files/arca/hub/folders/photos/a.jpg", root), false);
  assert.equal(isFlatCacheFile(null, root), false);
  const source = fs.readFileSync(new URL("../apps/mobile/src/gallery-thumbnails.js", import.meta.url), "utf8");
  assert.match(source, /return isFlatCacheFile\(uri, root\.uri\) && new File\(uri\)\.exists;/);
  assert.match(source, /if \(entry instanceof Directory\) \{\s*entry\.delete\(\);/);
});

test("thumbnails prepare in parallel, stop when cancelled and never fail an original", async () => {
  const { prepareThumbnails, nativeFirst } = await import("../apps/mobile/src/thumbnail-cache.js");
  let running = 0;
  let peak = 0;
  const io = {
    exists: async () => false,
    render: async (item) => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running--;
      if (item.path === "broken.heic") throw new Error("decode");
      return `cache://${item.path}`;
    },
  };
  const items = ["a.jpg", "b.heic", "c.jpg", "broken.heic", "d.mov", "e.jpg"].map((path, n) => ({ path, signature: `s${n}` }));
  const done = await prepareThumbnails(items, {}, io, () => true, () => {}, items, 3);
  assert.equal(peak, 3);
  assert.deepEqual(Object.keys(done).sort(), ["a.jpg", "b.heic", "c.jpg", "d.mov", "e.jpg"]);
  let alive = true;
  let rendered = 0;
  const cancelled = await prepareThumbnails(
    items,
    {},
    { exists: async () => false, render: async (item) => { rendered++; alive = false; return `cache://${item.path}`; } },
    () => alive,
    () => {},
    items,
    3,
  );
  assert.equal(cancelled, null);
  assert.ok(rendered <= 3, "cancellation stops every worker");

  const calls = [];
  assert.equal(await nativeFirst(async () => calls.push("native"), async () => "fallback"), null);
  assert.equal(await nativeFirst(async () => { throw new Error("old binary"); }, async () => "fallback"), "fallback");
  assert.equal(await nativeFirst(null, async () => "fallback"), "fallback");
  assert.deepEqual(calls, ["native"]);
});

test("the gallery grid never decodes originals and keeps preparing thumbnails while folders sync", () => {
  const gallery = fs.readFileSync(new URL("../apps/mobile/src/FolderGallery.jsx", import.meta.url), "utf8");
  const app = fs.readFileSync(new URL("../apps/mobile/src/App.jsx", import.meta.url), "utf8");
  const thumbnails = fs.readFileSync(new URL("../apps/mobile/src/gallery-thumbnails.js", import.meta.url), "utf8");
  const viewer = fs.readFileSync(new URL("../apps/mobile/src/PhotoViewer.jsx", import.meta.url), "utf8");
  assert.doesNotMatch(gallery, /if \(loading\) return;/);
  assert.match(gallery, /\}, \[visibleKey, store, scope, volume, io, density\]\);/);
  assert.match(gallery, /savedThumbnail\(thumbnails, item\) \|\|\s+\(item\.upload && item\.upload !== "lost" \? item\.uri : null\)/, "without a derivative a tile stays a placeholder");
  assert.match(gallery, /displayRef\.current\(item\),\s*\),\s*\}\),\s*\[withHub\],/, "sync status changes never restart thumbnail preparation");
  assert.match(gallery, /\],\s*3,\s*undefined,\s*true,\s*\);/);
  assert.match(app, /\}, \[\s*folder\?\.id,\s*listedFolder\?\.files,\s*listedFolder\?\.bytes,\s*listedFolder\?\.changes,\s*\]\);/, "remote renames and same-size edits refresh the listing");
  const open = app.slice(app.indexOf("  async function openFolder(f) {"), app.indexOf("  async function getHistory("));
  assert.doesNotMatch(open, /listFiles\(/, "the folder effect lists once, after the new folder is shown");
  assert.match(thumbnails, /if \(rendered\+\+ % 200 === 0\) queuePrune\(target\.uri\);/);
  assert.match(thumbnails, /const evictions = cacheEvictions\(files, keep\);/);
  assert.match(thumbnails, /if \(entry\.name\.endsWith\("\.part"\)\) \{/);
  const swift = fs.readFileSync(new URL("../apps/mobile/modules/arca-network/ios/Thumbnails.swift", import.meta.url), "utf8");
  assert.doesNotMatch(swift, /\? try await/, "Swift rejects try to the right of a ternary");
  assert.doesNotMatch(app, /status\.syncingVolume, status\.last\]/);
  assert.match(app, /return coalescedRun\(/);
  assert.match(thumbnails, /nativeThumbnail\(\s*entry\.uri,\s*target\.uri,\s*width,\s*size !== "large",\s*false,\s*\)/);
  assert.match(thumbnails, /const \{ width, quality \} = PREVIEW_VARIANTS\[size\];/);
  assert.match(thumbnails, /nativeThumbnail\(uri, target\.uri, THUMB_WIDTH, true, true\)/);
  assert.match(fs.readFileSync(new URL("../apps/mobile/src/thumbnail-cache.js", import.meta.url), "utf8"), /export const THUMB_WIDTH = 360;/);
  assert.match(viewer, /preview=\{item\.preview\}/);
  assert.match(viewer, /\{!loaded && !!preview && \(/);
});

test("photo info sends nothing while the hub is known offline and asks the hub once it is linked", async () => {
  const routes = [];
  const api = async (route) => {
    routes.push(route);
    return { accepted: true };
  };
  const item = { path: "2024/a b.jpg", hash: "h1" };
  await assert.rejects(
    hubPhotoInfo({ api, linked: false, volume: "v1", item }),
    /Connect to the hub/,
  );
  assert.deepEqual(routes, []);
  assert.deepEqual(await hubPhotoInfo({ api, linked: true, volume: "v1", item }), { accepted: true });
  assert.deepEqual(routes, ["/v1/gallery/info?volume=v1&path=2024%2Fa+b.jpg&hash=h1"]);
});

test("photos that exist only on the phone join the hub index by their own date and never twice", () => {
  const hub = {
    timeline: [{ month: "2024-05", count: 1 }],
    total: 1,
    indexing: false,
    months: {
      "2024-05": {
        items: [{ path: "a.jpg", hash: "h1", rev: 3, date: "2024-05-10", kind: "image" }],
        fresh: 1,
        complete: true,
        next: null,
      },
    },
  };
  const mtime = Date.UTC(2026, 8, 30, 12);
  const entries = [
    { path: "a.jpg", uri: "file:///a.jpg", size: 1, mtime },
    { path: "IMG_20260115_101010.jpg", uri: "file:///b.jpg", size: 2, mtime },
    { path: "fresh.jpg", uri: "file:///c.jpg", size: 3, mtime },
    { path: "listed.jpg", uri: "file:///d.jpg", size: 4, mtime },
    { path: "notes.txt", uri: "file:///n.txt", size: 5, mtime },
    { path: "album", directory: true },
  ];
  assert.equal(withLocalOnly(hub, entries, null), hub, "nothing is added before the phone index is read");
  const known = new Set(["a.jpg"]);
  const merged = withLocalOnly(
    { ...hub, months: { ...hub.months, "2024-05": { ...hub.months["2024-05"], items: [...hub.months["2024-05"].items, { path: "listed.jpg", hash: "h2", rev: 4, date: "2024-05-09", kind: "image" }] } } },
    entries,
    known,
  );
  assert.deepEqual(merged.timeline, [
    { month: "2026-09", count: 1, videos: 0 },
    { month: "2026-01", count: 1, videos: 0 },
    { month: "2024-05", count: 1, videos: 0 },
  ]);
  assert.equal(merged.total, 3);
  assert.deepEqual(merged.months["2026-09"].items.map((item) => item.path), ["fresh.jpg"]);
  assert.equal(merged.months["2026-09"].items[0].hash, null);
  assert.deepEqual(merged.months["2026-01"].items.map((item) => item.path), ["IMG_20260115_101010.jpg"]);
  const paths = Object.values(merged.months).flatMap((entry) => entry.items.map((item) => item.path));
  assert.equal(paths.filter((path) => path === "listed.jpg").length, 1);
  const empty = withLocalOnly({ timeline: [], total: 0, months: {}, indexing: false }, [entries[2]], new Set());
  assert.equal(empty.total, 1, "an empty hub index still shows the phone's own photo");
});

test("photos the folder's .arcaignore excludes never join the online gallery as phone-only", () => {
  const hub = { timeline: [], total: 0, months: {}, indexing: false };
  const mtime = Date.UTC(2026, 8, 30, 12);
  const entry = (path) => ({ path, uri: `file:///${path}`, size: 1, mtime });
  const entries = [
    entry("keep.jpg"),
    entry("private/secret.jpg"),
    entry("Raw/IMG_1.CR2.jpg"),
    entry("clips/draft.mp4"),
    entry("clips/final.mp4"),
    entry("screenshot.png"),
  ];
  const ignored = folderIgnored("private/\n*.CR2.jpg\nclips/draft.*\n# comment\n*.png\n!screenshot.png\n");
  const merged = withLocalOnly(hub, entries, new Set(), ignored);
  const paths = Object.values(merged.months).flatMap((month) => month.items.map((item) => item.path)).sort();
  assert.deepEqual(paths, ["clips/final.mp4", "keep.jpg", "screenshot.png"]);
  assert.equal(merged.total, 3);
  assert.equal(folderIgnored(""), null);
  assert.equal(folderIgnored("   \n"), null, "an empty policy ignores nothing");
  const everything = withLocalOnly(hub, entries, new Set(), null);
  assert.equal(everything.total, 6, "without a policy only the fixed list filters");
});

test("a merged gallery keeps paging the hub months and never asks the hub for a month only the phone has", () => {
  const hub = {
    timeline: [{ month: "2024-05", count: 40 }],
    total: 40,
    indexing: false,
    months: {},
  };
  const mtime = Date.UTC(2026, 8, 30, 12);
  const local = { path: "new.jpg", uri: "file:///new.jpg", size: 1, mtime };
  const merged = withLocalOnly(hub, [local], new Set());
  assert.notEqual(merged, hub);
  assert.equal(merged.months["2026-09"].complete, true, "a month only the phone has is fully known");
  const inHub = withLocalOnly(hub, [{ ...local, path: "IMG_20240501_101010.jpg" }], new Set());
  assert.equal(inHub.months["2024-05"].complete, false, "a hub month not yet read is still incomplete");
  assert.equal(inHub.months["2024-05"].fresh, 0);
  const quiet = withLocalOnly({ timeline: [], total: 0, indexing: false, months: {} }, [local], new Set());
  const layout = galleryLayout(
    quiet.timeline.map((row) => ({ month: row.month, count: row.count })),
    400,
    4,
  );
  assert.equal(neededMonth(layout, quiet.months, 0, layout.height, 0, layout.height), null, "a phone-only month never asks the hub");
  const both = withLocalOnly(hub, [local, { ...local, path: "IMG_20240501_101010.jpg" }], new Set());
  const two = galleryLayout(both.timeline.map((row) => ({ month: row.month, count: row.count })), 400, 4);
  assert.equal(neededMonth(two, both.months, 0, two.height, 0, two.height), "2024-05");
});

test("phone-only photos skip excluded and system files, sit in order inside their month and handle undated ones", () => {
  const hub = { timeline: [], total: 0, indexing: false, months: {} };
  const mtime = Date.UTC(2026, 8, 30, 12);
  const entry = (path) => ({ path, uri: `file:///${path}`, size: 1, mtime });
  const merged = withLocalOnly(
    hub,
    [
      entry(".git/x.png"),
      entry("._IMG_1.jpg"),
      entry("@eaDir/t.jpg"),
      entry("node_modules/logo.png"),
      entry("IMG_20260110_100000.jpg"),
      entry("IMG_20260120_100000.jpg"),
      entry("IMG_20260115_100000.jpg"),
    ],
    new Set(),
  );
  assert.deepEqual(
    merged.months["2026-01"].items.map((item) => item.path),
    ["IMG_20260120_100000.jpg", "IMG_20260115_100000.jpg", "IMG_20260110_100000.jpg"],
  );
  assert.equal(merged.total, 3, "excluded names never count as photos");
  const undated = withLocalOnly(hub, [{ path: "untitled.jpg", uri: "file:///u.jpg", size: 1 }], new Set());
  assert.deepEqual(undated.months.undated.items.map((item) => item.path), ["untitled.jpg"]);
  assert.deepEqual(undated.timeline, [], "an undated photo belongs to no month");
  assert.equal(undated.total, 1, "but it counts in the total");
});

test("offline, downloaded photos keep the cached index's date and order and the phone index's revision and hash", async () => {
  const rows = [
    { path: "old.jpg", hash: "hub-old", rev: 7, date: "2020-01-05" },
    { path: "trip/b.jpg", hash: "hub-b", rev: 3, date: "2020-01-06" },
    { path: "undated.jpg", hash: "hub-u", rev: 2, date: null },
  ];
  const { api } = fakeHub(rows);
  const gallery = hubGallery({ api, store: memoryStore(), scope: "s", volume: "v" });
  const cached = await gallery.refresh();
  const download = Date.UTC(2026, 8, 30, 12);
  const entries = [
    { path: "old.jpg", uri: "file:///old.jpg", size: 10, mtime: download },
    { path: "trip/b.jpg", uri: "file:///b.jpg", size: 11, mtime: download },
    { path: "undated.jpg", uri: "file:///u.jpg", size: 12, mtime: download },
    { path: "IMG_20260115_101010.jpg", uri: "file:///n.jpg", size: 13, mtime: download },
    { path: "fresh.jpg", uri: "file:///f.jpg", size: 14, mtime: download },
    { path: "unknown.jpg", uri: "file:///x.jpg", size: 15, mtime: download },
  ];
  const mine = new Map([
    ["old.jpg", { rev: 8, hash: "mine-old" }],
    ["fresh.jpg", { rev: 11, hash: "mine-fresh" }],
  ]);
  const local = localGallery(entries, { cached, rows: mine });
  assert.deepEqual(
    local.timeline.map((row) => row.month),
    ["2026-09", "2026-01", "2020-01"],
    "the cached months survive; nothing moves to the download date",
  );
  const byPath = new Map(
    Object.values(local.months).flatMap((entry) => entry.items.map((item) => [item.path, item])),
  );
  assert.equal(byPath.get("old.jpg").date, "2020-01-05");
  assert.equal(byPath.get("old.jpg").rev, 8, "the phone's own index owns revision and hash");
  assert.equal(byPath.get("old.jpg").hash, "mine-old");
  assert.equal(byPath.get("trip/b.jpg").date, "2020-01-06");
  assert.equal(byPath.get("trip/b.jpg").rev, 3, "without a phone row the cached row supplies them");
  assert.equal(byPath.get("fresh.jpg").rev, 11);
  assert.equal(byPath.get("fresh.jpg").date, "2026-09-30", "outside the cached index the fallback rules date it");
  assert.equal(byPath.get("IMG_20260115_101010.jpg").date.slice(0, 7), "2026-01");
  assert.equal(byPath.get("unknown.jpg").hash, null);
  assert.deepEqual(local.months.undated.items.map((item) => item.path), ["undated.jpg"], "an undated hub row stays undated");
  assert.deepEqual(
    local.months["2020-01"].items.map((item) => item.path),
    ["trip/b.jpg", "old.jpg"],
  );
  const bare = localGallery(entries);
  assert.equal(bare.months["2026-09"].items.length, 5, "without a cached index everything falls back to file dates");
  assert.equal(bare.months["2026-01"].items[0].path, "IMG_20260115_101010.jpg");
  const moved = localGallery(entries, {
    cached: {
      months: {
        "2020-01": { items: [{ path: "old.jpg", hash: "current", rev: 7, date: "2020-01-05" }] },
        "2019-12": { items: [{ path: "old.jpg", hash: "stale", rev: 2, date: "2019-12-01" }] },
      },
    },
  });
  assert.equal(moved.months["2020-01"].items[0].hash, "current", "of two cached rows for one path the higher revision wins");
  assert.equal(moved.months["2019-12"], undefined);
  const tomb = localGallery(entries, {
    cached: { months: { "2020-01": { items: [{ path: "old.jpg", hash: "hub", rev: 7, date: "2020-01-05" }] } } },
    rows: new Map([["old.jpg", { rev: 9, hash: null, deleted: true }]]),
  });
  const old = tomb.months["2020-01"].items[0];
  assert.deepEqual([old.rev, old.hash], [7, "hub"], "a tombstone row never lends its revision to the cached hash");
});

test("the All photos note says what uploads and how many", async () => {
  const { allPhotosNote } = await import("../apps/mobile/src/validation.js");
  assert.equal(allPhotosNote({ videos: false, limited: false, count: 5412 }), "Uploads every photo on this phone · 5,412 items");
  assert.equal(allPhotosNote({ videos: true, limited: false, count: 1 }), "Uploads every photo and video on this phone · 1 item");
  assert.equal(allPhotosNote({ videos: true, limited: true, count: 12 }), "Uploads every allowed photo and video · 12 items");
  assert.equal(allPhotosNote({ videos: false, limited: false, count: null }), "Uploads every photo on this phone");
  assert.equal(allPhotosNote({ videos: false, limited: false }), "Uploads every photo on this phone");
});

test("a hub that gains an undated photo beyond the first page makes the undated group load again", async () => {
  const rows = ["u5", "u4", "u3", "u2", "u1"].map((name) => ({ path: `${name}.jpg`, date: null }));
  const { api, calls } = fakeHub(rows);
  const gallery = hubGallery({ api, store: memoryStore(), scope: "s", volume: "v" });
  await gallery.refresh();
  const loaded = await gallery.load("undated");
  assert.equal(loaded.months.undated.complete, true);
  assert.equal(loaded.months.undated.items.length, 5);
  rows.push({ path: "u0.jpg", date: null });
  const refreshed = await gallery.refresh();
  assert.equal(refreshed.undated, 6);
  assert.equal(refreshed.months.undated.complete, false, "the grown group is no longer treated as complete");
  const before = calls.length;
  const again = await gallery.load("undated");
  assert.ok(calls.length > before, "loading it asks the hub again");
  assert.equal(again.months.undated.items.length, 6);
  assert.ok(again.months.undated.items.some((item) => item.path === "u0.jpg"), "the new photo appears");
});

test("replacing an undated photo beyond the first page with the count unchanged makes the undated group reload", async () => {
  const rows = Array.from({ length: 65 }, (_, n) => ({ path: `u${String(n).padStart(2, "0")}.jpg`, hash: `h${n}`, date: null, rev: n + 1 }));
  const store = memoryStore();
  const { api, calls } = fakeHub(rows, 60);
  const gallery = hubGallery({ api, store, scope: "s", volume: "v" });
  await gallery.refresh();
  const loaded = await gallery.load("undated");
  assert.equal(loaded.months.undated.items.length, 65);
  const stale = loaded.months.undated.items.find((item) => item.path === "u00.jpg");
  assert.equal(stale.hash, "h0");
  const index = rows.findIndex((row) => row.path === "u00.jpg");
  rows[index] = { path: "u00.jpg", hash: "replaced", date: null, rev: 66 };
  const refreshed = await gallery.refresh();
  assert.equal(refreshed.undated, 65, "the count is the same");
  assert.equal(refreshed.months.undated.complete, false, "the group is no longer trusted");
  const before = calls.length;
  const again = await gallery.load("undated");
  assert.ok(calls.length > before);
  assert.equal(again.months.undated.items.find((item) => item.path === "u00.jpg").hash, "replaced", "the replaced photo shows its new content");
  const reopened = hubGallery({ api, store, scope: "s", volume: "v" });
  const cached = await reopened.cached();
  assert.equal(cached.undatedRev, 66, "the revision survives a restart");
});

test("the phone keeps how many gallery items are videos in every view it builds", async () => {
  const items = [
    { path: "a.mp4", hash: "a", rev: 1, size: 5, date: "2026-09-02", kind: "video" },
    { path: "b.mp4", hash: "b", rev: 2, size: 9, date: null, kind: "video" },
  ];
  const api = async () => ({
    items,
    undated: { count: 1, videos: 1, rev: 2 },
    next: null,
    timeline: [{ month: "2026-09", count: 1, rev: 1, videos: 1 }],
  });
  const store = memoryStore();
  const fresh = await hubGallery({ api, store, scope: "s", volume: "v" }).refresh();
  assert.equal(fresh.undatedVideos, 1);
  assert.equal(fresh.timeline[0].videos, 1);
  const reopened = hubGallery({ api, store, scope: "s", volume: "v" });
  assert.equal((await reopened.cached()).undatedVideos, 1, "the saved gallery keeps the undated video count");
  const forgotten = await reopened.forget("b.mp4");
  assert.equal(forgotten.undatedVideos, 0);
  const entries = [
    { path: "a.mp4", size: 5, mtime: Date.parse("2026-09-02T10:00:00Z") },
    { path: "c.mov", size: 3, mtime: Date.parse("2026-09-03T10:00:00Z") },
  ];
  const known = new Map([["a.mp4", { hash: "a", rev: 1 }], ["c.mov", { hash: "c", rev: 3 }]]);
  const offline = localGallery(entries, { rows: known });
  assert.deepEqual(offline.timeline.map(({ month, count, videos }) => [month, count, videos]), [["2026-09", 2, 2]]);
  const joined = withLocalOnly(fresh, [...entries, { path: "d.jpg", size: 1, mtime: Date.parse("2026-09-04T10:00:00Z") }], new Map([["a.mp4", {}]]));
  assert.deepEqual(joined.timeline.map(({ month, count, videos }) => [month, count, videos]), [["2026-09", 3, 2]]);
  assert.equal(joined.undatedVideos, 1);
});
