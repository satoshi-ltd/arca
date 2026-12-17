import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { init, digest } from "../packages/daemon/storage.js";
import { start } from "../packages/daemon/server.js";
import { Gallery, galleryDate } from "../packages/daemon/gallery.js";
import { realDate } from "../packages/core/gallery-date.js";

async function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "arca-gallery-"));
  init(home, { port: 0, name: "Gallery hub" });
  const daemon = await start(home, { timer: false });
  t.after(async () => {
    await daemon.engine.gallery?.background;
    await daemon.close();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const s = daemon.engine.store;
  const v = s.addVolume("Camera");
  async function api(route, body, token = daemon.engine.config.adminToken) {
    const response = await fetch(`http://127.0.0.1:${daemon.port}${route}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "X-Arca-Directories": "1",
        "X-Arca-Path-Transitions": "1",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const value = await response.json();
    if (!response.ok)
      throw Object.assign(new Error(value.error), { status: response.status });
    return value;
  }
  async function photo(name, captured, color = "red") {
    const buffer = await sharp({
      create: { width: 1000, height: 500, channels: 3, background: color },
    })
      .jpeg()
      .toBuffer();
    const hash = digest(buffer);
    // Content-addressed objects are immutable and may already be open by Sharp.
    // Reuse identical bytes instead of truncating a live reader's file on Windows.
    if (!fs.existsSync(s.blob(hash))) fs.writeFileSync(s.blob(hash), buffer);
    await api("/v1/propose", {
      volume: v.id,
      path: name,
      hash,
      size: buffer.length,
      ...(captured ? { captured } : {}),
    });
    return { hash, buffer };
  }
  const route = "/v1/gallery?volume=" + v.id;
  const preview = (name, hash) =>
    "/v1/gallery/preview?" +
    new URLSearchParams({ volume: v.id, path: name, hash });
  return { home, daemon, s, v, api, photo, route, preview };
}

test("accepted photos prepare persistent bounded thumbnails and preserve originals", async (t) => {
  const f = await fixture(t);
  const { hash, buffer } = await f.photo("one.jpg", "2025-01-02T03:04:05.000Z");
  await f.daemon.engine.gallery.background;
  assert.ok(fs.existsSync(path.join(f.home, "previews", hash + "-thumb.jpg")));
  assert.equal(digest(fs.readFileSync(f.s.blob(hash))), digest(buffer));
  const thumbnail = await f.api(f.preview("one.jpg", hash));
  const meta = await sharp(
    Buffer.from(thumbnail.data.split(",")[1], "base64"),
  ).metadata();
  assert.equal(meta.width, 360);
  assert.equal(meta.height, 180);
  f.daemon.engine.gallery = new Gallery(f.s);
  assert.deepEqual(await f.api(f.preview("one.jpg", hash)), thumbnail);
  await assert.rejects(
    f.api(f.preview("one.jpg", hash), undefined, "invalid"),
    { status: 401 },
  );
  await assert.rejects(f.api(f.preview("other.jpg", hash)), { status: 404 });
});

test("a conflict copy of a photo previews like its original name", async (t) => {
  const f = await fixture(t);
  const copy = "one.jpg.conflict-phone123-ab12cd34-7";
  const { hash } = await f.photo(copy, "2025-01-02T03:04:05.000Z");
  const result = await f.api(f.preview(copy, hash));
  assert.match(result.data, /^data:image\/jpeg;base64,/);
  const { hash: other } = await f.photo("notes.bin.conflict-phone123-ab12cd34-7", "2025-01-02T03:04:05.000Z", "blue");
  assert.deepEqual(await f.api(f.preview("notes.bin.conflict-phone123-ab12cd34-7", other)), { unavailable: true });
});

test("every photo keeps a thumbnail while large previews fill only their own budget", async (t) => {
  const f = await fixture(t);
  await f.api("/v1/gallery/link", { volume: f.v.id });
  const older = await f.photo("older.jpg", "2020-01-01T00:00:00.000Z", "blue");
  const newer = await f.photo("newer.jpg", "2026-01-01T00:00:00.000Z", "green");
  const gallery = f.daemon.engine.gallery;
  await gallery.background;
  const derivative = (hash, kind) =>
    f.s.db
      .prepare("SELECT 1 FROM gallery_derivatives WHERE key=?")
      .get(`${hash}-${kind}.jpg`);
  for (const { hash } of [older, newer]) {
    assert.ok(derivative(hash, "thumb"), "every photo is thumbnailed");
    assert.ok(derivative(hash, "large"));
  }
  const forget = (hash, kind) => {
    f.s.db
      .prepare("DELETE FROM gallery_derivatives WHERE key=?")
      .run(`${hash}-${kind}.jpg`);
    fs.rmSync(path.join(f.home, "previews", `${hash}-${kind}.jpg`), {
      force: true,
    });
  };
  forget(older.hash, "thumb");
  forget(newer.hash, "large");
  f.s.db
    .prepare("UPDATE gallery_prepared SET large=0 WHERE hash=?")
    .run(newer.hash);
  f.s.db
    .prepare("INSERT INTO gallery_derivatives VALUES('filler-large.jpg',?,0)")
    .run(512 * 1024 ** 2);
  f.s.db
    .prepare("INSERT INTO gallery_derivatives VALUES('filler-thumb.jpg',1,0)")
    .run();
  gallery.cache.clear();
  gallery.cacheBytes = 0;
  gallery.prepare(f.v.id);
  await gallery.background;
  assert.ok(
    derivative(older.hash, "thumb"),
    "a thumbnail evicted by the former shared budget is rebuilt",
  );
  assert.equal(
    derivative(newer.hash, "large"),
    undefined,
    "background previews stop at their budget",
  );
  await f.api(f.preview("newer.jpg", newer.hash) + "&size=large");
  assert.ok(
    derivative(newer.hash, "large"),
    "opening a photo still renders its large preview",
  );
  assert.equal(
    f.s.db
      .prepare("SELECT 1 FROM gallery_derivatives WHERE key='filler-large.jpg'")
      .get(),
    undefined,
    "a new large preview evicts only large previews",
  );
  assert.ok(
    f.s.db
      .prepare("SELECT 1 FROM gallery_derivatives WHERE key='filler-thumb.jpg'")
      .get(),
    "large previews never evict thumbnails",
  );
  f.s.db
    .prepare("UPDATE gallery_prepared SET large=0 WHERE hash=?")
    .run(older.hash);
  f.s.db
    .prepare("DELETE FROM gallery_derivatives WHERE key LIKE '%-large.jpg'")
    .run();
  const derive = gallery.derivative.bind(gallery);
  gallery.derivative = async () => {
    throw Object.assign(new Error("Previews are busy. Try again."), {
      status: 429,
    });
  };
  await gallery.prepareLarge(f.v.id);
  assert.equal(
    f.s.db
      .prepare("SELECT large FROM gallery_prepared WHERE hash=?")
      .get(older.hash).large,
    0,
    "a busy renderer is retried later, not marked failed",
  );
  gallery.derivative = derive;
  forget(older.hash, "thumb");
  f.s.db
    .prepare(
      "UPDATE gallery_derivatives SET size=? WHERE key='filler-thumb.jpg'",
    )
    .run(1024 ** 3);
  await gallery.prepareThumbnails(f.v.id);
  assert.equal(
    derivative(older.hash, "thumb"),
    undefined,
    "a full thumbnail budget never churns in the background",
  );
});

test("medium previews render at 720 px on their own disk budget and scale down a cached large preview", async (t) => {
  const f = await fixture(t);
  const { hash } = await f.photo("wide.jpg", "2025-01-02T03:04:05.000Z");
  const gallery = f.daemon.engine.gallery;
  await gallery.background;
  const stored = (key) =>
    f.s.db.prepare("SELECT 1 FROM gallery_derivatives WHERE key=?").get(key);
  f.s.db
    .prepare("INSERT INTO gallery_derivatives VALUES('filler-medium.jpg',?,0)")
    .run(512 * 1024 ** 2);
  f.s.db
    .prepare("INSERT INTO gallery_derivatives VALUES('filler-large.jpg',1,0)")
    .run();
  const medium = await f.api(f.preview("wide.jpg", hash) + "&size=medium");
  const meta = await sharp(
    Buffer.from(medium.data.split(",")[1], "base64"),
  ).metadata();
  assert.deepEqual([meta.width, meta.height], [720, 360]);
  assert.ok(fs.existsSync(path.join(f.home, "previews", `${hash}-medium.jpg`)));
  assert.ok(stored(`${hash}-medium.jpg`));
  assert.equal(stored("filler-medium.jpg"), undefined, "a medium preview evicts only medium previews");
  assert.ok(stored("filler-large.jpg"));
  assert.ok(stored(`${hash}-thumb.jpg`), "medium previews never evict thumbnails");
  await gallery.discard(hash, "medium");
  assert.equal(stored(`${hash}-medium.jpg`), undefined);
  assert.equal(fs.existsSync(path.join(f.home, "previews", `${hash}-medium.jpg`)), false);
  await f.api(f.preview("wide.jpg", hash) + "&size=large");
  fs.rmSync(f.s.blob(hash));
  const scaled = await f.api(f.preview("wide.jpg", hash) + "&size=medium");
  assert.equal((await sharp(Buffer.from(scaled.data.split(",")[1], "base64")).metadata()).width, 720, "the cached large preview is the source, not the original");
  await assert.rejects(gallery.derivative(f.v.id, "wide.jpg", hash, "huge"), { status: 400 });
});

test("a medium preview renders from the original when the cached large preview cannot be read", async (t) => {
  const f = await fixture(t);
  const { hash } = await f.photo("wide.jpg", "2025-01-02T03:04:05.000Z");
  await f.daemon.engine.gallery.background;
  const larger = path.join(f.home, "previews", `${hash}-large.jpg`);
  fs.writeFileSync(larger, Buffer.from("not a jpeg"));
  const width = async () => {
    const medium = await f.api(f.preview("wide.jpg", hash) + "&size=medium");
    assert.ok(medium.data, "the medium preview is never unavailable while the original exists");
    return (await sharp(Buffer.from(medium.data.split(",")[1], "base64")).metadata()).width;
  };
  assert.equal(await width(), 720);
  await f.daemon.engine.gallery.discard(hash, "medium");
  await sharp({ create: { width: 2048, height: 1024, channels: 3, background: "red" } }).jpeg().toFile(larger);
  const read = fs.readFileSync;
  fs.readFileSync = function (file, ...rest) {
    if (String(file) === larger) throw Object.assign(new Error("busy"), { code: "EBUSY" });
    return read.call(this, file, ...rest);
  };
  t.after(() => (fs.readFileSync = read));
  assert.equal(await width(), 720);
});

test("regenerating previews drops medium previews and a video's large poster, so medium never comes from a stale poster", async (t) => {
  const { default: ffmpeg } = await import("ffmpeg-static");
  const { execFileSync } = await import("node:child_process");
  const f = await fixture(t);
  await f.api("/v1/gallery/link", { volume: f.v.id, enabled: true });
  const { hash } = await f.photo("one.jpg", "2025-01-02T03:04:05.000Z");
  const clip = path.join(f.home, "sample.mp4");
  execFileSync(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "color=c=blue:s=1280x720:d=0.1", "-c:v", "mpeg4", "-y", clip]);
  const original = fs.readFileSync(clip);
  const video = digest(original);
  fs.writeFileSync(f.s.blob(video), original);
  await f.api("/v1/propose", { volume: f.v.id, path: "clip.mp4", hash: video, size: original.length });
  await f.daemon.engine.gallery.background;
  await f.api(f.preview("one.jpg", hash) + "&size=medium");
  const previews = path.join(f.home, "previews");
  assert.ok(fs.existsSync(path.join(previews, `${hash}-medium.jpg`)));
  await sharp({ create: { width: 2048, height: 1152, channels: 3, background: "red" } }).jpeg().toFile(path.join(previews, `${video}-large.jpg`));
  await f.api("/v1/images", { action: "regenerate" });
  let status;
  for (let i = 0; i < 500; i++) {
    status = await f.api("/v1/images");
    if (status.job.state !== "running") break;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(status.job.state, "complete");
  assert.equal(fs.existsSync(path.join(previews, `${hash}-medium.jpg`)), false, "regenerate drops the medium preview");
  assert.equal(fs.existsSync(path.join(previews, `${video}-large.jpg`)), false, "regenerate drops the video's stale large poster");
  const medium = await f.api(f.preview("clip.mp4", video) + "&size=medium");
  const { dominant } = await sharp(Buffer.from(medium.data.split(",")[1], "base64")).stats();
  assert.ok(dominant.b > dominant.r, "the medium poster comes from the video, not the stale poster");
});

test("an epoch capture date falls back to the date added in pages and counts", async (t) => {
  const f = await fixture(t);
  await f.photo("epoch.jpg", "1970-01-01T00:00:00.000Z", "olive");
  const data = await f.api(f.route);
  const item = data.items.find((row) => row.path === "epoch.jpg");
  assert.equal(item.dateSource, "date added");
  assert.ok(Number(item.date.slice(0, 4)) > 1970);
  assert.deepEqual(data.timeline.map((row) => row.month), [item.date.slice(0, 7)]);
  assert.equal(data.days, undefined, "pages carry no per-day counts");
  assert.equal(data.undated.count, 0);
  const zeroed = await sharp({
    create: { width: 300, height: 200, channels: 3, background: "teal" },
  })
    .withExif({ IFD2: { DateTimeOriginal: "0000:00:00 00:00:00" } })
    .jpeg()
    .toBuffer();
  const hash = digest(zeroed);
  fs.writeFileSync(f.s.blob(hash), zeroed);
  await f.api("/v1/propose", { volume: f.v.id, path: "zeroed.jpg", hash, size: zeroed.length });
  await f.api("/v1/gallery/link", { volume: f.v.id });
  await f.daemon.engine.gallery.background;
  const again = await f.api(f.route);
  assert.equal(again.items.find((row) => row.path === "zeroed.jpg").dateSource, "date added");
  assert.equal(again.undated.count, 0);
  const info = await f.api("/v1/gallery/info?" + new URLSearchParams({ volume: f.v.id, path: "zeroed.jpg", hash }));
  assert.equal(info.captured, undefined, "photo info shows no capture time either");
});

test("a zeroed or epoch DateTimeOriginal falls through to a valid CreateDate", async (t) => {
  const f = await fixture(t);
  const buffer = await sharp({ create: { width: 300, height: 200, channels: 3, background: "khaki" } })
    .withExif({ IFD2: { DateTimeOriginal: "1970:01:01 00:00:00", DateTimeDigitized: "2019:05:06 07:08:09" } })
    .jpeg()
    .toBuffer();
  const hash = digest(buffer);
  fs.writeFileSync(f.s.blob(hash), buffer);
  await f.api("/v1/propose", { volume: f.v.id, path: "digitized.jpg", hash, size: buffer.length });
  await f.api("/v1/gallery/link", { volume: f.v.id });
  await f.daemon.engine.gallery.background;
  const item = (await f.api(f.route)).items.find((row) => row.path === "digitized.jpg");
  assert.equal(item.dateSource, "metadata");
  assert.equal(item.date.slice(0, 19), "2019-05-06T07:08:09");
});

test("zeroed and unparseable dates and any time on 1969-12-31, 1970-01-01 or in month 1970-01 are missing, so other dates from before 1971 keep their place", async (t) => {
  for (const missing of ["1970-01-01T00:00:00", "1970-01-01T05:30:00+05:30", "1969-12-31T19:00:00-05:00", "1970-01-01", "1970-01", "0000-01-01T00:00:00", "0000-00-00T00:00:00", "2024-02-30T10:00:00", "2023-02-29", "2024-04-31T00:00:00", "2024-13", "2024-00", "garbage", "", null])
    assert.equal(realDate(missing), null, String(missing));
  for (const real of ["1956-07-14T10:00:00", "1970-06-01T00:00:00", "1970-01-02T00:00:00", "1969-12-30T23:00:00", "1956-07", "1970-02", "2024-02-29T10:00:00"])
    assert.equal(realDate(real), real);
  assert.deepEqual(galleryDate("scan.jpg", "1956-07-14T10:00:00", "2026-04-02T10:00:00.000Z"), { date: "1956-07-14T10:00:00", source: "metadata" });
  assert.deepEqual(galleryDate("VID_19700101_000012.mp4", null, "2026-04-02T10:00:00.000Z"), { date: "2026-04-02T10:00:00.000Z", source: "date added" }, "an epoch filename is no date");
  assert.deepEqual(galleryDate("IMG_19560714_101500.jpg", null, "2026-04-02T10:00:00.000Z"), { date: "1956-07-14", source: "filename" });
  assert.deepEqual(galleryDate("Phone-ab12/1970/01/x-1.jpg", null, "2026-04-02T10:00:00.000Z"), { date: "2026-04-02T10:00:00.000Z", source: "date added" }, "an epoch album folder is no date");
  assert.deepEqual(galleryDate("Phone-ab12/1970/02/x-1.jpg", null, "2026-04-02T10:00:00.000Z"), { date: "1970-02", source: "album folder" });
  const f = await fixture(t);
  await f.photo("scan.jpg", "1956-07-14T10:00:00.000Z", "navy");
  await f.photo("VID_19700101_000012.jpg", null, "maroon");
  await f.photo("Phone-ab12/1970/01/epoch-1.jpg", null, "purple");
  const data = await f.api(f.route);
  const scan = data.items.find((row) => row.path === "scan.jpg");
  assert.equal(scan.date, "1956-07-14T10:00:00.000Z");
  assert.equal(scan.dateSource, "metadata");
  for (const name of ["VID_19700101_000012.jpg", "Phone-ab12/1970/01/epoch-1.jpg"])
    assert.equal(data.items.find((row) => row.path === name).dateSource, "date added", name);
  assert.ok(data.timeline.some((row) => row.month === "1956-07"));
  assert.ok(!data.timeline.some((row) => row.month.startsWith("1970")), "no epoch month reaches the rail");
});

test("photos without any date still page through the whole gallery", async (t) => {
  const f = await fixture(t);
  await f.api("/v1/gallery/link", { volume: f.v.id });
  for (let i = 0; i < 62; i++)
    await f.photo(
      `undated-${String(i).padStart(2, "0")}.jpg`,
      null,
      `rgb(${i},${i},${i})`,
    );
  await f.daemon.engine.gallery.background;
  f.s.db.prepare("DELETE FROM revisions").run();
  const first = await f.api(f.route);
  assert.equal(first.items.length, 60);
  assert.ok(first.next, "an undated page still has a cursor");
  const second = await f.api(
    f.route + "&after=" + encodeURIComponent(first.next),
  );
  assert.equal(second.items.length, 2);
  assert.deepEqual(first.timeline, [], "no dated month exists");
  assert.deepEqual(first.undated, { count: 62, videos: 0, rev: 62 }, "the undated photos are counted for the header and carry the newest revision");
});

test("undated photos page after every dated photo, also across month seeks and newer pages", async (t) => {
  const f = await fixture(t);
  await f.api("/v1/gallery/link", { volume: f.v.id });
  for (let i = 0; i < 61; i++) await f.photo(`undated-${String(i).padStart(2, "0")}.jpg`, null, `rgb(${i},0,0)`);
  await f.photo("2026-03.jpg", "2026-03-10T12:00:00.000Z", "blue");
  await f.photo("2024-05.jpg", "2024-05-10T12:00:00.000Z", "green");
  await f.daemon.engine.gallery.background;
  f.s.db.prepare("DELETE FROM revisions").run();
  const first = await f.api(f.route);
  assert.deepEqual(first.items.slice(0, 2).map((row) => row.path), ["2026-03.jpg", "2024-05.jpg"]);
  assert.ok(first.items.slice(2).every((row) => row.date === null));
  const second = await f.api(f.route + "&after=" + encodeURIComponent(first.next));
  assert.equal(second.items.length, 3);
  assert.ok(second.items.every((row) => row.date === null));
  assert.equal(second.next, null);
  const jump = await f.api(f.route + "&month=2024-05");
  assert.equal(jump.items[0].path, "2024-05.jpg");
  assert.ok(jump.items.slice(1).every((row) => row.date === null), "undated photos follow the oldest month");
  const newer = await f.api(f.route + "&before=" + encodeURIComponent(jump.previous));
  assert.deepEqual(newer.items.map((row) => row.path), ["2026-03.jpg"]);
});

test("gallery is explicit, chronological, scoped and respects exclusions even for cached previews", async (t) => {
  const f = await fixture(t);
  await f.api("/v1/gallery/link", { volume: f.v.id });
  assert.equal((await f.api("/v1/catalog")).volumes[0].gallery, true);
  assert.equal(f.daemon.engine.status().volumes[0].gallery, true);
  const older = await f.photo("older.jpg", "2020-03-04T12:00:00.000Z");
  await f.photo("newer.jpg", "2026-04-05T12:00:00.000Z", "blue");
  await f.photo("unknown.jpg", null, "green");
  const data = await f.api(f.route);
  assert.deepEqual(
    data.items.map((row) => row.path),
    ["unknown.jpg", "newer.jpg", "older.jpg"],
  );
  assert.equal(data.items[0].captured, null);
  assert.equal(data.items[0].dateSource, "date added");
  const rest = await f.api(
    f.route + "&after=" + encodeURIComponent(data.items[0].cursor),
  );
  assert.deepEqual(
    rest.items.map((row) => row.path),
    ["newer.jpg", "older.jpg"],
  );
  await f.daemon.engine.gallery.background;
  fs.writeFileSync(path.join(f.v.path, ".arcaignore"), "older.jpg\n");
  assert.equal(
    (await f.api(f.route)).items.some((row) => row.path === "older.jpg"),
    false,
  );
  await assert.rejects(f.api(f.preview("older.jpg", older.hash)), {
    status: 404,
  });
  await assert.rejects(f.api("/v1/gallery?volume=missing"), { status: 404 });
});

test("the gallery reports year and month periods and photos from earlier years on a date", async (t) => {
  const f = await fixture(t);
  const colors = ["red", "green", "blue", "yellow", "purple", "orange", "teal", "pink", "gray"];
  const dates = [
    ["a.jpg", "2026-09-12T10:00:00.000Z"],
    ["b.jpg", "2026-09-12T11:00:00.000Z"],
    ["c.jpg", "2026-09-11T09:00:00.000Z"],
    ["d.jpg", "2025-09-12T09:00:00.000Z"],
    ["e.jpg", "2025-09-12T10:00:00.000Z"],
    ["f.jpg", "2025-09-12T11:00:00.000Z"],
    ["g.jpg", "2024-09-12T08:00:00.000Z"],
    ["h.jpg", "2024-03-01T08:00:00.000Z"],
  ];
  for (const [index, [name, captured]] of dates.entries()) await f.photo(name, captured, colors[index]);
  const page = await f.api(f.route);
  assert.equal(page.days, undefined, "clients group days themselves, so pages carry no per-day counts");
  const years = await f.api(`/v1/gallery/periods?volume=${f.v.id}&level=year`);
  assert.deepEqual(years.periods.map((p) => [p.period, p.count]), [["2026", 3], ["2025", 3], ["2024", 2]]);
  assert.equal(years.periods[0].path, "b.jpg", "the representative is the newest photo of the period");
  assert.ok(years.periods.every((p) => p.hash && p.kind === "image"));
  const months = await f.api(`/v1/gallery/periods?volume=${f.v.id}&level=month`);
  assert.deepEqual(months.periods.map((p) => [p.period, p.count]), [["2026-09", 3], ["2025-09", 3], ["2024-09", 1], ["2024-03", 1]]);
  const memories = await f.api(`/v1/gallery/memories?volume=${f.v.id}&day=09-12&year=2026`);
  assert.deepEqual(memories.memories.map((m) => [m.year, m.count]), [["2025", 3], ["2024", 1]], "earlier years only, newest first");
  assert.ok(memories.memories.every((m) => m.cursor === `${m.cursor.split("|")[0]}|${m.path}` && m.cursor.startsWith(`${m.year}-09-12`)), "each card carries the cursor of its own photo");
  assert.deepEqual((await f.api(`/v1/gallery/memories?volume=${f.v.id}&day=12-25&year=2026`)).memories, []);
  for (const bad of ["day=13-45&year=2026", "day=09-12&year=26", "day=&year=", "level=week"]) {
    const route = bad.startsWith("level") ? `/v1/gallery/periods?volume=${f.v.id}&${bad}` : `/v1/gallery/memories?volume=${f.v.id}&${bad}`;
    await assert.rejects(f.api(route), (error) => error.status === 400, bad);
  }
});

test("old photos use EXIF capture date and unsupported media keep a usable listing", async (t) => {
  const f = await fixture(t);
  const image = await sharp({
    create: { width: 20, height: 30, channels: 3, background: "red" },
  })
    .withExif({ IFD2: { DateTimeOriginal: "2018:07:09 10:11:12" } })
    .jpeg()
    .toBuffer();
  fs.writeFileSync(path.join(f.v.path, "old.jpg"), image);
  fs.writeFileSync(
    path.join(f.v.path, "broken.heic"),
    "unsupported test image",
  );
  fs.writeFileSync(path.join(f.v.path, "clip.mov"), "video");
  fs.writeFileSync(path.join(f.v.path, "notes.txt"), "not an image");
  await f.daemon.engine.cycle();
  await f.api(f.route);
  await f.daemon.engine.gallery.index(f.v.id);
  const data = await f.api(f.route);
  assert.equal(data.items.length, 3);
  assert.equal(
    data.items.find((row) => row.path === "old.jpg").captured,
    "2018-07-09T10:11:12",
  );
  assert.equal(data.items.find((row) => row.path === "clip.mov").kind, "video");
  assert.deepEqual(
    data.timeline.reduce((sum, row) => [sum[0] + row.count, sum[1] + row.videos], [0, 0]),
    [3, 1],
    "the timeline tells videos apart from photos",
  );
  const clipHash = data.items.find((row) => row.path === "clip.mov").hash;
  assert.equal(
    f.s.db
      .prepare("SELECT date_checked FROM gallery_metadata WHERE hash=?")
      .get(clipHash).date_checked,
    2,
  );
  assert.equal(await f.daemon.engine.gallery.index(f.v.id), false);

  const broken = data.items.find((row) => row.path === "broken.heic");
  assert.deepEqual(await f.api(f.preview(broken.path, broken.hash)), {
    unavailable: true,
  });
});

test("a replica without its hub lists a photo added on disk with its preview and details, and a deleted photo leaves the grid", async (t) => {
  const f = await fixture(t);
  await f.api("/v1/gallery/link", { volume: f.v.id });
  await f.photo("old.jpg", "2026-01-01T00:00:00.000Z", "blue");
  const home = path.join(f.home, "replica-away");
  init(home, { port: 0, name: "Viewer", role: "replica" });
  const replica = await start(home, { timer: false });
  const call = async (route, body) => {
    const response = await fetch(`http://127.0.0.1:${replica.port}${route}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { Authorization: `Bearer ${replica.engine.config.adminToken}`, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const data = await response.json();
    if (!response.ok) throw Object.assign(new Error(data.error), { status: response.status });
    return data;
  };
  try {
    const invite = await f.api("/v1/devices", { name: "Viewer", role: "replica" });
    await call("/v1/connect", { url: `http://127.0.0.1:${f.daemon.port}`, token: invite.token });
    await call("/v1/select", { id: f.v.id });
    await replica.engine.cycle();
    await replica.engine.gallery.background;
    assert.deepEqual((await call(f.route)).items.map((item) => item.path), ["old.jpg"]);

    replica.engine.config.hub.url = "http://127.0.0.1:1";
    const folder = replica.engine.store.volume(f.v.id).path;
    const added = await sharp({ create: { width: 800, height: 600, channels: 3, background: "green" } }).jpeg().toBuffer();
    fs.writeFileSync(path.join(folder, "new.jpg"), added);
    fs.unlinkSync(path.join(folder, "old.jpg"));
    await replica.engine.reconcileLocal(f.v.id, ["new.jpg", "old.jpg"]);
    let items = [];
    for (let i = 0; i < 100; i++) {
      await replica.engine.gallery.background;
      items = (await call(f.route)).items;
      if (items.length === 1 && items[0].path === "new.jpg") break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.deepEqual(items.map((item) => item.path), ["new.jpg"], "the new photo is listed and the deleted one is gone");
    const hash = digest(added);
    assert.equal(items[0].hash, hash);
    assert.match((await call(f.preview("new.jpg", hash))).data, /^data:image\/jpeg;base64,/, "it renders from the local copy");
    assert.equal((await call(`/v1/gallery/info?volume=${f.v.id}&path=new.jpg&hash=${hash}`)).width, 800, "and shows its details");
    const clip = Buffer.from("not really a video");
    fs.writeFileSync(path.join(folder, "clip.mp4"), clip);
    await replica.engine.reconcileLocal(f.v.id, ["clip.mp4"]);
    assert.ok((await call(`/v1/gallery/playback?volume=${f.v.id}&path=clip.mp4&hash=${digest(clip)}`)).url, "a video added offline plays from the local copy");
  } finally {
    await replica.engine.gallery?.background;
    await replica.close();
  }
});

test("replicas render selected local previews and never ask the hub for photos they do not hold", async (t) => {
  const f = await fixture(t);
  await f.api("/v1/gallery/link", { volume: f.v.id });
  const { hash } = await f.photo("photo.jpg", "2026-01-01T00:00:00.000Z");
  const home = path.join(f.home, "replica");
  init(home, { port: 0, name: "Viewer", role: "replica" });
  const replica = await start(home, { timer: false });
  const call = async (route, body) => {
    const response = await fetch(`http://127.0.0.1:${replica.port}${route}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Authorization: `Bearer ${replica.engine.config.adminToken}`,
        "Content-Type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const data = await response.json();
    if (!response.ok)
      throw Object.assign(new Error(data.error), { status: response.status });
    return data;
  };
  try {
    const invite = await f.api("/v1/devices", {
      name: "Viewer",
      role: "replica",
    });
    await call("/v1/connect", {
      url: `http://127.0.0.1:${f.daemon.port}`,
      token: invite.token,
    });
    await call("/v1/select", { id: f.v.id });
    await replica.engine.cycle();
    assert.equal(
      fs.existsSync(replica.engine.store.blob(hash)),
      false,
      "a replica keeps the photo only in its working copy",
    );
    assert.equal(replica.engine.status().volumes[0].gallery, true);
    assert.equal(JSON.parse(fs.readFileSync(replica.engine.store.configPath, "utf8")).catalog.find((folder) => folder.id === f.v.id).gallery, true, "the replica keeps the hub's gallery flag in its saved catalog");
    assert.equal((await call(f.route)).items[0].path, "photo.jpg");
    await replica.engine.gallery.background;
    assert.ok(
      fs.existsSync(path.join(home, "previews", `${hash}-large.jpg`)),
      "sync prepares large previews without opening the viewer",
    );
    const remote = replica.engine.json.bind(replica.engine);
    let previewRequests = 0;
    replica.engine.json = async (route, ...args) => {
      if (route.startsWith("/v1/gallery/preview?")) {
        previewRequests++;
        throw new Error("Hub unavailable");
      }
      return remote(route, ...args);
    };
    const onlineRequest = replica.engine.request.bind(replica.engine);
    replica.engine.request = async () => {
      throw new Error("Hub offline");
    };
    assert.equal((await call(f.route)).items[0].path, "photo.jpg");
    assert.equal((await call("/v1/remote")).volumes[0].id, f.v.id);
    const info = await call(
      "/v1/gallery/info?" +
        new URLSearchParams({ volume: f.v.id, path: "photo.jpg", hash }),
    );
    assert.ok(info);
    replica.engine.request = onlineRequest;
    assert.match(
      (await call(f.preview("photo.jpg", hash))).data,
      /^data:image\/jpeg;base64,/,
    );
    assert.match(
      (await call(f.preview("photo.jpg", hash) + "&size=large")).data,
      /^data:image\/jpeg;base64,/,
    );
    assert.equal(
      previewRequests,
      0,
      "local thumbnails and full previews never contact the hub",
    );
    const binary = await call(
      f.preview("photo.jpg", hash).replace("/preview?", "/preview-url?"),
    );
    assert.equal(binary.data, undefined);
    const image = await fetch(binary.url);
    assert.equal(image.status, 200);
    assert.equal(image.headers.get("content-type"), "image/jpeg");
    assert.ok((await image.arrayBuffer()).byteLength > 0);
    assert.equal(previewRequests, 0);
    const { rev } = replica.engine.store.current(f.v.id, "photo.jpg");
    assert.match(
      (await call(`${f.preview("photo.jpg", hash)}&rev=${rev}`)).data,
      /^data:image\/jpeg;base64,/,
    );
    assert.equal(previewRequests, 0, "the current revision renders from the local copy");
    await assert.rejects(call(`${f.preview("photo.jpg", hash)}&rev=${rev + 1}`));
    assert.equal(previewRequests, 1, "only other retained revisions come from the hub");
    previewRequests = 0;
    const realFetch = globalThis.fetch;
    let silent = true;
    globalThis.fetch = (url, options) =>
      silent &&
      String(url).startsWith(`http://127.0.0.1:${f.daemon.port}/v1/gallery/preview?`)
        ? new Promise((_, reject) =>
            options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true }),
          )
        : realFetch(url, options);
    replica.engine.json = remote;
    replica.engine.previewTimeoutMs = 150;
    replica.engine.largePreviewTimeoutMs = 600;
    const deadlines = [];
    const nativeTimeout = AbortSignal.timeout;
    const timeout = t.mock.method(AbortSignal, "timeout", (milliseconds) => {
      deadlines.push(milliseconds);
      return nativeTimeout(milliseconds);
    });
    try {
      const slow = async (suffix) => {
        deadlines.length = 0;
        const error = await call(`${f.preview("photo.jpg", hash)}&rev=${rev + 1}${suffix}`).catch((e) => e);
        return { error, deadlines: [...deadlines] };
      };
      const small = await slow("");
      assert.equal(small.error.status, 504);
      assert.match(small.error.message, /The hub took too long to prepare this preview/);
      assert.doesNotMatch(small.error.message, /unavailable/i);
      assert.deepEqual(small.deadlines, [150], "the thumbnail uses its short abort deadline");
      const large = await slow("&size=large");
      assert.equal(large.error.status, 504);
      assert.deepEqual(large.deadlines, [600], "size=large uses its longer abort deadline");
      assert.equal(replica.engine.hubUnavailable, false, "a slow answer never marks a reachable hub as down");
      globalThis.fetch = (url, options) =>
        String(url).startsWith(`http://127.0.0.1:${f.daemon.port}/v1/gallery/preview?`)
          ? Promise.reject(new TypeError("fetch failed"))
          : realFetch(url, options);
      const down = await slow("");
      assert.equal(down.error.status, 503, "an unreachable hub still reads as unavailable");
      assert.match(down.error.message, /Hub unavailable/);
    } finally {
      timeout.mock.restore();
      silent = false;
      globalThis.fetch = realFetch;
      replica.engine.json = async (route, ...args) => {
        if (route.startsWith("/v1/gallery/preview?")) {
          previewRequests++;
          throw new Error("Hub unavailable");
        }
        return remote(route, ...args);
      };
      replica.engine.hubUnavailable = false;
    }
    previewRequests = 0;
    const localFolder = replica.engine.store.volume(f.v.id);
    fs.writeFileSync(path.join(localFolder.path, ".arcaignore"), "photo.jpg\n");
    await assert.rejects(call(f.preview("photo.jpg", hash)), { status: 404 });
    assert.equal(
      previewRequests,
      0,
      "exclusions still protect cached local previews",
    );
    fs.unlinkSync(path.join(localFolder.path, ".arcaignore"));
    const local = path.join(localFolder.path, "photo.jpg");
    const original = fs.readFileSync(local);
    fs.unlinkSync(local);
    replica.engine.json = async (route, ...args) => {
      if (route.startsWith("/v1/gallery/preview?")) previewRequests++;
      return remote(route, ...args);
    };
    assert.match(
      (await call(f.preview("photo.jpg", hash))).data,
      /^data:image\/jpeg;base64,/,
      "a preview already rendered here stays available",
    );
    replica.engine.gallery.cache.clear();
    for (const name of fs.readdirSync(path.join(home, "previews")))
      fs.rmSync(path.join(home, "previews", name), { force: true });
    replica.engine.store.db.prepare("DELETE FROM gallery_derivatives").run();
    await assert.rejects(call(f.preview("photo.jpg", hash)), { status: 409 });
    const viewer = await call(
      f.preview("photo.jpg", hash).replace("/preview?", "/preview-url?"),
    );
    assert.equal((await fetch(viewer.url)).status, 409);
    assert.equal(
      previewRequests,
      0,
      "a replica never asks the hub for a photo it does not hold",
    );
    fs.writeFileSync(local, original);
    assert.equal(
      replica.engine.store.localContent(f.v.id, "photo.jpg", hash),
      null,
      "a rewrite not yet rescanned is never read under the old hash",
    );
    await assert.rejects(call(f.preview("photo.jpg", "0".repeat(64))), {
      status: 404,
    });
    replica.engine.store.db
      .prepare("UPDATE files SET deleted=1 WHERE volume=? AND path=?")
      .run(f.v.id, "photo.jpg");
    // Cached local derivatives must not bypass the current remote deletion check.
    await f.api("/v1/delete-file", {
      volume: f.v.id,
      path: "photo.jpg",
      rev: f.s.current(f.v.id, "photo.jpg").rev,
    });
    await assert.rejects(call(f.preview("photo.jpg", hash)), { status: 404 });
    replica.engine.store.db
      .prepare("UPDATE volumes SET selected=0 WHERE id=?")
      .run(f.v.id);
    await assert.rejects(call(f.route), { status: 403 });
    await assert.rejects(call(f.preview("photo.jpg", hash)), { status: 403 });
  } finally {
    await replica.close();
  }
});

test("gallery pages remain bounded and traverse all same-date paths without duplicates", async (t) => {
  const f = await fixture(t);
  await f.photo("source.jpg", "2026-01-01T00:00:00.000Z");
  const source = f.s.current(f.v.id, "source.jpg");
  for (let i = 0; i < 130; i++)
    f.s.setFile({ ...source, path: `photo-${i}.jpg` });
  const names = [];
  let after = "";
  do {
    const data = await f.api(f.route + "&after=" + encodeURIComponent(after));
    assert.ok(data.items.length <= 60);
    names.push(...data.items.map((row) => row.path));
    after = data.next;
  } while (after);
  assert.equal(names.length, 131);
  assert.equal(new Set(names).size, 131);
});

test("filename and album dates preserve precision, and timeline seeks unloaded months", async (t) => {
  const f = await fixture(t);
  await f.photo("Screenshot 2022-03-04 image.jpg", null);
  await f.photo("Phone-abcd/2021/06/photo.jpg", null, "blue");
  const data = await f.api(f.route);
  assert.equal(data.items[0].date, "2022-03-04");
  assert.equal(data.items[1].date, "2021-06");
  assert.deepEqual(
    data.timeline.map((row) => row.month),
    ["2022-03", "2021-06"],
  );
  for (const row of data.timeline)
    assert.equal(
      row.rev,
      Math.max(...data.items.filter((item) => item.date.startsWith(row.month)).map((item) => item.rev)),
      "each month carries its newest revision so clients notice edits that keep the count",
    );
  const jump = await f.api(f.route + "&month=2021-06");
  assert.equal(jump.items[0].date, "2021-06");
  await assert.rejects(f.api(f.route + "&month=2021-99"), { status: 400 });
});

test("folder retention requires hub admin, confirms changes and persists its policy", async (t) => {
  const f = await fixture(t);
  const file = path.join(f.v.path, "version.txt");
  for (const content of ["first", "second"]) {
    fs.writeFileSync(file, content);
    f.s.scanHub();
  }
  const invite = await f.api("/v1/devices", {
    name: "Replica",
    role: "replica",
  });
  await assert.rejects(
    f.api("/v1/folder-retention", { id: f.v.id, mode: "off" }, invite.token),
    (error) => error.status === 403,
  );
  const preview = await f.api("/v1/folder-retention", {
    id: f.v.id,
    mode: "off",
  });
  assert.equal(preview.remove, 1);
  await assert.rejects(
    f.api("/v1/folder-retention", {
      id: f.v.id,
      mode: "off",
      apply: true,
      confirmation: "stale",
    }),
    (error) => error.status === 409,
  );
  assert.equal(f.s.history(f.v.id, "version.txt").length, 2);
  await f.api("/v1/folder-retention", {
    id: f.v.id,
    mode: "off",
    apply: true,
    confirmation: preview.confirmation,
  });
  assert.equal(f.s.history(f.v.id, "version.txt").length, 1);
  assert.equal((await f.api("/v1/status")).folderRetention[f.v.id], "off");
  assert.equal(fs.readFileSync(file, "utf8"), "second");
});

test("gallery original download authenticates and rejects stale or deleted photos", async (t) => {
  const f = await fixture(t);
  const { hash, buffer } = await f.photo(
    "original.jpg",
    "2026-08-15T12:00:00.000Z",
  );
  const url =
    `http://127.0.0.1:${f.daemon.port}/v1/gallery/download?` +
    new URLSearchParams({ volume: f.v.id, path: "original.jpg", hash });
  const headers = {
    Authorization: `Bearer ${f.daemon.engine.config.adminToken}`,
  };
  assert.notEqual((await fetch(url)).status, 200);
  const response = await fetch(url, { headers });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-disposition"), /attachment/);
  assert.equal(
    digest(Buffer.from(await response.arrayBuffer())),
    digest(buffer),
  );
  assert.equal(
    (await fetch(url.replace(hash, "0".repeat(64)), { headers })).status,
    404,
  );
  await f.api("/v1/delete-file", {
    volume: f.v.id,
    path: "original.jpg",
    rev: f.s.current(f.v.id, "original.jpg").rev,
  });
  assert.equal((await fetch(url, { headers })).status, 404);
});

test("photo info reads original EXIF and rejects stale or hidden files", async (t) => {
  const f = await fixture(t);
  const buffer = await sharp({
    create: { width: 800, height: 600, channels: 3, background: "blue" },
  })
    .withExif({
      IFD0: { Make: "Test camera", Model: "Model One", Orientation: "6" },
      IFD2: {
        DateTimeOriginal: "2024:06:15 12:34:56",
        OffsetTimeOriginal: "+07:00",
        LensModel: "Prime 35",
        FNumber: "28/10",
        ExposureTime: "1/125",
        ISOSpeedRatings: "200",
        FocalLength: "35/1",
      },
      IFD3: {
        GPSLatitudeRef: "N",
        GPSLatitude: "13/1 45/1 0/1",
        GPSLongitudeRef: "E",
        GPSLongitude: "100/1 30/1 0/1",
      },
    })
    .jpeg()
    .toBuffer();
  const hash = digest(buffer);
  fs.writeFileSync(f.s.blob(hash), buffer);
  await f.api("/v1/propose", {
    volume: f.v.id,
    path: "exif.jpg",
    hash,
    size: buffer.length,
  });
  const route =
    "/v1/gallery/info?" +
    new URLSearchParams({ volume: f.v.id, path: "exif.jpg", hash });
  const info = await f.api(route);
  assert.equal(info.make, "Test camera");
  assert.equal(info.model, "Model One");
  assert.equal(info.lens, "Prime 35");
  assert.equal(info.aperture, 2.8);
  assert.equal(info.exposure, 1 / 125);
  assert.equal(info.iso, 200);
  assert.equal(info.focalLength, 35);
  assert.equal(info.captured, "2024-06-15T12:34:56");
  assert.equal(info.offset, "+07:00");
  assert.deepEqual(info.location, { latitude: 13.75, longitude: 100.5 });
  assert.equal(info.width * info.height, 480000);
  await assert.rejects(f.api(route, undefined, "invalid"), { status: 401 });
  await assert.rejects(f.api(route.replace(hash, "a".repeat(64))), {
    status: 404,
  });
  const plain = await f.photo("plain.jpg");
  const plainInfo = await f.api(
    "/v1/gallery/info?" +
      new URLSearchParams({
        volume: f.v.id,
        path: "plain.jpg",
        hash: plain.hash,
      }),
  );
  assert.equal(plainInfo.width, 1000);
  assert.equal(plainInfo.height, 500);
  assert.equal(plainInfo.format, "JPEG");
  assert.equal(plainInfo.hasHistory, false);
  assert.ok(plainInfo.accepted.date);
  await f.api("/v1/propose", {
    volume: f.v.id,
    path: "plain.jpg",
    hash,
    size: buffer.length,
    base: f.s.current(f.v.id, "plain.jpg").rev,
  });
  const revised = await f.api(
    "/v1/gallery/info?" +
      new URLSearchParams({ volume: f.v.id, path: "plain.jpg", hash }),
  );
  assert.equal(revised.hasHistory, true);
  await f.api("/v1/delete-file", {
    volume: f.v.id,
    path: "exif.jpg",
    rev: f.s.current(f.v.id, "exif.jpg").rev,
  });
  await assert.rejects(f.api(route), { status: 404 });
});

test("existing videos are reindexed by capture date and interleave with photos", async (t) => {
  const { default: ffmpeg } = await import("ffmpeg-static");
  const { execFileSync } = await import("node:child_process");
  const f = await fixture(t);
  const clip = path.join(f.home, "dated.mp4");
  execFileSync(ffmpeg, [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "color=c=blue:s=32x32:d=0.1",
    "-c:v",
    "mpeg4",
    "-metadata",
    "creation_time=2025-09-10T12:00:00Z",
    "-y",
    clip,
  ]);
  const original = fs.readFileSync(clip);
  const hash = digest(original);
  fs.writeFileSync(f.s.blob(hash), original);
  await f.api("/v1/propose", {
    volume: f.v.id,
    path: "random-id.mp4",
    hash,
    size: original.length,
  });
  await f.photo("newer.jpg", "2025-09-11T12:00:00.000Z", "red");
  await f.photo("older.jpg", "2025-09-09T12:00:00.000Z", "green");
  await f.daemon.engine.gallery.background;
  // Simulate an existing index from the version that only read image EXIF.
  f.s.db
    .prepare(
      "UPDATE gallery_metadata SET captured=NULL,date_checked=1 WHERE hash=?",
    )
    .run(hash);
  const pending = await f.api(f.route);
  assert.equal(pending.indexing, true);
  await f.daemon.engine.gallery.background;
  const page = await f.api(f.route);
  assert.equal(page.indexing, false);
  assert.deepEqual(
    page.items.map((item) => item.path),
    ["newer.jpg", "random-id.mp4", "older.jpg"],
  );
  assert.equal(page.items[1].date, "2025-09-10T12:00:00.000Z");
  assert.equal(page.items[1].dateSource, "metadata");
  assert.deepEqual(
    page.timeline.map((item) => item.month),
    ["2025-09"],
  );
  const after = await f.api(
    f.route + "&after=" + encodeURIComponent(page.items[0].cursor),
  );
  assert.deepEqual(
    after.items.map((item) => item.path),
    ["random-id.mp4", "older.jpg"],
  );
  assert.equal(digest(fs.readFileSync(f.s.blob(hash))), hash);
  // A timestamp supplied by the phone remains authoritative.
  f.s.db
    .prepare(
      "UPDATE gallery_metadata SET captured=?,date_checked=0 WHERE hash=?",
    )
    .run("2025-09-08T00:00:00.000Z", hash);
  await f.daemon.engine.gallery.index(f.v.id);
  assert.equal(
    (await f.api(f.route)).items.at(-1).captured,
    "2025-09-08T00:00:00.000Z",
  );
});

test("videos have cached JPEG posters without changing their originals", async (t) => {
  const { default: ffmpeg } = await import("ffmpeg-static");
  const { execFileSync } = await import("node:child_process");
  const f = await fixture(t);
  const clip = path.join(f.home, "sample.mp4");
  execFileSync(ffmpeg, [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "color=c=blue:s=320x180:d=0.1",
    "-c:v",
    "mpeg4",
    "-y",
    clip,
  ]);
  const original = fs.readFileSync(clip);
  const hash = digest(original);
  fs.writeFileSync(f.s.blob(hash), original);
  await f.api("/v1/propose", {
    volume: f.v.id,
    path: "clip.mp4",
    hash,
    size: original.length,
  });
  const poster = await f.api(f.preview("clip.mp4", hash));
  assert.match(poster.data, /^data:image\/jpeg;base64,/);
  const dimensions = await sharp(
    Buffer.from(poster.data.split(",")[1], "base64"),
  ).metadata();
  assert.ok(dimensions.width <= 360 && dimensions.height <= 360);
  assert.equal(digest(fs.readFileSync(f.s.blob(hash))), hash);
  f.daemon.engine.gallery = new Gallery(f.s);
  assert.deepEqual(await f.api(f.preview("clip.mp4", hash)), poster);
  await assert.rejects(f.api(f.preview("clip.mp4", "0".repeat(64))), {
    status: 404,
  });
});

test(
  "gallery lists files while metadata indexing is stalled",
  { timeout: 5000 },
  async (t) => {
    const f = await fixture(t);
    await f.photo("pending.jpg", null);
    const gallery = f.daemon.engine.gallery;
    await gallery.background;
    f.s.db.prepare("DELETE FROM gallery_metadata").run();
    let release;
    const pending = new Promise((resolve) => {
      release = resolve;
    });
    gallery.indexing.set(f.v.id, pending);
    try {
      const data = await f.api(f.route);
      assert.equal(data.indexing, true);
      assert.equal(data.items[0].path, "pending.jpg");
      assert.ok(await f.api("/v1/status"));
    } finally {
      release();
      gallery.indexing.delete(f.v.id);
    }
  },
);

test("gallery video playback streams ranges and scopes native access to a current original", async (t) => {
  const f = await fixture(t);
  const buffer = Buffer.from("0123456789-video-fixture");
  const hash = digest(buffer);
  fs.writeFileSync(f.s.blob(hash), buffer);
  await f.api("/v1/propose", {
    volume: f.v.id,
    path: "clip.mp4",
    hash,
    size: buffer.length,
  });
  const query = new URLSearchParams({ volume: f.v.id, path: "clip.mp4", hash });
  const { url } = await f.api("/v1/gallery/playback?" + query);
  assert.ok(!url.includes(f.daemon.engine.config.adminToken));
  let r = await fetch(url, { headers: { Range: "bytes=2-5" } });
  assert.equal(r.status, 206);
  assert.equal(r.headers.get("content-range"), `bytes 2-5/${buffer.length}`);
  assert.equal(await r.text(), "2345");
  r = await fetch(url, { method: "HEAD" });
  assert.equal(r.status, 200);
  assert.equal(Number(r.headers.get("content-length")), buffer.length);
  assert.equal(await r.text(), "");
  r = await fetch(url, { headers: { Range: "bytes=-7" } });
  assert.equal(await r.text(), "fixture");
  assert.equal(
    (await fetch(url, { headers: { Range: "bytes=999-" } })).status,
    416,
  );
  assert.equal(
    (await fetch(url, { headers: { Origin: "https://evil.example" } })).status,
    401,
  );
  const direct = `http://127.0.0.1:${f.daemon.port}/v1/gallery/media?${query}`;
  assert.equal((await fetch(direct)).status, 401);
  assert.equal(
    (await fetch(url.replace(/ticket=.*/, "ticket=wrong"))).status,
    401,
  );
  f.s.db
    .prepare("UPDATE files SET deleted=1 WHERE volume=? AND path=?")
    .run(f.v.id, "clip.mp4");
  assert.equal((await fetch(url)).status, 404);
});

test("marking an existing gallery prepares both preview sizes without requests and reuses them after restart", async (t) => {
  const f = await fixture(t);
  // More than the old queue limit, with distinct originals and no gallery page calls.
  for (let i = 0; i < 260; i++) {
    const buffer = await sharp({
      create: {
        width: 2,
        height: 2,
        channels: 3,
        background: { r: i % 256, g: Math.floor(i / 256), b: 0 },
      },
    })
      .png()
      .toBuffer();
    const hash = digest(buffer);
    fs.writeFileSync(f.s.blob(hash), buffer);
    f.s.db
      .prepare(
        "INSERT INTO files(volume,path,hash,size,deleted,rev,path_key) VALUES(?,?,?,?,0,?,?)",
      )
      .run(f.v.id, `${i}.png`, hash, buffer.length, i + 1, `${i}.png`);
  }
  f.daemon.engine.gallery.mark(f.v.id);
  await f.daemon.engine.gallery.background;
  assert.equal(
    f.s.db.prepare("SELECT count(*) n FROM gallery_prepared").get().n,
    260,
  );
  assert.equal(
    f.s.db.prepare("SELECT count(*) n FROM gallery_derivatives").get().n,
    520,
  );
  f.daemon.engine.gallery.close();
  const next = new Gallery(f.s);
  f.daemon.engine.gallery = next;
  next.render = () => {
    throw new Error("Must reuse persistent thumbnails");
  };
  next.resume();
  await next.background;
  const row = f.s.current(f.v.id, "0.png");
  assert.match(
    (await next.preview(f.v.id, "0.png", row.hash)).data,
    /^data:image\/jpeg/,
  );
  assert.ok(
    (await next.derivative(f.v.id, "0.png", row.hash, "large")).bytes.length,
  );
});

test("web video ranges require an active browser session, including after logout", async (t) => {
  const f = await fixture(t);
  const { issueWebCode } = await import("../packages/daemon/web.js");
  const buffer = Buffer.from("0123456789"),
    hash = digest(buffer);
  fs.writeFileSync(f.s.blob(hash), buffer);
  await f.api("/v1/propose", {
    volume: f.v.id,
    path: "clip.mp4",
    hash,
    size: buffer.length,
  });
  const base = `http://127.0.0.1:${f.daemon.port}`;
  const login = await fetch(base + "/auth/login", {
    method: "POST",
    headers: { Origin: base, "Content-Type": "application/json" },
    body: JSON.stringify({ code: issueWebCode(f.home).code }),
  });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const response = await fetch(
    base +
      "/v1/gallery/playback?" +
      new URLSearchParams({ volume: f.v.id, path: "clip.mp4", hash }),
    { headers: { Cookie: cookie } },
  );
  const playback = await response.json();
  assert.ok(playback.url.startsWith("/v1/gallery/media?"));
  assert.ok(!playback.url.includes("ticket="));
  const r = await fetch(base + playback.url, {
    headers: { Cookie: cookie, Range: "bytes=4-7" },
  });
  assert.equal(r.status, 206);
  assert.equal(await r.text(), "4567");
  await fetch(base + "/auth/logout", {
    method: "POST",
    headers: { Cookie: cookie, Origin: base },
  });
  assert.equal(
    (
      await fetch(base + playback.url, {
        headers: { Cookie: cookie, Range: "bytes=4-7" },
      })
    ).status,
    401,
  );
});

test("binary photo previews are prepared before opening and keep native tickets scoped", async (t) => {
  const f = await fixture(t);
  await f.api("/v1/gallery/link", { volume: f.v.id });
  const { hash, buffer } = await f.photo("one.jpg", "2026-01-01T00:00:00.000Z");
  await f.daemon.engine.gallery.background;
  const disk = path.join(f.home, "previews", `${hash}-large.jpg`);
  assert.ok(fs.existsSync(disk));
  assert.deepEqual(fs.readFileSync(f.s.blob(hash)), buffer);
  const descriptor = await f.api(
    f.preview("one.jpg", hash).replace("/preview?", "/preview-url?"),
  );
  assert.equal(descriptor.data, undefined);
  assert.ok(descriptor.url.includes("ticket="));
  const response = await fetch(descriptor.url, {
    headers: { Origin: "http://tauri.localhost" },
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "image/jpeg");
  assert.deepEqual(
    Buffer.from(await response.arrayBuffer()),
    fs.readFileSync(disk),
  );
  assert.equal(
    (await fetch(descriptor.url.replace("preview-image", "media"))).status,
    401,
  );
  assert.equal(
    (
      await fetch(descriptor.url, {
        headers: { Origin: "https://untrusted.example" },
      })
    ).status,
    401,
  );
  const head = await fetch(descriptor.url, { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal((await head.arrayBuffer()).byteLength, 0);
  fs.writeFileSync(path.join(f.v.path, ".arcaignore"), "one.jpg\n");
  assert.equal((await fetch(descriptor.url)).status, 404);
  fs.unlinkSync(path.join(f.v.path, ".arcaignore"));
  await f.api("/v1/delete-file", {
    volume: f.v.id,
    path: "one.jpg",
    rev: f.s.current(f.v.id, "one.jpg").rev,
  });
  assert.equal((await fetch(descriptor.url)).status, 404);
});

test("wall preview tickets never evict a playing video's ticket and one photo reuses its ticket", async (t) => {
  const f = await fixture(t);
  const clip = Buffer.from("0123456789-video-fixture");
  const video = digest(clip);
  fs.writeFileSync(f.s.blob(video), clip);
  await f.api("/v1/propose", { volume: f.v.id, path: "clip.mp4", hash: video, size: clip.length });
  const { url } = await f.api("/v1/gallery/playback?" + new URLSearchParams({ volume: f.v.id, path: "clip.mp4", hash: video }));
  const buffer = await sharp({ create: { width: 40, height: 30, channels: 3, background: "red" } }).jpeg().toBuffer();
  const hash = digest(buffer);
  fs.writeFileSync(f.s.blob(hash), buffer);
  const tickets = [];
  for (let i = 0; i < 40; i++) {
    await f.api("/v1/propose", { volume: f.v.id, path: `wall-${i}.jpg`, hash, size: buffer.length });
    tickets.push((await f.api(f.preview(`wall-${i}.jpg`, hash).replace("/preview?", "/preview-url?"))).url);
  }
  assert.equal(new Set(tickets).size, 40);
  const again = await f.api(f.preview("wall-0.jpg", hash).replace("/preview?", "/preview-url?"));
  assert.equal(again.url, tickets[0], "the same photo keeps its ticket");
  const r = await fetch(url, { headers: { Range: "bytes=2-5" } });
  assert.equal(r.status, 206, "the playing video's ticket survives forty wall previews");
  assert.equal(await r.text(), "2345");
  assert.equal((await fetch(tickets[0])).status, 200);
});

test("binary web previews require the browser session on every image request", async (t) => {
  const f = await fixture(t);
  const { issueWebCode } = await import("../packages/daemon/web.js");
  const { hash } = await f.photo("one.jpg", "2026-01-01T00:00:00.000Z");
  const base = `http://127.0.0.1:${f.daemon.port}`;
  const login = await fetch(base + "/auth/login", {
    method: "POST",
    headers: { Origin: base, "Content-Type": "application/json" },
    body: JSON.stringify({ code: issueWebCode(f.home).code }),
  });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const descriptor = await (
    await fetch(
      base + f.preview("one.jpg", hash).replace("/preview?", "/preview-url?"),
      { headers: { Cookie: cookie } },
    )
  ).json();
  assert.ok(descriptor.url.startsWith("/v1/gallery/preview-image?"));
  assert.ok(!descriptor.url.includes("ticket="));
  assert.equal((await fetch(base + descriptor.url)).status, 401);
  const image = await fetch(base + descriptor.url, {
    headers: { Cookie: cookie },
  });
  assert.equal(image.status, 200);
  assert.equal(image.headers.get("content-type"), "image/jpeg");
  await image.arrayBuffer();
  await fetch(base + "/auth/logout", {
    method: "POST",
    headers: { Cookie: cookie, Origin: base },
  });
  assert.equal(
    (await fetch(base + descriptor.url, { headers: { Cookie: cookie } }))
      .status,
    401,
  );
});

test("HEIC originals produce cached JPEG previews without changing synchronized bytes", async (t) => {
  const f = await fixture(t);
  const original = fs.readFileSync(
    new URL("./fixtures/gallery.heic", import.meta.url),
  );
  const name = "20260921_144956-3a0b1cb3045c204758a9ae81.heic";
  fs.writeFileSync(path.join(f.v.path, name), original);
  await f.daemon.engine.cycle();
  const row = f.s.current(f.v.id, name);
  assert.equal(row.hash, digest(original));
  let responsive = false;
  const timer = setTimeout(() => {
    responsive = true;
  }, 0);
  t.after(() => clearTimeout(timer));
  const thumbnail = await f.api(f.preview(name, row.hash));
  assert.ok(responsive, "decoding allows the event loop to serve other work");
  for (const data of [
    thumbnail,
    await f.api(f.preview(name, row.hash) + "&size=large"),
  ]) {
    const jpeg = Buffer.from(data.data.split(",")[1], "base64");
    const meta = await sharp(jpeg).metadata();
    assert.equal(meta.format, "jpeg");
    assert.equal(meta.width, 80);
    assert.equal(meta.height, 60);
    const { data: pixel } = await sharp(jpeg)
      .resize(1, 1)
      .raw()
      .toBuffer({ resolveWithObject: true });
    assert.ok(
      pixel[0] > pixel[1] && pixel[1] > pixel[2],
      "decoded colors are retained",
    );
  }
  assert.deepEqual(fs.readFileSync(path.join(f.v.path, name)), original);
  assert.deepEqual(fs.readFileSync(f.s.blob(row.hash)), original);
  assert.deepEqual(await f.api(f.preview(name, row.hash)), thumbnail);
  const info = await f.api(
    "/v1/gallery/info?" +
      new URLSearchParams({ volume: f.v.id, path: name, hash: row.hash }),
  );
  assert.equal(info.width, 80);
  assert.equal(info.height, 60);
});

test("hub image inventory is scoped and preview regeneration preserves original bytes", async (t) => {
  const f = await fixture(t);
  await f.api("/v1/gallery/link", { volume: f.v.id, enabled: true });
  const { hash, buffer } = await f.photo("one.jpg");
  await f.daemon.engine.gallery.background;
  const inventory = await f.api("/v1/images");
  assert.equal(inventory.folders[0].photos, 1);
  assert.equal("encoder" in inventory, false);
  await f.api("/v1/images", { action: "regenerate" });
  let status;
  for (let i = 0; i < 200; i++) {
    status = await f.api("/v1/images");
    if (status.job.state !== "running") break;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(status.job.state, "complete");
  assert.equal(status.job.changed, 1);
  assert.deepEqual(fs.readFileSync(f.s.blob(hash)), buffer);
  for (const action of ["analyze", "optimize"])
    await assert.rejects(
      f.api("/v1/images", { action }),
      /Unknown image operation/,
    );
  const device = await f.api("/v1/devices", {
    name: "Reader",
    role: "replica",
  });
  await assert.rejects(
    f.api("/v1/images", undefined, device.token),
    /administrator/,
  );
  await assert.rejects(
    f.api("/v1/images", { action: "regenerate" }, device.token),
    /administrator/,
  );
  // Unauthenticated callers cannot inspect library statistics or start jobs.
  await assert.rejects(f.api("/v1/images", undefined, "invalid"));
});

test("photos without capture metadata use the earliest source file date before the date added", async (t) => {
  const f = await fixture(t);
  const buffer = await sharp({
    create: { width: 400, height: 300, channels: 3, background: "purple" },
  })
    .jpeg()
    .toBuffer();
  const hash = digest(buffer);
  if (!fs.existsSync(f.s.blob(hash))) fs.writeFileSync(f.s.blob(hash), buffer);
  const propose = (name, modified) =>
    f.api("/v1/propose", {
      volume: f.v.id,
      path: name,
      hash,
      size: buffer.length,
      ...(modified === undefined ? {} : { modified }),
    });
  await propose("immich/aa/bb/uuid.jpg", "2023-03-19T00:21:52.000Z");
  await propose("copy/uuid.jpg", "2021-12-11T12:35:20.000Z");
  await propose("again/uuid.jpg", "2024-01-01T00:00:00.000Z");
  await propose("bad/uuid.jpg", "yesterday");
  await propose("notes/readme.txt", "2020-01-01T00:00:00.000Z");
  const data = await f.api(f.route);
  const item = data.items.find((row) => row.path === "immich/aa/bb/uuid.jpg");
  assert.equal(item.date, "2021-12-11T12:35:20.000Z");
  assert.equal(item.dateSource, "file date");
  assert.deepEqual(
    data.timeline.map((row) => row.month),
    ["2021-12"],
  );
  await f.photo("Screenshot 2022-03-04 image.jpg", null, "orange");
  assert.equal(
    (await f.api(f.route)).items.find((row) =>
      row.path.startsWith("Screenshot"),
    ).dateSource,
    "filename",
  );
  const { galleryDate } = await import("../packages/core/gallery-date.js");
  assert.equal(
    galleryDate(
      "download.jpg",
      null,
      "2026-01-01T00:00:00.000Z",
      "2026-02-01T00:00:00.000Z",
    ).source,
    "date added",
    "a copy written after the photo was added is not its original date",
  );
});

test("a JPEG saved with a .HEIC name still gets a preview", async (t) => {
  const f = await fixture(t);
  const { hash } = await f.photo("export/IMG_0001.HEIC", null, "teal");
  await f.daemon.engine.gallery.background;
  const thumbnail = await f.api(f.preview("export/IMG_0001.HEIC", hash));
  const meta = await sharp(
    Buffer.from(thumbnail.data.split(",")[1], "base64"),
  ).metadata();
  assert.equal(meta.format, "jpeg");
  assert.equal(meta.width, 360);
});

test("gallery pages load newer photos above a jumped-to month and report when more exist", async (t) => {
  const f = await fixture(t);
  const months = ["2026-03", "2025-07", "2024-05", "2023-01"];
  for (const [index, month] of months.entries())
    for (let i = 0; i < 2; i++)
      await f.photo(
        `${month}-${i}.jpg`,
        `${month}-1${i}T12:00:00.000Z`,
        ["red", "green", "blue", "gray"][index],
      );
  const top = await f.api(f.route);
  assert.equal(top.previous, null, "nothing is newer than the first page");
  const jump = await f.api(f.route + "&month=2024-05");
  assert.equal(jump.items[0].path, "2024-05-1.jpg");
  assert.equal(jump.previous, jump.items[0].cursor);
  const newer = await f.api(
    f.route + "&before=" + encodeURIComponent(jump.previous),
  );
  assert.deepEqual(
    newer.items.map((row) => row.path),
    ["2026-03-1.jpg", "2026-03-0.jpg", "2025-07-1.jpg", "2025-07-0.jpg"],
  );
  assert.equal(newer.previous, null);
  const from = await f.api(
    f.route + "&from=" + encodeURIComponent(newer.items[2].cursor),
  );
  assert.equal(
    from.items[0].path,
    "2025-07-1.jpg",
    "from includes its own cursor",
  );
  assert.equal(from.previous, from.items[0].cursor);
  const next = await f.api(
    f.route +
      "&month=2024-05&after=" +
      encodeURIComponent(jump.items[0].cursor),
  );
  assert.equal(
    next.previous,
    null,
    "continuation pages keep the first page's answer",
  );
});

test("explicit gallery deletion is durable, grouped and rejects stale or reused requests", async (t) => {
  const f = await fixture(t),
    { s, v, api, daemon } = f;
  await api("/v1/gallery/link", { volume: v.id });
  await f.photo("live.jpg");
  await f.photo("live.mov", undefined, "blue");
  const resources = ["live.jpg", "live.mov"].map((name, i) => ({
    ...s.current(v.id, name),
    key: String(i),
  }));
  await api("/v1/gallery/register", {
    volume: v.id,
    asset: "native_asset_000001",
    resources,
  });
  const body = {
    id: "delete_request_000001",
    volume: v.id,
    path: "live.jpg",
    rev: resources[0].rev,
  };
  await assert.rejects(
    api("/v1/gallery/delete", { ...body, rev: body.rev + 1 }),
    { status: 409 },
  );
  const result = await api("/v1/gallery/delete", body);
  assert.deepEqual(result.paths, ["live.jpg", "live.mov"]);
  assert.ok(result.rows.every((row) => row.deleted));
  assert.equal(fs.existsSync(path.join(v.path, "live.jpg")), false);
  assert.equal(fs.existsSync(path.join(v.path, "live.mov")), false);
  const events = await api("/v1/gallery/removals", { volume: v.id });
  assert.equal(events.events.length, 1);
  assert.equal(events.events[0].suppressed, true);
  s.db.exec("DELETE FROM proposals");
  await f
    .photo("live.jpg", undefined, "green")
    .catch((e) => assert.match(e.message, /deleted/));
  // A user restore can recreate content; replay of the prior delete leaves it alone.
  await api("/v1/restore", {
    volume: v.id,
    path: "live.jpg",
    rev: resources[0].rev,
  });
  assert.deepEqual(await api("/v1/gallery/delete", body), result);
  assert.ok(fs.existsSync(path.join(v.path, "live.jpg")));
  assert.equal(
    (await api("/v1/gallery/removals", { volume: v.id })).events[0].suppressed,
    true,
  );
  await assert.rejects(
    api("/v1/gallery/delete", { ...body, path: "live.mov" }),
    { status: 409 },
  );
  assert.equal(
    (
      await api("/v1/gallery/register", {
        volume: v.id,
        asset: "native_asset_000001",
        resources,
      })
    ).removed,
    true,
  );
});

test("gallery deletion journal recovers interrupted materialization and respects ordinary retention", async (t) => {
  const f = await fixture(t),
    { s, v, api } = f;
  const { retentionPlan, applyRetention } =
    await import("../packages/daemon/maintenance.js");
  await api("/v1/gallery/link", { volume: v.id });
  await f.photo("pair.jpg");
  await f.photo("pair.mov", undefined, "blue");
  const resources = ["pair.jpg", "pair.mov"].map((name, i) => ({
    ...s.current(v.id, name),
    key: String(i),
  }));
  await api("/v1/gallery/register", {
    volume: v.id,
    asset: "native_asset_000002",
    resources,
  });
  const materialize = s.materialize.bind(s);
  let calls = 0;
  s.materialize = (...args) => {
    if (++calls === 2) throw new Error("simulated power loss");
    return materialize(...args);
  };
  const body = {
    id: "delete_request_000002",
    volume: v.id,
    path: "pair.jpg",
    rev: resources[0].rev,
  };
  await assert.rejects(api("/v1/gallery/delete", body), /Internal error/);
  s.materialize = materialize;
  const result = await api("/v1/gallery/delete", body);
  assert.equal(result.rows.length, 2);
  assert.equal(s.db.prepare("SELECT count(*) AS n FROM pending").get().n, 0);
  const plan = retentionPlan(s, { volume: v.id, versions: 1 });
  assert.ok(resources.every((row) => plan.remove.includes(row.rev)));
  applyRetention(s, { volume: v.id, versions: 1 });
  assert.ok(
    resources.every(
      (row) => !s.history(v.id, row.path).some((r) => r.rev === row.rev),
    ),
  );
  // Suppression receipts survive ordinary history retention.
  assert.equal(
    (await api("/v1/gallery/removals", { volume: v.id })).events[0].suppressed,
    true,
  );
  for (const route of ["restore", "removal-check"]) {
    await assert.rejects(
      api(`/v1/gallery/${route}`, {
        volume: v.id,
        asset: "native_asset_000002",
        seq: 1,
      }),
      { status: 404 },
    );
  }
});

test("ordinary file deletion does not suppress uploads and incomplete or edited groups cannot be deleted", async (t) => {
  const f = await fixture(t),
    { s, v, api } = f;
  await api("/v1/gallery/link", { volume: v.id });
  await f.photo("plain.jpg");
  const row = s.current(v.id, "plain.jpg");
  await api("/v1/delete-file", { volume: v.id, path: row.path, rev: row.rev });
  assert.equal(
    (await api("/v1/gallery/removals", { volume: v.id })).events.length,
    0,
  );
  await f.photo("incomplete.jpg");
  const first = s.current(v.id, "incomplete.jpg");
  await api("/v1/gallery/register", {
    volume: v.id,
    asset: "native_asset_000003",
    resources: [
      { ...first, key: "photo" },
      { path: "missing.mov", hash: first.hash, size: first.size, key: "video" },
    ],
  });
  await assert.rejects(
    api("/v1/gallery/delete", {
      id: "delete_request_000003",
      volume: v.id,
      path: first.path,
      rev: first.rev,
    }),
    { status: 409 },
  );
  assert.equal(s.current(v.id, first.path).deleted, 0);
  assert.equal(
    (await api("/v1/gallery/removals", { volume: v.id })).events.length,
    0,
  );
});

test("gallery event cursors never rewind when a different share is deleted", async (t) => {
  const f = await fixture(t),
    { s, v, api, daemon } = f;
  await api("/v1/gallery/link", { volume: v.id });
  await f.photo("one.jpg");
  const one = s.current(v.id, "one.jpg");
  await api("/v1/gallery/delete", {
    id: "first_delete_request",
    volume: v.id,
    path: one.path,
    rev: one.rev,
  });
  const other = s.addVolume("Other");
  await api("/v1/gallery/link", { volume: other.id });
  await api("/v1/propose", {
    volume: other.id,
    path: "other.jpg",
    hash: one.hash,
    size: one.size,
  });
  await api("/v1/gallery/delete", {
    id: "other_delete_request",
    volume: other.id,
    path: "other.jpg",
    rev: s.current(other.id, "other.jpg").rev,
  });
  const head = (await api("/v1/gallery/removals", { volume: v.id })).head;
  s.forgetVolume(other.id);
  await f.photo("two.jpg", undefined, "blue");
  const two = s.current(v.id, "two.jpg");
  await api("/v1/gallery/register", {
    volume: v.id,
    asset: "another_native_asset",
    resources: [{ ...two, key: "photo" }],
  });
  await api("/v1/gallery/delete", {
    id: "later_delete_request",
    volume: v.id,
    path: two.path,
    rev: two.rev,
  });
  const page = await api("/v1/gallery/removals", { volume: v.id, after: head });
  assert.equal(page.events.length, 1);
  assert.ok(page.events[0].seq > head);
});

test("list thumbnails identify the exact retained revision and never substitute the current image", async (t) => {
  const f = await fixture(t);
  const first = await f.photo(
    "versions.jpg",
    "2020-01-01T00:00:00.000Z",
    "red",
  );
  const original = f.s.current(f.v.id, "versions.jpg");
  const second = await f.photo("blue.jpg", "2020-01-01T00:00:00.000Z", "blue");
  await f.api("/v1/propose", {
    volume: f.v.id,
    path: "versions.jpg",
    base: original.rev,
    hash: second.hash,
    size: second.buffer.length,
  });
  const old = await f.api(
    f.preview("versions.jpg", first.hash) + `&rev=${original.rev}`,
  );
  assert.ok(old.data.startsWith("data:image/jpeg;base64,"));
  const current = await f.api(f.preview("versions.jpg", second.hash));
  assert.notEqual(old.data, current.data);
  await assert.rejects(
    f.api(f.preview("versions.jpg", second.hash) + `&rev=${original.rev}`),
    { status: 404 },
  );
  await assert.rejects(
    f.api(f.preview("blue.jpg", first.hash) + `&rev=${original.rev}`),
    { status: 404 },
  );
  await assert.rejects(
    f.api(f.preview("versions.jpg", first.hash) + "&rev=invalid"),
    { status: 400 },
  );
  const browsing = await f.api(`/v1/browse?volume=${f.v.id}`);
  assert.equal(
    browsing.entries.find((row) => row.path === "versions.jpg").hash,
    second.hash,
  );
});

test("the undated summary changes revision when one undated photo is replaced with the count unchanged", async (t) => {
  const f = await fixture(t);
  await f.api("/v1/gallery/link", { volume: f.v.id });
  for (let i = 0; i < 3; i++) await f.photo(`undated-${i}.jpg`, null, `rgb(${i},0,0)`);
  await f.daemon.engine.gallery.background;
  f.s.db.prepare("DELETE FROM revisions").run();
  const before = (await f.api(f.route)).undated;
  assert.equal(before.count, 3);
  f.s.db.prepare("UPDATE files SET rev=rev+100 WHERE volume=? AND path=?").run(f.v.id, "undated-0.jpg");
  const after = (await f.api(f.route)).undated;
  assert.equal(after.count, 3, "the count did not change");
  assert.ok(after.rev > before.rev, "the newest undated revision tells the phone something moved");
});

async function syncedReplica(f, name) {
  const home = path.join(f.home, name);
  init(home, { port: 0, name: "Viewer", role: "replica" });
  const replica = await start(home, { timer: false });
  const call = async (route, body) => {
    const response = await fetch(`http://127.0.0.1:${replica.port}${route}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { Authorization: `Bearer ${replica.engine.config.adminToken}`, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return response.json();
  };
  const invite = await f.api("/v1/devices", { name: "Viewer", role: "replica" });
  await call("/v1/connect", { url: `http://127.0.0.1:${f.daemon.port}`, token: invite.token });
  await call("/v1/select", { id: f.v.id });
  await replica.engine.cycle();
  await replica.engine.gallery.background;
  return { replica, call };
}
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("a replica dates a photo without capture metadata by the hub's date added", async (t) => {
  const f = await fixture(t);
  await f.api("/v1/gallery/link", { volume: f.v.id });
  await f.photo("plain.jpg");
  await f.daemon.engine.gallery.background;
  const hubItem = (await f.api(f.route)).items.find((row) => row.path === "plain.jpg");
  assert.equal(hubItem.dateSource, "date added");
  const { replica, call } = await syncedReplica(f, "replica-added");
  try {
    const item = (await call(f.route)).items.find((row) => row.path === "plain.jpg");
    assert.equal(item.date, hubItem.date);
    assert.equal(item.dateSource, "date added");
  } finally {
    await replica.close();
  }
});

test("a replica keeps the hub's per-path added date when the same bytes were accepted earlier elsewhere", async (t) => {
  const f = await fixture(t);
  await f.api("/v1/gallery/link", { volume: f.v.id });
  await f.photo("early.jpg");
  await pause(30);
  await f.photo("later.jpg");
  await f.daemon.engine.gallery.background;
  const hub = (await f.api(f.route)).items;
  const early = hub.find((row) => row.path === "early.jpg").date;
  const later = hub.find((row) => row.path === "later.jpg").date;
  assert.notEqual(early, later);
  const { replica, call } = await syncedReplica(f, "replica-copies");
  try {
    const items = (await call(f.route)).items;
    assert.equal(items.find((row) => row.path === "early.jpg").date, early);
    assert.equal(items.find((row) => row.path === "later.jpg").date, later);
  } finally {
    await replica.close();
  }
});

test("a replica synced before the hub sent added dates learns them once, then walks the feed normally", async (t) => {
  const f = await fixture(t);
  await f.api("/v1/gallery/link", { volume: f.v.id });
  const { hash } = await f.photo("plain.jpg");
  const { replica, call } = await syncedReplica(f, "replica-synced");
  try {
    const db = replica.engine.store.db;
    const stamp = () => db.prepare("SELECT dates FROM sync_state WHERE volume=?").get(f.v.id).dates;
    assert.equal(stamp(), 2, "a replica that walked the feed with its dates is stamped");
    db.prepare("DELETE FROM added_dates WHERE hash=?").run(hash);
    db.prepare("UPDATE sync_state SET dates=0 WHERE volume=?").run(f.v.id);
    await f.photo("other.jpg", undefined, "blue");
    await replica.engine.cycle({ incremental: true });
    await replica.engine.gallery.background;
    const item = (await call(f.route)).items.find((row) => row.path === "plain.jpg");
    assert.equal(item.dateSource, "date added");
    assert.ok(item.date);
    assert.equal(stamp(), 2);
    db.prepare("DELETE FROM added_dates WHERE hash=?").run(hash);
    await f.photo("third.jpg", undefined, "green");
    await replica.engine.cycle({ incremental: true });
    await replica.engine.gallery.background;
    const again = (await call(f.route)).items.find((row) => row.path === "plain.jpg");
    assert.equal(again.dateSource, null, "the backfill ran once and is not repeated");
  } finally {
    await replica.close();
  }
});

test("a replica knows when each file last changed, and one synced before the hub said so learns it once", async (t) => {
  const f = await fixture(t);
  fs.writeFileSync(path.join(f.v.path, "note.txt"), "one");
  await f.daemon.engine.cycle();
  const { replica, call } = await syncedReplica(f, "replica-changed");
  const route = `/v1/browse?volume=${encodeURIComponent(f.v.id)}`;
  const onHub = async () => (await f.api(route)).entries.find((row) => row.path === "note.txt").created;
  const here = async () => (await call(route)).entries.find((row) => row.path === "note.txt").created;
  try {
    assert.ok(await onHub());
    assert.equal(await here(), await onHub(), "the first copy brings the date");

    const first = await onHub();
    await pause(30);
    fs.writeFileSync(path.join(replica.engine.store.volume(f.v.id).path, "note.txt"), "two, written here");
    await replica.engine.cycle();
    assert.notEqual(await onHub(), first);
    assert.equal(await here(), await onHub(), "a change made on the replica itself gets its date too");

    const db = replica.engine.store.db;
    db.prepare("UPDATE files SET created=NULL WHERE volume=?").run(f.v.id);
    db.prepare("UPDATE sync_state SET dates=1 WHERE volume=?").run(f.v.id);
    await replica.engine.cycle({ incremental: true });
    assert.equal(await here(), await onHub(), "a folder synced by an older version is read once more");
    db.prepare("UPDATE files SET created=NULL WHERE volume=?").run(f.v.id);
    await replica.engine.cycle({ incremental: true });
    assert.equal(await here(), undefined, "and only once");
  } finally {
    await replica.close();
  }
});

test("a file the replica cannot read does not repeat the walk for dates in every cycle", async (t) => {
  const f = await fixture(t);
  for (const name of ["note.txt", "locked.txt"]) fs.writeFileSync(path.join(f.v.path, name), name);
  await f.daemon.engine.cycle();
  const { replica, call } = await syncedReplica(f, "replica-locked");
  try {
    const db = replica.engine.store.db;
    const state = () => db.prepare("SELECT dates,cursor FROM sync_state WHERE volume=?").get(f.v.id);
    const saved = state().cursor;
    assert.ok(saved > 0);
    db.prepare("UPDATE files SET created=NULL WHERE volume=?").run(f.v.id);
    db.prepare("UPDATE sync_state SET dates=1 WHERE volume=?").run(f.v.id);
    const scan = replica.engine.scanner.scan.bind(replica.engine.scanner);
    const scans = [];
    replica.engine.scanner.scan = async (v, paths, ...rest) => {
      scans.push(paths);
      const disk = await scan(v, paths, ...rest);
      if (disk.delete("locked.txt")) (disk.unreadable ||= new Map()).set("locked.txt", "EACCES");
      return disk;
    };
    const walked = [];
    const request = replica.engine.metadata.bind(replica.engine);
    replica.engine.metadata = (route, ...args) => {
      if (route.startsWith("/v1/changes")) walked.push(new URL(route, "http://hub").searchParams.get("after"));
      return request(route, ...args);
    };
    const round = () => assert.rejects(replica.engine.cycle({ incremental: true }), /Could not read 1 file/);
    await round();
    assert.deepEqual(walked, ["0"], "the walk reads the feed from the start once");
    assert.deepEqual({ ...state() }, { dates: 2, cursor: saved }, "it is stamped, and the saved place in the feed is kept");
    const dated = Object.fromEntries((await call(`/v1/browse?volume=${encodeURIComponent(f.v.id)}`)).entries.map((row) => [row.name, !!row.created]));
    assert.deepEqual(dated, { "locked.txt": false, "note.txt": true });
    walked.length = scans.length = 0;
    await round();
    assert.deepEqual(walked, [String(saved)]);
    assert.ok(scans.every((paths) => paths !== null), "no full scan");
  } finally {
    await replica.close();
  }
});

test("a replica paired with a hub that does not announce added dates never re-walks the feed", async (t) => {
  const f = await fixture(t);
  await f.api("/v1/gallery/link", { volume: f.v.id });
  await f.photo("plain.jpg");
  const { replica } = await syncedReplica(f, "replica-old-hub");
  try {
    const db = replica.engine.store.db;
    const request = replica.engine.json.bind(replica.engine);
    const walked = [];
    replica.engine.json = async (route, ...args) => {
      if (route.startsWith("/v1/changes") || route.startsWith("/v1/snapshot")) walked.push(route);
      const result = await request(route, ...args);
      return route === "/v1/catalog" ? { ...result, addedDates: undefined, changedDates: undefined } : result;
    };
    replica.engine.metadata = replica.engine.json;
    db.prepare("UPDATE sync_state SET dates=0 WHERE volume=?").run(f.v.id);
    const before = db.prepare("SELECT cursor FROM sync_state WHERE volume=?").get(f.v.id).cursor;
    assert.ok(before > 0);
    await f.photo("other.jpg", undefined, "blue");
    await replica.engine.cycle({ incremental: true });
    const state = db.prepare("SELECT dates,cursor FROM sync_state WHERE volume=?").get(f.v.id);
    assert.equal(state.dates, 0, "no stamp without the hub's announcement");
    assert.ok(state.cursor > before, "the cursor kept advancing");
    assert.ok(walked.length > 0 && walked.every((route) => !route.includes("after=0")), "no walk restarted from the beginning");
  } finally {
    await replica.close();
  }
});

test("a replica forgets the added dates of a share it stops syncing", async (t) => {
  const f = await fixture(t);
  await f.api("/v1/gallery/link", { volume: f.v.id });
  await f.photo("plain.jpg");
  const { replica } = await syncedReplica(f, "replica-forgets");
  try {
    const count = () => replica.engine.store.db.prepare("SELECT count(*) AS n FROM added_dates WHERE volume=?").get(f.v.id).n;
    assert.ok(count() > 0, "the replica holds the hub's added date");
    replica.engine.store.forgetVolume(f.v.id);
    assert.equal(count(), 0);
  } finally {
    await replica.close();
  }
});

test("HEIC previews render at most two at a time and refuse images above the pixel limit", async () => {
  const { heicPreview, heicPeak, HEIC_MAX_PIXELS } = await import("../packages/daemon/heic-preview.js");
  assert.equal(HEIC_MAX_PIXELS, 50000000);
  const file = fileURLToPath(new URL("./fixtures/gallery.heic", import.meta.url));
  const { width, height, bytes } = await heicPreview(file, "thumb", true);
  assert.ok(bytes.length > 0);
  const exact = await heicPreview(file, "thumb", true, width * height);
  assert.equal(exact.width, width, "an image exactly at the limit renders");
  await assert.rejects(heicPreview(file, "thumb", false, width * height - 1), /HEIC dimensions exceed preview limit/);
  const four = await Promise.all([1, 2, 3, 4].map(() => heicPreview(file, "thumb")));
  assert.equal(four.length, 4);
  assert.equal(heicPeak(), 2, "four requests never decode more than two at once");
});

test("search finds photos by camera make and model, read once for photos indexed before", async (t) => {
  const f = await fixture(t);
  const shot = (exif, color) => sharp({ create: { width: 8, height: 8, channels: 3, background: color } }).withExif(exif).jpeg().toBuffer();
  fs.writeFileSync(path.join(f.v.path, "IMG_1.jpg"), await shot({ IFD0: { Make: "Canon", Model: "Canon EOS R5" }, IFD2: { DateTimeOriginal: "2024:05:06 07:08:09" } }, "red"));
  fs.writeFileSync(path.join(f.v.path, "IMG_2.jpg"), await shot({ IFD0: { Make: "FUJIFILM", Model: "X100V" } }, "blue"));
  fs.writeFileSync(path.join(f.v.path, "IMG_3.jpg"), await shot({ IFD0: { Software: "editor" } }, "green"));
  fs.writeFileSync(path.join(f.v.path, "canon-notes.txt"), "not a photo");
  await f.daemon.engine.cycle();
  while (await f.daemon.engine.gallery.index(f.v.id));
  const photos = async (q) =>
    (await f.api(`/v1/search?${new URLSearchParams({ q, type: "photos", limit: "10" })}`)).groups.find((group) => group.type === "photos")?.rows.map((row) => row.name) ?? [];
  assert.deepEqual(await photos("canon"), ["IMG_1.jpg"], "the make matches, and a file that is no photo stays out");
  assert.deepEqual(await photos("eos r5"), ["IMG_1.jpg"]);
  assert.deepEqual(await photos("fujifilm x100v"), ["IMG_2.jpg"], "make and model together");
  assert.deepEqual(await photos("x100v img"), ["IMG_2.jpg"], "a word of the name and a word of the camera");
  assert.deepEqual(await photos("nikon"), []);
  const files = async (q) =>
    (await f.api(`/v1/search?${new URLSearchParams({ q, type: "files", limit: "10" })}`)).groups.find((group) => group.type === "files")?.rows.map((row) => row.name) ?? [];
  assert.deepEqual(await files("canon"), ["canon-notes.txt"], "a camera never makes a photo a file result");
  const hash = f.s.current(f.v.id, "IMG_1.jpg").hash;
  assert.equal(f.s.db.prepare("SELECT camera FROM gallery_metadata WHERE hash=?").get(hash).camera, "Canon EOS R5", "a model that names its make keeps it once");
  f.s.db.prepare("UPDATE gallery_metadata SET camera=NULL,camera_checked=0 WHERE hash=?").run(hash);
  assert.deepEqual(await photos("canon"), []);
  const generation = () => f.s.db.prepare("SELECT generation FROM row_generations WHERE name='gallery'").get().generation;
  const before = generation();
  const reads = [];
  const localContent = f.s.localContent.bind(f.s);
  f.s.localContent = (volume, name, hash) => (reads.push(name), localContent(volume, name, hash));
  while (await f.daemon.engine.gallery.index(f.v.id));
  assert.deepEqual(reads, ["IMG_1.jpg"], "only the photo whose camera is unknown is read again");
  assert.equal(generation(), before, "a camera alone does not make galleries read their rows again");
  assert.deepEqual(await photos("canon"), ["IMG_1.jpg"], "a photo indexed before cameras were read is read again");
  assert.equal(f.s.db.prepare("SELECT captured FROM gallery_metadata WHERE hash=?").get(hash).captured, "2024-05-06T07:08:09");
  assert.equal(f.s.db.prepare("SELECT count(*) AS n FROM gallery_metadata WHERE camera_checked=0").get().n, 0, "every photo is marked as read");
  reads.length = 0;
  assert.equal(await f.daemon.engine.gallery.index(f.v.id), false);
  assert.deepEqual(reads, [], "each photo is read once");
  f.s.db.prepare("UPDATE gallery_metadata SET captured=NULL WHERE hash=?").run(hash);
  assert.equal(generation(), before + 1, "a date change still moves the counter");
});

test("a camera name keeps at most 256 characters without splitting a character", async () => {
  const { cameraName } = await import("../packages/daemon/gallery.js");
  assert.equal(cameraName(`${"a".repeat(255)}📷`, ""), "a".repeat(255));
  assert.equal(cameraName("Canon\0 ", " Canon EOS R5 "), "Canon EOS R5");
  assert.equal(cameraName("", "X100V"), "X100V");
  assert.equal(cameraName(null, null), null);
});

test("camera matches share the folder's 2000 search candidates with path matches", async (t) => {
  const f = await fixture(t);
  const insert = f.s.db.prepare("INSERT INTO files(volume,path,hash,size,deleted,rev,directory,path_key) VALUES(?,?,?,1,0,?,0,?)");
  const meta = f.s.db.prepare("INSERT INTO gallery_metadata(hash,camera,camera_checked,date_checked) VALUES(?,?,1,1)");
  f.s.db.exec("BEGIN");
  for (let index = 0; index < 1500; index++) {
    const named = `canon-${index}.jpg`, shot = `IMG_${index}.jpg`;
    insert.run(f.v.id, named, `n${String(index).padStart(63, "0")}`, index + 1, named.toLowerCase());
    insert.run(f.v.id, shot, `c${String(index).padStart(63, "0")}`, index + 1, shot.toLowerCase());
    meta.run(`c${String(index).padStart(63, "0")}`, "Canon EOS R5");
  }
  f.s.db.exec("COMMIT");
  const result = await f.api(`/v1/search?${new URLSearchParams({ q: "canon", type: "photos" })}`);
  assert.equal(result.groups.find((group) => group.type === "photos").count, 2000);
});

test("a replica reads cameras past photos whose content it does not have yet", async (t) => {
  const f = await fixture(t);
  fs.writeFileSync(path.join(f.v.path, "IMG_LAST.jpg"), await sharp({ create: { width: 8, height: 8, channels: 3, background: "red" } }).withExif({ IFD0: { Make: "Canon", Model: "EOS R5" } }).jpeg().toBuffer());
  await f.daemon.engine.cycle();
  while (await f.daemon.engine.gallery.index(f.v.id));
  const hash = f.s.current(f.v.id, "IMG_LAST.jpg").hash;
  f.s.db.prepare("UPDATE gallery_metadata SET camera=NULL,camera_checked=0 WHERE hash=?").run(hash);
  const insert = f.s.db.prepare("INSERT INTO files(volume,path,hash,size,deleted,rev,directory,path_key) VALUES(?,?,?,1,0,?,0,?)");
  for (let index = 0; index < 130; index++) {
    const name = `missing-${index}.jpg`;
    insert.run(f.v.id, name, `0${String(index).padStart(63, "0")}`, 100000 + index, name);
  }
  const role = f.s.config.role;
  f.s.config.role = "replica";
  t.after(() => (f.s.config.role = role));
  while (await f.daemon.engine.gallery.index(f.v.id));
  assert.equal(f.s.db.prepare("SELECT camera FROM gallery_metadata WHERE hash=?").get(hash).camera, "Canon EOS R5");
  assert.equal(f.s.db.prepare("SELECT count(*) AS n FROM gallery_metadata WHERE hash LIKE '0%'").get().n, 0, "photos without content stay unread");
});

test("an older gallery update trigger is replaced by the current definition when the store opens", async (t) => {
  const f = await fixture(t);
  f.s.db.exec(`DROP TRIGGER gallery_metadata_generation_update;
    CREATE TRIGGER gallery_metadata_generation_update AFTER UPDATE ON gallery_metadata WHEN 1 BEGIN
      INSERT INTO row_generations(name,generation) VALUES('gallery',1) ON CONFLICT(name) DO UPDATE SET generation=generation+1;
    END`);
  const { Store } = await import("../packages/daemon/storage.js");
  const reopened = new Store(f.s.home);
  try {
    assert.match(reopened.db.prepare("SELECT sql FROM sqlite_master WHERE name='gallery_metadata_generation_update'").get().sql, /OLD\.hash IS NOT NEW\.hash/);
  } finally {
    reopened.db.close();
  }
  const version = () => f.s.db.prepare("PRAGMA schema_version").get().schema_version;
  const before = version();
  new Store(f.s.home).db.close();
  assert.equal(version(), before, "an unchanged trigger is left alone");
});

test("a camera pass that fails midway starts again from the first photo it did not finish", async (t) => {
  const f = await fixture(t);
  fs.writeFileSync(path.join(f.v.path, "IMG_FIRST.jpg"), await sharp({ create: { width: 8, height: 8, channels: 3, background: "red" } }).withExif({ IFD0: { Make: "Canon", Model: "EOS R5" } }).jpeg().toBuffer());
  await f.daemon.engine.cycle();
  while (await f.daemon.engine.gallery.index(f.v.id));
  const hash = f.s.current(f.v.id, "IMG_FIRST.jpg").hash;
  f.s.db.prepare("UPDATE gallery_metadata SET camera=NULL,camera_checked=0 WHERE hash=?").run(hash);
  const insert = f.s.db.prepare("INSERT INTO files(volume,path,hash,size,deleted,rev,directory,path_key) VALUES(?,?,?,1,0,?,0,?)");
  for (let index = 0; index < 130; index++) {
    const name = `later-${index}.jpg`;
    insert.run(f.v.id, name, `ffff${String(index).padStart(60, "0")}`, 100000 + index, name);
  }
  const role = f.s.config.role;
  f.s.config.role = "replica";
  t.after(() => (f.s.config.role = role));
  const localContent = f.s.localContent;
  f.s.localContent = () => {
    f.s.localContent = localContent;
    throw new Error("EIO");
  };
  await assert.rejects(f.daemon.engine.gallery.index(f.v.id), /EIO/);
  while (await f.daemon.engine.gallery.index(f.v.id));
  assert.equal(f.s.db.prepare("SELECT camera FROM gallery_metadata WHERE hash=?").get(hash).camera, "Canon EOS R5");
});

test("a camera pass that fails after a full batch forgets its cursor, so photos synced meanwhile are not skipped", async (t) => {
  const f = await fixture(t);
  fs.writeFileSync(path.join(f.v.path, "IMG_FIRST.jpg"), await sharp({ create: { width: 8, height: 8, channels: 3, background: "red" } }).withExif({ IFD0: { Make: "Canon", Model: "EOS R5" } }).jpeg().toBuffer());
  await f.daemon.engine.cycle();
  while (await f.daemon.engine.gallery.index(f.v.id));
  const insert = f.s.db.prepare("INSERT INTO files(volume,path,hash,size,deleted,rev,directory,path_key) VALUES(?,?,?,1,0,?,0,?)");
  for (let index = 0; index < 130; index++) {
    const name = `later-${index}.jpg`;
    insert.run(f.v.id, name, `ffff${String(index).padStart(60, "0")}`, 100000 + index, name);
  }
  const role = f.s.config.role;
  f.s.config.role = "replica";
  t.after(() => (f.s.config.role = role));
  assert.equal(await f.daemon.engine.gallery.index(f.v.id), true);
  assert.equal(f.daemon.engine.gallery.indexAfter.has(f.v.id), true, "a full batch leaves a cursor");
  const localContent = f.s.localContent;
  f.s.localContent = () => {
    f.s.localContent = localContent;
    throw new Error("EIO");
  };
  await assert.rejects(f.daemon.engine.gallery.index(f.v.id), /EIO/);
  assert.equal(f.daemon.engine.gallery.indexAfter.has(f.v.id), false, "a failed pass starts over from the first photo");
});
