import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { init, quickHashFile } from "../packages/daemon/storage.js";
import { start } from "../packages/daemon/server.js";
import { api, clip, hub, image } from "./video-support.js";

async function replicaOf(t, f) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "arca-video-replica-"));
  init(home, { port: 0, name: "Desk", role: "replica" });
  const replica = await start(home, { timer: false });
  t.after(async () => {
    await replica.close();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const call = api(replica.port, replica.engine.config.adminToken);
  const desk = await f.call("/v1/devices", { name: "Desk", role: "replica" });
  await call("/v1/connect", { url: `http://127.0.0.1:${f.daemon.port}`, token: desk.token });
  await replica.engine.cycle();
  return { replica, call, home, base: `http://127.0.0.1:${replica.port}` };
}

function outside(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "arca-kept-videos-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return path.join(dir, "films");
}

async function library(f) {
  await f.call("/v1/video/mark", { volume: f.v.id });
  const film = clip({ seconds: 2, tone: 3000 });
  const hash = await f.propose("Heat (1995)/Heat (1995).mp4", film);
  await f.propose("Heat (1995)/Heat (1995).es.srt", Buffer.from("1\n00:00:01,000 --> 00:00:02,000\nHola\n"));
  await f.propose("Heat (1995)/poster.jpg", await image("red"));
  await f.settled();
  return { film, hash, name: "Heat (1995)/Heat (1995).mp4" };
}

test("a replica that has not selected a video folder browses, streams with ranges and saves progress through the hub", async (t) => {
  const f = await hub(t);
  const { film, hash, name } = await library(f);
  const r = await replicaOf(t, f);
  assert.equal(r.replica.engine.config.catalog.find((row) => row.id === f.v.id).video, true);
  assert.equal((await r.call("/v1/status")).volumes.length, 0, "the folder is not selected here");
  const hubLibrary = await f.library();
  const listed = await r.call(`/v1/video/library?volume=${f.v.id}`);
  assert.deepEqual(listed, hubLibrary);
  assert.deepEqual(await r.call(`/v1/video/library?volume=${f.v.id}&version=${listed.version}`), {
    version: listed.version,
    indexing: false,
    matching: false,
    tmdb: "none",
    unchanged: true,
  });
  const [movie] = listed.movies;
  assert.match((await r.call(`/v1/video/art?${new URLSearchParams({ volume: f.v.id, key: movie.poster })}`)).data, /^data:image\/jpeg/);
  const query = new URLSearchParams({ volume: f.v.id, path: name, hash });
  let response = await fetch(`${r.base}/v1/video/media?${query}`, {
    headers: { Authorization: `Bearer ${r.replica.engine.config.adminToken}`, Range: "bytes=3-12" },
  });
  assert.equal(response.status, 206);
  assert.equal(response.headers.get("content-range"), `bytes 3-12/${film.length}`);
  assert.equal(response.headers.get("content-type"), "video/mp4");
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), film.subarray(3, 13));
  response = await fetch(`${r.base}/v1/video/media?${query}`, {
    method: "HEAD",
    headers: { Authorization: `Bearer ${r.replica.engine.config.adminToken}` },
  });
  assert.equal(response.status, 200);
  assert.equal(Number(response.headers.get("content-length")), film.length);
  response = await fetch(`${r.base}/v1/video/media?${query}`, {
    headers: { Authorization: `Bearer ${r.replica.engine.config.adminToken}`, Range: `bytes=${film.length}-` },
  });
  assert.equal(response.status, 416, "an impossible range is refused by the hub and passed on");
  const playback = await r.call(`/v1/video/playback?${query}`);
  assert.match(playback.url, new RegExp(`^${r.base}/v1/video/media\\?ticket=`));
  assert.deepEqual(playback.subtitles, [{ path: "Heat (1995)/Heat (1995).es.srt", label: "Spanish", language: "es" }]);
  response = await fetch(playback.url, { headers: { Range: "bytes=0-4" } });
  assert.equal(response.status, 206);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), film.subarray(0, 5));
  response = await fetch(`${r.base}/v1/video/subtitles?${new URLSearchParams({ volume: f.v.id, path: playback.subtitles[0].path })}`, {
    headers: { Authorization: `Bearer ${r.replica.engine.config.adminToken}` },
  });
  assert.equal(response.headers.get("content-type"), "text/vtt; charset=utf-8");
  assert.match(await response.text(), /^WEBVTT\n\n1\n00:00:01\.000 --> 00:00:02\.000\nHola/);
  const subtitleQuery = new URLSearchParams({ volume: f.v.id, path: "Heat (1995)/Heat (1995).es.srt", format: "json" });
  const json = await r.call(`/v1/video/subtitles?${subtitleQuery}`);
  assert.deepEqual(json, await f.call(`/v1/video/subtitles?${subtitleQuery}`), "the JSON form is forwarded from the hub");
  assert.match(json.text, /^WEBVTT\n\n1\n00:00:01\.000 --> 00:00:02\.000\nHola/);
  const phoneJson = await f.call("/v1/devices", { name: "Phone", role: "replica" });
  await assert.rejects(r.call(`/v1/video/subtitles?${subtitleQuery}`, undefined, phoneJson.token), { status: 401 });

  assert.deepEqual(await r.call("/v1/video/position", { volume: f.v.id, path: name, hash, position: 300, duration: 6000 }), { kept: true });
  const progress = await f.library();
  assert.equal(progress.movies[0].position.device, "Desk", "the hub records the replica as the device");
  assert.deepEqual(progress.continue, [movie.id]);
  await r.call("/v1/video/watched", { volume: f.v.id, path: name, watched: true });
  assert.equal((await f.library()).movies[0].watched, true);
  for (const [route, body] of [
    ["/v1/video/kids", { volume: f.v.id, id: movie.id, kids: true }],
    ["/v1/video/match", { volume: f.v.id, id: movie.id, none: true }],
    ["/v1/video/settings", { country: "ES" }],
    ["/v1/video/settings"],
    ["/v1/video/tmdb-search?query=heat&type=movie"],
    ["/v1/video/tmdb-image?path=%2Fheat.jpg"],
  ])
    await assert.rejects(r.call(route, body), { status: 403, message: "Manage video settings and matches on the hub" }, route);
  assert.equal(f.daemon.engine.config.video, undefined);
  await assert.rejects(r.call("/v1/video/mark", { volume: f.v.id }), { status: 409 }, "a replica never enables a video library");
  await assert.rejects(r.call(`/v1/video/library?volume=missing`), { status: 404 });
  const errors = await r.call(`/v1/video/watched`, { volume: f.v.id, path: "none.mp4", watched: true }).catch((error) => error);
  assert.equal(errors.status, 404);
  assert.equal(errors.message, "This video is no longer available", "the hub's error reaches the replica's caller");

  const phone = await f.call("/v1/devices", { name: "Phone", role: "replica" });
  await assert.rejects(r.call(`/v1/video/library?volume=${f.v.id}`, undefined, phone.token), { status: 401 }, "only the replica's own administrator uses its video routes");
});

test("a replica keeps a Movies & TV folder as a two-way copy with the hub's fingerprints, uploads into it and deletes through it", async (t) => {
  const f = await hub(t);
  await f.call("/v1/video/mark", { volume: f.v.id });
  const film = clip({ seconds: 2, tone: 3000 });
  fs.writeFileSync(path.join(f.v.path, "Heat (1995).mp4"), film);
  await f.daemon.engine.cycle();
  const hubFile = path.join(f.v.path, "Heat (1995).mp4");
  const hash = f.s.current(f.v.id, "Heat (1995).mp4").hash;
  assert.equal(hash, quickHashFile(hubFile), "the hub keeps the sampled fingerprint");
  const r = await replicaOf(t, f);
  const store = r.replica.engine.store;
  const destination = outside(t);
  await r.call("/v1/select", { id: f.v.id, mode: "keep", path: destination });
  await r.replica.engine.cycle();
  const local = path.join(destination, "Heat (1995).mp4");
  assert.deepEqual(fs.readFileSync(local), film, "the kept copy is an ordinary file");
  assert.equal(store.current(f.v.id, "Heat (1995).mp4").hash, hash, "with the same fingerprint, so nothing downloads again");
  assert.deepEqual(store.mediaModes(), {}, "Keep is a selection, not a media mode");
  assert.equal(fs.readdirSync(store.objects).filter((name) => /^[a-f0-9]{64}$/.test(name)).length, 0, "and no copy stays in the replica's objects");

  const added = clip({ seconds: 1, tone: 3100 });
  fs.writeFileSync(path.join(destination, "Up (2009).mp4"), added);
  await r.replica.engine.cycle();
  const up = path.join(f.v.path, "Up (2009).mp4");
  assert.deepEqual(fs.readFileSync(up), added, "a film added on the replica reaches the hub's folder");
  assert.equal(f.s.current(f.v.id, "Up (2009).mp4").hash, quickHashFile(up), "under its sampled fingerprint");
  assert.equal(store.current(f.v.id, "Up (2009).mp4").hash, quickHashFile(up));

  fs.rmSync(local);
  await r.replica.engine.cycle();
  assert.equal(fs.existsSync(hubFile), false, "deleting on the replica deletes on the hub");
  assert.deepEqual(fs.readFileSync(path.join(f.v.path, ".arca-versions", hash)), film, "and the hub keeps the film as a version beside it");
  const version = f.s.history(f.v.id, "Heat (1995).mp4").find((row) => row.hash === hash);
  await f.call("/v1/restore", { volume: f.v.id, path: "Heat (1995).mp4", rev: version.rev });
  assert.deepEqual(fs.readFileSync(hubFile), film, "restoring brings the film back");
  await r.replica.engine.cycle();
  assert.deepEqual(fs.readFileSync(local), film, "to the replica too");
});

test("a kept Movies & TV library plays from its local copy, offline too", async (t) => {
  const f = await hub(t);
  const { film, name } = await library(f);
  await f.daemon.engine.cycle();
  const r = await replicaOf(t, f);
  await r.call("/v1/select", { id: f.v.id, mode: "keep", path: outside(t) });
  await r.replica.engine.cycle();
  const listed = await r.call(`/v1/video/library?volume=${f.v.id}`);
  const movie = listed.movies[0];
  r.replica.engine.config.hub.url = "http://127.0.0.1:9";
  r.replica.engine.hubUnavailable = true;
  const query = new URLSearchParams({ volume: f.v.id, path: name, hash: movie.hash });
  const response = await fetch(`${r.base}/v1/video/media?${query}`, {
    headers: { Authorization: `Bearer ${r.replica.engine.config.adminToken}`, Range: "bytes=2-9" },
  });
  assert.equal(response.status, 206, "the kept file streams without the hub");
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), film.subarray(2, 10));
  const { url } = await r.call(`/v1/video/playback?${query}`);
  assert.equal((await fetch(url, { headers: { Range: "bytes=0-3" } })).status, 206, "and the desktop player opens it offline");
});

test("Stop syncing a kept Movies & TV library with its files deletes the local copy", async (t) => {
  const f = await hub(t);
  await f.call("/v1/video/mark", { volume: f.v.id });
  fs.writeFileSync(path.join(f.v.path, "Heat (1995).mp4"), clip({ seconds: 1, tone: 3200 }));
  await f.daemon.engine.cycle();
  const r = await replicaOf(t, f);
  const destination = outside(t);
  await r.call("/v1/select", { id: f.v.id, mode: "keep", path: destination });
  await r.replica.engine.cycle();
  assert.ok(fs.existsSync(path.join(destination, "Heat (1995).mp4")));
  const result = await r.call("/v1/unselect", { id: f.v.id, deleteFiles: true });
  assert.equal(result.deleted, 1);
  assert.equal(fs.existsSync(path.join(destination, "Heat (1995).mp4")), false, "the film checked by its fingerprint is deleted");
});

test("promoting a replica that keeps a Movies & TV library leaves the library behind with its files and copies none of it", async (t) => {
  const f = await hub(t);
  await f.call("/v1/video/mark", { volume: f.v.id });
  const film = clip({ seconds: 1, tone: 3300 });
  fs.writeFileSync(path.join(f.v.path, "Heat (1995).mp4"), film);
  const docs = f.s.addVolume("Docs");
  fs.writeFileSync(path.join(docs.path, "note.txt"), "hello");
  await f.daemon.engine.cycle();
  const r = await replicaOf(t, f);
  const destination = outside(t);
  await r.call("/v1/select", { id: f.v.id, mode: "keep", path: destination });
  await r.call("/v1/select", { id: docs.id, path: outside(t) });
  await r.replica.engine.cycle();
  assert.equal((await r.call("/v1/promotion-plan")).ready, true);
  r.replica.engine.config.hub.url = "http://127.0.0.1:9";
  assert.equal((await r.call("/v1/promote", { confirmed: true })).promoted, true);
  const store = r.replica.engine.store;
  assert.equal(store.volumes().some((v) => v.id === f.v.id), false, "the library is not brought along");
  assert.deepEqual(fs.readFileSync(path.join(destination, "Heat (1995).mp4")), film, "its files stay on disk");
  const objects = fs.readdirSync(store.objects).filter((name) => /^[a-f0-9]{64}$/.test(name));
  assert.equal(objects.some((name) => fs.statSync(store.blob(name)).size === film.length), false, "and nothing of it is copied into objects");
});

test("a folder a replica already keeps becoming a Movies & TV library takes the new fingerprints without downloading again", async (t) => {
  const f = await hub(t);
  const film = clip({ seconds: 1, tone: 3400 });
  fs.writeFileSync(path.join(f.v.path, "Heat (1995).mp4"), film);
  await f.daemon.engine.cycle();
  const r = await replicaOf(t, f);
  const destination = outside(t);
  await r.call("/v1/select", { id: f.v.id, path: destination });
  await r.replica.engine.cycle();
  await f.call("/v1/video/mark", { volume: f.v.id });
  await f.daemon.engine.cycle();
  const downloads = [];
  const download = r.replica.engine.download.bind(r.replica.engine);
  r.replica.engine.download = (hash, size) => {
    downloads.push(hash);
    return download(hash, size);
  };
  const uploads = [];
  const upload = r.replica.engine.upload.bind(r.replica.engine);
  r.replica.engine.upload = (hash, ...rest) => {
    uploads.push(hash);
    return upload(hash, ...rest);
  };
  const { rev } = f.s.current(f.v.id, "Heat (1995).mp4");
  await r.replica.engine.cycle();
  await r.replica.engine.cycle();
  assert.deepEqual(uploads, [], "nothing uploads again");
  assert.equal(f.s.current(f.v.id, "Heat (1995).mp4").rev, rev, "and the hub gets no new revision");
  const local = path.join(destination, "Heat (1995).mp4");
  assert.equal(r.replica.engine.store.current(f.v.id, "Heat (1995).mp4").hash, quickHashFile(local));
  assert.equal(f.s.current(f.v.id, "Heat (1995).mp4").hash, quickHashFile(local));
  assert.deepEqual(downloads, [], "nothing downloads again");
  assert.deepEqual(fs.readdirSync(r.replica.engine.store.objects).filter((name) => /^[a-f0-9]{64}$/.test(name)), [], "and nothing is copied into objects");
  assert.deepEqual(fs.readdirSync(destination).filter((name) => name.includes("conflict")), []);
  const store = r.replica.engine.store;
  store.db.prepare("DELETE FROM scan_cache").run();
  const copies = [];
  const copy = fs.copyFileSync;
  t.after(() => {
    fs.copyFileSync = copy;
  });
  fs.copyFileSync = (from, to) => {
    copies.push(String(from));
    return copy(from, to);
  };
  assert.equal(store.capture(local, false, true).hash, quickHashFile(local));
  fs.copyFileSync = copy;
  assert.deepEqual(copies, [], "a kept film whose fingerprint is already known is never copied to be hashed");
});

async function relinkedPair(t, films) {
  const f = await hub(t);
  for (const [name, bytes] of Object.entries(films)) fs.writeFileSync(path.join(f.v.path, name), bytes);
  await f.daemon.engine.cycle();
  const r = await replicaOf(t, f);
  const destination = outside(t);
  await r.call("/v1/select", { id: f.v.id, path: destination });
  await r.replica.engine.cycle();
  const uploads = [];
  const upload = r.replica.engine.upload.bind(r.replica.engine);
  r.replica.engine.upload = (hash, ...rest) => {
    uploads.push(hash);
    return upload(hash, ...rest);
  };
  const downloads = [];
  const download = r.replica.engine.download.bind(r.replica.engine);
  r.replica.engine.download = (hash, ...rest) => {
    downloads.push(hash);
    return download(hash, ...rest);
  };
  return { f, r, destination, uploads, downloads };
}

test("a replica leaves a new library alone until the hub has fingerprinted it, then takes every film in one incremental cycle", async (t) => {
  const films = Object.fromEntries([3410, 3411, 3412, 3413].map((tone, index) => [`Film ${index}.mp4`, clip({ seconds: 1, tone })]));
  const { f, r, destination, uploads, downloads } = await relinkedPair(t, films);
  await r.replica.engine.cycle({ incremental: true });
  const listed = async () => (await (await fetch(`http://127.0.0.1:${f.daemon.port}/v1/catalog`, { headers: { Authorization: `Bearer ${r.replica.engine.config.hub.token}` } })).json()).volumes.find((v) => v.id === f.v.id);
  await f.call("/v1/video/mark", { volume: f.v.id });
  assert.ok((await listed()).fingerprinting);
  await r.replica.engine.cycle({ incremental: true });
  await r.replica.engine.cycle();
  assert.equal(r.replica.engine.store.videoFolder(f.v.id), false);
  assert.equal(r.replica.engine.folderStates.get(f.v.id).state, "pending");
  await f.daemon.engine.cycle();
  assert.equal((await listed()).fingerprinting, undefined);
  await r.replica.engine.cycle({ incremental: true });
  for (const name of Object.keys(films)) {
    const fingerprint = quickHashFile(path.join(destination, name));
    assert.equal(r.replica.engine.store.current(f.v.id, name).hash, fingerprint);
    assert.equal(r.replica.engine.store.current(f.v.id, name).rev, f.s.current(f.v.id, name).rev);
    assert.equal(f.s.current(f.v.id, name).hash, fingerprint);
  }
  assert.equal(r.replica.engine.store.db.prepare("SELECT count(*) n FROM sync_dirty").get().n, 0);
  assert.deepEqual([uploads, downloads], [[], []]);
  assert.deepEqual(fs.readdirSync(destination).filter((name) => name.includes("conflict")), []);
});

test("a film the hub deletes or replaces while its folder becomes a library is not brought back by an unedited copy", async (t) => {
  const { f, r, destination, uploads } = await relinkedPair(t, { "Gone.mp4": clip({ seconds: 1, tone: 3440 }), "Replaced.mp4": clip({ seconds: 1, tone: 3450 }), "Kept.mp4": clip({ seconds: 1, tone: 3460 }) });
  await f.call("/v1/video/mark", { volume: f.v.id });
  await f.daemon.engine.cycle();
  const replaced = fs.readFileSync(path.join(f.v.path, "Replaced.mp4"));
  replaced[replaced.length - 1] ^= 255;
  fs.writeFileSync(path.join(f.v.path, "Replaced.mp4"), replaced);
  fs.rmSync(path.join(f.v.path, "Gone.mp4"));
  await f.daemon.engine.cycle();
  await r.replica.engine.cycle({ incremental: true });
  await f.daemon.engine.cycle();
  await r.replica.engine.cycle();
  assert.deepEqual(uploads, []);
  for (const directory of [destination, f.v.path])
    assert.deepEqual(fs.readdirSync(directory).filter((name) => name.includes(".mp4")).sort(), ["Kept.mp4", "Replaced.mp4"]);
  assert.deepEqual(fs.readFileSync(path.join(destination, "Replaced.mp4")), replaced);
});

test("a new library the hub cannot scan shows the hub's error on the replica and is not polled every second", { skip: process.platform === "win32" }, async (t) => {
  const { f, r, destination } = await relinkedPair(t, { "Heat.mp4": clip({ seconds: 1, tone: 3470 }) });
  const link = path.join(f.v.path, "link");
  fs.symlinkSync(path.join(f.v.path, "Heat.mp4"), link);
  await f.call("/v1/video/mark", { volume: f.v.id });
  await f.daemon.engine.cycle().catch(() => {});
  await r.replica.engine.cycle({ incremental: true }).catch(() => {});
  const { state, error } = r.replica.engine.folderStates.get(f.v.id);
  assert.equal(state, "error");
  assert.equal(error, f.daemon.engine.folderStates.get(f.v.id).error);
  assert.ok(r.replica.engine.fingerprinting.has(f.v.id));
  fs.unlinkSync(link);
  fs.writeFileSync(path.join(destination, "New.mp4"), clip({ seconds: 1, tone: 3480 }));
  await f.daemon.engine.cycle();
  await r.replica.engine.cycle({ incremental: true });
  assert.equal(r.replica.engine.folderStates.get(f.v.id).state, "synced");
  assert.ok(f.s.current(f.v.id, "New.mp4"));
});

test("a waiting replica with a changed library folder does not run a cycle every second", async (t) => {
  const { f, r } = await relinkedPair(t, { "Heat.mp4": clip({ seconds: 1, tone: 3490 }) });
  await f.call("/v1/video/mark", { volume: f.v.id });
  const home = path.join(outside(t), "again");
  fs.cpSync(r.home, home, { recursive: true, filter: (from) => !/\.(lock|sock|pid)$/.test(from) });
  const again = await start(home, { port: 0 });
  const cycle = again.engine.cycle.bind(again.engine);
  let cycles = 0;
  again.engine.cycle = (...rest) => (cycles++, cycle(...rest));
  await new Promise((resolve) => setTimeout(resolve, 2000));
  again.engine.work.mark(f.v.id, "Heat.mp4");
  cycles = 0;
  await new Promise((resolve) => setTimeout(resolve, 4500));
  await again.close();
  assert.ok(cycles <= 1, `${cycles} cycles`);
});

test("a replaced film whose download failed is asked for again instead of uploading the old copy", async (t) => {
  const { f, r, destination, uploads } = await relinkedPair(t, { "Heat.mp4": clip({ seconds: 1, tone: 3500 }) });
  await f.call("/v1/video/mark", { volume: f.v.id });
  await f.daemon.engine.cycle();
  const replaced = fs.readFileSync(path.join(f.v.path, "Heat.mp4"));
  replaced[replaced.length - 1] ^= 255;
  fs.writeFileSync(path.join(f.v.path, "Heat.mp4"), replaced);
  await f.daemon.engine.cycle();
  const download = r.replica.engine.download;
  r.replica.engine.download = async () => {
    throw Object.assign(new Error("No room"), { status: 507 });
  };
  await r.replica.engine.cycle({ incremental: true }).catch(() => {});
  r.replica.engine.download = download;
  r.replica.engine.work.mark(f.v.id, "Heat.mp4");
  await r.replica.engine.cycle({ incremental: true }).catch(() => {});
  await r.replica.engine.cycle();
  assert.deepEqual(uploads, []);
  assert.deepEqual(fs.readFileSync(path.join(destination, "Heat.mp4")), replaced);
  assert.deepEqual(fs.readdirSync(destination).filter((name) => name.includes("conflict")), []);
});

test("only the film really edited uploads when its folder becomes a Movies & TV library, with the same size included", async (t) => {
  const kept = clip({ seconds: 1, tone: 3420 });
  const film = clip({ seconds: 1, tone: 3430 });
  const { f, r, destination, uploads } = await relinkedPair(t, { "Kept.mp4": kept, "Edited.mp4": film });
  const edited = Buffer.from(film);
  edited[edited.length - 1] ^= 255;
  fs.writeFileSync(path.join(destination, "Edited.mp4"), edited);
  const fingerprint = quickHashFile(path.join(destination, "Edited.mp4"));
  await f.call("/v1/video/mark", { volume: f.v.id });
  await f.daemon.engine.cycle();
  await r.replica.engine.cycle();
  await f.daemon.engine.cycle();
  await r.replica.engine.cycle();
  assert.deepEqual(uploads, [fingerprint]);
  const everywhere = (directory) => fs.readdirSync(directory).filter((name) => name.includes(".mp4")).map((name) => fs.readFileSync(path.join(directory, name)));
  for (const directory of [destination, f.v.path]) {
    assert.ok(everywhere(directory).some((bytes) => bytes.equals(edited)), "the edit is kept");
    assert.ok(everywhere(directory).some((bytes) => bytes.equals(kept)));
  }
});

async function keptPair(t, tone) {
  const f = await hub(t);
  await f.call("/v1/video/mark", { volume: f.v.id });
  const film = clip({ seconds: 1, tone });
  fs.writeFileSync(path.join(f.v.path, "Heat.mp4"), film);
  await f.daemon.engine.cycle();
  const r = await replicaOf(t, f);
  const destination = outside(t);
  await r.call("/v1/select", { id: f.v.id, mode: "keep", path: destination });
  await r.replica.engine.cycle();
  return { f, r, film, destination, hash: f.s.current(f.v.id, "Heat.mp4").hash };
}

test("a version the hub cannot move beside its file after a device's deletion is never lost and never wedges the folder", async (t) => {
  const { f, r, film, destination } = await keptPair(t, 3500);
  const rename = fs.renameSync;
  t.after(() => {
    fs.renameSync = rename;
  });
  fs.renameSync = (from, to) => {
    if (String(to).includes(".arca-versions")) throw Object.assign(new Error("EXDEV: cross-device link not permitted"), { code: "EXDEV" });
    return rename(from, to);
  };
  fs.rmSync(path.join(destination, "Heat.mp4"));
  await r.replica.engine.cycle();
  await f.daemon.engine.cycle();
  await r.replica.engine.cycle();
  fs.renameSync = rename;
  assert.equal(f.s.db.prepare("SELECT count(*) AS n FROM pending").get().n, 0, "nothing is left to retry");
  assert.equal(r.replica.engine.folderStates.get(f.v.id).state, "synced");
  assert.deepEqual(fs.readFileSync(path.join(f.v.path, "Heat.mp4")), film, "the film the hub could not keep as a version stays as a file");
  assert.deepEqual(fs.readFileSync(path.join(destination, "Heat.mp4")), film, "and every copy agrees again");
});

test("a film replaced and then put back takes its kept version back instead of keeping a duplicate", async (t) => {
  const { f, r, film, destination, hash } = await keptPair(t, 3600);
  const other = clip({ seconds: 1, tone: 3700 });
  fs.writeFileSync(path.join(destination, "Heat.mp4"), other);
  await r.replica.engine.cycle();
  const versions = path.join(f.v.path, ".arca-versions");
  assert.deepEqual(fs.readdirSync(versions), [hash]);
  const replaced = f.s.current(f.v.id, "Heat.mp4").hash;
  fs.writeFileSync(path.join(destination, "Heat.mp4"), film);
  await r.replica.engine.cycle();
  assert.deepEqual(fs.readFileSync(path.join(f.v.path, "Heat.mp4")), film);
  assert.deepEqual(fs.readdirSync(versions), [replaced], "only the replaced film is kept, never a second copy of the current one");
});

test("a server replica keeps Movies & TV too, and a library kept the old way must be stopped before keeping it as a folder", async (t) => {
  const f = await hub(t);
  await f.call("/v1/video/mark", { volume: f.v.id });
  const r = await replicaOf(t, f);
  assert.notEqual(r.replica.engine.config.installation, "desktop");
  const films = outside(t);
  const kept = await r.call("/v1/select", { id: f.v.id, mode: "keep", path: films });
  assert.equal(kept.id, f.v.id);
  assert.ok(r.replica.engine.store.volume(f.v.id).selected, "a server keeps it as a selected folder");
  await r.call("/v1/unselect", { id: f.v.id });
  r.replica.engine.store.db.prepare("INSERT INTO media_modes(volume,mode) VALUES(?,'keep')").run(f.v.id);
  await assert.rejects(r.call("/v1/select", { id: f.v.id, mode: "keep", path: films }), { status: 409, message: "Stop syncing this library before choosing again." });
  assert.deepEqual(r.replica.engine.store.mediaModes(), { [f.v.id]: "keep" }, "nothing about the old library changes by itself");
  await r.call("/v1/unselect", { id: f.v.id });
  assert.deepEqual(r.replica.engine.store.mediaModes(), {});
});

test("a replica asked for its saved library answers from it without waiting for the hub, and asks the hub when it has none", async (t) => {
  const f = await hub(t);
  await library(f);
  const r = await replicaOf(t, f);
  const hubLibrary = await f.library();
  assert.deepEqual(await r.call(`/v1/video/library?volume=${f.v.id}&saved=1`), hubLibrary, "with nothing saved the hub answers as before");
  const http = await import("node:http");
  let asked = 0;
  const silent = http.createServer(() => asked++);
  await new Promise((resolve) => silent.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => (silent.closeAllConnections(), silent.close(resolve))));
  r.replica.engine.config.hub.url = `http://127.0.0.1:${silent.address().port}`;
  assert.deepEqual(await r.call(`/v1/video/library?volume=${f.v.id}&saved=1`), { ...hubLibrary, saved: true });
  assert.equal(asked, 0, "the hub is not asked");
  assert.equal((await f.call(`/v1/video/library?volume=${f.v.id}&saved=1`)).saved, undefined, "a hub has no saved copy to answer from");
});

test("offline, a replica refuses to start a video it holds no current copy of, and passes the hub's range errors on", async (t) => {
  const f = await hub(t);
  const { film, hash, name } = await library(f);
  const r = await replicaOf(t, f);
  const query = new URLSearchParams({ volume: f.v.id, path: name, hash });
  const response = await fetch(`${r.base}/v1/video/media?${query}`, {
    headers: { Authorization: `Bearer ${r.replica.engine.config.adminToken}`, Range: `bytes=${film.length + 5}-` },
  });
  assert.equal(response.status, 416);
  assert.equal(response.headers.get("content-range"), `bytes */${film.length}`);
  await r.call(`/v1/video/library?volume=${f.v.id}`);
  r.replica.engine.config.hub.url = "http://127.0.0.1:9";
  r.replica.engine.hubUnavailable = true;
  await assert.rejects(r.call(`/v1/video/playback?${query}`), { status: 503, message: "Connect to your hub to watch" });
});

test("a replica gives up on a hub that stops sending in the middle of a video", async (t) => {
  const f = await hub(t);
  const { hash, name } = await library(f);
  const r = await replicaOf(t, f);
  const http = await import("node:http");
  const stalled = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "video/mp4", "Content-Length": "1000" });
    res.write(Buffer.alloc(10));
  });
  await new Promise((resolve) => stalled.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    stalled.closeAllConnections();
    stalled.close();
  });
  r.replica.engine.config.hub.url = `http://127.0.0.1:${stalled.address().port}`;
  r.replica.engine.videoIdleMs = 200;
  const response = await fetch(`${r.base}/v1/video/media?${new URLSearchParams({ volume: f.v.id, path: name, hash })}`, {
    headers: { Authorization: `Bearer ${r.replica.engine.config.adminToken}` },
  });
  assert.equal(response.status, 200);
  await assert.rejects(response.arrayBuffer(), "the stream ends with an error instead of hanging");
});

test("a client that pauses reading longer than the idle limit still gets the whole video", async (t) => {
  const f = await hub(t);
  const { hash, name } = await library(f);
  const r = await replicaOf(t, f);
  const http = await import("node:http");
  const size = 32 * 1024 * 1024;
  const steady = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "video/mp4", "Content-Length": String(size) });
    let sent = 0;
    const chunk = Buffer.alloc(256 * 1024);
    const pump = () => {
      while (sent < size) {
        sent += chunk.length;
        if (!res.write(chunk)) return res.once("drain", pump);
      }
      res.end();
    };
    pump();
  });
  await new Promise((resolve) => steady.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    steady.closeAllConnections();
    steady.close();
  });
  r.replica.engine.config.hub.url = `http://127.0.0.1:${steady.address().port}`;
  r.replica.engine.videoIdleMs = 200;
  const response = await fetch(`${r.base}/v1/video/media?${new URLSearchParams({ volume: f.v.id, path: name, hash })}`, {
    headers: { Authorization: `Bearer ${r.replica.engine.config.adminToken}` },
  });
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.equal((await response.arrayBuffer()).byteLength, size);
});

test("a replica searches the movies of a streamed Movies & TV library through the hub and nothing of a library it never added", async (t) => {
  const f = await hub(t);
  await library(f);
  const r = await replicaOf(t, f);
  const videos = async (q) => (await r.call(`/v1/search?${new URLSearchParams({ q, limit: "10" })}`)).groups.find((group) => group.type === "videos");
  assert.equal(await videos("heat"), undefined, "a library the device never added is not searched");
  await r.call("/v1/select", { id: f.v.id, mode: "stream" });
  assert.deepEqual((await videos("hea")).rows.map((row) => [row.kind, row.title, row.volume]), [["movie", "Heat", f.v.id]]);
  assert.equal(await videos("zzz"), undefined);
});

test("a replica that keeps a Movies & TV library searches its movies as videos, not as files", async (t) => {
  const f = await hub(t);
  await library(f);
  await f.daemon.engine.cycle();
  const r = await replicaOf(t, f);
  await r.call("/v1/select", { id: f.v.id, mode: "keep", path: outside(t) });
  await r.replica.engine.cycle();
  const groups = async (q) => (await r.call(`/v1/search?${new URLSearchParams({ q, limit: "10" })}`)).groups;
  const found = await groups("heat");
  assert.deepEqual(found.find((group) => group.type === "videos").rows.map((row) => [row.kind, row.title]), [["movie", "Heat"]]);
  assert.deepEqual(found.find((group) => group.type === "files").rows.map((row) => row.name), ["Heat (1995).es.srt"], "the video file is not listed again");
});

test("a hub that stops answering never delays a search of a streamed library already read, which uses the last library read", async (t) => {
  const f = await hub(t);
  await library(f);
  const r = await replicaOf(t, f);
  await r.call("/v1/select", { id: f.v.id, mode: "stream" });
  const videos = async (q) => (await r.call(`/v1/search?${new URLSearchParams({ q, limit: "10" })}`)).groups.find((group) => group.type === "videos");
  assert.deepEqual((await videos("hea")).rows.map((row) => row.title), ["Heat"]);
  const http = await import("node:http");
  let asked = 0;
  const silent = http.createServer(() => asked++);
  await new Promise((resolve) => silent.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    silent.closeAllConnections();
    silent.close();
  });
  r.replica.engine.config.hub.url = `http://127.0.0.1:${silent.address().port}`;
  r.replica.engine.searchRemote.get(f.v.id).at = 0;
  const started = Date.now();
  assert.deepEqual((await videos("hea")).rows.map((row) => row.title), ["Heat"], "the last library read still answers");
  assert.ok(Date.now() - started < 2000, `search waited ${Date.now() - started} ms for a silent hub`);
  for (let tries = 0; tries < 100 && !asked; tries++) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(asked > 0, "the library is refreshed behind the answer");
});

test("searches that overlap the first read of a streamed library all wait for it", async (t) => {
  const f = await hub(t);
  await library(f);
  const r = await replicaOf(t, f);
  await r.call("/v1/select", { id: f.v.id, mode: "stream" });
  const http = await import("node:http");
  const target = r.replica.engine.config.hub.url;
  const slow = http.createServer((req, res) =>
    setTimeout(() => {
      const upstream = http.request(`${target}${req.url}`, { method: req.method, headers: { ...req.headers, host: new URL(target).host } }, (answer) => {
        res.writeHead(answer.statusCode, answer.headers);
        answer.pipe(res);
      });
      upstream.on("error", () => res.destroy());
      req.pipe(upstream);
    }, 300),
  );
  await new Promise((resolve) => slow.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    slow.closeAllConnections();
    slow.close();
  });
  r.replica.engine.config.hub.url = `http://127.0.0.1:${slow.address().port}`;
  r.replica.engine.searchRemote?.clear();
  const titles = async (q) => ((await r.call(`/v1/search?${new URLSearchParams({ q, limit: "10" })}`)).groups.find((group) => group.type === "videos")?.rows || []).map((row) => row.title);
  const first = titles("h");
  await new Promise((resolve) => setTimeout(resolve, 60));
  const second = titles("hea");
  assert.deepEqual(await second, ["Heat"], "the search typed while the library loads finds it too");
  assert.deepEqual(await first, ["Heat"]);
});

test("a hub too slow to send its library within the wait leaves the saved copy on screen, not an offline one, and the read finishes behind it", async (t) => {
  const f = await hub(t);
  await library(f);
  const r = await replicaOf(t, f);
  const saved = await r.call(`/v1/video/library?volume=${f.v.id}`);
  const http = await import("node:http");
  let asked = 0;
  let answer;
  const answered = new Promise((resolve) => (answer = resolve));
  const newer = { ...saved, version: "newer", movies: [] };
  const slow = http.createServer((req, res) => {
    asked++;
    answered.then(() => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(newer));
    });
  });
  await new Promise((resolve) => slow.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => (slow.closeAllConnections(), slow.close(resolve))));
  r.replica.engine.config.hub.url = `http://127.0.0.1:${slow.address().port}`;
  r.replica.engine.libraryWaitMs = 100;
  const first = await r.call(`/v1/video/library?volume=${f.v.id}`);
  assert.equal(first.offline, undefined, "the hub is slow, not away");
  assert.equal(first.saved, true);
  assert.deepEqual(first.movies, saved.movies);
  assert.deepEqual(await r.call(`/v1/video/library?volume=${f.v.id}&version=${saved.version}`), {
    version: saved.version,
    indexing: saved.indexing,
    matching: saved.matching,
    tmdb: saved.tmdb,
    unchanged: true,
    saved: true,
  }, "a client holding the saved copy hears it is still the saved one");
  assert.equal(asked, 1, "callers join the read already under way");
  answer();
  for (let tries = 0; tries < 100 && r.replica.engine.libraryReads?.size; tries++) await new Promise((resolve) => setTimeout(resolve, 20));
  const fresh = await r.call(`/v1/video/library?volume=${f.v.id}`);
  assert.equal(fresh.version, "newer");
  assert.equal(fresh.saved, undefined);
  assert.equal(asked, 2, "the next read asks again with the saved version");
});

test("with no saved library a slow hub answers as offline after the wait, and the read it started saves the library for the next ask", async (t) => {
  const f = await hub(t);
  await library(f);
  const r = await replicaOf(t, f);
  const real = await f.library();
  const http = await import("node:http");
  let answer;
  const answered = new Promise((resolve) => (answer = resolve));
  const slow = http.createServer((req, res) => {
    answered.then(() => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(real));
    });
  });
  await new Promise((resolve) => slow.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => (slow.closeAllConnections(), slow.close(resolve))));
  r.replica.engine.config.hub.url = `http://127.0.0.1:${slow.address().port}`;
  r.replica.engine.libraryWaitMs = 100;
  await assert.rejects(r.call(`/v1/video/library?volume=${f.v.id}`), { status: 503, message: "Connect to your hub to watch" });
  answer();
  for (let tries = 0; tries < 100 && r.replica.engine.libraryReads?.size; tries++) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual((await r.call(`/v1/video/library?volume=${f.v.id}&saved=1`)).movies, real.movies, "the read saved what it got");
  r.replica.engine.hubUnavailable = true;
  const started = Date.now();
  assert.equal((await r.call(`/v1/video/library?volume=${f.v.id}`)).offline, true, "a hub known away answers offline without the wait");
  assert.ok(Date.now() - started < 1000);
});
