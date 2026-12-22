import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { quickHashFile } from "../packages/daemon/storage.js";
import { Replica, CHUNK, HEADROOM, SYNC_FINISHING } from "../apps/mobile/src/replica.js";
import { ReplicaStore } from "../apps/mobile/src/replica-store.js";
import {
  gallerySettingsChanged,
  parseGallery,
  sourceAlbums,
} from "../apps/mobile/src/validation.js";
import { galleryConfig } from "../apps/mobile/src/gallery.js";
import { mergeTimeline } from "../apps/mobile/src/gallery-timeline.js";
import { offlineFileHistory } from "../apps/mobile/src/file-history.js";
import { folderIgnored, withLocalOnly } from "../apps/mobile/src/hub-gallery.js";
import { viewKey, warmViews } from "../apps/mobile/src/remote-views.js";
import { scopedActivity } from "../packages/core/scoped-activity.js";
import { TransferSession, shouldStopSync } from "../apps/mobile/src/transfer-session.js";
import { createClient } from "../apps/mobile/src/client.js";
import { init } from "../packages/daemon/storage.js";
import { start } from "../packages/daemon/server.js";

async function fixture(t, { timeout } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "arca-mobile-sync-")),
    home = path.join(root, "hub");
  init(home, { port: 0 });
  const daemon = await start(home, { timer: false });
  const base = `http://127.0.0.1:${daemon.port}`;
  const db = new DatabaseSync(path.join(root, "mobile.sqlite"));
  t.after(async () => {
    await daemon.close();
    db.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const yielded =
    (work) =>
    async (...args) => {
      await new Promise((resolve) => setImmediate(resolve));
      return work(...args);
    };
  const store = new ReplicaStore({
    execAsync: yielded((s) => db.exec(s)),
    runAsync: yielded((s, ...v) => db.prepare(s).run(...v)),
    getFirstAsync: yielded((s, ...v) => db.prepare(s).get(...v)),
    getAllAsync: yielded((s, ...v) => db.prepare(s).all(...v)),
  });
  let saved = null,
    cached = null,
    online = true;
  let stalled = null;
  const ranges = [];
  const requests = [];
  const client = createClient({
    timeout,
    secrets: {
      read: async () => saved,
      write: async (v) => {
        saved = v;
      },
      clear: async () => {
        saved = null;
      },
    },
    cache: {
      read: async () => cached,
      write: async (v) => {
        cached = v;
      },
    },
    fetcher: async (url, options) => {
      requests.push(new URL(url).pathname);
      if (!online) throw new TypeError("Network request failed");
      if (stalled) return stalled(url, options);
      if (options.headers.Range) ranges.push(options.headers.Range);
      const target = url.replace("https://fixture.invalid", base);
      const readable =
        !options.method || ["GET", "HEAD"].includes(options.method);
      for (let attempt = 0; ; attempt++) {
        try {
          return await fetch(target, options);
        } catch (error) {
          if (!readable || attempt) throw error;
        }
      }
    },
  });
  const local = path.join(root, "mobile");
  const files = {
    destroy: async () => fs.rmSync(local, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
    folder: (s, v) => path.join(local, s, "folders", v),
    work: (s, v, p) => path.join(local, s, "folders", v, p),
    object: (s, h) => path.join(local, s, "objects", h),
    partial: (s, h) => path.join(local, s, "partial", h),
    parent: path.dirname,
    child: path.join,
    mkdir: async (p) => fs.mkdirSync(p, { recursive: true }),
    exists: async (p) => fs.existsSync(p),
    listNames: async (p) => fs.readdirSync(p),
    stat: async (p) =>
      fs.existsSync(p)
        ? {
            size: fs.statSync(p).isDirectory() ? 0 : fs.statSync(p).size,
            directory: fs.statSync(p).isDirectory(),
            mtime: fs.statSync(p).mtimeMs,
          }
        : null,
    free: async () => 1e12,
    removeDirectory: async (p) => fs.rmdirSync(p),
    remove: async (p) => fs.rmSync(p, { force: true }),
    removeFolder: async (s, v) =>
      fs.rmSync(path.join(local, s, "folders", v), {
        recursive: true,
        force: true,
      }),
    copy: async (a, b) => fs.copyFileSync(a, b),
    clearStaged: async (p) => {
      if (fs.existsSync(p))
        for (const name of fs.readdirSync(p))
          if (name.startsWith(".arca-copy-")) fs.rmSync(path.join(p, name), { force: true });
    },
    move: async (a, b) => fs.renameSync(a, b),
    adopt: async (a, b) => fs.renameSync(a, b),
    replace: async (a, b) => fs.renameSync(a, b),
    text: async (p) => fs.readFileSync(p, "utf8"),
    hash: async (p) =>
      crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex"),
    write: async (p, b, offset = 0) => {
      const fd = fs.openSync(p, fs.existsSync(p) ? "r+" : "w");
      try {
        fs.writeSync(fd, b, 0, b.length, offset);
      } finally {
        fs.closeSync(fd);
      }
    },
    read: async (p, o, l) => fs.readFileSync(p).subarray(o, o + l),
    async *walk(root, prefix = "") {
      for (const e of fs.readdirSync(root, { withFileTypes: true })) {
        if (e.name.startsWith(".arca-")) continue;
        const p = path.join(root, e.name);
        if (e.isDirectory()) {
          yield { path: prefix + e.name, uri: p, size: 0, directory: true };
          yield* this.walk(p, prefix + e.name + "/");
        } else
          yield { path: prefix + e.name, uri: p, size: fs.statSync(p).size, mtime: fs.statSync(p).mtimeMs };
      }
    },
  };
  const replica = new Replica({ store, files, client, platform: "ios" });
  await replica.load();
  await client.load();
  const volume = daemon.engine.store.addVolume("Documents");
  const invite = await (
    await fetch(base + "/v1/pairing", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${daemon.engine.config.adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "Mobile" }),
    })
  ).json();
  await client.pair("https://fixture.invalid", invite.code);
  await replica.sync();
  return {
    root,
    daemon,
    volume,
    replica,
    store,
    files,
    client,
    ranges,
    requests,
    stall: (handler) => {
      stalled = handler;
    },
    offline: () => {
      online = false;
    },
    online: () => {
      online = true;
    },
  };
}
async function sync(f) {
  await f.replica.sync();
  assert.equal(f.replica.error, null);
}

test("mobile downloads verified blocks, sends edits, resumes offline edits and removes only local files after unsync", async (t) => {
  const f = await fixture(t),
    { volume, replica, files, daemon } = f;
  const initialFiles = fs
    .readdirSync(volume.path)
    .filter((name) => name !== ".arca-volume")
    .map((name) => fs.statSync(path.join(volume.path, name)))
    .filter((stat) => stat.isFile());
  const initialBytes = initialFiles.reduce((sum, stat) => sum + stat.size, 0);
  const data = crypto.randomBytes(CHUNK * 2 + 51);
  fs.writeFileSync(path.join(volume.path, "large.bin"), data);
  await daemon.engine.cycle();
  await f.client.refresh();
  await replica.select(f.client.state().catalog.volumes[0]);
  await sync(f);
  const local = files.work(replica.scope, volume.id, "large.bin");
  assert.deepEqual(fs.readFileSync(local), data);
  const summary = (await f.store.folders(replica.scope))[0];
  assert.equal(summary.files, initialFiles.length + 1);
  assert.equal(summary.bytes, initialBytes + data.length);
  assert.ok(f.ranges.length >= 3);
  assert.ok(f.ranges.includes(`bytes=0-${CHUNK - 1}`));
  fs.writeFileSync(local, "mobile edit");
  f.offline();
  await replica.sync();
  assert.equal(replica.error, "Network request failed");
  assert.equal(replica.hubUnavailable, true);
  assert.equal(replica.syncingVolume, null);
  assert.equal(replica.busy, false);
  assert.equal(fs.readFileSync(local, "utf8"), "mobile edit");
  f.online();
  await sync(f);
  assert.equal(replica.hubUnavailable, false);
  assert.equal(
    fs.readFileSync(path.join(volume.path, "large.bin"), "utf8"),
    "mobile edit",
  );
  fs.unlinkSync(local);
  await sync(f);
  assert.equal(fs.existsSync(path.join(volume.path, "large.bin")), false);
  const empty = (await f.store.folders(replica.scope))[0];
  assert.equal(empty.files, initialFiles.length);
  assert.equal(empty.bytes, initialBytes);
  fs.writeFileSync(path.join(volume.path, "keep.txt"), "keep");
  await daemon.engine.cycle();
  await sync(f);
  await replica.unselect(volume.id);
  assert.equal(fs.existsSync(files.folder(replica.scope, volume.id)), false);
  assert.equal(await f.store.folder(replica.scope, volume.id), undefined);
  assert.equal(
    fs.readFileSync(path.join(volume.path, "keep.txt"), "utf8"),
    "keep",
  );
  await replica.select(f.client.state().catalog.volumes[0]);
  await sync(f);
  assert.equal(
    fs.readFileSync(files.work(replica.scope, volume.id, "keep.txt"), "utf8"),
    "keep",
  );
});

test("mobile preserves concurrent hub/local edits and replays an interrupted replacement before scanning", async (t) => {
  const f = await fixture(t),
    { replica, volume, files, daemon, store } = f;
  fs.writeFileSync(path.join(volume.path, "note.txt"), "original");
  await daemon.engine.cycle();
  await f.client.refresh();
  await replica.select(f.client.state().catalog.volumes[0]);
  await sync(f);
  const local = files.work(replica.scope, volume.id, "note.txt");
  fs.writeFileSync(local, "mobile");
  fs.writeFileSync(path.join(volume.path, "note.txt"), "hub");
  await daemon.engine.cycle();
  await sync(f);
  assert.equal(fs.readFileSync(local, "utf8"), "hub");
  assert.ok(fs.readdirSync(volume.path).some((n) => n.includes(".conflict-")));
  fs.writeFileSync(path.join(volume.path, "note.txt"), "after crash");
  await daemon.engine.cycle();
  const original = files.replace;
  let crashed = false;
  files.replace = async (a, b) => {
    if (!crashed) {
      crashed = true;
      fs.rmSync(b, { force: true });
      throw new Error("simulated process interruption");
    }
    return original(a, b);
  };
  await replica.sync();
  assert.match(replica.error, /interruption/);
  assert.equal((await store.applying(replica.scope, volume.id)).length, 1);
  await sync(f);
  assert.equal(fs.readFileSync(local, "utf8"), "after crash");
  assert.equal(
    fs.readFileSync(path.join(volume.path, "note.txt"), "utf8"),
    "after crash",
  );
});

test("mobile keeps an edit the hub accepted but cannot write and never sends a second revision", async (t) => {
  const f = await fixture(t),
    { replica, volume, files, daemon } = f;
  fs.writeFileSync(path.join(volume.path, "note.txt"), "original");
  await daemon.engine.cycle();
  await f.client.refresh();
  await replica.select(f.client.state().catalog.volumes[0]);
  await sync(f);
  const s = daemon.engine.store,
    materializeRow = s.materializeRow.bind(s);
  let locked = true;
  s.materializeRow = (row, expected) => {
    if (locked && row.path === "note.txt")
      throw Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" });
    return materializeRow(row, expected);
  };
  const local = files.work(replica.scope, volume.id, "note.txt");
  fs.writeFileSync(local, "mobile edit");
  const hash = crypto.createHash("sha256").update("mobile edit").digest("hex");
  for (let cycle = 0; cycle < 3; cycle++) {
    await sync(f);
    assert.equal(fs.readFileSync(local, "utf8"), "mobile edit");
  }
  assert.equal(
    s.db.prepare("SELECT COUNT(*) AS n FROM revisions WHERE volume=? AND hash=?").get(volume.id, hash).n,
    1,
  );
  assert.match(daemon.engine.folderStates.get(volume.id).error, /note\.txt: EPERM/);
  locked = false;
  await daemon.engine.cycle();
  await sync(f);
  assert.equal(fs.readFileSync(path.join(volume.path, "note.txt"), "utf8"), "mobile edit");
  assert.equal(fs.readFileSync(local, "utf8"), "mobile edit");
  assert.deepEqual(fs.readdirSync(volume.path).filter((n) => n.includes(".conflict-")), []);
});

test("mobile keeps an edit the hub accepted but never wrote when the hub's own copy is saved meanwhile", async (t) => {
  const f = await fixture(t),
    { replica, volume, files, daemon } = f;
  fs.writeFileSync(path.join(volume.path, "note.txt"), "original");
  await daemon.engine.cycle();
  await f.client.refresh();
  await replica.select(f.client.state().catalog.volumes[0]);
  await sync(f);
  const s = daemon.engine.store,
    materializeRow = s.materializeRow.bind(s);
  let locked = true;
  s.materializeRow = (row, expected) => {
    if (locked && row.path === "note.txt")
      throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
    return materializeRow(row, expected);
  };
  const local = files.work(replica.scope, volume.id, "note.txt");
  const published = s.current(volume.id, "note.txt").rev;
  fs.writeFileSync(local, "phone edit");
  await sync(f);
  assert.equal(
    (await f.store.current(replica.scope, volume.id, "note.txt")).rev,
    published,
    "the phone never indexes a row the hub has not written",
  );
  fs.writeFileSync(path.join(volume.path, "note.txt"), "saved on the hub");
  await daemon.engine.cycle();
  locked = false;
  await daemon.engine.cycle();
  await sync(f);
  await sync(f);
  const contents = (dir) =>
    fs.readdirSync(dir).filter((name) => name.startsWith("note.txt")).map((name) => fs.readFileSync(path.join(dir, name), "utf8")).sort();
  assert.equal(fs.readFileSync(path.join(volume.path, "note.txt"), "utf8"), "saved on the hub");
  assert.deepEqual(contents(volume.path), ["phone edit", "saved on the hub"]);
  assert.equal(fs.readFileSync(local, "utf8"), "saved on the hub");
  assert.ok(contents(path.dirname(local)).includes("phone edit"), "the phone's edit survives as a conflict copy");
});

test("mobile resumes a partial download, rejects corruption, and applies storage limits before selection", async (t) => {
  const f = await fixture(t),
    { replica, volume, files, daemon } = f;
  const data = crypto.randomBytes(CHUNK + 97);
  fs.writeFileSync(path.join(volume.path, "resume.bin"), data);
  await daemon.engine.cycle();
  await f.client.refresh();
  const realFree = files.free;
  files.free = async () => 0;
  await assert.rejects(
    replica.select(f.client.state().catalog.volumes[0]),
    /storage/,
  );
  assert.equal((await f.store.folders(replica.scope)).length, 0);
  files.free = realFree;
  const hash = crypto.createHash("sha256").update(data).digest("hex"),
    partial = files.partial(replica.scope, hash);
  await files.mkdir(files.parent(partial));
  await files.write(partial, data.subarray(0, CHUNK));
  await replica.select(f.client.state().catalog.volumes[0]);
  await sync(f);
  assert.ok(f.ranges.includes(`bytes=${CHUNK}-${data.length - 1}`));
  fs.writeFileSync(files.object(replica.scope, hash), "corrupt");
  await replica.download(hash, data.length);
  assert.equal(await files.hash(files.object(replica.scope, hash)), hash);
});

test("mobile selection reserves other folders' remaining downloads and reuses applied bytes", async (t) => {
  const f = await fixture(t);
  const second = f.daemon.engine.store.addVolume("Second");
  fs.writeFileSync(path.join(f.volume.path, "first.txt"), "a".repeat(80));
  fs.writeFileSync(path.join(second.path, "second.txt"), "b".repeat(60));
  await f.daemon.engine.cycle();
  await f.client.refresh();
  const firstRemote = f.client.state().catalog.volumes.find((v) => v.id === f.volume.id);
  const secondRemote = f.client.state().catalog.volumes.find((v) => v.id === second.id);
  let free = HEADROOM + 100;
  f.files.free = async () => free;
  await f.replica.select(firstRemote);
  await assert.rejects(f.replica.select(secondRemote), /storage/);
  assert.equal(await f.store.folder(f.replica.scope, second.id), undefined);
  assert.equal(fs.existsSync(f.files.folder(f.replica.scope, second.id)), false);
  await sync(f);
  free = HEADROOM + 60;
  await f.replica.select(secondRemote);
  await f.replica.select(firstRemote);
  assert.equal((await f.store.folders(f.replica.scope)).filter((v) => v.selected).length, 2);
});

test("mobile selection does not count unapplied rows as local storage and serializes simultaneous choices", async (t) => {
  const f = await fixture(t);
  const second = f.daemon.engine.store.addVolume("Second");
  fs.writeFileSync(path.join(f.volume.path, "first.txt"), "a".repeat(80));
  fs.writeFileSync(path.join(second.path, "second.txt"), "b".repeat(60));
  await f.daemon.engine.cycle();
  await f.client.refresh();
  const firstRemote = f.client.state().catalog.volumes.find((v) => v.id === f.volume.id);
  const secondRemote = f.client.state().catalog.volumes.find((v) => v.id === second.id);
  f.files.free = async () => HEADROOM + 100;
  const results = await Promise.allSettled([f.replica.select(firstRemote), f.replica.select(secondRemote)]);
  assert.deepEqual(results.map((result) => result.status), ["fulfilled", "rejected"]);
  const row = f.daemon.engine.store.current(f.volume.id, "first.txt");
  await f.store.put(f.replica.scope, { ...row, unapplied: true, localHash: null });
  await assert.rejects(f.replica.select(secondRemote), /storage/);
  await f.store.put(f.replica.scope, { ...row, deleted: true });
  await assert.rejects(f.replica.select(secondRemote), /storage/);
  await f.store.put("another-hub", { ...row, size: 1e9 });
  await sync(f);
  f.files.free = async () => HEADROOM + 60;
  await f.replica.select(secondRemote);
});

test("mobile selection releases its turn after a storage refusal", async (t) => {
  const f = await fixture(t);
  const second = f.daemon.engine.store.addVolume("Second");
  fs.writeFileSync(path.join(f.volume.path, "first.txt"), "a".repeat(80));
  fs.writeFileSync(path.join(second.path, "second.txt"), "b".repeat(60));
  await f.daemon.engine.cycle();
  await f.client.refresh();
  const firstRemote = f.client.state().catalog.volumes.find((v) => v.id === f.volume.id);
  const secondRemote = f.client.state().catalog.volumes.find((v) => v.id === second.id);
  let release, entered, reads = 0;
  const gate = new Promise((resolve) => { release = resolve; });
  const started = new Promise((resolve) => { entered = resolve; });
  f.files.free = async () => {
    if (++reads === 1) { entered(); await gate; }
    return HEADROOM + 70;
  };
  const choices = Promise.allSettled([f.replica.select(firstRemote), f.replica.select(secondRemote)]);
  try {
    await started;
    for (let turn = 0; turn < 10; turn++) await new Promise(setImmediate);
    assert.equal(reads, 1, "the second choice waits for the first capacity check");
  } finally { release(); }
  assert.deepEqual((await choices).map((result) => result.status), ["rejected", "fulfilled"]);
  assert.equal(await f.store.folder(f.replica.scope, f.volume.id), undefined);
  f.files.free = async () => HEADROOM + 200;
  await f.replica.select(firstRemote);
  assert.equal((await f.store.folders(f.replica.scope)).length, 2);
});

test("mobile honors synchronized ignore rules while syncing local edits", async (t) => {
  const f = await fixture(t),
    { replica, volume, files, daemon } = f;
  fs.writeFileSync(path.join(volume.path, ".arcaignore"), "private/\n");
  fs.writeFileSync(path.join(volume.path, "note.txt"), "initial");
  await daemon.engine.cycle();
  await f.client.refresh();
  await replica.select(f.client.state().catalog.volumes[0]);
  await sync(f);
  const folder = files.folder(replica.scope, volume.id);
  fs.mkdirSync(path.join(folder, "private"));
  fs.writeFileSync(
    path.join(folder, "private", "secret.txt"),
    "fixture secret",
  );
  await sync(f);
  assert.equal(
    fs.existsSync(path.join(volume.path, "private", "secret.txt")),
    false,
  );
  fs.writeFileSync(files.work(replica.scope, volume.id, "note.txt"), "edited");
  await sync(f);
  assert.equal(
    fs.readFileSync(path.join(volume.path, "note.txt"), "utf8"),
    "edited",
  );
  fs.writeFileSync(path.join(folder, ".arcaignore"), "other/\n");
  fs.writeFileSync(path.join(volume.path, ".arcaignore"), "different/\n");
  await daemon.engine.cycle();
  await replica.sync();
  assert.match(replica.error, /arcaignore differs/);
});

test("mobile persists ignore reconciliation when snapshot download is interrupted", async (t) => {
  const f = await fixture(t);
  const { replica, store, volume, files } = f;
  await f.client.refresh();
  await replica.select(f.client.state().catalog.volumes[0]);
  await sync(f);
  const policy = files.work(replica.scope, volume.id, ".arcaignore");
  fs.writeFileSync(policy, "private/\n");
  const originalPull = replica.pull.bind(replica);
  replica.pull = async () => {
    throw new Error("interrupted snapshot");
  };
  await replica.sync();
  assert.match(replica.error, /interrupted snapshot/);
  assert.equal((await store.folder(replica.scope, volume.id)).initialized, 0);
  // A restarted engine must still request a full snapshot with the saved policy.
  replica.pull = originalPull;
  await sync(f);
  assert.equal((await store.folder(replica.scope, volume.id)).initialized, 1);

  await store.queue(replica.scope, {
    volume: volume.id,
    path: "private/queued.txt",
    base: null,
    hash: "a".repeat(64),
    size: 10,
  });
  await sync(f);
  assert.deepEqual(await store.pending(replica.scope, volume.id), []);
  assert.equal(
    fs.existsSync(path.join(volume.path, "private/queued.txt")),
    false,
  );
});

test("failed system notification does not reject sync or hide its connection error", async (t) => {
  const f = await fixture(t);
  const replica = new Replica({
    store: f.store,
    files: f.files,
    client: f.client,
    notify: async () => {
      throw new Error("OS notifications unavailable");
    },
  });
  await replica.load();
  f.offline();
  await assert.doesNotReject(replica.sync());
  assert.match(replica.error, /Network request failed/);
  assert.equal(replica.busy, false);
  f.online();
  await replica.sync();
  assert.equal(replica.error, null);
  assert.ok(await f.store.get(`lastSync:${replica.scope}`));
});

test("stopping a mobile download is resumable without a false synchronization error", async (t) => {
  const f = await fixture(t);
  const data = crypto.randomBytes(CHUNK * 2 + 17);
  fs.writeFileSync(path.join(f.volume.path, "resume.bin"), data);
  await f.daemon.engine.cycle();
  await f.client.refresh();
  await f.replica.select(f.client.state().catalog.volumes[0]);
  const write = f.files.write;
  let stopped = false;
  f.files.write = async (...args) => {
    await write(...args);
    if (!stopped) {
      stopped = true;
      f.replica.stop();
    }
  };
  await f.replica.sync();
  assert.equal(stopped, true);
  assert.equal(f.replica.error, null);
  const interrupted = await f.store.folder(f.replica.scope, f.volume.id);
  assert.equal(interrupted.issue, null);
  assert.equal(interrupted.completed, null);
  await sync(f);
  assert.deepEqual(
    fs.readFileSync(f.files.work(f.replica.scope, f.volume.id, "resume.bin")),
    data,
  );
  assert.ok((await f.store.folder(f.replica.scope, f.volume.id)).completed);
});

test("incoming workout files are transient until saved to a nested selected folder", async (t) => {
  const { stageIncoming, IncomingSession, incomingDestination } =
    await import("../apps/mobile/src/incoming-files.js");
  const f = await fixture(t),
    r = f.replica;
  f.files.incoming = (key) => path.join(f.root, "incoming", key);
  const source = path.join(f.root, "workout #1%.fit");
  const workout = crypto.randomBytes(2048);
  fs.writeFileSync(source, workout);
  const stat = f.files.stat,
    copy = f.files.copy;
  f.files.stat = (uri) =>
    stat(uri.startsWith("file:") ? fileURLToPath(uri) : uri);
  f.files.copy = (a, b) =>
    copy(a.startsWith("file:") ? fileURLToPath(a) : a, b);
  const queued = await stageIncoming(
    r,
    [
      {
        shareType: "file",
        contentUri: pathToFileURL(source).href,
        originalName: "workout.fit",
      },
    ],
    "batch",
  );
  assert.equal((await f.store.get("incomingFiles", [])).length, 0);
  assert.deepEqual(fs.readFileSync(queued[0].uri), workout);
  assert.equal(fs.existsSync(path.join(f.volume.path, "workouts")), false);
  await assert.rejects(
    stageIncoming(
      r,
      [
        {
          shareType: "file",
          contentUri: pathToFileURL(source).href,
          originalName: "../escape.fit",
        },
      ],
      "unsafe",
    ),
  );
  assert.equal((await f.store.get("incomingFiles", [])).length, 0);
  const payload = {
    shareType: "file",
    contentUri: pathToFileURL(source).href.replace("file://", "file:"),
    originalName: "workout.fit",
    contentSize: workout.length,
  };
  await assert.rejects(
    stageIncoming(r, [payload, payload], "duplicate"),
    /same temporary name/,
  );
  await assert.rejects(
    stageIncoming(r, [{ ...payload, contentSize: 1 }], "incomplete"),
    /incomplete/,
  );
  await assert.rejects(
    stageIncoming(
      r,
      [
        payload,
        { ...payload, contentUri: pathToFileURL(`${source}.missing`).href },
      ],
      "rollback",
    ),
  );
  assert.equal(fs.existsSync(f.files.incoming("rollback-0")), false);
  assert.equal((await f.store.get("incomingFiles", [])).length, 0);
  assert.deepEqual(fs.readFileSync(queued[0].uri), workout);
  await f.client.refresh();
  await r.select(f.client.state().catalog.volumes[0]);
  await sync(f);
  await r.pause(true);
  await r.importFile(
    f.volume.id,
    incomingDestination("workouts/2026", queued[0].name),
    queued[0].uri,
  );
  const session = new IncomingSession(r);
  session.items = queued;
  await session.saved(queued[0]);
  assert.equal((await f.store.get("incomingFiles", [])).length, 0);
  assert.equal(fs.existsSync(source), true);
  assert.equal(fs.existsSync(path.join(f.volume.path, "workouts")), false);
  await r.pause(false);
  await sync(f);
  assert.deepEqual(
    fs.readFileSync(path.join(f.volume.path, "workouts/2026/workout.fit")),
    workout,
  );
});

test("confirmed mobile removal discards offline changes even after the hub share is gone", async (t) => {
  const f = await fixture(t);
  const { replica, volume, files, store, daemon } = f;
  fs.writeFileSync(path.join(volume.path, "saved.txt"), "original");
  await daemon.engine.cycle();
  await replica.select(volume);
  await sync(f);
  await replica.pause(true);
  fs.writeFileSync(
    files.work(replica.scope, volume.id, "saved.txt"),
    "offline edit",
  );
  await store.queue(replica.scope, {
    volume: volume.id,
    path: "saved.txt",
    hash: "f".repeat(64),
    size: 1,
    base: 1,
  });
  daemon.engine.store.forgetVolume(volume.id);
  await f.client.refresh();
  f.offline();
  f.requests.length = 0;
  await replica.unselect(volume.id);
  assert.equal(fs.existsSync(files.folder(replica.scope, volume.id)), false);
  assert.equal(await store.folder(replica.scope, volume.id), undefined);
  assert.deepEqual(await store.pending(replica.scope, volume.id), []);
  assert.equal(
    fs.readFileSync(path.join(volume.path, "saved.txt"), "utf8"),
    "original",
  );
  assert.equal(replica.paused, true);
  assert.deepEqual(f.requests, []);
});

test("mobile unsync retries failed cleanup and retains other folders' files", async (t) => {
  const f = await fixture(t);
  const { replica, volume, files, store, daemon } = f;
  fs.writeFileSync(path.join(volume.path, "saved.txt"), "original");
  await daemon.engine.cycle();
  await f.client.refresh();
  await replica.select(f.client.state().catalog.volumes[0]);
  await sync(f);
  const row = await store.current(replica.scope, volume.id, "saved.txt");
  await store.select(replica.scope, { id: "other", name: "Other" });
  await store.put(replica.scope, { ...row, volume: "other" });
  await files.mkdir(files.folder(replica.scope, "other"));
  fs.writeFileSync(
    files.work(replica.scope, "other", "saved.txt"),
    "other copy",
  );
  const orphan = files.object(replica.scope, "a".repeat(64));
  fs.writeFileSync(orphan, "unused");
  const remove = files.removeFolder;
  files.removeFolder = async () => {
    throw new Error("disk error");
  };
  await assert.rejects(replica.unselect(volume.id), /disk error/);
  assert.equal((await store.folder(replica.scope, volume.id)).selected, 1);
  assert.match(
    (await store.folder(replica.scope, volume.id)).issue,
    /removal incomplete/,
  );
  assert.ok(await store.get(`removing:${replica.scope}:${volume.id}`));
  await assert.rejects(
    replica.select({ id: volume.id, bytes: 0 }),
    /remaining local copy/,
  );
  files.removeFolder = remove;
  await replica.unselect(volume.id);
  assert.equal(await store.folder(replica.scope, volume.id), undefined);
  assert.equal(fs.existsSync(files.folder(replica.scope, volume.id)), false);
  assert.equal(fs.existsSync(orphan), false);
  assert.equal(
    fs.readFileSync(files.work(replica.scope, "other", "saved.txt"), "utf8"),
    "other copy",
  );
});

test("Finder metadata never enters hub or mobile sync without an ignore file", async (t) => {
  const f = await fixture(t),
    { replica, volume, files, daemon } = f;
  const excluded = [
    ".DS_Store",
    ".localized",
    "vault/.obsidian/plugins/plugin/main.js",
  ];
  for (const name of excluded) {
    fs.mkdirSync(path.dirname(path.join(volume.path, name)), {
      recursive: true,
    });
    fs.writeFileSync(path.join(volume.path, name), "hub metadata");
  }
  fs.writeFileSync(path.join(volume.path, "note.txt"), "content");
  await daemon.engine.cycle();
  await f.client.refresh();
  await replica.select(f.client.state().catalog.volumes[0]);
  await sync(f);
  const root = files.folder(replica.scope, volume.id);
  for (const name of excluded) {
    assert.equal(fs.existsSync(path.join(root, name)), false);
    const local = path.join(root, "nested", name);
    fs.mkdirSync(path.dirname(local), { recursive: true });
    fs.writeFileSync(local, "mobile metadata");
  }
  fs.mkdirSync(path.join(root, "nested"), { recursive: true });
  fs.writeFileSync(path.join(root, "nested", ".DS_Store"), "mobile metadata");
  await sync(f);
  assert.equal(
    fs.existsSync(path.join(volume.path, "nested", ".DS_Store")),
    false,
  );
  assert.equal(fs.readFileSync(path.join(root, "note.txt"), "utf8"), "content");
  for (const name of excluded) {
    assert.equal(fs.existsSync(path.join(volume.path, "nested", name)), false);
    assert.equal(
      fs.readFileSync(path.join(volume.path, name), "utf8"),
      "hub metadata",
    );
    assert.equal(
      fs.readFileSync(path.join(root, "nested", name), "utf8"),
      "mobile metadata",
    );
  }
});

test("a missing hub share retains the mobile index and reports an actionable issue", async (t) => {
  const f = await fixture(t);
  const { replica, volume, store, files, daemon, client } = f;
  fs.writeFileSync(path.join(volume.path, "saved.txt"), "saved content");
  await daemon.engine.cycle();
  await client.refresh();
  await replica.select(client.state().catalog.volumes[0]);
  await sync(f);
  const before = await store.current(replica.scope, volume.id, "saved.txt");
  const state = client.state;
  client.state = () => ({
    ...state(),
    catalog: { ...state().catalog, volumes: [] },
  });
  await replica.sync();
  const folder = await store.folder(replica.scope, volume.id);
  assert.equal(folder.selected, 1);
  assert.match(folder.issue, /no longer shared/);
  assert.equal(
    (await store.current(replica.scope, volume.id, "saved.txt")).hash,
    before.hash,
  );
  assert.equal(
    fs.readFileSync(files.work(replica.scope, volume.id, "saved.txt"), "utf8"),
    "saved content",
  );
  // The hub's removal must not prevent confirmed local cleanup, even offline.
  await store.setGallery(replica.scope, volume.id, {
    mode: "source",
    enabled: true,
  });
  const original = path.join(f.root, "system-gallery-original.jpg");
  fs.writeFileSync(original, "phone original");
  f.offline();
  const requestCount = f.requests.length;
  await replica.unselect(volume.id);
  assert.ok(!(await store.folder(replica.scope, volume.id)));
  assert.equal(await store.gallery(replica.scope, volume.id), null);
  assert.equal(fs.existsSync(files.folder(replica.scope, volume.id)), false);
  assert.equal(fs.readFileSync(original, "utf8"), "phone original");
  assert.equal(
    f.requests.length,
    requestCount,
    "unlink does not require the deleted hub share",
  );
});

test("mobile synchronizes empty directories both ways", async (t) => {
  const f = await fixture(t);
  const hubRoot = f.daemon.engine.store.volume(f.volume.id).path;
  fs.mkdirSync(path.join(hubRoot, "doc/Coros"), { recursive: true });
  fs.writeFileSync(path.join(hubRoot, "doc/Coros/.DS_Store"), "excluded");
  await f.daemon.engine.cycle();
  await f.replica.select(f.volume);
  await sync(f);
  const localRoot = f.files.folder(f.replica.scope, f.volume.id);
  assert.deepEqual(fs.readdirSync(path.join(localRoot, "doc/Coros")), []);
  fs.mkdirSync(path.join(localRoot, "new/deep/empty"), { recursive: true });
  await sync(f);
  assert.ok(fs.statSync(path.join(hubRoot, "new/deep/empty")).isDirectory());
  fs.rmSync(path.join(hubRoot, "new"), { recursive: true, maxRetries: 10, retryDelay: 100 });
  await f.daemon.engine.cycle();
  await sync(f);
  assert.equal(fs.existsSync(path.join(localRoot, "new")), false);
});

test("mobile renames its own device, persists offline edits and reports them on reconnect", async (t) => {
  const f = await fixture(t);
  const id = f.client.state().connection.id;
  const report = () =>
    JSON.parse(
      f.daemon.engine.store.db
        .prepare("SELECT report FROM machine_reports WHERE device=?")
        .get(id).report,
    );
  assert.equal(await f.replica.rename("  My phone  "), true);
  assert.equal(await f.store.get("name"), "My phone");
  assert.equal(report().name, "My phone");
  f.replica.syncAbort = new AbortController();
  f.replica.syncAbort.abort(new Error("Sync cancelled"));
  assert.equal(
    await f.replica.rename("My phone"),
    true,
    "manual rename must not inherit sync cancellation",
  );
  f.replica.syncAbort = null;
  for (const invalid of ["   ", "x".repeat(101), "bad\nname"])
    await assert.rejects(f.replica.rename(invalid), /device name/);
  assert.equal(await f.store.get("name"), "My phone");
  f.offline();
  assert.equal(await f.replica.rename("Travel phone"), false);
  assert.ok(f.replica.nameReportError);
  assert.equal(await f.store.get("name"), "Travel phone");
  assert.equal(report().name, "My phone");
  f.online();
  await sync(f);
  assert.equal(report().name, "Travel phone");
  assert.equal(f.client.state().connection.id, id);
});

test("a cycle stopped right after a conflicting proposal never overwrites the other device's version, for an edit, a rename and a deletion", async (t) => {
  const f = await fixture(t);
  const { volume, replica, daemon } = f;
  const hubFile = (name) => path.join(volume.path, name);
  const phoneFile = (name) => f.files.work(replica.scope, volume.id, name);
  for (const name of ["edit.txt", "rename.txt", "delete.txt"]) fs.writeFileSync(hubFile(name), "base");
  await daemon.engine.exclusive(() => daemon.engine.cycle());
  await replica.select(volume);
  await sync(f);
  fs.writeFileSync(phoneFile("edit.txt"), "phone edit");
  fs.renameSync(phoneFile("rename.txt"), phoneFile("renamed.txt"));
  fs.unlinkSync(phoneFile("delete.txt"));
  for (const name of ["edit.txt", "rename.txt", "delete.txt"]) fs.writeFileSync(hubFile(name), "hub edit");
  await daemon.engine.exclusive(() => daemon.engine.cycle());
  replica.pull = async () => {
    throw Object.assign(new Error("Sync paused"), { code: "SYNC_INTERRUPTED" });
  };
  await replica.sync();
  delete replica.pull;
  await sync(f);
  await sync(f);
  await daemon.engine.exclusive(() => daemon.engine.cycle());
  const hub = (name) => fs.readFileSync(hubFile(name), "utf8");
  assert.equal(hub("edit.txt"), "hub edit", "the edit made on the hub stays at its path");
  assert.equal(hub("rename.txt"), "hub edit", "so does the file the phone renamed");
  assert.equal(hub("delete.txt"), "hub edit", "and the file the phone deleted");
  assert.equal(hub("renamed.txt"), "base", "the phone's rename still arrives under its new name");
  const copies = fs.readdirSync(volume.path).filter((name) => name.includes(".conflict-"));
  assert.ok(copies.some((name) => name.startsWith("edit.txt.conflict-") && hub(name) === "phone edit"), "the phone's edit survives as a conflict copy");
  assert.equal(copies.filter((name) => name.startsWith("edit.txt.conflict-")).length, 1, "exactly one, not a duplicate");
  for (const name of ["edit.txt", "rename.txt", "delete.txt"])
    assert.equal(fs.readFileSync(phoneFile(name), "utf8"), "hub edit", "the phone ends with the hub's version too");
  const rows = await f.store.rows(replica.scope, volume.id);
  assert.equal(rows.some((row) => row.unapplied), false, "nothing stays waiting once the hub's rows are applied");
});

test("an edit made after the interrupted conflict is kept as its own copy, and the phone's edit outlives a hub deletion at its path", async (t) => {
  const f = await fixture(t);
  const { volume, replica, daemon } = f;
  const hubFile = (name) => path.join(volume.path, name);
  const phoneFile = (name) => f.files.work(replica.scope, volume.id, name);
  for (const name of ["again.txt", "gone.txt"]) fs.writeFileSync(hubFile(name), "base");
  await daemon.engine.exclusive(() => daemon.engine.cycle());
  await replica.select(volume);
  await sync(f);
  fs.writeFileSync(phoneFile("again.txt"), "first phone edit");
  fs.writeFileSync(phoneFile("gone.txt"), "phone edit of a file the hub deletes");
  fs.writeFileSync(hubFile("again.txt"), "hub edit");
  fs.unlinkSync(hubFile("gone.txt"));
  await daemon.engine.exclusive(() => daemon.engine.cycle());
  replica.pull = async () => {
    throw Object.assign(new Error("Sync paused"), { code: "SYNC_INTERRUPTED" });
  };
  await replica.sync();
  delete replica.pull;
  fs.writeFileSync(phoneFile("again.txt"), "second phone edit");
  await replica.sync();
  await sync(f);
  await sync(f);
  await daemon.engine.exclusive(() => daemon.engine.cycle());
  const hub = (name) => fs.readFileSync(hubFile(name), "utf8");
  assert.equal(hub("again.txt"), "hub edit");
  const contents = fs.readdirSync(volume.path).filter((name) => name.startsWith("again.txt.conflict-")).map(hub).sort();
  assert.deepEqual(contents, ["first phone edit", "second phone edit"], "both phone edits survive, one as the hub's conflict copy and one as the phone's");
  assert.equal(hub("gone.txt"), "phone edit of a file the hub deletes", "the edit wins over the hub's deletion");
  assert.equal(fs.readdirSync(volume.path).some((name) => name.startsWith("gone.txt.conflict-")), false, "without a conflict copy");
  assert.equal(fs.readFileSync(phoneFile("again.txt"), "utf8"), "hub edit");
  assert.equal((await f.store.rows(replica.scope, volume.id)).some((row) => row.unapplied), false);
});

test("a row waiting for the hub's version stops waiting once the disk already holds that version", async (t) => {
  const f = await fixture(t);
  fs.writeFileSync(path.join(f.volume.path, "same.txt"), "hub");
  await f.daemon.engine.exclusive(() => f.daemon.engine.cycle());
  await f.replica.select(f.volume);
  await sync(f);
  const row = await f.store.current(f.replica.scope, f.volume.id, "same.txt");
  await f.store.put(f.replica.scope, { ...row, localHash: "stale", unapplied: true });
  await f.replica.apply(row);
  assert.equal((await f.store.current(f.replica.scope, f.volume.id, "same.txt")).unapplied, undefined);
});

test("mobile file deletion works offline on an unsynced edit and propagates a deletion that restores the last synced version", async (t) => {
  const f = await fixture(t);
  const v = f.volume;
  fs.writeFileSync(
    path.join(f.daemon.engine.store.volume(v.id).path, "delete.txt"),
    "retained",
  );
  await f.daemon.engine.exclusive(() => f.daemon.engine.cycle());
  await f.replica.select(v);
  await sync(f);
  const file = f.files.work(f.replica.scope, v.id, "delete.txt");
  const previous = f.daemon.engine.store.current(v.id, "delete.txt");
  assert.equal(await f.replica.hasUnsyncedContent(v.id, "delete.txt"), false);
  await f.files.write(file, Buffer.from("unsynced"));
  assert.equal(await f.replica.hasUnsyncedContent(v.id, "delete.txt"), true);
  f.offline();
  await f.replica.removeFile(v.id, "delete.txt");
  assert.equal(fs.existsSync(file), false, "an edit that never synced is deleted offline");
  f.online();
  await sync(f);
  assert.equal(f.daemon.engine.store.current(v.id, "delete.txt").deleted, 1);
  await f.daemon.engine.exclusive(() =>
    f.daemon.engine.restore(v.id, "delete.txt", previous.rev),
  );
  await sync(f);
  assert.equal(await f.files.text(file), "retained", "the last version the hub holds still restores");
  await assert.rejects(f.replica.removeFile(v.id, "nested/none.txt"), /not on this phone/);
});

test("mobile sync with no selected folders never downloads hub content or runs backup", async (t) => {
  const f = await fixture(t);
  fs.writeFileSync(
    path.join(f.daemon.engine.store.volume(f.volume.id).path, "hub-only.txt"),
    "keep on hub",
  );
  await f.daemon.engine.cycle();
  f.requests.length = 0;
  await sync(f);
  assert.deepEqual(await f.store.folders(f.replica.scope), []);
  assert.equal(
    fs.existsSync(f.files.folder(f.replica.scope, f.volume.id)),
    false,
  );
  assert.equal(
    f.requests.some((route) =>
      /^\/v1\/(archive|backup-ack|blobs|snapshot|changes)(\/|$)/.test(route),
    ),
    false,
  );
  const response = await f.client.api("/v1/machines");
  const self = response.machines.find(
    (machine) =>
      machine.id === f.client.state().connection.id ||
      machine.credentialId === f.client.state().connection.id,
  );
  assert.equal(self.role, "replica");
});

test("shared binary with a non-portable name imports after renaming and syncs byte-for-byte", async (t) => {
  const { stageIncoming, incomingDestination } =
    await import("../apps/mobile/src/incoming-files.js");
  const f = await fixture(t);
  await f.replica.select(f.volume);
  await sync(f);
  const data = crypto.randomBytes(4096);
  const source = path.join(f.root, "activity #1%.fit");
  fs.writeFileSync(source, data);
  f.files.incoming = (key) => path.join(f.root, "incoming", key);
  const stat = f.files.stat,
    copy = f.files.copy;
  f.files.stat = (uri) =>
    stat(uri.startsWith("file:") ? fileURLToPath(uri) : uri);
  f.files.copy = (from, to) =>
    copy(from.startsWith("file:") ? fileURLToPath(from) : from, to);
  const [item] = await stageIncoming(
    f.replica,
    [
      {
        shareType: "file",
        originalName: "Activity 07:35.fit",
        contentUri: pathToFileURL(source).href,
        contentSize: data.length,
      },
    ],
    "binary",
  );
  assert.equal(item.renameRequired, true);
  assert.throws(() => incomingDestination("", item.name), /Rename/);
  const destination = incomingDestination("", "Activity 07-35.fit");
  await f.replica.importFile(f.volume.id, destination, item.uri);
  await sync(f);
  assert.deepEqual(
    fs.readFileSync(path.join(f.volume.path, destination)),
    data,
  );
  assert.deepEqual(fs.readFileSync(source), data);
});

test("mobile continues healthy folders after another folder fails verification", async (t) => {
  const f = await fixture(t),
    s = f.daemon.engine.store;
  const beta = s.addVolume("Zeta");
  await f.replica.select(f.volume);
  await f.replica.select(beta);
  await sync(f);
  fs.writeFileSync(path.join(f.volume.path, "bad.txt"), "correct");
  fs.writeFileSync(path.join(beta.path, "good.txt"), "healthy");
  await f.daemon.engine.cycle();
  const row = s.current(f.volume.id, "bad.txt");
  fs.writeFileSync(s.blob(row.hash), "damaged");
  await f.replica.sync();
  assert.match(f.replica.error, /verification/);
  assert.equal(
    fs.readFileSync(f.files.work(f.replica.scope, beta.id, "good.txt"), "utf8"),
    "healthy",
  );
  assert.equal((await f.store.folder(f.replica.scope, beta.id)).issue, null);
});

test("mobile replaces stale queued deletion when a local file is recreated", async (t) => {
  const f = await fixture(t);
  const r = f.replica;
  fs.writeFileSync(path.join(f.volume.path, "note"), "initial");
  await f.daemon.engine.cycle();
  await r.select(f.volume);
  await sync(f);
  const name = f.files.work(r.scope, f.volume.id, "note");
  fs.unlinkSync(name);
  await r.scan(await f.store.folder(r.scope, f.volume.id));
  assert.equal((await f.store.pending(r.scope, f.volume.id)).length, 1);
  fs.writeFileSync(name, "recreated");
  await sync(f);
  assert.equal(
    fs.readFileSync(path.join(f.volume.path, "note"), "utf8"),
    "recreated",
  );
  assert.equal(fs.readFileSync(name, "utf8"), "recreated");
});

test("mobile discards a queued deletion even when recreated bytes match the previous revision", async (t) => {
  const f = await fixture(t),
    r = f.replica;
  fs.writeFileSync(path.join(f.volume.path, "note"), "same");
  await f.daemon.engine.cycle();
  await r.select(f.volume);
  await sync(f);
  const name = f.files.work(r.scope, f.volume.id, "note");
  fs.unlinkSync(name);
  await r.scan(await f.store.folder(r.scope, f.volume.id));
  fs.writeFileSync(name, "same");
  await sync(f);
  assert.equal(fs.readFileSync(name, "utf8"), "same");
  assert.equal(f.daemon.engine.store.current(f.volume.id, "note").deleted, 0);
});

for (const origin of ["hub", "mobile"])
  test(`mobile file/directory transitions and case rename (${origin})`, async (t) => {
    const f = await fixture(t),
      r = f.replica;
    fs.writeFileSync(path.join(f.volume.path, "item"), "file");
    await f.daemon.engine.cycle();
    await r.select(f.volume);
    await sync(f);
    const root =
      origin === "hub" ? f.volume.path : f.files.folder(r.scope, f.volume.id);
    fs.unlinkSync(path.join(root, "item"));
    fs.mkdirSync(path.join(root, "item"));
    fs.writeFileSync(path.join(root, "item", "child"), "nested");
    if (origin === "hub") await f.daemon.engine.cycle();
    await sync(f);
    assert.equal(
      fs.readFileSync(path.join(f.volume.path, "item", "child"), "utf8"),
      "nested",
    );
    assert.equal(
      fs.readFileSync(f.files.work(r.scope, f.volume.id, "item/child"), "utf8"),
      "nested",
    );
    fs.rmSync(path.join(root, "item"), { recursive: true, maxRetries: 10, retryDelay: 100 });
    fs.writeFileSync(path.join(root, "item"), "last");
    if (origin === "hub") await f.daemon.engine.cycle();
    await sync(f);
    assert.equal(
      fs.readFileSync(f.files.work(r.scope, f.volume.id, "item"), "utf8"),
      "last",
    );
    fs.renameSync(path.join(root, "item"), path.join(root, "Item"));
    if (origin === "hub") await f.daemon.engine.cycle();
    await sync(f);
    assert.ok(
      fs.readdirSync(f.files.folder(r.scope, f.volume.id)).includes("Item"),
    );
    assert.ok(fs.readdirSync(f.volume.path).includes("Item"));
  });

test("mobile receives removed ignore policy before scanning newly included content", async (t) => {
  const f = await fixture(t),
    r = f.replica;
  await r.select(f.volume);
  await sync(f);
  fs.writeFileSync(path.join(f.volume.path, ".arcaignore"), "hidden/\n");
  await f.daemon.engine.cycle();
  await sync(f);
  fs.mkdirSync(path.join(f.volume.path, "hidden"));
  fs.writeFileSync(path.join(f.volume.path, "hidden", "a"), "included");
  fs.unlinkSync(path.join(f.volume.path, ".arcaignore"));
  await f.daemon.engine.cycle();
  await sync(f);
  assert.equal(
    fs.readFileSync(f.files.work(r.scope, f.volume.id, "hidden/a"), "utf8"),
    "included",
  );
  assert.equal(
    fs.existsSync(f.files.work(r.scope, f.volume.id, ".arcaignore")),
    false,
  );
});

test("mobile takes a hub .arcaignore deleted and created again unless the phone edited its own", async (t) => {
  const f = await fixture(t),
    r = f.replica;
  const policy = f.files.work(r.scope, f.volume.id, ".arcaignore");
  const recreate = async (local, rules) => {
    fs.unlinkSync(path.join(f.volume.path, ".arcaignore"));
    await f.daemon.engine.cycle();
    await sync(f);
    assert.equal((await f.store.current(r.scope, f.volume.id, ".arcaignore")).deleted, 1);
    assert.equal(fs.existsSync(policy), false);
    if (local !== null) fs.writeFileSync(policy, local);
    fs.writeFileSync(path.join(f.volume.path, ".arcaignore"), rules);
    await f.daemon.engine.cycle();
    await r.sync();
  };
  fs.writeFileSync(path.join(f.volume.path, ".arcaignore"), "first/\n");
  await f.daemon.engine.cycle();
  await r.select(f.volume);
  await sync(f);
  await recreate(null, "absent/\n");
  assert.equal(r.error, null);
  assert.equal(fs.readFileSync(policy, "utf8"), "absent/\n");
  await recreate("", "empty/\n");
  assert.equal(r.error, null);
  assert.equal(fs.readFileSync(policy, "utf8"), "empty/\n");
  await recreate("mine/\n", "hub/\n");
  assert.match(r.error, /arcaignore differs/);
  assert.equal(fs.readFileSync(policy, "utf8"), "mine/\n");
  assert.equal(fs.readFileSync(path.join(f.volume.path, ".arcaignore"), "utf8"), "hub/\n");
});

test("mobile forgets newly excluded rows and keeps their local copies", async (t) => {
  const f = await fixture(t),
    r = f.replica;
  fs.mkdirSync(path.join(f.volume.path, "drafts"));
  fs.writeFileSync(path.join(f.volume.path, "drafts", "a.txt"), "draft");
  await f.daemon.engine.cycle();
  await r.select(f.volume);
  await sync(f);
  assert.ok(await f.store.current(r.scope, f.volume.id, "drafts/a.txt"));
  fs.writeFileSync(path.join(f.volume.path, ".arcaignore"), "drafts/\n");
  await f.daemon.engine.cycle();
  await sync(f);
  assert.equal(
    await f.store.current(r.scope, f.volume.id, "drafts/a.txt"),
    null,
  );
  assert.equal(
    fs.readFileSync(f.files.work(r.scope, f.volume.id, "drafts/a.txt"), "utf8"),
    "draft",
  );
  assert.equal(
    f.daemon.engine.store.current(f.volume.id, "drafts/a.txt"),
    undefined,
  );
  assert.equal(
    fs.readFileSync(path.join(f.volume.path, "drafts", "a.txt"), "utf8"),
    "draft",
  );
});

test("destroy mobile replica removes all private copies and hub registration, preserves hub content and resets pairing", async (t) => {
  const f = await fixture(t);
  const { replica, volume, files, client, store, daemon } = f;
  fs.writeFileSync(path.join(volume.path, "kept.txt"), "hub content");
  await daemon.engine.scanHub();
  await replica.select(volume);
  await sync(f);
  const local = files.folder(replica.scope, volume.id);
  fs.writeFileSync(path.join(local, "unsynced.txt"), "local only");
  const device = client.state().connection.id;
  await assert.rejects(replica.destroy(), /Confirm/);
  const renaming = replica.renameFile(volume.id, "kept.txt", "moved.txt");
  await assert.rejects(replica.destroy(true), /Wait for the current operation/, "erasing never runs under a rename");
  await renaming;
  assert.ok(fs.existsSync(path.join(local, "moved.txt")));
  await replica.destroy(true);
  assert.equal(fs.existsSync(local), false);
  assert.equal(
    fs.readFileSync(path.join(volume.path, "kept.txt"), "utf8"),
    "hub content",
  );
  assert.equal(
    daemon.engine.store.db
      .prepare("SELECT id FROM devices WHERE id=?")
      .get(device),
    undefined,
  );
  assert.deepEqual(client.state(), { connection: null, catalog: null });
  assert.equal(await store.get("scope"), null);
  assert.equal(replica.scope, null);
});

test("mobile destruction works offline and preserves hub content", async (t) => {
  const f = await fixture(t);
  fs.writeFileSync(path.join(f.volume.path, "kept.txt"), "hub copy");
  await f.daemon.engine.scanHub();
  await f.replica.select(f.volume);
  await sync(f);
  const local = f.files.folder(f.replica.scope, f.volume.id);
  f.offline();
  await f.replica.destroy(true);
  assert.equal(fs.existsSync(local), false);
  assert.deepEqual(f.client.state(), { connection: null, catalog: null });
  assert.equal(await f.store.get("destroyPending"), null);
  assert.equal(
    fs.readFileSync(path.join(f.volume.path, "kept.txt"), "utf8"),
    "hub copy",
  );
});

test("mobile destruction drains music writers before removing their entire directory", async (t) => {
  const f = await fixture(t);
  const root = path.dirname(f.files.folder("scope", "folder"));
  const residue = path.join(root, "music-synced.json.part");
  let release;
  f.replica.musicPublishing = new Promise((resolve) => {
    release = resolve;
  }).then(() => {
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(residue, "private positions");
  });
  const erasing = f.replica.destroy(true);
  await new Promise((resolve) => setTimeout(resolve, 10));
  release();
  await erasing;
  assert.equal(
    fs.existsSync(residue),
    false,
    "late music staging cannot survive erase",
  );
});

test("mobile destruction resumes interrupted local cleanup while offline", async (t) => {
  const f = await fixture(t);
  await f.replica.select(f.volume);
  const local = f.files.folder(f.replica.scope, f.volume.id);
  f.offline();
  const remove = f.files.destroy;
  f.files.destroy = async () => {
    throw new Error("storage unavailable");
  };
  await assert.rejects(f.replica.destroy(true), /storage unavailable/);
  assert.equal(await f.store.get("destroyPending"), true);
  assert.ok(f.client.state().catalog);
  await assert.rejects(f.replica.select(f.volume), /Erasing this device is pending/);
  f.files.destroy = remove;
  await f.replica.load();
  assert.equal(fs.existsSync(local), false);
  assert.equal(await f.store.get("destroyPending"), null);
  assert.deepEqual(f.client.state(), { connection: null, catalog: null });
});

test("mobile erase cannot succeed until the player acknowledges its empty library", async (t) => {
  const f = await fixture(t);
  f.replica.player = { reload: async () => { throw new Error("player bridge unavailable"); } };
  await assert.rejects(f.replica.destroy(true), /player bridge unavailable/);
  assert.equal(await f.store.get("destroyPending"), true);
  f.replica.player.reload = async () => {};
  await f.replica.destroy(true);
  assert.equal(await f.store.get("destroyPending"), null);
});

test("mobile erase retains its journal when database compaction fails after row deletion", async (t) => {
  const f = await fixture(t);
  const reset = f.store.reset.bind(f.store);
  f.store.reset = async () => {
    await reset();
    throw new Error("compaction failed");
  };
  await assert.rejects(f.replica.destroy(true), /compaction failed/);
  assert.equal(await f.store.get("destroyPending"), true);
  f.store.reset = reset;
  await f.replica.load();
  assert.equal(await f.store.get("destroyPending"), null);
  assert.equal(f.replica.scope, null);
});

test("mobile onboarding downloads only explicitly chosen folders and preflights space", async (t) => {
  const { selectFirstFolders } =
    await import("../apps/mobile/src/onboarding.js");
  const f = await fixture(t);
  await f.store.set("onboarding", "folders");
  fs.writeFileSync(path.join(f.volume.path, "first.txt"), "first download");
  await f.daemon.engine.scanHub();
  await f.client.refresh();
  await f.replica.sync();
  assert.equal((await f.store.folders(f.replica.scope)).length, 0);
  const free = f.files.free;
  f.files.free = async () => 0;
  await assert.rejects(
    selectFirstFolders(f.replica, f.client.state().catalog, [f.volume.id]),
    /storage/,
  );
  assert.equal((await f.store.folders(f.replica.scope)).length, 0);
  const { HEADROOM } = await import("../apps/mobile/src/replica.js");
  const chosen = f.client.state().catalog.volumes.find((v) => v.id === f.volume.id);
  f.files.free = async () => chosen.bytes + HEADROOM;
  await selectFirstFolders(f.replica, f.client.state().catalog, [f.volume.id]);
  assert.equal((await f.store.folders(f.replica.scope)).length, 1, "the folder's own size plus headroom is enough");
  f.files.free = free;
  await selectFirstFolders(f.replica, f.client.state().catalog, [f.volume.id]);
  assert.equal(await f.store.get("onboarding"), null);
  await sync(f);
  assert.equal(
    fs.readFileSync(
      f.files.work(f.replica.scope, f.volume.id, "first.txt"),
      "utf8",
    ),
    "first download",
  );
});

async function galleryFixture(
  t,
  assets = [
    { id: "photo-1", filename: "IMG_1234.HEIC", creationTime: 1750000000000 },
  ],
) {
  const f = await fixture(t);
  const { replica: r, files, store } = f;
  // A directory's uri ends in a slash on a device.
  files.galleryStage = (s, v, a) =>
    path.join(f.root, "mobile", s, "gallery-stage", a ? `${v}-${a}` : v) + "/";
  files.galleryStaged = (s, v) => {
    const parent = path.dirname(files.galleryStage(s, v));
    return fs.existsSync(parent)
      ? fs.readdirSync(parent).filter((name) => name.startsWith(`${v}-`)).map((name) => name.slice(v.length + 1))
      : [];
  };
  files.clearGalleryStage = async (s, v, a) => {
    for (const name of a ? [a] : [null, ...files.galleryStaged(s, v)])
      fs.rmSync(files.galleryStage(s, v, name), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  };
  const staging = (s, v) => fs.existsSync(files.galleryStage(s, v)) || files.galleryStaged(s, v).length > 0;
  files.picked = (s, v, k) => {
    for (const part of [s, v, k])
      if (typeof part !== "string" || !/^[a-zA-Z0-9-]+$/.test(part)) throw new Error("Invalid folder identity");
    return path.join(f.root, "mobile", s, "picked", v, k);
  };
  files.discardPicked = async () => {};
  const data = new Map(
    assets.map((a) => [a.id, Buffer.from(`original ${a.id}`)]),
  );
  const exports = [];
  const media = {
    cancelExport: () => {},
    exportMoves: () => 0,
    permission: async () => ({ granted: true, accessPrivileges: "all" }),
    albums: async () => [
      { id: "camera", title: "Camera", assetCount: assets.length },
    ],
    page: async (source) => {
      const after = Number(source.after || 0);
      return {
        assets: assets.slice(after, after + 100),
        hasNextPage: after + 100 < assets.length,
        endCursor: String(after + 100),
      };
    },
    export: async (id, destination) => {
      assert.equal(path.basename(path.dirname(destination)), "gallery-stage", "the native exporters refuse any other parent");
      exports.push(id);
      if (!data.has(id)) throw new Error("Photo no longer accessible");
      fs.mkdirSync(destination, { recursive: true });
      const uri = path.join(destination, "original");
      fs.writeFileSync(uri, data.get(id));
      return [
        {
          key: "original",
          name: assets.find((a) => a.id === id).filename,
          uri,
        },
      ];
    },
  };
  r.gallery.media = media;
  await r.select(f.client.state().catalog.volumes[0]);
  await sync(f);
  const enable = () =>
    r.gallery.configure(
      f.volume.id,
      { albums: [{ id: "camera", title: "Camera" }], videos: true },
      true,
    );
  const uploaded = async () =>
    (await store.galleryAsset(r.scope, f.volume.id, assets[0].id))
      ?.resources?.[0];
  return { ...f, assets, data, media, exports, enable, uploaded, staging: () => staging(r.scope, f.volume.id) };
}

test("the phone reports its folders before it links an album, so the hub accepts the link at once", async (t) => {
  const f = await galleryFixture(t),
    r = f.replica;
  const order = [];
  const report = r.report.bind(r);
  r.report = async (...args) => {
    order.push("report");
    return report(...args);
  };
  const api = r.client.api.bind(r.client);
  r.client.api = async (route, ...args) => {
    if (route === "/v1/gallery/link") order.push("link");
    return api(route, ...args);
  };
  await f.enable();
  assert.ok(order.includes("link"), "the album was linked on the hub");
  assert.equal(order[order.indexOf("link") - 1], "report");
});

const albumAssets = (count) =>
  Array.from({ length: count }, (_, index) => ({
    id: String(1000 + index),
    filename: `IMG_${1000 + index}.jpg`,
    creationTime: 1750000000000 + index * 1000,
    modificationTime: 1750000000000 + index * 1000,
  }));

test("an album pass sends queued photos for its whole turn, not three a cycle", async (t) => {
  const f = await galleryFixture(t, albumAssets(8)),
    { replica: r, volume, store } = f;
  let cycles = 0;
  const cycle = r.cycle.bind(r);
  r.cycle = async () => {
    cycles++;
    return cycle();
  };
  await f.enable();
  cycles = 0;
  await sync(f);
  const summary = await store.gallerySummary(r.scope, volume.id);
  assert.equal(cycles, 1, "one cycle");
  assert.deepEqual([summary.accepted, summary.pending], [8, 0], "a folder waiting behind another's download no longer sends three photos a round");
  assert.equal(r.moreGalleryWork, false);
});

test("an album pass that sends nothing still stops when its turn is over", async (t) => {
  const f = await galleryFixture(t, albumAssets(8)),
    { replica: r, volume, store } = f;
  f.media.export = async () => {
    throw new Error("The original is in the cloud.");
  };
  r.turnMs = 0;
  await f.enable();
  await r.sync();
  const summary = await store.gallerySummary(r.scope, volume.id);
  assert.equal(summary.failed, 3, "one batch of three, then the turn is over");
  assert.equal(summary.pending, 8);
  assert.equal(r.moreGalleryWork, true, "the rest is owed to the next cycle");
});

test("the phone places the original it just uploaded instead of downloading it back", async (t) => {
  const f = await galleryFixture(t, albumAssets(4)),
    { replica: r, volume, store, files } = f;
  for (const asset of f.assets) f.data.set(asset.id, crypto.randomBytes(CHUNK + 17));
  await f.enable();
  f.requests.length = 0;
  await sync(f);
  const rows = [];
  for (const asset of f.assets) rows.push((await store.galleryAsset(r.scope, volume.id, asset.id)).resources[0]);
  for (const [index, resource] of rows.entries()) {
    assert.deepEqual(
      fs.readFileSync(files.work(r.scope, volume.id, resource.path)),
      f.data.get(f.assets[index].id),
      "the working copy holds the photo",
    );
    assert.deepEqual(fs.readFileSync(path.join(volume.path, resource.path)), f.data.get(f.assets[index].id));
    assert.equal(f.requests.includes(`/v1/blobs/${resource.hash}`), false, "nothing the phone sent was fetched again");
    assert.equal(fs.existsSync(files.object(r.scope, resource.hash)), false, "the original moved into the folder, no copy stays behind");
  }
  assert.equal(f.staging(), false, "staging is cleared");
  assert.equal(r.uploaded.size, 0, "nothing is owed once the folder's cursor is past the uploads");
  const edit = path.join(volume.path, rows[0].path);
  fs.writeFileSync(edit, "edited on the hub");
  await f.daemon.engine.cycle();
  await sync(f);
  assert.equal(fs.readFileSync(files.work(r.scope, volume.id, rows[0].path), "utf8"), "edited on the hub", "later changes still download");
});

test("the phone waits for a proposal's answer in proportion to the file, which the hub verifies and copies first", async (t) => {
  const f = await galleryFixture(t, albumAssets(1)),
    { replica: r, volume, client, files } = f;
  const video = 8 * 1024 * 1024 + 1;
  f.data.set("1000", crypto.randomBytes(video));
  await f.enable();
  fs.writeFileSync(files.work(r.scope, volume.id, "note.txt"), "a small local file");
  const api = client.api;
  const waits = new Map();
  client.api = (route, body, options) => {
    if (route === "/v1/propose") waits.set(body.size, options?.timeout);
    return api(route, body, options);
  };
  await sync(f);
  assert.equal(waits.get(video), 17000, "a second for every 8 MiB over the fifteen any request gets");
  assert.equal(waits.get("a small local file".length), 16000, "ordinary files as well as album photos");
  assert.ok(waits.size >= 2);
});

test("only Arca's own copy of an uploaded photo is ever moved", async (t) => {
  const f = await galleryFixture(t, albumAssets(1)),
    { replica: r, volume, store, files } = f;
  // An exporter that answered with a path outside the photo's staging: it is uploaded, and it stays where it is.
  const outside = path.join(f.root, "library", "IMG_1000.jpg");
  f.media.export = async () => {
    fs.mkdirSync(path.dirname(outside), { recursive: true });
    fs.writeFileSync(outside, "the library's own file");
    return [{ key: "original", name: "IMG_1000.jpg", uri: outside }];
  };
  await f.enable();
  f.requests.length = 0;
  await sync(f);
  const [resource] = (await store.galleryAsset(r.scope, volume.id, "1000")).resources;
  assert.equal(resource.accepted, true);
  assert.equal(fs.readFileSync(outside, "utf8"), "the library's own file", "a file outside staging is never moved");
  assert.equal(fs.readFileSync(files.work(r.scope, volume.id, resource.path), "utf8"), "the library's own file");
  assert.ok(f.requests.includes(`/v1/blobs/${resource.hash}`), "the working copy came from the hub instead");
});

test("an uploaded original waits for the pull that places it and leaves once the folder's cursor is past it", async (t) => {
  const f = await galleryFixture(t, albumAssets(1)),
    { replica: r, volume, store, files } = f;
  const cursor = Number((await store.folder(r.scope, volume.id)).cursor) || 0;
  const keep = async (name, rev) => {
    const hash = crypto.createHash("sha256").update(name).digest("hex");
    const staged = path.join(f.root, name);
    fs.writeFileSync(staged, name);
    await r.keepUploaded(volume.id, { hash, rev }, staged);
    assert.equal(fs.existsSync(staged), false, "the original is moved, never copied");
    return files.object(r.scope, hash);
  };
  const owed = await keep("owed", cursor + 1);
  const delivered = await keep("delivered", cursor);
  const stray = files.object(r.scope, "a".repeat(64));
  fs.writeFileSync(stray, "stray");
  await r.cleanTransferObjects(r.scope);
  assert.equal(fs.readFileSync(owed, "utf8"), "owed", "a cycle that did not reach the row keeps the original for the next pull");
  assert.equal(fs.existsSync(delivered), false, "a row the feed already delivered is not waited for");
  assert.equal(fs.existsSync(stray), false, "other leftovers are still cleaned");
  await r.unselect(volume.id);
  await r.cleanTransferObjects(r.scope);
  assert.equal(fs.existsSync(owed), false, "a folder that left the phone owes nothing");
  assert.equal(r.uploaded.size, 0);
});

test("linked album uploads originals and keeps the complete shared folder locally", async (t) => {
  const f = await galleryFixture(t),
    { replica: r, volume, store, files } = f;
  await f.enable();
  assert.equal(fs.existsSync(files.folder(r.scope, volume.id)), true);
  await sync(f);
  const roster = await f.client.api("/v1/machines");
  const source = roster.machines.find((m) => !m.isHub);
  assert.deepEqual(source.albumFolderIds, [volume.id]);
  await assert.rejects(
    f.client.api("/v1/machine-report", {
      ...source,
      albumFolderIds: ["invalid"],
    }),
    /albumFolderIds/,
  );
  assert.deepEqual(source.folderIds, [volume.id]);
  assert.equal(
    source.selectedFolders,
    1,
    "linked albums also hold complete local copies",
  );
  const item = await f.uploaded();
  assert.equal(
    (await store.galleryNativeAsset(r.scope, volume.id, item.path, item.hash))
      ?.id,
    "photo-1",
  );
  assert.equal(
    await store.galleryNativeAsset(r.scope, volume.id, item.path, "wrong-hash"),
    null,
  );

  assert.deepEqual(
    fs.readFileSync(path.join(volume.path, item.path)),
    f.data.get("photo-1"),
  );
  assert.equal(f.staging(), false);
  assert.deepEqual(
    fs.readFileSync(files.work(r.scope, volume.id, item.path)),
    f.data.get("photo-1"),
  );
  assert.equal((await store.gallerySummary(r.scope, volume.id)).accepted, 1);
  f.data.delete("photo-1");
  await sync(f);
  assert.ok(fs.existsSync(path.join(volume.path, item.path)));
  fs.rmSync(path.join(volume.path, item.path));
  await f.daemon.engine.cycle();
  f.data.set("photo-1", Buffer.from("edited after acceptance"));
  await sync(f);
  assert.equal(fs.existsSync(path.join(volume.path, item.path)), false);
  assert.equal(f.exports.length, 1);
  await r.gallery.setEnabled(volume.id, false);
  f.assets.push({ id: "photo-2", filename: "next.jpg" });
  f.data.set("photo-2", Buffer.from("new"));
  await sync(f);
  assert.equal(await store.galleryAsset(r.scope, volume.id, "photo-2"), null);
  await r.gallery.setEnabled(volume.id, true);
  await sync(f);
  const second = await store.galleryAsset(r.scope, volume.id, "photo-2");
  assert.equal(second.state, "accepted");
  fs.writeFileSync(
    path.join(volume.path, "from-desktop.txt"),
    "remote content",
  );
  await f.daemon.engine.cycle();
  await sync(f);
  assert.equal(fs.existsSync(files.folder(r.scope, volume.id)), true);
  const localReport = (await f.client.api("/v1/machines")).machines.find(
    (m) => !m.isHub,
  );
  assert.deepEqual(localReport.albumFolderIds, [volume.id]);
  assert.deepEqual(localReport.folderIds, [volume.id]);
  assert.equal(
    fs.readFileSync(files.work(r.scope, volume.id, "from-desktop.txt"), "utf8"),
    "remote content",
  );
  await f.enable();
  await sync(f);
  assert.equal(
    f.exports.length,
    2,
    "reconfiguring uploads preserves accepted assets",
  );
});

test("linking an album preserves excluded files and synchronizes existing local edits", async (t) => {
  const f = await galleryFixture(t),
    { replica: r, volume, files } = f;
  fs.writeFileSync(files.work(r.scope, volume.id, "note.txt"), "unsynced edit");
  fs.writeFileSync(files.work(r.scope, volume.id, ".DS_Store"), "excluded");
  await f.enable();
  await sync(f);
  assert.equal(
    fs.readFileSync(files.work(r.scope, volume.id, ".DS_Store"), "utf8"),
    "excluded",
  );
  assert.equal(
    fs.readFileSync(path.join(volume.path, "note.txt"), "utf8"),
    "unsynced edit",
  );
  assert.equal(
    fs.readFileSync(files.work(r.scope, volume.id, "note.txt"), "utf8"),
    "unsynced edit",
  );
});

test("an existing upload-only phone downloads all pages and continues with uploads disabled", async (t) => {
  const f = await galleryFixture(t),
    { replica: r, volume, files, store } = f;
  await f.enable();
  // Reproduce the persisted state of a phone configured by the previous build.
  await files.removeFolder(r.scope, volume.id);
  await store.resetCursor(r.scope, volume.id);
  await store.db.runAsync(
    "DELETE FROM files WHERE scope=? AND volume=?",
    r.scope,
    volume.id,
  );
  for (let n = 0; n < 510; n++)
    fs.writeFileSync(
      path.join(volume.path, `other-machine-${n}.jpg`),
      `photo ${n}`,
    );
  await f.daemon.engine.cycle();
  await sync(f);
  for (let n = 0; n < 510; n++)
    assert.equal(
      fs.readFileSync(
        files.work(r.scope, volume.id, `other-machine-${n}.jpg`),
        "utf8",
      ),
      `photo ${n}`,
    );
  await r.gallery.setEnabled(volume.id, false);
  fs.writeFileSync(path.join(volume.path, "second-phone.jpg"), "second phone");
  await f.daemon.engine.cycle();
  await sync(f);
  assert.equal(
    fs.readFileSync(files.work(r.scope, volume.id, "second-phone.jpg"), "utf8"),
    "second phone",
  );
  assert.equal(
    fs.readFileSync(
      files.work(r.scope, volume.id, "other-machine-509.jpg"),
      "utf8",
    ),
    "photo 509",
  );
});

test("interrupted old album conversion restores missing files without publishing deletions", async (t) => {
  const f = await galleryFixture(t),
    { replica: r, store, files, volume } = f;
  fs.writeFileSync(path.join(volume.path, "keep.jpg"), "keep");
  await f.daemon.engine.cycle();
  await sync(f);
  await f.enable();
  await store.setGallery(r.scope, volume.id, {
    ...(await store.gallery(r.scope, volume.id)),
    mode: "converting",
  });
  await files.removeFolder(r.scope, volume.id);
  await sync(f);
  assert.equal(
    fs.readFileSync(path.join(volume.path, "keep.jpg"), "utf8"),
    "keep",
  );
  assert.equal(
    fs.readFileSync(files.work(r.scope, volume.id, "keep.jpg"), "utf8"),
    "keep",
  );
  assert.equal((await store.gallery(r.scope, volume.id)).mode, "source");
});

test("changing the album during an interrupted repair keeps restoring every indexed file without proposing deletions", async (t) => {
  const f = await galleryFixture(t),
    { replica: r, store, files, volume } = f;
  const names = ["one.jpg", "two.jpg", "three.jpg"];
  for (const name of names)
    fs.writeFileSync(path.join(volume.path, name), name);
  await f.daemon.engine.cycle();
  await sync(f);
  await f.enable();
  await store.setGallery(r.scope, volume.id, {
    ...(await store.gallery(r.scope, volume.id)),
    mode: "converting",
  });
  await files.removeFolder(r.scope, volume.id);
  const apply = r.apply.bind(r);
  let restored = 0;
  r.apply = async (...args) => {
    if (restored++ === 1) {
      r.suspend();
      r.check();
    }
    return apply(...args);
  };
  await r.sync();
  assert.equal(names.filter((name) => fs.existsSync(files.work(r.scope, volume.id, name))).length, 1, "the repair was cut after its first file");
  assert.equal((await store.gallery(r.scope, volume.id)).mode, "converting");
  r.apply = apply;

  await r.gallery.configure(volume.id, { albums: [], videos: false }, true);
  assert.equal((await store.gallery(r.scope, volume.id)).mode, "converting");
  await sync(f);
  await f.daemon.engine.cycle();
  for (const name of names) {
    assert.equal(
      fs.readFileSync(files.work(r.scope, volume.id, name), "utf8"),
      name,
    );
    assert.equal(fs.readFileSync(path.join(volume.path, name), "utf8"), name);
  }
  const gallery = await store.gallery(r.scope, volume.id);
  assert.equal(gallery.mode, "source");
  assert.deepEqual(gallery.albums, []);
  assert.equal(gallery.videos, false);
});

test("an album repair meets a file the hub no longer holds as indexed: it takes the hub's newer version, accepts its deletion, or leaves it waiting, and always finishes without proposing a deletion", async (t) => {
  const f = await galleryFixture(t),
    { replica: r, store, files, volume } = f;
  const s = f.daemon.engine.store;
  const names = ["edited.jpg", "deleted.jpg", "damaged.jpg", "kept.jpg"];
  for (const name of names) fs.writeFileSync(path.join(volume.path, name), `first ${name}`);
  await f.daemon.engine.cycle();
  await sync(f);
  await f.enable();
  const old = Object.fromEntries(names.map((name) => [name, s.current(volume.id, name)]));
  fs.writeFileSync(path.join(volume.path, "edited.jpg"), "edited on another device");
  fs.rmSync(path.join(volume.path, "deleted.jpg"));
  await f.daemon.engine.cycle();
  for (const name of ["edited.jpg", "deleted.jpg", "damaged.jpg"]) fs.rmSync(s.blob(old[name].hash), { force: true });
  await store.setGallery(r.scope, volume.id, { ...(await store.gallery(r.scope, volume.id)), mode: "converting" });
  await files.removeFolder(r.scope, volume.id);
  await r.sync();
  const work = (name) => files.work(r.scope, volume.id, name);
  assert.equal((await store.gallery(r.scope, volume.id)).mode, "source", "the repair finishes");
  assert.equal(fs.readFileSync(work("kept.jpg"), "utf8"), "first kept.jpg");
  assert.equal(fs.readFileSync(work("edited.jpg"), "utf8"), "edited on another device", "a file edited since takes the hub's version");
  assert.equal(fs.existsSync(work("deleted.jpg")), false);
  assert.equal((await store.current(r.scope, volume.id, "deleted.jpg")).deleted, 1, "a file deleted since counts as applied");
  assert.equal(fs.existsSync(work("damaged.jpg")), false);
  assert.equal((await store.current(r.scope, volume.id, "damaged.jpg")).unapplied, true, "a file whose content the hub cannot serve waits");
  assert.match(r.error, /Could not sync 1 file: damaged\.jpg/);
  await f.daemon.engine.cycle();
  assert.equal(s.current(volume.id, "damaged.jpg").deleted, 0, "and is never proposed as a deletion");
  assert.equal(s.current(volume.id, "damaged.jpg").rev, old["damaged.jpg"].rev);
  assert.equal(s.current(volume.id, "kept.jpg").deleted, 0);
  fs.writeFileSync(s.blob(old["damaged.jpg"].hash), "first damaged.jpg");
  await sync(f);
  assert.equal(fs.readFileSync(work("damaged.jpg"), "utf8"), "first damaged.jpg", "it arrives once the hub can serve it");

  fs.writeFileSync(path.join(volume.path, "kept.jpg"), "second kept.jpg");
  await f.daemon.engine.cycle();
  fs.rmSync(s.blob(old["kept.jpg"].hash), { force: true });
  await store.setGallery(r.scope, volume.id, { ...(await store.gallery(r.scope, volume.id)), mode: "converting" });
  await files.removeFolder(r.scope, volume.id);
  const api = f.client.api.bind(f.client);
  f.client.api = async (route, ...rest) => {
    const answer = await api(route, ...rest);
    if (route.startsWith("/v1/changes?") && answer.files) for (const row of answer.files) if (row.path === "kept.jpg") row.volume = "another-folder";
    return answer;
  };
  await r.sync();
  f.client.api = api;
  const waiting = await store.current(r.scope, volume.id, "kept.jpg");
  assert.equal(waiting.unapplied, true, "a head row the hub answers with a wrong folder is not applied");
  assert.equal(waiting.rev, old["kept.jpg"].rev);
  assert.equal(waiting.volume, volume.id);
  const syncIgnore = r.syncIgnore.bind(r);
  let early = null;
  r.syncIgnore = async (...args) => {
    early ??= fs.existsSync(work("kept.jpg")) ? fs.readFileSync(work("kept.jpg"), "utf8") : "";
    return syncIgnore(...args);
  };
  await sync(f);
  r.syncIgnore = syncIgnore;
  assert.equal(early, "second kept.jpg", "the next cycle takes the hub's valid head for the waiting file, before the change feed could bring it");

  fs.writeFileSync(path.join(volume.path, ".arcaignore"), "*.tmp\n");
  await f.daemon.engine.cycle();
  await sync(f);
  const policy = s.current(volume.id, ".arcaignore").hash;
  fs.renameSync(s.blob(policy), `${s.blob(policy)}.away`);
  await store.setGallery(r.scope, volume.id, { ...(await store.gallery(r.scope, volume.id)), mode: "converting" });
  await files.removeFolder(r.scope, volume.id);
  await r.sync();
  assert.equal((await store.gallery(r.scope, volume.id)).mode, "converting", "a policy file that cannot be restored keeps the repair open");
  fs.renameSync(`${s.blob(policy)}.away`, s.blob(policy));
  await sync(f);
  assert.equal((await store.gallery(r.scope, volume.id)).mode, "source");
  assert.equal(fs.readFileSync(work(".arcaignore"), "utf8"), "*.tmp\n");

  fs.writeFileSync(path.join(volume.path, ".arcaignore"), "*.bak\n");
  await f.daemon.engine.cycle();
  fs.rmSync(s.blob(policy), { force: true });
  await store.setGallery(r.scope, volume.id, { ...(await store.gallery(r.scope, volume.id)), mode: "converting" });
  await files.removeFolder(r.scope, volume.id);
  await sync(f);
  assert.equal((await store.gallery(r.scope, volume.id)).mode, "source", "a newer policy on the hub is taken and the repair finishes");
  assert.equal(fs.readFileSync(work(".arcaignore"), "utf8"), "*.bak\n");
});

test("gallery records that are not valid settings read as damaged", () => {
  assert.equal(parseGallery(null), null);
  assert.deepEqual(parseGallery('{"mode":"source","prefix":"Machine-a"}'), {
    mode: "source",
    prefix: "Machine-a",
  });
  for (const value of ['{"mode":"conv', "[]", '"source"', "{}", '{"mode":"other"}'])
    assert.equal(parseGallery(value).mode, "damaged");
  assert.equal(galleryConfig({ gallery: '{"mode":"local"}' }), null);
  assert.equal(galleryConfig({ gallery: "{" }).mode, "damaged");
  assert.equal(
    parseGallery('{"mode":"source","prefix":123}').mode,
    "damaged",
  );
  assert.equal(gallerySettingsChanged(parseGallery("{"), null, false), true);
  assert.equal(
    gallerySettingsChanged({ mode: "source", albums: [], videos: false }, [], false),
    false,
  );
  const two = { mode: "source", albums: [{ id: "b", title: "B" }, { id: "a", title: "A" }], videos: false };
  assert.equal(gallerySettingsChanged(two, ["a", "b"], false), false, "the order of the albums is not a change");
  assert.equal(gallerySettingsChanged(two, ["a"], false), true);
  assert.equal(gallerySettingsChanged(two, ["a", "b", "c"], false), true);
  assert.equal(gallerySettingsChanged(two, [], false), true, "all photos is not the same as two albums");
  assert.equal(
    gallerySettingsChanged({ mode: "source", albumId: "a", albumName: "A", videos: false }, ["a"], false),
    false,
    "a source saved with one album keeps its selection",
  );
  assert.deepEqual(sourceAlbums({ albumId: "a", albumName: "A" }), [{ id: "a", title: "A" }]);
  assert.deepEqual(sourceAlbums({ albumId: null }), []);
});

test("a damaged album record blocks its folder without publishing deletions until the album is linked again", async (t) => {
  const f = await galleryFixture(t),
    { replica: r, store, files, volume } = f;
  fs.writeFileSync(path.join(volume.path, "keep.jpg"), "keep");
  fs.writeFileSync(path.join(volume.path, "other.jpg"), "other");
  await f.daemon.engine.cycle();
  await sync(f);
  f.data.delete("photo-1");
  await f.enable();
  await r.sync();
  assert.equal((await store.gallerySummary(r.scope, volume.id)).pending, 1);
  f.data.set("photo-1", Buffer.from("original photo-1"));
  fs.rmSync(files.work(r.scope, volume.id, "keep.jpg"));
  const corrupt = '{"mode":"conv';
  await store.db.runAsync(
    "UPDATE gallery_sources SET config=? WHERE scope=? AND volume=?",
    corrupt,
    r.scope,
    volume.id,
  );
  const raw = async () =>
    (
      await store.db.getFirstAsync(
        "SELECT config FROM gallery_sources WHERE scope=? AND volume=?",
        r.scope,
        volume.id,
      )
    ).config;

  await r.load();
  await r.sync();
  assert.match(r.error, /Photo uploads settings are damaged/);
  assert.match(
    (await store.folder(r.scope, volume.id)).issue,
    /Photo uploads settings are damaged/,
  );
  assert.equal((await store.gallery(r.scope, volume.id)).mode, "damaged");
  await assert.rejects(
    r.gallery.addPhotos(volume.id, [{ assetId: "photo-1" }]),
    /unavailable/,
  );
  await assert.rejects(r.removeFile(volume.id, "other.jpg"), /damaged/);
  await assert.rejects(
    r.renameFile(volume.id, "other.jpg", "renamed.jpg"),
    /damaged/,
  );
  assert.equal(await raw(), corrupt);
  await f.daemon.engine.cycle();
  assert.equal(
    fs.readFileSync(path.join(volume.path, "keep.jpg"), "utf8"),
    "keep",
  );

  await r.gallery.configure(volume.id, {}, true);
  await sync(f);
  const repaired = await store.gallery(r.scope, volume.id);
  assert.equal(repaired.mode, "source");
  assert.deepEqual(repaired.albums, []);
  assert.equal((await store.folder(r.scope, volume.id)).issue, null);
  assert.equal(
    fs.readFileSync(files.work(r.scope, volume.id, "keep.jpg"), "utf8"),
    "keep",
  );
  await f.daemon.engine.cycle();
  for (const [name, text] of [
    ["keep.jpg", "keep"],
    ["other.jpg", "other"],
  ])
    assert.equal(fs.readFileSync(path.join(volume.path, name), "utf8"), text);
  assert.equal((await store.gallerySummary(r.scope, volume.id)).accepted, 1);
});

test("gallery retries lost acceptance after remote deletion without reacquiring the deleted original", async (t) => {
  const f = await galleryFixture(t),
    { replica: r, volume, client, store } = f;
  await f.enable();
  const api = client.api;
  let lost = false;
  client.api = async (route, body) => {
    const result = await api(route, body);
    if (route === "/v1/propose" && body.hash && !lost) {
      lost = true;
      throw new Error("reply lost");
    }
    return result;
  };
  await r.sync();
  assert.equal(r.error, null);
  assert.match((await f.store.gallery(r.scope, volume.id)).issue, /reply lost/);
  const resource = await f.uploaded();
  assert.ok(fs.existsSync(path.join(volume.path, resource.path)));
  fs.rmSync(path.join(volume.path, resource.path));
  await f.daemon.engine.cycle();
  f.data.clear();
  await r.sync(true);
  assert.equal(r.error, null);
  assert.equal((await store.gallerySummary(r.scope, volume.id)).accepted, 1);
  assert.equal(f.exports.length, 1);
  assert.equal(fs.existsSync(path.join(volume.path, resource.path)), false);
});

test("gallery pauses, resumes a partial upload from its kept export, cleans staging once accepted and does not block healthy folders", async (t) => {
  const f = await galleryFixture(t),
    { replica: r, client, files, volume } = f;
  f.data.set("photo-1", crypto.randomBytes(CHUNK * 2 + 23));
  await f.enable();
  const raw = client.raw;
  let first = true;
  client.raw = async (route, options) => {
    const response = await raw(route, options);
    if (route.startsWith("/v1/uploads/") && first) {
      first = false;
      r.stop();
    }
    return response;
  };
  await r.sync();
  assert.equal(r.error, null);
  assert.equal(f.staging(), true, "an interrupted upload keeps its export");
  const exported = f.exports.length;
  await sync(f);
  assert.equal(f.exports.length, exported, "and resumes from it");
  assert.equal(f.staging(), false);
  const resource = await f.uploaded();
  assert.deepEqual(
    fs.readFileSync(path.join(volume.path, resource.path)),
    f.data.get("photo-1"),
  );
  await r.pause(true);
  const count = f.exports.length;
  await r.sync();
  assert.equal(f.exports.length, count);
  await r.pause(false);
  const healthy = f.daemon.engine.store.addVolume("Healthy");
  fs.writeFileSync(path.join(healthy.path, "safe.txt"), "safe");
  await f.daemon.engine.cycle();
  await client.refresh();
  await r.select(
    client.state().catalog.volumes.find((v) => v.id === healthy.id),
  );
  f.media.permission = async () => ({
    granted: false,
    accessPrivileges: "none",
  });
  await r.sync();
  assert.match(r.error, /photo library access/);
  assert.equal(
    fs.readFileSync(files.work(r.scope, healthy.id, "safe.txt"), "utf8"),
    "safe",
  );
});

test("a photo that keeps failing waits longer each time, up to an hour, and an excluded one is refused before it is exported again", async (t) => {
  const f = await galleryFixture(t),
    { replica: r, volume } = f;
  await f.enable();
  const upload = r.upload.bind(r);
  r.upload = async () => {
    throw new Error("The hub refused this upload");
  };
  const item = () => f.store.galleryAsset(r.scope, volume.id, f.assets[0].id);
  const due = async () => f.store.putGalleryAsset(r.scope, volume.id, { ...(await item()), retryAt: 0 });
  const minutes = [];
  for (let attempt = 0; attempt < 8; attempt++) {
    const before = Date.now();
    await r.sync(false, { scheduled: true });
    minutes.push(Math.round(((await item()).retryAt - before) / 60000));
    await due();
  }
  assert.deepEqual(minutes, [1, 2, 4, 8, 16, 32, 60, 60]);
  assert.equal(f.exports.length, 8, "each try exports the original once");

  await r.gallery.retryUpload(volume.id, f.assets[0].id);
  assert.equal((await item()).failures, 0, "Retry starts the wait over");
  let before = Date.now();
  await r.sync(false, { scheduled: true });
  assert.equal(Math.round(((await item()).retryAt - before) / 60000), 1);
  before = Date.now();
  await r.sync(true);
  assert.equal(Math.round(((await item()).retryAt - before) / 60000), 1, "so does Sync now");

  fs.writeFileSync(path.join(volume.path, ".arcaignore"), "*.HEIC\n");
  await f.daemon.engine.cycle();
  await due();
  const exported = f.exports.length;
  await r.sync(false, { scheduled: true });
  assert.match((await item()).issue, /^Excluded by \.arcaignore: /);
  assert.equal(f.exports.length, exported, "the saved manifest is enough to refuse it");
  assert.equal(f.staging(), false, "and nothing stays staged for it");
  await f.store.putGalleryAsset(r.scope, volume.id, { ...(await item()), failures: 7, retryAt: Date.now() + 3600000 });
  await f.store.clearInterrupted(r.scope);
  assert.equal((await item()).failures, 7, "a real failure keeps its count across a restart");
  const newer = { id: "later", name: "later.jpg", state: "failed", issue: "Failed later", failedAt: Date.now() + 1000, failures: 1, retryAt: Date.now() + 60000 };
  await f.store.putGalleryAsset(r.scope, volume.id, newer);
  assert.equal((await f.store.galleryFailure(r.scope, volume.id)).id, "later", "the latest failure is the one quoted, not the longest wait");
  await f.store.putGalleryAsset(r.scope, volume.id, { ...newer, state: "removed" });

  fs.rmSync(path.join(volume.path, ".arcaignore"));
  await f.daemon.engine.cycle();
  r.upload = upload;
  await r.sync(true);
  assert.equal((await item()).state, "accepted");
  assert.equal((await item()).failures, 0);
});

test("Retry sends one failed upload now instead of waiting for the next background run", async (t) => {
  const f = await galleryFixture(t),
    { replica: r, volume } = f;
  await f.enable();
  fs.writeFileSync(path.join(volume.path, ".arcaignore"), "*.HEIC\n");
  await f.daemon.engine.cycle();
  await r.sync();
  const [failed] = await f.store.galleryPreview(r.scope, volume.id, false, 24);
  assert.equal(failed.state, "failed");
  assert.equal(mergeTimeline({ uploads: [failed] })[0].reason, "Excluded by this folder’s .arcaignore");
  assert.ok(failed.retryAt > Date.now(), "the background run waits a minute");
  fs.rmSync(path.join(volume.path, ".arcaignore"));
  await f.daemon.engine.cycle();
  await r.sync();
  assert.equal((await f.store.galleryAsset(r.scope, volume.id, failed.id)).state, "failed", "still waiting without Retry");
  await r.gallery.retryUpload(volume.id, failed.id);
  assert.equal((await f.store.galleryAsset(r.scope, volume.id, failed.id)).retryAt, 0);
  await r.sync();
  assert.equal((await f.store.galleryAsset(r.scope, volume.id, failed.id)).state, "accepted");
  await assert.rejects(r.gallery.retryUpload(volume.id, failed.id), /not waiting for a retry/);
  await f.store.putGalleryAsset(r.scope, volume.id, { ...failed, state: "failed", lost: true, retryAt: Date.now() + 60000 });
  await assert.rejects(r.gallery.retryUpload(volume.id, failed.id), /not waiting for a retry/, "a lost photo is dismissed, never retried");
  await f.store.putGalleryAsset(r.scope, volume.id, { ...failed, state: "failed", issue: "kept", retryAt: Date.now() + 60000 });
  r.importing = true;
  await assert.rejects(r.gallery.retryUpload(volume.id, failed.id), /Wait for synchronization/);
  assert.ok((await f.store.galleryAsset(r.scope, volume.id, failed.id)).retryAt > Date.now(), "a running sync's row is left alone");
  r.importing = false;
  await r.gallery.retryUpload(volume.id, failed.id);
  const retried = await f.store.galleryAsset(r.scope, volume.id, failed.id);
  assert.equal(retried.retryAt, 0);
  assert.equal(retried.issue, "kept", "only the retry time changes");
});

test("gallery excludes ignored paths, retries them after policy removal and handles unavailable albums", async (t) => {
  const f = await galleryFixture(t),
    { replica: r, volume } = f;
  await f.enable();
  fs.writeFileSync(path.join(volume.path, ".arcaignore"), "*.HEIC\n");
  await f.daemon.engine.cycle();
  await r.sync();
  assert.equal(r.error, null);
  assert.match((await f.store.gallery(r.scope, volume.id)).issue, /Excluded by/);
  assert.equal((await f.store.gallerySummary(r.scope, volume.id)).accepted, 0);
  fs.rmSync(path.join(volume.path, ".arcaignore"));
  await f.daemon.engine.cycle();
  await r.sync(true);
  assert.equal(r.error, null);
  f.media.albums = async () => [];
  await r.sync();
  assert.equal(r.error, null);
  assert.equal(r.hubUnavailable, false);
  assert.match(
    (await f.store.gallery(r.scope, volume.id)).issue,
    /album is unavailable/,
  );
  assert.equal((await f.store.folder(r.scope, volume.id)).issue, null);
  const source = await f.store.gallery(r.scope, volume.id);
  await f.store.issue(r.scope, volume.id, source.issue);
  await r.load();
  await r.sync();
  assert.equal(r.error, null);
  assert.equal((await f.store.folder(r.scope, volume.id)).issue, null);
  const after = await f.store.gallery(r.scope, volume.id);
  assert.equal(after.issue, source.issue);
  assert.deepEqual(after.albums, source.albums);
  fs.writeFileSync(
    path.join(volume.path, "from-another-device.jpg"),
    "shared photo",
  );
  await f.daemon.engine.cycle();
  await sync(f);
  assert.equal(
    fs.readFileSync(
      f.files.work(r.scope, volume.id, "from-another-device.jpg"),
      "utf8",
    ),
    "shared photo",
  );
  assert.ok(fs.existsSync(path.join(volume.path, (await f.uploaded()).path)));
});

test("album uploads get their turn before the download and a yield there still lets the download run", async (t) => {
  const f = await galleryFixture(t),
    { replica: r } = f;
  await f.enable();
  const order = [];
  const cycle = r.gallery.cycle.bind(r.gallery);
  let yielded = false;
  r.gallery.cycle = async (folder) => {
    order.push("uploads");
    if (!yielded) {
      yielded = true;
      throw Object.assign(new Error("Continuing next turn"), { code: "SYNC_YIELD" });
    }
    return cycle(folder);
  };
  const pull = r.pull.bind(r);
  r.pull = async (folder) => {
    order.push("download");
    return pull(folder);
  };
  await r.sync();
  assert.deepEqual(order.slice(0, 2), ["uploads", "download"]);
  assert.equal(r.error, null);
});

test("a Photos upload cut off by its turn resumes from the same export without exporting or hashing the original again", async (t) => {
  const f = await galleryFixture(t),
    { replica: r, files, store, volume } = f;
  const stage = path.dirname(files.galleryStage(r.scope, volume.id));
  const hash = files.hash.bind(files);
  let stagedHashes = 0;
  files.hash = async (uri) => {
    if (uri.startsWith(stage + path.sep)) stagedHashes++;
    return hash(uri);
  };
  const check = r.checkTransferTurn.bind(r);
  let yields = 0;
  r.checkTransferTurn = () => {
    if (r.syncingVolume === volume.id && yields < 2) {
      yields++;
      throw Object.assign(new Error("Continuing next turn"), { code: "SYNC_YIELD" });
    }
    return check();
  };
  await f.enable();
  await sync(f);
  await sync(f);
  assert.equal(yields, 2, "the upload was cut off twice");
  assert.ok((await f.uploaded())?.accepted);
  assert.deepEqual(f.exports, ["photo-1"]);
  assert.equal(stagedHashes, 1);
  assert.equal(f.staging(), false, "the export is removed once the upload is accepted");
  assert.equal(await store.get(r.gallery.stageKey(volume.id)), null);
});

test("a kept Photos export survives other photos' turns and is dropped when it changed, left Photos or uploads were turned off", async (t) => {
  const assets = ["photo-1", "photo-2"].map((id, i) => ({ id, filename: `IMG_${i}.HEIC`, creationTime: 1750000000000 }));
  const f = await galleryFixture(t, assets),
    { replica: r, files, store, volume } = f;
  f.media.exists = async (id) => f.data.has(id);
  await r.gallery.configure(volume.id, { albums: [{ id: "camera", title: "Camera" }], videos: true }, true);
  await r.gallery.setEnabled(volume.id, false);
  for (const { id, filename } of assets)
    await store.putGalleryAsset(r.scope, volume.id, { id, name: filename, prefix: "Machine-test", state: "pending", retryAt: 0, creationTime: 1750000000000 });
  const folder = await store.folder(r.scope, volume.id);
  const policy = await r.gallery.policy(volume.id);
  const check = r.checkTransferTurn.bind(r);
  const cut = () => {
    r.checkTransferTurn = () => {
      throw Object.assign(new Error("Continuing next turn"), { code: "SYNC_YIELD" });
    };
  };
  const send = async (id) => r.gallery.send(folder, await store.galleryAsset(r.scope, volume.id, id), policy);
  const yields = async (id) => assert.rejects(send(id), (error) => error.code === "SYNC_YIELD");
  const staged = (id) => f.exports.filter((exported) => exported === id).length;

  cut();
  await yields("photo-1");
  await yields("photo-2");
  r.checkTransferTurn = check;
  await send("photo-1");
  await send("photo-2");
  assert.equal(staged("photo-1"), 1, "another photo's turn keeps the first export");
  assert.equal(staged("photo-2"), 1);
  assert.equal((await store.galleryAsset(r.scope, volume.id, "photo-1")).state, "accepted");

  await store.putGalleryAsset(r.scope, volume.id, { id: "photo-3", name: "c.HEIC", prefix: "Machine-test", state: "pending", retryAt: 0 });
  f.data.set("photo-3", Buffer.from("third"));
  assets.push({ id: "photo-3", filename: "c.HEIC" });
  cut();
  await yields("photo-3");
  const [kept] = files.galleryStaged(r.scope, volume.id);
  fs.writeFileSync(path.join(files.galleryStage(r.scope, volume.id, kept), "original"), "THIRD");
  r.checkTransferTurn = check;
  await send("photo-3");
  assert.equal(staged("photo-3"), 2, "a staged copy that changed is exported again");
  assert.equal((await store.galleryAsset(r.scope, volume.id, "photo-3")).resources[0].hash, crypto.createHash("sha256").update("third").digest("hex"));

  await store.putGalleryAsset(r.scope, volume.id, { id: "photo-4", name: "d.HEIC", prefix: "Machine-test", state: "pending", retryAt: 0 });
  f.data.set("photo-4", Buffer.from("deleted soon"));
  assets.push({ id: "photo-4", filename: "d.HEIC" });
  cut();
  await yields("photo-4");
  f.data.delete("photo-4");
  r.checkTransferTurn = check;
  await assert.rejects(send("photo-4"), (error) => error.code === "SOURCE_UNAVAILABLE", "a photo deleted from Photos is not uploaded from its kept export");
  assert.equal((await store.galleryAsset(r.scope, volume.id, "photo-4")).resources.some((resource) => resource.accepted), false);

  await store.putGalleryAsset(r.scope, volume.id, { id: "photo-5", name: "e.HEIC", prefix: "Machine-test", state: "pending", retryAt: 0 });
  f.data.set("photo-5", Buffer.from("off"));
  assets.push({ id: "photo-5", filename: "e.HEIC" });
  cut();
  await yields("photo-5");
  r.checkTransferTurn = check;
  assert.equal(files.galleryStaged(r.scope, volume.id).length, 1);
  await r.sync();
  assert.equal(f.staging(), false, "with uploads off, no export stays on the phone");
  assert.equal(await store.get(r.gallery.stageKey(volume.id)), null);
});

test("a failing album upload pass still downloads the shared folder and reports the upload failure", async (t) => {
  const f = await galleryFixture(t),
    { replica: r } = f;
  await f.enable();
  fs.writeFileSync(path.join(f.volume.path, "from-hub.txt"), "hub");
  await f.daemon.engine.cycle();
  r.gallery.cycle = async () => {
    throw new Error("Photo library changed unexpectedly");
  };
  const pull = r.pull.bind(r);
  let pulls = 0,
    issueWhileDownloading;
  r.pull = async (folder) => {
    if (++pulls === 1)
      throw Object.assign(new Error("Continuing next turn"), { code: "SYNC_YIELD" });
    issueWhileDownloading = (await f.store.folder(r.scope, f.volume.id)).issue;
    return pull(folder);
  };
  await r.sync();
  assert.match(issueWhileDownloading, /Photo library changed unexpectedly/);
  assert.equal(
    fs.readFileSync(f.files.work(r.scope, f.volume.id, "from-hub.txt"), "utf8"),
    "hub",
  );
  assert.match(r.error, /Photo library changed unexpectedly/);
});

test("gallery pagination remains bounded, counts only accepted items and survives restart", async (t) => {
  const assets = Array.from({ length: 1103 }, (_, i) => ({
    id: `asset-${i}`,
    filename: "IMG_0001.jpg",
    creationTime: 1750000000000,
  }));
  const f = await galleryFixture(t, assets),
    { replica: r, volume, store } = f;
  // One batch a cycle: the album's turn is over at once and its transfers never yield, so each run is one cycle.
  r.turnMs = 0;
  r.checkTransferTurn = () => r.check();
  await f.enable();
  await sync(f);
  let summary = await store.gallerySummary(r.scope, volume.id);
  assert.equal(summary.discovered, 400);
  assert.equal(summary.accepted, 3);
  await r.load();
  await sync(f);
  await sync(f);
  summary = await store.gallerySummary(r.scope, volume.id);
  assert.equal(summary.discovered, 1103);
  assert.equal(summary.accepted, 9);
  assert.equal(new Set(f.exports).size, 9);
  assert.deepEqual((await store.gallery(r.scope, volume.id)).cursors, {}, "a finished scan keeps no cursor");
});

test("gallery preserves all resources of a Live Photo and resumes without reuploading accepted resources", async (t) => {
  const f = await galleryFixture(t),
    { replica: r, volume } = f;
  f.media.export = async (id, destination) => {
    fs.mkdirSync(destination, { recursive: true });
    return ["HEIC", "MOV"].map((ext, i) => {
      const uri = path.join(destination, ext);
      fs.writeFileSync(uri, `${ext} original`);
      return { key: `resource-${i}`, name: `IMG_1234.${ext}`, uri };
    });
  };
  await f.enable();
  await sync(f);
  const asset = await f.store.galleryAsset(r.scope, volume.id, "photo-1");
  assert.equal(asset.resources.length, 2);
  assert.ok(asset.resources.every((v) => v.accepted));
  for (const resource of asset.resources)
    assert.ok(fs.existsSync(path.join(volume.path, resource.path)));
  await r.unselect(volume.id);
  assert.equal(await f.store.gallery(r.scope, volume.id), null);
  assert.equal(await f.store.galleryAsset(r.scope, volume.id, "photo-1"), null);
  for (const resource of asset.resources)
    assert.ok(fs.existsSync(path.join(volume.path, resource.path)));
});

test("gallery recovers a lost conflict receipt after the hub deletes that conflict copy", async (t) => {
  const f = await galleryFixture(t),
    { replica: r, volume, client } = f;
  await f.enable();
  const api = client.api;
  let conflictPath;
  client.api = async (route, body) => {
    if (route === "/v1/propose" && body.hash && !conflictPath) {
      fs.mkdirSync(path.dirname(path.join(volume.path, body.path)), {
        recursive: true,
      });
      fs.writeFileSync(
        path.join(volume.path, body.path),
        "concurrent desktop file",
      );
      await f.daemon.engine.cycle();
      const result = await api(route, body);
      conflictPath = result.conflictPath;
      assert.ok(conflictPath);
      throw new Error("conflict reply lost");
    }
    return api(route, body);
  };
  await r.sync();
  assert.equal(r.error, null);
  assert.match((await f.store.gallery(r.scope, volume.id)).issue, /reply lost/);
  fs.rmSync(path.join(volume.path, conflictPath));
  await f.daemon.engine.cycle();
  f.data.clear();
  await r.sync(true);
  assert.equal(r.error, null);
  assert.equal((await f.store.gallerySummary(r.scope, volume.id)).accepted, 1);
  assert.equal(fs.existsSync(path.join(volume.path, conflictPath)), false);
  assert.equal(f.exports.length, 1);
});

test("a retried photo looks for its conflict copy only in what the hub changed since it was first sent", async (t) => {
  const f = await galleryFixture(t),
    { replica: r, volume, client, store } = f;
  for (const name of ["a.txt", "b.txt", "c.txt"])
    fs.writeFileSync(path.join(volume.path, name), `hub ${name}`);
  await f.daemon.engine.cycle();
  await sync(f);
  const known = Number((await store.folder(r.scope, volume.id)).cursor);
  assert.ok(known > 0, "the folder has history before the photo is sent");
  await f.enable();
  const api = client.api;
  let lost = false;
  client.api = async (route, body) => {
    if (route === "/v1/propose" && body.hash && !lost) {
      lost = true;
      throw new Error("proposal never arrived");
    }
    return api(route, body);
  };
  await r.sync();
  const resource = await f.uploaded();
  assert.equal(resource.attempted, true);
  assert.equal(resource.since, known);
  const walked = [];
  client.api = (route, ...rest) => {
    if (route.startsWith("/v1/changes?"))
      walked.push(Number(new URLSearchParams(route.slice(route.indexOf("?") + 1)).get("after")));
    return api(route, ...rest);
  };
  await r.sync(true);
  assert.equal(r.error, null);
  assert.equal((await store.gallerySummary(r.scope, volume.id)).accepted, 1);
  assert.ok(walked.length > 0);
  assert.deepEqual(walked.filter((after) => after < known), [], "no request reads the feed from before the upload");
});

test("gallery conflict receipt recovery keeps a paused first-download lease", async (t) => {
  const f = await galleryFixture(t),
    { replica: r, volume, client, store } = f;
  await f.enable();
  const api = client.api;
  let conflictPath;
  client.api = async (route, body) => {
    if (route === "/v1/propose" && body.hash && !conflictPath) {
      fs.mkdirSync(path.dirname(path.join(volume.path, body.path)), {
        recursive: true,
      });
      fs.writeFileSync(
        path.join(volume.path, body.path),
        "concurrent desktop file",
      );
      await f.daemon.engine.cycle();
      const result = await api(route, body);
      conflictPath = result.conflictPath;
      throw new Error("conflict reply lost");
    }
    return api(route, body);
  };
  await r.sync();
  assert.match((await store.gallery(r.scope, volume.id)).issue, /reply lost/);
  const resource = { ...(await f.uploaded()) };
  assert.equal(resource.attempted, true);

  for (const name of ["a.txt", "b.txt", "c.txt"])
    fs.writeFileSync(path.join(volume.path, name), `hub ${name}`);
  await f.daemon.engine.cycle();
  await store.resetCursor(r.scope, volume.id);
  const check = r.checkTransferTurn.bind(r);
  let transfers = 0;
  r.checkTransferTurn = () => {
    if (++transfers === 2)
      throw Object.assign(new Error("Continuing next turn"), {
        code: "SYNC_YIELD",
      });
    return check();
  };
  await assert.rejects(
    r.pull(await store.folder(r.scope, volume.id)),
    (error) => error.code === "SYNC_YIELD",
  );
  r.checkTransferTurn = check;
  const saved = await store.snapshotCursor(r.scope, volume.id);
  assert.ok(saved?.session);

  const calls = [];
  client.api = (route, ...rest) => {
    calls.push(route);
    return api(route, ...rest);
  };
  assert.equal(await r.gallery.acknowledged(volume.id, resource), true);
  assert.equal(resource.path, conflictPath);
  assert.equal(resource.rev, f.daemon.engine.store.current(volume.id, conflictPath).rev, "the receipt carries the conflict copy's revision");
  assert.equal(calls.filter((route) => route.startsWith("/v1/snapshot?")).length, 0);

  calls.length = 0;
  await r.pull(await store.folder(r.scope, volume.id));
  const snapshots = calls.filter((route) => route.startsWith("/v1/snapshot?"));
  assert.ok(snapshots.length);
  assert.ok(snapshots.every((route) => route.includes(`session=${saved.session}`)));
  for (const name of ["a.txt", "b.txt", "c.txt"])
    assert.equal(
      fs.readFileSync(f.files.work(r.scope, volume.id, name), "utf8"),
      `hub ${name}`,
    );
});

test("gallery handles limited access, low storage, changed originals and destroyed state without touching Photos", async (t) => {
  const f = await galleryFixture(t),
    { replica: r, files, store, volume } = f;
  f.media.permission = async () => ({
    granted: true,
    accessPrivileges: "limited",
  });
  await f.enable();
  files.free = async () => 0;
  await r.sync();
  assert.equal(r.error, null);
  assert.match((await f.store.gallery(r.scope, volume.id)).issue, /storage/);
  assert.equal(f.exports.length, 0);
  files.free = async () => 1e12;
  const raw = f.client.raw;
  f.client.raw = async (route, options) => {
    if (route.startsWith("/v1/uploads/")) throw new Error("network lost");
    return raw(route, options);
  };
  await r.sync(true);
  assert.equal(r.error, null);
  assert.match((await f.store.gallery(r.scope, volume.id)).issue, /network lost/);
  f.client.raw = raw;
  f.data.set("photo-1", Buffer.from("new original"));
  await r.sync(true);
  assert.equal(r.error, null);
  assert.match((await f.store.gallery(r.scope, volume.id)).issue, /Original changed/);
  assert.equal((await store.gallery(r.scope, volume.id)).limited, true);
  assert.equal(f.staging(), false);
  await r.destroy(true);
  assert.equal((await store.gallerySummary(null, volume.id)).discovered, 0);
  assert.equal(f.data.get("photo-1").toString(), "new original");
});

test("gallery preview reads are bounded, folder-scoped and separate pending from recent receipts", async (t) => {
  const f = await galleryFixture(t),
    { store, replica: r, volume } = f;
  for (let i = 0; i < 30; i++) {
    await store.putGalleryAsset(r.scope, volume.id, {
      id: `done-${i}`,
      name: `${i}.jpg`,
      state: "accepted",
      acceptedAt: i + 1,
    });
    await store.putGalleryAsset(r.scope, volume.id, {
      id: `pending-${i}`,
      name: `${i}.jpg`,
      state: i === 29 ? "failed" : "pending",
    });
  }
  await store.putGalleryAsset(r.scope, "another-folder", {
    id: "foreign",
    state: "accepted",
    acceptedAt: 9999,
  });
  const recent = await store.galleryPreview(r.scope, volume.id, true, 12);
  assert.equal(recent.length, 12);
  assert.equal(recent[0].id, "done-29");
  assert.ok(
    recent.every((item) => item.state === "accepted" && item.id !== "foreign"),
  );
  const pending = await store.galleryPreview(r.scope, volume.id, false, 6);
  assert.equal(pending.length, 6);
  assert.equal(pending[0].id, "pending-29");
  assert.ok(pending.every((item) => item.state !== "accepted"));
  assert.equal(
    (await store.galleryPreview(r.scope, volume.id, true, 10000)).length,
    24,
  );
});

test("manual gallery picks share receipts with automatic album uploads", async (t) => {
  const f = await galleryFixture(t);
  const r = f.replica;
  await f.enable();
  await r.gallery.addPhotos(f.volume.id, [
    { assetId: "photo-1", fileName: "IMG_1234.HEIC" },
  ]);
  const first = await f.uploaded();
  assert.ok(first.accepted);
  const exports = f.exports.length;
  await sync(f);
  await r.gallery.addPhotos(f.volume.id, [{ assetId: "photo-1" }]);
  assert.equal(f.exports.length, exports);
  assert.equal(
    (await f.store.gallerySummary(r.scope, f.volume.id)).accepted,
    1,
  );
  assert.equal(
    await f.files.exists(f.files.folder(r.scope, f.volume.id)),
    true,
  );
});

test("Add photos asks nothing of a hub the phone already knows is unreachable, and Change album still repairs a damaged record", async (t) => {
  const f = await galleryFixture(t);
  const r = f.replica;
  await f.enable();
  const uri = path.join(f.root, "known-offline.jpg");
  fs.writeFileSync(uri, "picked while the hub is known to be away");
  r.hubUnavailable = true;
  f.requests.length = 0;
  await assert.rejects(r.gallery.addPhotos(f.volume.id, [{ uri, fileName: "known-offline.jpg" }]), (error) => error.journaled === true && /unreachable/i.test(error.message));
  assert.deepEqual(f.requests, [], "no request waits on a hub the phone knows is away");
  assert.equal((await f.store.gallerySummary(r.scope, f.volume.id)).pending >= 1, true, "the pick is still kept for later");
  await f.store.db.runAsync("UPDATE gallery_sources SET config=? WHERE scope=? AND volume=?", '{"mode":"conv', r.scope, f.volume.id);
  await r.load();
  r.hubUnavailable = true;
  f.offline();
  f.requests.length = 0;
  await r.gallery.configure(f.volume.id, {}, true);
  assert.equal((await f.store.gallery(r.scope, f.volume.id)).mode, "converting", "the damaged record is repaired from the saved catalog");
  assert.deepEqual(f.requests, []);
});

test("saving the device name gives the hub a short deadline", async (t) => {
  const f = await fixture(t);
  await sync(f);
  const calls = [];
  const api = f.client.api.bind(f.client);
  f.client.api = (route, body, options) => {
    calls.push([route, options?.timeout]);
    return api(route, body, options);
  };
  assert.equal(await f.replica.rename("Kitchen phone"), true);
  assert.deepEqual(calls.find(([route]) => route === "/v1/machine-report"), ["/v1/machine-report", 5000]);
});

test("the phone reports its app version with its selected folders and bytes, and leaves the version out when it has none", async (t) => {
  const f = await fixture(t);
  await sync(f);
  const phone = async () => (await f.client.api("/v1/machines")).machines.find((m) => !m.isHub);
  assert.equal("version" in (await phone()), false);
  f.replica.version = "0.7.30";
  await f.replica.report();
  const reported = await phone();
  assert.equal(reported.version, "0.7.30");
  assert.equal(reported.platform, "ios");
  const selected = (await f.store.folders(f.replica.scope)).filter((folder) => folder.selected);
  assert.equal(reported.selectedFolders, selected.length);
  assert.equal(reported.indexedBytes, selected.reduce((n, folder) => n + folder.bytes, 0));
  const sent = [];
  const api = f.client.api.bind(f.client);
  f.client.api = (route, body, options) => {
    if (route === "/v1/machine-report") sent.push(body);
    return api(route, body, options);
  };
  f.replica.version = "dev build";
  await f.replica.report();
  assert.equal("version" in sent.at(-1), false, "a version the hub would not accept is never sent");
  f.replica.version = "0.7.39-beta.1";
  await f.replica.report();
  assert.equal(sent.at(-1).version, "0.7.39-beta.1");
});

test("Add photos while the hub is unreachable keeps the picks pending and uploads them after reconnecting", async (t) => {
  const f = await galleryFixture(t);
  const r = f.replica;
  await f.enable();
  const uri = path.join(f.root, "offline-pick.jpg");
  fs.writeFileSync(uri, "picked while offline");
  const before = await f.store.gallerySummary(r.scope, f.volume.id);
  f.offline();
  await assert.rejects(r.gallery.addPhotos(f.volume.id, [{ uri, fileName: "offline-pick.jpg" }]));
  const pending = await f.store.gallerySummary(r.scope, f.volume.id);
  assert.equal(pending.pending, before.pending + 1, "the pick is journaled before the hub is needed");
  assert.equal(pending.accepted, before.accepted);
  f.online();
  await sync(f);
  assert.equal((await f.store.gallerySummary(r.scope, f.volume.id)).pending, 0);
  const accepted = await f.store.galleryPreview(r.scope, f.volume.id, true, 10);
  assert.ok(accepted.some((item) => item.name === "offline-pick.jpg"));
});

test("a pick made offline on a source with automatic uploads off still uploads after reconnecting", async (t) => {
  const f = await galleryFixture(t);
  const r = f.replica;
  await f.enable();
  await r.gallery.setEnabled(f.volume.id, false);
  const uri = path.join(f.root, "manual-pick.jpg");
  fs.writeFileSync(uri, "picked with uploads off");
  f.offline();
  await assert.rejects(r.gallery.addPhotos(f.volume.id, [{ uri, fileName: "manual-pick.jpg" }]));
  f.online();
  await sync(f);
  assert.equal((await f.store.gallerySummary(r.scope, f.volume.id)).pending, 0);
  const accepted = await f.store.galleryPreview(r.scope, f.volume.id, true, 10);
  assert.ok(accepted.some((item) => item.name === "manual-pick.jpg"));
});

test("with automatic uploads off, manual picks upload past a backlog of library rows and clear a stale issue, with or without an asset id", async (t) => {
  const f = await galleryFixture(t);
  const r = f.replica;
  await f.enable();
  await r.gallery.setEnabled(f.volume.id, false);
  for (let i = 0; i < 25; i++)
    await f.store.putGalleryAsset(r.scope, f.volume.id, {
      id: `a-backlog-${String(i).padStart(2, "0")}`,
      name: `${i}.jpg`,
      state: "pending",
      retryAt: 0,
    });
  const uri = path.join(f.root, "behind-backlog.jpg");
  fs.writeFileSync(uri, "picked behind a backlog");
  f.offline();
  await assert.rejects(
    r.gallery.addPhotos(f.volume.id, [
      { uri, fileName: "behind-backlog.jpg" },
      { assetId: "photo-1", fileName: "IMG_1234.HEIC" },
    ]),
  );
  const source = await f.store.gallery(r.scope, f.volume.id);
  source.issue = "Some photos could not be uploaded. Retry to continue.";
  await f.store.setGallery(r.scope, f.volume.id, source);
  f.online();
  await sync(f);
  const accepted = await f.store.galleryPreview(r.scope, f.volume.id, true, 10);
  assert.ok(accepted.some((item) => item.name === "behind-backlog.jpg"));
  assert.ok((await f.uploaded())?.accepted);
  assert.equal((await f.store.gallery(r.scope, f.volume.id)).issue, null);
});

test("a pick is copied into app storage when journaled, so the picker's temporary file can vanish and it still uploads", async (t) => {
  const f = await galleryFixture(t);
  const r = f.replica;
  await f.enable();
  const uri = path.join(f.root, "vanishing.jpg");
  fs.writeFileSync(uri, "soon gone");
  f.offline();
  await assert.rejects(r.gallery.addPhotos(f.volume.id, [{ uri, fileName: "vanishing.jpg" }]));
  const [pending] = await f.store.galleryPreview(r.scope, f.volume.id, false, 24);
  const copy = f.files.picked(r.scope, f.volume.id, pending.id);
  assert.ok(copy.startsWith(path.join(f.root, "mobile", r.scope, "picked")), "the copy lives in app-owned storage");
  assert.equal(pending.picked.uri, undefined, "the journal keeps the key, never an absolute path");
  assert.equal(fs.readFileSync(copy, "utf8"), "soon gone");
  fs.rmSync(uri);
  f.online();
  await r.sync();
  const summary = await f.store.gallerySummary(r.scope, f.volume.id);
  assert.equal(summary.failed, 0);
  assert.equal((await f.store.galleryAsset(r.scope, f.volume.id, pending.id)).state, "accepted");
  assert.equal(fs.existsSync(copy), false, "the copy goes once the hub has the photo");
});

test("picks upload even when library permission is revoked or the linked album is gone", async (t) => {
  for (const loss of ["permission", "album"]) {
    const f = await galleryFixture(t);
    const r = f.replica;
    await f.enable();
    const uri = path.join(f.root, `${loss}.jpg`);
    fs.writeFileSync(uri, `picked while ${loss} is lost`);
    f.offline();
    await assert.rejects(r.gallery.addPhotos(f.volume.id, [{ uri, fileName: `${loss}.jpg` }]));
    if (loss === "permission") f.media.permission = async () => ({ granted: false, accessPrivileges: "none" });
    else f.media.albums = async () => [];
    f.online();
    await r.sync(true).catch(() => {});
    const accepted = await f.store.galleryPreview(r.scope, f.volume.id, true, 10);
    assert.ok(accepted.some((item) => item.name === `${loss}.jpg`), `${loss}: the pick was uploaded`);
  }
});

test("Sync now retries failed manual picks at once while automatic uploads are off", async (t) => {
  const f = await galleryFixture(t);
  const r = f.replica;
  await f.enable();
  await r.gallery.setEnabled(f.volume.id, false);
  const uri = path.join(f.root, "retry-now.jpg");
  fs.writeFileSync(uri, "retry me");
  f.offline();
  await assert.rejects(r.gallery.addPhotos(f.volume.id, [{ uri, fileName: "retry-now.jpg" }]));
  const [pending] = await f.store.galleryPreview(r.scope, f.volume.id, false, 24);
  await f.store.putGalleryAsset(r.scope, f.volume.id, { ...pending, state: "failed", issue: "Temporary failure", retryAt: Date.now() + 3600000 });
  f.online();
  await sync(f);
  assert.equal((await f.store.galleryAsset(r.scope, f.volume.id, pending.id)).state, "failed", "a scheduled sync waits for the retry time");
  await r.sync(true);
  assert.equal((await f.store.galleryAsset(r.scope, f.volume.id, pending.id)).state, "accepted", "Sync now retries it");
});

test("several selected albums are scanned one by one, a photo in two albums counts once, and an album that disappears is named while the others keep uploading", async (t) => {
  const photos = [
    { id: "a-1", filename: "A1.jpg", creationTime: 1750000000000 },
    { id: "shared", filename: "S.jpg", creationTime: 1750000001000 },
    { id: "b-1", filename: "B1.jpg", creationTime: 1750000002000 },
    { id: "other-1", filename: "O1.jpg", creationTime: 1750000003000 },
  ];
  const membership = { a: ["a-1", "shared"], b: ["b-1", "shared"], other: ["other-1"] };
  const f = await galleryFixture(t, photos);
  const { replica: r, store, volume } = f;
  const pages = [];
  f.media.albums = async () => [
    { id: "a", title: "Family" },
    { id: "b", title: "Trips" },
    { id: "other", title: "Screenshots" },
  ];
  f.media.page = async (source) => {
    pages.push(source.albumId ?? "all");
    const ids = source.albumId ? membership[source.albumId] : photos.map((p) => p.id);
    return { assets: photos.filter((p) => ids.includes(p.id)), hasNextPage: false, endCursor: "0" };
  };
  await r.gallery.configure(
    volume.id,
    { albums: [{ id: "a", title: "Family" }, { id: "b", title: "Trips" }], videos: false },
    true,
  );
  const saved = await store.gallery(r.scope, volume.id);
  assert.deepEqual(saved.albums.map((album) => album.id), ["a", "b"]);
  assert.equal(saved.albumId, undefined, "the single-album fields are gone");
  await r.sync(true);
  assert.deepEqual([...new Set(pages)].sort(), ["a", "b"], "each selected album is scanned and no other");
  assert.equal(pages.includes("other"), false);
  assert.equal(pages.includes("all"), false);
  const state = async (id) => (await store.galleryAsset(r.scope, volume.id, id))?.state;
  assert.equal(await state("a-1"), "accepted");
  assert.equal(await state("b-1"), "accepted");
  assert.equal(await state("shared"), "accepted");
  assert.equal(await state("other-1"), undefined, "a photo only in an unselected album is never discovered");
  assert.equal((await store.gallerySummary(r.scope, volume.id)).discovered, 3, "the shared photo counts once");
  assert.deepEqual((await store.gallery(r.scope, volume.id)).cursors, {}, "a finished pass leaves no cursor behind");

  pages.length = 0;
  f.media.albums = async () => [{ id: "a", title: "Family" }];
  f.assets.push({ id: "a-2", filename: "A2.jpg", creationTime: 1750000004000 });
  membership.a.push("a-2");
  f.data.set("a-2", Buffer.from("original a-2"));
  photos.push({ id: "a-2", filename: "A2.jpg", creationTime: 1750000004000 });
  await r.sync(true).catch(() => {});
  assert.deepEqual([...new Set(pages)], ["a"], "only the album that is still there is scanned");
  assert.equal(await state("a-2"), "accepted", "the other album keeps uploading");
  assert.match((await store.gallery(r.scope, volume.id)).issue, /Trips is unavailable/);

  f.media.albums = async () => [];
  await r.sync(true).catch(() => {});
  assert.match((await store.gallery(r.scope, volume.id)).issue, /The selected albums are unavailable/);
});

test("a multi-album pass interrupted mid-album finishes after another album disappears", async (t) => {
  const small = [{ id: "s-1", filename: "S1.jpg", creationTime: 1750000000000 }];
  const big = Array.from({ length: 501 }, (_, i) => ({ id: `big-${i}`, filename: `B${i}.jpg`, creationTime: 1750000001000 + i }));
  const f = await galleryFixture(t, [...small, ...big]);
  const { replica: r, store, volume } = f;
  const albums = { small, big };
  f.media.albums = async () => [{ id: "small", title: "Small" }, { id: "big", title: "Big" }];
  f.media.page = async (source) => {
    const list = albums[source.albumId];
    const after = Number(source.after || 0);
    return { assets: list.slice(after, after + 100), hasNextPage: after + 100 < list.length, endCursor: String(after + 100) };
  };
  await r.gallery.configure(volume.id, { albums: [{ id: "small", title: "Small" }, { id: "big", title: "Big" }], videos: false }, true);
  // Nothing uploads and the turn is over at once, so the run ends after one cycle's four pages.
  f.media.export = async () => {
    throw new Error("The original is in the cloud.");
  };
  r.turnMs = 0;
  await r.sync(true).catch(() => {});
  const mid = await store.gallery(r.scope, volume.id);
  assert.equal(mid.cursors.small, null, "the small album finished");
  assert.ok(mid.cursors.big, "the big album is mid-pass");
  f.media.albums = async () => [{ id: "small", title: "Small" }];
  await r.sync(true).catch(() => {});
  const after = await store.gallery(r.scope, volume.id);
  assert.deepEqual(after.cursors, {}, "a stale cursor of a disappeared album never keeps the pass open");
  assert.ok(after.scannedAt, "the pass is complete");
});

test("a source saved with one album keeps scanning that album after the upgrade", async (t) => {
  const f = await galleryFixture(t);
  const { replica: r, store, volume } = f;
  await f.enable();
  const source = await store.gallery(r.scope, volume.id);
  const { albums, ...legacy } = source;
  await store.setGallery(r.scope, volume.id, { ...legacy, albumId: "camera", albumName: "Camera", albums: undefined, cursors: undefined });
  const pages = [];
  const page = f.media.page;
  f.media.page = async (arg) => {
    pages.push(arg.albumId ?? "all");
    return page(arg);
  };
  await r.sync(true);
  assert.deepEqual([...new Set(pages)], ["camera"]);
});

test("a corrupt gallery asset row is set aside: startup, queries and other assets carry on and nothing is deleted", async (t) => {
  const f = await galleryFixture(
    t,
    [
      { id: "photo-1", filename: "IMG_1.HEIC", creationTime: 1750000000000 },
      { id: "photo-2", filename: "IMG_2.HEIC", creationTime: 1750000001000 },
    ],
  );
  const { replica: r, store, volume } = f;
  await f.enable();
  await r.sync(true);
  assert.equal((await store.gallerySummary(r.scope, volume.id)).accepted, 2);
  const deleted = () => f.daemon.engine.store.db.prepare("SELECT COUNT(*) AS n FROM revisions WHERE deleted=1").get().n;
  const before = deleted();
  const insert = (asset, state, row) =>
    store.db.runAsync("INSERT INTO gallery_assets VALUES(?,?,?,?,?,?)", r.scope, volume.id, asset, state, 0, row);
  await insert("broken-text", "failed", "{not json");
  await insert("broken-shape", "accepted", '"just a string"');
  await insert("broken-pending", "pending", "[1,2]");
  await store.clearInterrupted(r.scope);
  const corrupt = await store.db.getAllAsync("SELECT asset FROM gallery_corrupt WHERE scope=? ORDER BY asset", r.scope);
  assert.deepEqual(corrupt.map((row) => row.asset), ["broken-pending", "broken-shape", "broken-text"]);
  assert.equal(await store.galleryAsset(r.scope, volume.id, "broken-text"), null);
  assert.equal((await store.gallerySummary(r.scope, volume.id)).accepted, 2);
  assert.deepEqual(await store.galleryManual(r.scope, volume.id, Date.now(), 24), []);
  assert.deepEqual(await store.unregisteredGalleryAssets(r.scope, volume.id), []);

  f.assets.push({ id: "photo-3", filename: "IMG_3.HEIC", creationTime: 1750000002000 });
  f.data.set("photo-3", Buffer.from("original photo-3"));
  await r.sync(true);
  assert.equal((await store.galleryAsset(r.scope, volume.id, "photo-3")).state, "accepted", "other assets are not blocked");
  assert.equal(deleted(), before, "a corrupt row never publishes a deletion");
  await insert("one-row", "pending", '{"id":"one-row"}');
  await store.quarantineGalleryRow(r.scope, volume.id, "one-row");
  assert.equal(await store.galleryAsset(r.scope, volume.id, "one-row"), null, "a single row can be set aside by key");
  assert.equal((await store.db.getFirstAsync("SELECT COUNT(*) AS n FROM gallery_corrupt WHERE asset='one-row'")).n, 1);
});

test("rows with the wrong shape are set aside too, and a corrupt pick whose app copy exists is queued again", async (t) => {
  const f = await galleryFixture(t);
  const { replica: r, store, volume } = f;
  await f.enable();
  const insert = (asset, state, row) =>
    store.db.runAsync("INSERT INTO gallery_assets VALUES(?,?,?,?,?,?)", r.scope, volume.id, asset, state, 0, row);
  await insert("bad-string", "accepted", '{"id":"x","resources":"abc"}');
  await insert("bad-member", "accepted", '{"id":"y","resources":["abc"]}');
  await insert("bad-object", "accepted", '{"id":"z","resources":{"a":"x"}}');
  await insert("fine", "removed", '{"id":"fine","state":"removed","resources":[{"key":"original","accepted":true}]}');
  await store.clearInterrupted(r.scope);
  assert.deepEqual(
    (await store.db.getAllAsync("SELECT asset FROM gallery_corrupt WHERE scope=? ORDER BY asset", r.scope)).map((row) => row.asset),
    ["bad-member", "bad-object", "bad-string"],
  );
  assert.ok(await store.galleryAsset(r.scope, volume.id, "fine"));
  await store.gallerySummary(r.scope, volume.id);
  await store.galleryReceipt(r.scope, volume.id, "hash", 1, false);

  const uri = path.join(f.root, "pick.jpg");
  fs.writeFileSync(uri, "pick bytes");
  f.offline();
  await assert.rejects(r.gallery.addPhotos(volume.id, [{ uri, fileName: "pick.jpg" }]));
  const pending = (await store.galleryPreview(r.scope, volume.id, false, 24)).find((item) => item.picked);
  await store.db.runAsync("UPDATE gallery_assets SET row=? WHERE asset=?", "{broken", pending.id);
  await store.clearInterrupted(r.scope);
  assert.equal(await store.galleryAsset(r.scope, volume.id, pending.id), null);
  f.online();
  await r.sync(true);
  const recovered = await store.galleryAsset(r.scope, volume.id, pending.id);
  assert.equal(recovered.state, "accepted", "the kept copy of the pick uploads again");
  assert.deepEqual(await store.corruptPicks(r.scope, volume.id), []);
});

test("a library photo deleted from the phone leaves the upload queue even when the existence lookup cannot say so", async (t) => {
  const nativeError = () =>
    new Error(
      "Call to function 'ArcaNetwork.exportGalleryAsset' has been rejected.\n→ Caused by: java.lang.IllegalStateException: Photo is no longer accessible. Check photo permissions.",
    );
  for (const lookup of ["throws", "says it exists"]) {
    const f = await galleryFixture(t, twoPhotos.map((a) => ({ ...a })));
    const { replica: r, store, volume } = f;
    await f.enable();
    f.media.export = async () => {
      throw nativeError();
    };
    f.media.exists = async () => {
      if (lookup === "throws") throw new Error("Could not get asset");
      return true;
    };
    await r.sync(true);
    for (const id of ["photo-1", "photo-2"]) {
      const row = await store.galleryAsset(r.scope, volume.id, id);
      assert.equal(row.state, "unavailable", `${lookup}: ${id} is released, not left failed`);
    }
    assert.equal((await store.gallerySummary(r.scope, volume.id)).failed, 0);
    assert.equal((await store.gallery(r.scope, volume.id)).issue, null);
  }
});

test("a manual pick of a library photo deleted from the phone is released too, and a null-cursor answer is not proof", async (t) => {
  const f = await galleryFixture(t, twoPhotos.map((a) => ({ ...a })));
  const { replica: r, store, volume } = f;
  await f.enable();
  await r.gallery.setEnabled(volume.id, false);
  f.offline();
  await assert.rejects(r.gallery.addPhotos(volume.id, [{ assetId: "photo-1", fileName: "IMG_1234.HEIC" }]));
  f.media.exists = async () => {
    throw new Error("Could not get asset");
  };
  f.media.export = async () => {
    throw new Error("Photo is no longer accessible");
  };
  f.online();
  await r.sync(true).catch(() => {});
  assert.equal((await store.galleryAsset(r.scope, volume.id, "photo-1")).state, "failed", "the provider-unreachable answer is not a deletion");
  f.media.export = async () => {
    throw new Error("Call to function 'ArcaNetwork.exportGalleryAsset' has been rejected.\n→ Caused by: java.lang.IllegalStateException: Photo is no longer accessible. Check photo permissions.");
  };
  await store.retryGallery(r.scope, volume.id);
  await r.sync(true).catch(() => {});
  const released = await store.galleryAsset(r.scope, volume.id, "photo-1");
  assert.equal(released.state, "unavailable");
  assert.equal((await store.gallerySummary(r.scope, volume.id)).failed, 0);
});

test("a different export failure keeps the photo failed, and restricted access never releases it", async (t) => {
  const f = await galleryFixture(t, twoPhotos.map((a) => ({ ...a })));
  const { replica: r, store, volume } = f;
  await f.enable();
  f.media.export = async () => {
    throw new Error("Only photos and videos can be uploaded");
  };
  f.media.exists = async () => true;
  await r.sync(true).catch(() => {});
  assert.equal((await store.galleryAsset(r.scope, volume.id, "photo-1")).state, "failed");
  f.media.export = async () => {
    throw new Error("Photo is no longer accessible. Check photo permissions.");
  };
  f.media.permission = async () => ({ granted: true, accessPrivileges: "limited" });
  await store.retryGallery(r.scope, volume.id);
  await r.sync(true).catch(() => {});
  assert.equal((await store.galleryAsset(r.scope, volume.id, "photo-1")).state, "failed", "limited access cannot tell deleted from not shared");
});

test("a pick whose app copy is gone can be dismissed instead of staying failed, and picking it again queues it", async (t) => {
  const f = await galleryFixture(t);
  const r = f.replica;
  await f.enable();
  const uri = path.join(f.root, "lost.jpg");
  fs.writeFileSync(uri, "lost soon");
  f.offline();
  await assert.rejects(r.gallery.addPhotos(f.volume.id, [{ uri, fileName: "lost.jpg" }]));
  const [pending] = await f.store.galleryPreview(r.scope, f.volume.id, false, 24);
  fs.rmSync(f.files.picked(r.scope, f.volume.id, pending.id));
  f.online();
  await r.sync();
  const [failed] = await f.store.galleryPreview(r.scope, f.volume.id, false, 24);
  assert.equal(failed.state, "failed");
  assert.equal(failed.lost, true);
  assert.match(failed.issue, /Pick it again or dismiss it/);
  assert.match((await f.store.gallery(r.scope, f.volume.id)).issue, /Pick it again or dismiss it/);
  await r.gallery.dismissLost(f.volume.id);
  await r.gallery.dismissLost(f.volume.id, "another-photo");
  assert.equal((await f.store.galleryAsset(r.scope, f.volume.id, failed.id)).state, "failed", "Dismiss takes only the chosen photo");
  await r.gallery.dismissLost(f.volume.id, failed.id);
  const dismissed = await f.store.galleryAsset(r.scope, f.volume.id, failed.id);
  assert.equal(dismissed.state, "unavailable");
  assert.equal(dismissed.picked, undefined);
  assert.equal((await f.store.gallerySummary(r.scope, f.volume.id)).failed, 0);
  assert.equal((await f.store.gallery(r.scope, f.volume.id)).issue, null);
  await r.sync(true);
  assert.equal((await f.store.galleryAsset(r.scope, f.volume.id, failed.id)).state, "unavailable", "a retry does not revive it");
  fs.writeFileSync(uri, "lost soon");
  f.offline();
  await assert.rejects(r.gallery.addPhotos(f.volume.id, [{ uri, fileName: "lost.jpg" }]));
  assert.equal((await f.store.galleryAsset(r.scope, f.volume.id, failed.id)).state, "pending");
});

test("an Add photos failure after the picks were journaled says so, so Retry can sync instead of reopening the picker", async (t) => {
  const f = await galleryFixture(t);
  const r = f.replica;
  await f.enable();
  const uri = path.join(f.root, "journaled.jpg");
  fs.writeFileSync(uri, "journaled bytes");
  f.offline();
  const error = await r.gallery.addPhotos(f.volume.id, [{ uri, fileName: "journaled.jpg" }]).catch((e) => e);
  assert.equal(error.journaled, true);
  const none = await r.gallery.addPhotos(f.volume.id, [{ uri: path.join(f.root, "nothing.jpg"), fileName: "nothing.jpg" }]).catch((e) => e);
  assert.ok(none instanceof Error);
  assert.equal(none.journaled, undefined, "nothing was journaled, so picking again is the right retry");
  f.online();
  await r.sync();
  const accepted = await f.store.galleryPreview(r.scope, f.volume.id, true, 10);
  assert.ok(accepted.some((item) => item.name === "journaled.jpg"), "a sync uploads the journaled pick");
});

test("Add photos failures a sync cannot recover do not offer a sync as the retry", async (t) => {
  const f = await galleryFixture(t);
  const r = f.replica;
  await f.enable();
  const good = path.join(f.root, "good.jpg");
  fs.writeFileSync(good, "good bytes");
  const upload = r.upload.bind(r);
  r.upload = async () => {
    throw new Error("Upload refused");
  };
  const refused = await r.gallery.addPhotos(f.volume.id, [{ uri: good, fileName: "good.jpg" }]).catch((e) => e);
  assert.match(refused.message, /Upload refused/);
  assert.equal(refused.journaled, undefined, "a refused upload waits for its retry time, so a plain sync would do nothing");
  r.upload = upload;
  const unreadable = await r.gallery
    .addPhotos(f.volume.id, [
      { uri: path.join(f.root, "gone.jpg"), fileName: "gone.jpg" },
      { uri: good, fileName: "good.jpg" },
    ])
    .catch((e) => e);
  assert.ok(unreadable instanceof Error);
  assert.equal(unreadable.journaled, undefined, "an unreadable pick can only be recovered by picking it again");
});

test("a pick that still has its app copy is never dismissed", async (t) => {
  const f = await galleryFixture(t);
  const r = f.replica;
  await f.enable();
  const uri = path.join(f.root, "kept.jpg");
  fs.writeFileSync(uri, "kept");
  f.offline();
  await assert.rejects(r.gallery.addPhotos(f.volume.id, [{ uri, fileName: "kept.jpg" }]));
  const [pending] = await f.store.galleryPreview(r.scope, f.volume.id, false, 24);
  await f.store.putGalleryAsset(r.scope, f.volume.id, { ...pending, state: "failed", lost: true });
  await r.gallery.dismissLost(f.volume.id, pending.id);
  assert.equal((await f.store.galleryAsset(r.scope, f.volume.id, pending.id)).state, "failed");
  assert.equal(fs.existsSync(f.files.picked(r.scope, f.volume.id, pending.id)), true);
});

test("a pick survives a change of the app container path because only its key is journaled", async (t) => {
  const f = await galleryFixture(t);
  const r = f.replica;
  await f.enable();
  const uri = path.join(f.root, "moved.jpg");
  fs.writeFileSync(uri, "container moves");
  f.offline();
  await assert.rejects(r.gallery.addPhotos(f.volume.id, [{ uri, fileName: "moved.jpg" }]));
  const [pending] = await f.store.galleryPreview(r.scope, f.volume.id, false, 24);
  const before = f.files.picked(r.scope, f.volume.id, pending.id);
  const moved = path.join(f.root, "new-container", path.basename(before));
  fs.mkdirSync(path.dirname(moved), { recursive: true });
  fs.renameSync(before, moved);
  f.files.picked = () => moved;
  f.online();
  await r.sync();
  assert.equal((await f.store.galleryAsset(r.scope, f.volume.id, pending.id)).state, "accepted");
});

test("picking the same photo again keeps its copy, and one unreadable pick does not stop the others being journaled", async (t) => {
  const f = await galleryFixture(t);
  const r = f.replica;
  await f.enable();
  const uri = path.join(f.root, "twice.jpg");
  fs.writeFileSync(uri, "same bytes");
  f.offline();
  await assert.rejects(r.gallery.addPhotos(f.volume.id, [{ uri, fileName: "twice.jpg" }]));
  const [pending] = await f.store.galleryPreview(r.scope, f.volume.id, false, 24);
  const copy = f.files.picked(r.scope, f.volume.id, pending.id);
  const copies = [];
  const copyFile = f.files.copy;
  f.files.copy = async (a, b) => {
    copies.push(b);
    if (copies.length > 1) throw new Error("No space left on device");
    return copyFile(a, b);
  };
  await assert.rejects(r.gallery.addPhotos(f.volume.id, [{ uri, fileName: "twice.jpg" }]));
  assert.deepEqual(copies, [], "an existing identical copy is not copied again");
  assert.equal(fs.readFileSync(copy, "utf8"), "same bytes");
  const missing = path.join(f.root, "missing.jpg");
  const second = path.join(f.root, "second.jpg");
  fs.writeFileSync(second, "second pick");
  await assert.rejects(
    r.gallery.addPhotos(f.volume.id, [
      { uri: missing, fileName: "missing.jpg" },
      { uri: second, fileName: "second.jpg" },
    ]),
  );
  const names = (await f.store.galleryPreview(r.scope, f.volume.id, false, 24)).map((item) => item.name).sort();
  assert.deepEqual(names, ["second.jpg", "twice.jpg"], "the readable pick was journaled despite the unreadable one");
});

test("picker-only photos upload without asking for library access", async (t) => {
  const f = await galleryFixture(t);
  const r = f.replica;
  await f.enable();
  const uri = path.join(f.root, "picked.jpg");
  fs.writeFileSync(uri, "picked photo");
  f.media.export = async () => {
    throw new Error("No library access");
  };
  await r.gallery.addPhotos(f.volume.id, [{ uri, fileName: "picked.jpg" }]);
  await r.gallery.addPhotos(f.volume.id, [{ uri, fileName: "picked.jpg" }]);
  assert.equal(
    (await f.store.gallerySummary(r.scope, f.volume.id)).accepted,
    1,
  );
  assert.equal(
    await f.files.exists(f.files.folder(r.scope, f.volume.id)),
    true,
  );
});

test("picker-only receipt deduplicates identical bytes found later in the album", async (t) => {
  const f = await galleryFixture(t);
  const r = f.replica;
  await f.enable();
  const uri = path.join(f.root, "picked.jpg");
  fs.writeFileSync(uri, f.data.get("photo-1"));
  await r.gallery.addPhotos(f.volume.id, [{ uri, fileName: "picked.jpg" }]);
  const before = await f.store.galleryPreview(r.scope, f.volume.id, true);
  await sync(f);
  const after = await f.uploaded();
  assert.equal(after.path, before[0].resources[0].path);
  assert.ok(after.accepted);
});

test("returning from a picker cannot start sync during a three-photo import", async (t) => {
  const f = await galleryFixture(t);
  const r = f.replica;
  const cycle = r.cycle.bind(r);
  let cycles = 0;
  r.cycle = async () => {
    cycles++;
    return cycle();
  };
  await r.withImportPicker(async () => {
    // Native picker background/foreground transition, followed by timer ticks.
    r.stop();
    await r.sync();
    for (let i = 0; i < 3; i++) {
      const uri = path.join(f.root, `picked-${i}.jpg`);
      fs.writeFileSync(uri, `photo ${i}`);
      await r.importFile(f.volume.id, `picked-${i}.jpg`, uri);
      await r.sync();
    }
    assert.equal(cycles, 0);
  });
  await sync(f);
  assert.equal(cycles, 1);
  for (let i = 0; i < 3; i++) {
    const row = await f.store.current(r.scope, f.volume.id, `picked-${i}.jpg`);
    assert.ok(row.hash);
  }
  assert.equal(r.picking, false);
});

test("picker cancellation and failure release sync reservation", async (t) => {
  const f = await galleryFixture(t);
  const r = f.replica;
  await r.withImportPicker(async () => {});
  assert.equal(r.picking, false);
  await assert.rejects(
    r.withImportPicker(async () => {
      throw new Error("Picker failed");
    }),
    /Picker failed/,
  );
  assert.equal(r.picking, false);
  await sync(f);
  assert.equal(r.error, null);
});

test("manual gallery batch records every pick and continues after one export fails", async (t) => {
  const assets = [1, 2, 3].map((i) => ({
    id: `photo-${i}`,
    filename: `photo-${i}.jpg`,
    creationTime: 1750000000000,
  }));
  const f = await galleryFixture(t, assets);
  await f.enable();
  const originalExport = f.media.export;
  f.media.export = async (...args) => {
    if (args[0] === "photo-1") throw new Error("Photo unavailable");
    return originalExport(...args);
  };
  await assert.rejects(
    f.replica.gallery.addPhotos(
      f.volume.id,
      assets.map((a) => ({ assetId: a.id, fileName: a.filename })),
    ),
    /Photo unavailable/,
  );
  const summary = await f.store.gallerySummary(f.replica.scope, f.volume.id);
  assert.equal(summary.discovered, 3);
  assert.equal(summary.accepted, 2);
  assert.equal(summary.failed, 1);
  assert.equal(f.replica.busy, false);
  f.media.export = originalExport;
  await f.store.retryGallery(f.replica.scope, f.volume.id);
  await sync(f);
  assert.equal(
    (await f.store.gallerySummary(f.replica.scope, f.volume.id)).accepted,
    3,
  );
});

test("changing gallery settings preserves disabled uploads", async (t) => {
  const f = await galleryFixture(t);
  await f.enable();
  await f.replica.gallery.setEnabled(f.volume.id, false);
  await f.replica.gallery.configure(
    f.volume.id,
    { albums: [], videos: false },
    true,
  );
  assert.equal(
    (await f.store.gallery(f.replica.scope, f.volume.id)).enabled,
    false,
  );
  await sync(f);
  assert.equal(f.exports.length, 0);
});

test("manual gallery summary write failure cannot leave the replica busy", async (t) => {
  const f = await galleryFixture(t);
  await f.enable();
  const original = f.store.setGallery;
  f.store.setGallery = async () => {
    throw new Error("Disk full");
  };
  await assert.rejects(
    f.replica.gallery.addPhotos(f.volume.id, [{ assetId: "photo-1" }]),
    /Disk full/,
  );
  assert.equal(f.replica.busy, false);
  assert.equal(f.replica.importing, false);
  f.store.setGallery = original;
});

test("disable uploads interrupts an active gallery cycle without losing its pending item", async (t) => {
  const f = await galleryFixture(t);
  await f.enable();
  let release, entered;
  const started = new Promise((resolve) => {
    entered = resolve;
  });
  const wait = new Promise((resolve) => {
    release = resolve;
  });
  const original = f.media.export;
  f.media.export = async (...args) => {
    entered();
    await wait;
    return original(...args);
  };
  const active = f.replica.sync();
  await started;
  const disable = f.replica.gallery.setEnabled(f.volume.id, false);
  release();
  await Promise.all([active, disable]);
  assert.equal(
    (await f.store.gallery(f.replica.scope, f.volume.id)).enabled,
    false,
  );
  assert.equal(
    (await f.store.gallerySummary(f.replica.scope, f.volume.id)).pending,
    1,
  );
  assert.equal(f.replica.busy, false);
});

test("gallery size counts accepted resources once and excludes pending bytes", async (t) => {
  const f = await galleryFixture(t);
  const scope = f.replica.scope,
    volume = f.volume.id;
  const resource = {
    path: "photo.jpg",
    hash: "a".repeat(64),
    size: 120,
    accepted: true,
  };
  await f.store.putGalleryAsset(scope, volume, {
    id: "original",
    state: "accepted",
    resources: [resource],
  });
  await f.store.putGalleryAsset(scope, volume, {
    id: "alias",
    state: "accepted",
    resources: [resource],
  });
  await f.store.putGalleryAsset(scope, volume, {
    id: "live",
    state: "uploading",
    resources: [
      { ...resource, path: "live.jpg", size: 80 },
      { ...resource, path: "live.mov", size: 900, accepted: false },
    ],
  });
  const summary = await f.store.gallerySummary(scope, volume);
  assert.equal(summary.bytes, 200);
  assert.equal(summary.accepted, 2);
  assert.equal(summary.pending, 1);
});

test("gallery edits create revisions at the same Machine path, including reverting an edit", async (t) => {
  const f = await galleryFixture(t, [
    {
      id: "edit-photo",
      filename: "photo.jpg",
      creationTime: 1750000000000,
      modificationTime: 1,
    },
  ]);
  await f.enable();
  await f.replica.sync({ force: true });
  const first = await f.uploaded();
  assert.match(first.path, /^Machine-/);
  const original = f.data.get("edit-photo");
  f.data.set("edit-photo", Buffer.from("edited photo"));
  f.assets[0].modificationTime = 2;
  await f.replica.sync({ force: true });
  const edited = await f.uploaded();
  assert.equal(edited.path, first.path);
  assert.ok(edited.rev > first.rev);
  assert.equal(
    fs.readFileSync(path.join(f.volume.path, first.path), "utf8"),
    "edited photo",
  );
  f.data.set("edit-photo", original);
  f.assets[0].modificationTime = 3;
  await f.replica.sync({ force: true });
  const reverted = await f.uploaded();
  assert.ok(reverted.rev > edited.rev);
  const history = await f.client.api(
    `/v1/history?${new URLSearchParams({ volume: f.volume.id, path: first.path })}`,
  );
  assert.equal(history.versions.filter((row) => !row.deleted).length, 3);
  fs.rmSync(path.join(f.volume.path, first.path));
  await f.daemon.engine.cycle();
  f.data.set("edit-photo", Buffer.from("edit after hub deletion"));
  f.assets[0].modificationTime = 4;
  await f.replica.sync({ force: true });
  assert.equal(fs.existsSync(path.join(f.volume.path, first.path)), false);
});

function recordedSession(f) {
  const events = [];
  const session = {
    active: false,
    async begin() {
      events.push({ event: "begin", requests: f.requests.length });
      this.active = true;
    },
    async end() {
      if (!this.active) return;
      events.push({ event: "end", requests: f.requests.length });
      this.active = false;
    },
  };
  return { events, session };
}

test("a cycle with nothing to transfer, or whose last verdict was offline, never raises the foreground session", async (t) => {
  const f = await fixture(t);
  const { replica } = f;
  await replica.select(f.client.state().catalog.volumes[0]);
  const { events, session } = recordedSession(f);
  replica.transfer = session;
  await sync(f);
  assert.deepEqual(events.map((e) => e.event), [], "an online cycle with no download or upload never acquires the service");
  f.offline();
  await replica.sync();
  assert.equal(replica.hubUnavailable, true);
  assert.deepEqual(events.map((e) => e.event), [], "a failed refresh never acquires");
  await replica.sync();
  await replica.sync();
  assert.deepEqual(events.map((e) => e.event), [], "later offline cycles neither acquire nor release");
});

test("the first download acquires the session once, before its first request, and releases it when the run ends", async (t) => {
  const f = await fixture(t);
  const { replica } = f;
  fs.writeFileSync(path.join(f.volume.path, "remote.bin"), crypto.randomBytes(CHUNK + 5));
  await f.daemon.engine.cycle();
  await replica.select(f.volume);
  const { events, session } = recordedSession(f);
  replica.transfer = session;
  await sync(f);
  assert.deepEqual(events.map((e) => e.event), ["begin", "end"], "one acquisition for the whole run");
  assert.ok(events[0].requests > 0, "the catalog was refreshed first");
});

test("after a launch the phone checks the hub without raising the session or counting as activity until it answers", async (t) => {
  const f = await fixture(t);
  await f.replica.select(f.client.state().catalog.volumes[0]);
  await sync(f);
  const reopened = new Replica({ store: f.store, files: f.files, client: f.client });
  await reopened.load();
  assert.equal(reopened.connectionChecked, false);
  const { events, session } = recordedSession(f);
  reopened.transfer = session;
  let release;
  const hanging = new Promise((resolve) => (release = resolve));
  f.stall(async (url, options) => {
    await hanging;
    throw new TypeError("Network request failed");
  });
  const run = reopened.sync();
  for (let waited = 0; !reopened.busy && waited < 2000; waited += 5)
    await new Promise((resolve) => setTimeout(resolve, 5));
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(reopened.busy, true, "the cycle holds its lock");
  assert.equal(reopened.checking, true);
  assert.equal(reopened.activity, false, "checking the hub is not shown as syncing");
  assert.deepEqual(events, [], "no foreground session before the hub answers");
  release();
  await run;
  f.stall(null);
  assert.equal(reopened.hubUnavailable, true);
  assert.equal(reopened.checking, false);
  assert.deepEqual(events, []);
  assert.equal(session.active, false);
});

test("when the hub answers again the session is acquired after the probe and before any transfer", async (t) => {
  const f = await fixture(t);
  fs.writeFileSync(path.join(f.volume.path, "back.txt"), "came back");
  await f.daemon.engine.cycle();
  await f.replica.select(f.client.state().catalog.volumes[0]);
  const { events, session } = recordedSession(f);
  f.replica.transfer = session;
  f.offline();
  await f.replica.sync();
  await f.replica.sync();
  assert.equal(f.replica.hubUnavailable, true);
  events.length = 0;
  f.online();
  const mark = f.requests.length;
  await sync(f);
  assert.deepEqual(events.map((e) => e.event), ["begin", "end"]);
  const first = f.requests.slice(mark);
  assert.equal(first[0], "/v1/catalog", "the probe is the first request of the cycle");
  assert.ok(events[0].requests > mark, "the session starts after the catalog answered");
  assert.ok(events[0].requests <= mark + first.indexOf("/v1/blobs/" + crypto.createHash("sha256").update("came back").digest("hex")) || !first.some((route) => route.startsWith("/v1/blobs/")), "and before the first file transfer");
  assert.equal(fs.readFileSync(f.files.work(f.replica.scope, f.volume.id, "back.txt"), "utf8"), "came back");
});

test("a forced follow-up cycle after a failed refresh does not keep the session the failed cycle took", async (t) => {
  const f = await fixture(t);
  await f.replica.select(f.client.state().catalog.volumes[0]);
  await sync(f);
  const reopened = new Replica({ store: f.store, files: f.files, client: f.client });
  await reopened.load();
  assert.equal(reopened.connectionChecked, false);
  let probes = 0;
  const refresh = reopened.refreshCatalog.bind(reopened);
  reopened.refreshCatalog = (...args) => {
    probes++;
    return refresh(...args);
  };
  const events = [];
  reopened.transfer = {
    active: false,
    async begin() {
      this.active = true;
      events.push(`begin@${probes}`);
    },
    async end() {
      if (!this.active) return;
      this.active = false;
      events.push(`end@${probes}`);
    },
  };
  f.offline();
  const run = reopened.sync();
  reopened.sync(true);
  await run;
  assert.equal(probes, 2, "the forced follow-up cycle ran");
  assert.deepEqual(events, [], "neither the failed cycle nor its follow-up takes the lease");
});

test("a native failure while releasing the session does not hide that the hub is unreachable", async (t) => {
  const f = await fixture(t);
  await f.replica.select(f.client.state().catalog.volumes[0]);
  await sync(f);
  const reopened = new Replica({ store: f.store, files: f.files, client: f.client });
  await reopened.load();
  reopened.transfer = {
    active: false,
    async begin() {
      this.active = true;
    },
    async end() {
      throw new Error("native stop failed");
    },
  };
  f.offline();
  await reopened.sync().catch(() => {});
  assert.equal(reopened.hubUnavailable, true);
  assert.doesNotMatch(reopened.error || "", /native stop failed/);
});

test("warming saved views gives every folder a revisions page within the shared deadline on a slow hub", async (t) => {
  const f = await fixture(t);
  const { replica, daemon } = f;
  for (const name of ["Two", "Three", "Four"]) daemon.engine.store.addVolume(name);
  await daemon.engine.cycle();
  await f.client.refresh();
  for (const volume of f.client.state().catalog.volumes) await replica.select(volume);
  await sync(f);
  await f.store.db.runAsync("DELETE FROM view_cache WHERE scope=?", replica.scope);
  const folders = (await f.store.folders(replica.scope)).filter((folder) => folder.selected);
  assert.equal(folders.length, 4);
  f.stall(async (url, options) => {
    await new Promise((resolve) => setTimeout(resolve, 400));
    return fetch(url.replace("https://fixture.invalid", `http://127.0.0.1:${daemon.port}`), options);
  });
  await warmViews(replica, folders);
  f.stall(null);
  const saved = (await f.store.db.getAllAsync("SELECT route FROM view_cache WHERE scope=?", replica.scope)).map((row) => row.route);
  for (const folder of folders)
    assert.ok(
      saved.some((route) => route.includes(`volume=${folder.id}`) && route.includes("filter=revisions")),
      `${folder.name} has a saved revisions page after one warm-up`,
    );
});

test("warming saved views starts with machines, then missing and stalest revisions pages, skips fresh pages and keeps four requests in flight", async (t) => {
  const f = await fixture(t);
  const { replica, daemon } = f;
  for (const name of ["Two", "Three", "Four", "Five"]) daemon.engine.store.addVolume(name);
  await daemon.engine.cycle();
  await f.client.refresh();
  for (const volume of f.client.state().catalog.volumes) await replica.select(volume);
  await sync(f);
  const folders = (await f.store.folders(replica.scope)).filter((folder) => folder.selected);
  assert.equal(folders.length, 5);
  const [current, fresh, stale, staler, missing] = folders;
  const route = (folder, filter = "revisions") =>
    `/v1/activity?${new URLSearchParams({ volume: folder.id, filter, limit: "50" })}`;
  await f.store.db.runAsync("DELETE FROM view_cache WHERE scope=?", replica.scope);
  const now = Date.now();
  for (const [folder, age] of [[current, 10000], [fresh, 61000], [stale, 120000], [staler, 600000]])
    await f.store.db.runAsync(
      "INSERT INTO view_cache VALUES(?,?,?,?)",
      replica.scope,
      viewKey(route(folder)),
      now - age,
      JSON.stringify({ versions: [], next: null }),
    );
  replica.warmedMarks?.clear();
  const started = [];
  let inFlight = 0;
  let peak = 0;
  f.stall(async (url, options) => {
    const asked = new URL(url);
    started.push(asked.pathname + asked.search);
    peak = Math.max(peak, ++inFlight);
    await new Promise((resolve) => setTimeout(resolve, 60));
    inFlight--;
    return fetch(url.replace("https://fixture.invalid", `http://127.0.0.1:${daemon.port}`), options);
  });
  await warmViews(replica, folders);
  f.stall(null);
  const volumeOf = (entry) => new URLSearchParams(entry.split("?")[1]).get("volume");
  assert.equal(started[0], "/v1/machines", "machines is never starved behind the revisions pages");
  assert.deepEqual(
    started.slice(1, 5).map(volumeOf),
    [missing.id, staler.id, stale.id, fresh.id],
    "a missing page first, then the stalest, then fresher ones",
  );
  assert.equal(
    started.filter((entry) => entry.includes(`volume=${current.id}`) && entry.includes("filter=revisions")).length,
    0,
    "a page younger than a minute is not requested again",
  );
  assert.equal(peak, 4, "four requests overlap and never more");
});

test("a folder whose change feed has not moved keeps its saved views for fifteen minutes, and a change refreshes them within a minute", async (t) => {
  const f = await fixture(t);
  const { replica, volume } = f;
  await replica.select(f.client.state().catalog.volumes.find((v) => v.id === volume.id));
  await sync(f);
  const folders = (await f.store.folders(replica.scope)).filter((folder) => folder.selected);
  assert.equal(folders.length, 1);
  const asked = [];
  f.stall(async (url, options) => {
    asked.push(new URL(url).pathname);
    return fetch(url.replace("https://fixture.invalid", `http://127.0.0.1:${f.daemon.port}`), options);
  });
  const age = async (ms) =>
    f.store.db.runAsync("UPDATE view_cache SET updated=? WHERE scope=?", Date.now() - ms, replica.scope);
  await warmViews(replica, folders);
  await age(5 * 60000);
  asked.length = 0;
  await warmViews(replica, folders);
  assert.deepEqual(asked, ["/v1/machines"], "an unchanged folder is not asked again after five minutes");
  await age(16 * 60000);
  asked.length = 0;
  await warmViews(replica, folders);
  assert.equal(asked.filter((route) => route === "/v1/activity").length, 3, "after fifteen minutes it is");
  fs.writeFileSync(path.join(volume.path, "new.txt"), "new");
  await f.daemon.engine.cycle();
  await sync(f);
  await age(61000);
  asked.length = 0;
  await warmViews(replica, folders);
  f.stall(null);
  assert.equal(asked.filter((route) => route === "/v1/activity").length, 3, "a folder that changed refreshes after a minute");
});

test("a cycle asks for every folder's .arcaignore at once instead of one round trip per folder", async (t) => {
  const f = await fixture(t);
  const { replica, daemon } = f;
  for (const name of ["Two", "Three", "Four"]) daemon.engine.store.addVolume(name);
  await daemon.engine.cycle();
  await f.client.refresh();
  for (const volume of f.client.state().catalog.volumes) await replica.select(volume);
  await sync(f);
  let inFlight = 0,
    peak = 0;
  f.stall(async (url, options) => {
    const policy = url.includes("path=.arcaignore");
    if (policy) peak = Math.max(peak, ++inFlight);
    if (policy) await new Promise((resolve) => setTimeout(resolve, 50));
    if (policy) inFlight--;
    return fetch(url.replace("https://fixture.invalid", `http://127.0.0.1:${daemon.port}`), options);
  });
  await sync(f);
  f.stall(null);
  assert.equal(peak, 4, "the four folders' policy requests overlap");
});

test("a failing view stops the whole warm-up instead of leaving workers running", async (t) => {
  const f = await fixture(t);
  const { replica, daemon } = f;
  for (const name of ["Two", "Three", "Four"]) daemon.engine.store.addVolume(name);
  await daemon.engine.cycle();
  await f.client.refresh();
  for (const volume of f.client.state().catalog.volumes) await replica.select(volume);
  await sync(f);
  await f.store.db.runAsync("DELETE FROM view_cache WHERE scope=?", replica.scope);
  const folders = (await f.store.folders(replica.scope)).filter((folder) => folder.selected);
  let asked = 0;
  f.stall(async (url, options) => {
    if (asked++ === 0) return new Response(JSON.stringify({ error: "boom" }), { status: 500, headers: { "content-type": "application/json" } });
    await new Promise((resolve) => setTimeout(resolve, 80));
    return fetch(url.replace("https://fixture.invalid", `http://127.0.0.1:${daemon.port}`), options);
  });
  await warmViews(replica, folders);
  const settled = asked;
  await new Promise((resolve) => setTimeout(resolve, 600));
  f.stall(null);
  assert.equal(asked, settled, "no request starts after warmViews returned");
  assert.ok(settled < 13, "the remaining routes were not all requested");
});

test("an active native transfer drains multiple gallery batches and releases on completion", async (t) => {
  const assets = Array.from({ length: 8 }, (_, i) => ({
    id: "foreground-" + i,
    filename: "photo.jpg",
    creationTime: 1750000000000,
  }));
  const f = await galleryFixture(t, assets),
    r = f.replica;
  await f.enable();
  let stopped = 0;
  r.transfer = {
    active: false,
    async begin() {
      this.active = true;
    },
    async end() {
      this.active = false;
      stopped++;
    },
  };
  await sync(f);
  assert.equal(
    (await f.store.gallerySummary(r.scope, f.volume.id)).accepted,
    8,
  );
  assert.equal(stopped, 1);
  assert.equal(r.transfer.active, false);
});

test(
  "destroy cancels a stalled mobile sync before deleting local copies",
  { timeout: 5000 },
  async (t) => {
    const f = await fixture(t);
    await f.replica.select(f.volume);
    const local = f.files.folder(f.replica.scope, f.volume.id);
    let entered;
    const started = new Promise((resolve) => {
      entered = resolve;
    });
    f.stall(() => {
      entered();
      return new Promise(() => {});
    });
    const active = f.replica.sync();
    await started;
    f.offline();
    await f.replica.destroy(true);
    await active;
    assert.equal(fs.existsSync(local), false);
    assert.equal(f.replica.active, null);
    assert.equal(f.replica.error, null);
    assert.deepEqual(f.client.state(), { connection: null, catalog: null });
  },
);

test("mobile publishes a pending name before starting folder transfers", async (t) => {
  const f = await fixture(t);
  await f.replica.select(f.client.state().catalog.volumes[0]);
  await sync(f);
  f.offline();
  assert.equal(await f.replica.rename("emulator-android"), false);
  f.online();
  let checked = false;
  const scan = f.replica.scan.bind(f.replica);
  f.replica.scan = async (...args) => {
    const device = f.daemon.engine.store.db
      .prepare("SELECT name FROM devices WHERE id=?")
      .get(f.client.state().connection.id);
    assert.equal(device.name, "emulator-android");
    checked = true;
    return scan(...args);
  };
  await sync(f);
  assert.equal(checked, true);
});

test("mobile renames synced files offline, rejects collisions and propagates ordinary and case-only names", async (t) => {
  const f = await fixture(t),
    v = f.volume;
  const root = f.daemon.engine.store.volume(v.id).path;
  fs.mkdirSync(path.join(root, "nested"));
  fs.writeFileSync(path.join(root, "nested/original.txt"), "retained");
  fs.writeFileSync(path.join(root, "nested/taken.txt"), "keep");
  fs.writeFileSync(path.join(root, ".arcaignore"), "*.private\n");
  await f.daemon.engine.exclusive(() => f.daemon.engine.cycle());
  await f.replica.select(v);
  await sync(f);
  const row = await f.store.current(
    f.replica.scope,
    v.id,
    "nested/original.txt",
  );
  for (const name of [
    "../escape",
    "a/b",
    "CON.txt",
    "taken.txt",
    "TAKEN.TXT",
    "secret.private",
  ])
    await assert.rejects(f.replica.renameFile(v.id, row.path, name, row.rev));
  await assert.rejects(
    f.replica.renameFile(v.id, row.path, "new.txt", row.rev - 1),
    /changed/,
  );
  const file = f.files.work(f.replica.scope, v.id, row.path);
  f.offline();
  await f.replica.renameFile(v.id, row.path, "renamed.txt", row.rev);
  assert.equal(fs.existsSync(file), false);
  f.online();
  await sync(f);
  assert.equal(
    fs.readFileSync(path.join(root, "nested/renamed.txt"), "utf8"),
    "retained",
  );
  const next = await f.store.current(
    f.replica.scope,
    v.id,
    "nested/renamed.txt",
  );
  await f.replica.renameFile(v.id, next.path, "RENAMED.txt", next.rev);
  await sync(f);
  assert.equal(
    fs.readFileSync(path.join(root, "nested/RENAMED.txt"), "utf8"),
    "retained",
  );
  assert.ok(
    f.daemon.engine.store
      .history(v.id, row.path)
      .some((r) => r.hash === row.hash),
  );
});

test("mobile sync and rename accept accented Unicode filenames", async (t) => {
  const f = await fixture(t),
    v = f.volume;
  const source = "re\u0301sume\u0301.txt";
  fs.writeFileSync(path.join(v.path, source), "accented");
  await f.daemon.engine.cycle();
  await f.replica.select(v);
  await sync(f);
  const row = await f.store.current(
    f.replica.scope,
    v.id,
    source.normalize("NFC"),
  );
  assert.ok(row);
  await f.replica.renameFile(v.id, row.path, "vacacio\u0301n.txt", row.rev);
  await sync(f);
  assert.equal(
    fs.readFileSync(path.join(v.path, "vacación.txt"), "utf8"),
    "accented",
  );
});

for (const operation of ["rename", "delete", "import", "pause"]) {
  test(
    `mobile ${operation} interrupts a stalled cycle, keeps its catalog request and records the verdict when it settles`,
    { timeout: 5000 },
    async (t) => {
      const f = await fixture(t);
      fs.writeFileSync(path.join(f.volume.path, "action.txt"), "original");
      await f.daemon.engine.cycle();
      await f.replica.select(f.volume);
      await sync(f);
      const current = await f.store.current(
        f.replica.scope,
        f.volume.id,
        "action.txt",
      );
      let entered, fail;
      const started = new Promise((resolve) => {
        entered = resolve;
      });
      f.stall(() => {
        entered();
        return new Promise((_, reject) => {
          fail = () => reject(new TypeError("Network request failed"));
        });
      });
      const active = f.replica.sync();
      await started;
      if (operation === "rename")
        await f.replica.renameFile(
          f.volume.id,
          "action.txt",
          "renamed.txt",
          current.rev,
        );
      else if (operation === "delete")
        await f.replica.removeFile(f.volume.id, "action.txt");
      else if (operation === "pause") await f.replica.pause(true);
      else
        await f.replica.withImportPicker(() =>
          f.replica.importFile(
            f.volume.id,
            "imported.txt",
            path.join(f.volume.path, "action.txt"),
          ),
        );
      await active;
      const expected =
        operation === "rename"
          ? "renamed.txt"
          : operation === "import"
            ? "imported.txt"
            : "action.txt";
      assert.equal(
        fs.existsSync(f.files.work(f.replica.scope, f.volume.id, expected)),
        operation !== "delete",
      );
      assert.equal(f.replica.busy, false);
      assert.equal(f.replica.error, null);
      assert.equal(f.replica.hubUnavailable, false, "the verdict is still pending");
      fail();
      for (let i = 0; !f.replica.hubUnavailable && i < 100; i++)
        await new Promise((resolve) => setImmediate(resolve));
      assert.equal(f.replica.hubUnavailable, true, "the abandoned request's failure is recorded");
      f.stall(null);
      if (operation === "pause") await f.replica.pause(false);
      await sync(f);
      assert.equal(f.replica.hubUnavailable, false);
    },
  );
}

test("backgrounding cancels the catalog request so resuming starts a fresh one", { timeout: 5000 }, async (t) => {
  const f = await fixture(t);
  await f.daemon.engine.cycle();
  await f.replica.select(f.client.state().catalog.volumes[0]);
  await sync(f);
  let entered;
  const started = new Promise((resolve) => {
    entered = resolve;
  });
  f.stall((url, options) => {
    entered();
    return new Promise((resolve, reject) =>
      options.signal.addEventListener("abort", () => reject(options.signal.reason)),
    );
  });
  const active = f.replica.sync();
  await started;
  f.replica.suspend();
  await active;
  assert.equal(f.replica.hubUnavailable, false);
  f.stall(null);
  await sync(f);
  assert.equal(f.replica.hubUnavailable, false);
});

test("the first cycle against a silent hub reports it offline at the client deadline, and a hub that answers in time stays online", async (t) => {
  const f = await fixture(t, { timeout: 1000 });
  await f.daemon.engine.cycle();
  await f.replica.select(f.client.state().catalog.volumes[0]);
  await sync(f);
  const reopened = new Replica({ store: f.store, files: f.files, client: f.client });
  await reopened.load();
  assert.equal(reopened.connectionChecked, false);
  f.stall(() => new Promise(() => {}));
  const started = Date.now();
  await reopened.sync();
  assert.ok(Date.now() - started < 3000, "detection follows the client's metadata deadline");
  assert.equal(reopened.connectionChecked, true);
  assert.equal(reopened.hubUnavailable, true);
  f.stall(async (url, options) => {
    await new Promise((resolve) => setTimeout(resolve, 100));
    return fetch(url.replace("https://fixture.invalid", `http://127.0.0.1:${f.daemon.port}`), options);
  });
  await reopened.sync();
  assert.equal(reopened.hubUnavailable, false);
  assert.equal(reopened.error, null);
});

test("History over several folders waits on a silent hub once, not once per folder", { timeout: 15000 }, async (t) => {
  const f = await fixture(t);
  await f.daemon.engine.cycle();
  await f.replica.select(f.client.state().catalog.volumes[0]);
  await sync(f);
  f.stall(() => new Promise(() => {}));
  const started = Date.now();
  const page = await scopedActivity(
    (query) => f.replica.remoteView(`/v1/activity?${query}`),
    ["a", "b", "c"],
    new URLSearchParams({ limit: "50" }),
  );
  assert.ok(Date.now() - started < 5000, "three folders share one 3-second deadline");
  assert.equal(page.offline, true);
});

test("mobile cold start reuses verified hashes and preserves last success across interruptions", async (t) => {
  const f = await fixture(t);
  const stat = f.files.stat;
  f.files.stat = async (uri) => {
    const value = await stat(uri);
    return value ? { ...value, mtime: fs.statSync(uri).mtimeMs } : null;
  };
  await f.replica.select(f.client.state().catalog.volumes[0]);
  await sync(f);
  const folder = await f.store.folder(f.replica.scope, f.volume.id);
  const uri = f.files.work(f.replica.scope, f.volume.id, "hello.txt");
  fs.writeFileSync(uri, "cached local bytes");
  await sync(f);
  await sync(f);
  const originalHash = f.files.hash;
  let reads = 0;
  f.files.hash = async (...args) => {
    reads++;
    return originalHash(...args);
  };
  const reopened = new Replica({
    store: f.store,
    files: f.files,
    client: f.client,
  });
  await reopened.load();
  reopened.force = false;
  await reopened.localHash(uri);
  assert.equal(reads, 0, "a new engine reuses the persisted verification");
  fs.writeFileSync(uri, "new bytes with another size");
  await reopened.localHash(uri);
  assert.equal(reads, 1, "modified files are rehashed");
  const completed = (await f.store.folder(f.replica.scope, f.volume.id))
    .completed;
  await f.store.issue(f.replica.scope, f.volume.id, "Request cancelled");
  await reopened.load();
  const recovered = await f.store.folder(f.replica.scope, f.volume.id);
  assert.equal(recovered.issue, null);
  assert.equal(recovered.completed, completed);
  assert.ok(folder.completed);
});

test("mobile transfer turns yield without persisting a synchronization error", async (t) => {
  const f = await fixture(t);
  await f.replica.select(f.client.state().catalog.volumes[0]);
  const push = f.replica.push.bind(f.replica);
  let turns = 0;
  f.replica.push = async (folder) => {
    if (++turns === 1) {
      f.replica.turnTransferred = true;
      f.replica.turnDeadline = Date.now() - 1;
      f.replica.checkTransferTurn();
    }
    return push(folder);
  };
  await sync(f);
  assert.equal(turns, 2);
  assert.equal(
    (await f.store.folder(f.replica.scope, f.volume.id)).issue,
    null,
  );
});

test("the phone's own photos that the synchronized .arcaignore excludes stay out of the online gallery", async (t) => {
  const f = await fixture(t);
  const r = f.replica;
  fs.writeFileSync(path.join(f.volume.path, ".arcaignore"), "private/\n*.tmp.jpg\n");
  fs.writeFileSync(path.join(f.volume.path, "hub-photo.jpg"), "from the hub");
  await f.daemon.engine.cycle();
  await r.select(f.client.state().catalog.volumes[0]);
  await sync(f);
  const work = (name) => f.files.work(r.scope, f.volume.id, name);
  assert.equal(fs.existsSync(work(".arcaignore")), true, "the policy file reached the phone");
  const text = await f.files.text(work(".arcaignore"));
  const mtime = Date.now();
  const entries = ["keep.jpg", "private/secret.jpg", "edit.tmp.jpg", "hub-photo.jpg"].map((name) => ({
    path: name,
    uri: `file:///${name}`,
    size: 1,
    mtime,
  }));
  const hub = { timeline: [], total: 0, months: {}, indexing: false };
  const known = new Set(["hub-photo.jpg"]);
  const shown = (state) => Object.values(state.months).flatMap((month) => month.items.map((item) => item.path)).sort();
  assert.deepEqual(shown(withLocalOnly(hub, entries, known, folderIgnored(text))), ["keep.jpg"]);
  assert.deepEqual(shown(withLocalOnly(hub, entries, known, null)), ["edit.tmp.jpg", "keep.jpg", "private/secret.jpg"], "without the policy the phone-only photos would all appear");
});

test("a folder that fails every cycle does not keep scheduled cycles forcing full verification", async (t) => {
  const f = await fixture(t);
  const r = f.replica;
  const healthy = f.volume;
  const broken = f.daemon.engine.store.addVolume("Broken");
  fs.writeFileSync(path.join(healthy.path, "ok.txt"), "healthy bytes");
  await f.daemon.engine.cycle();
  await f.client.refresh();
  for (const volume of f.client.state().catalog.volumes) await r.select(volume);
  await sync(f);
  const scan = r.scan.bind(r);
  const scans = [];
  r.scan = async (folder) => {
    scans.push(folder.id);
    if (folder.id === broken.id) throw new Error("Disk error");
    return scan(folder);
  };
  const before = r.lastFullScan;
  await r.sync(true);
  assert.match((await f.store.folder(r.scope, broken.id)).issue, /Disk error/);
  assert.ok(scans.includes(healthy.id), "Sync now verifies the healthy folder");
  assert.ok(r.lastFullScan > before, "the failing folder does not hold the verification time back");
  assert.equal(await f.store.get(`fullScan:${r.scope}`), r.lastFullScan);
  r.lastFullScan = Date.now() - 2 * 24 * 3600000;
  scans.length = 0;
  r.lastInventory.set(healthy.id, Date.now());
  await r.sync(false, { scheduled: true });
  assert.ok(scans.includes(healthy.id), "a day later a scheduled cycle verifies the healthy folder once");
  assert.ok(Date.now() - r.lastFullScan < 60000, "and the failing folder does not hold that back");
  scans.length = 0;
  r.lastInventory.set(healthy.id, Date.now());
  await r.sync(false, { scheduled: true });
  assert.equal(scans.includes(healthy.id), false, "the next scheduled cycle no longer re-verifies the healthy folder");
});

test("the minute rediscovery stops at the first page of known photos, still queues a new one, and a forced pass pages everything", async (t) => {
  const f = await galleryFixture(t, []);
  const r = f.replica;
  await f.enable();
  await sync(f);
  for (let n = 0; n < 3000; n++) {
    const asset = { id: `known-${n}`, filename: `${n}.jpg`, creationTime: 1750000000000 - n, modificationTime: 1 };
    f.assets.push(asset);
    await f.store.putGalleryAsset(r.scope, f.volume.id, { id: asset.id, creationTime: asset.creationTime, modificationTime: 1, name: asset.filename, state: "accepted", resources: [] });
  }
  let pages = 0;
  const page = f.media.page;
  const orders = new Set();
  f.media.page = async (source) => (pages++, orders.add(source.recent), page(source));
  let cycles = 0;
  const cycle = r.cycle.bind(r);
  r.cycle = async () => (cycles++, cycle());
  r.discoveryMs = 0;
  const minute = () => r.sync(false, { scheduled: true });
  await minute();
  assert.equal(pages, 1, "one page of known, unchanged photos ends the pass");
  assert.equal(cycles, 1, "and asks for no follow-up cycle");
  assert.deepEqual([...orders], [true], "the quick pass reads the most recently changed first");

  f.assets.unshift({ id: "fresh", filename: "fresh.jpg", creationTime: 1750000000001, modificationTime: 1 });
  f.data.set("fresh", Buffer.from("original fresh"));
  pages = 0;
  await minute();
  assert.equal(pages, 2, "a page with a new photo is followed by one more, which is all known");
  assert.equal((await f.store.galleryAsset(r.scope, f.volume.id, "fresh")).state, "accepted", "the new photo is uploaded");

  pages = 0;
  await r.sync(true);
  const source = async () => galleryConfig(await f.store.folder(r.scope, f.volume.id));
  assert.equal(pages, 4, "Sync now starts a whole pass, four pages a cycle");
  assert.equal(orders.has(false), true);
  assert.equal((await source()).whole, true);
  let failed = false;
  const reading = f.media.page;
  f.media.page = async (query) => {
    if (failed) return reading(query);
    failed = true;
    throw new Error("The photo library is busy");
  };
  await minute();
  assert.equal((await source()).whole, true, "a whole pass that fails stays owed");
  pages = 0;
  orders.clear();
  for (let turn = 0; turn < 20 && (await source()).whole; turn++) await minute();
  assert.equal(pages, 31, "and the minute cycles read the whole library from the start instead of a quick look");
  assert.deepEqual([...orders], [false], "in capture order");
  assert.equal((await source()).whole, undefined);
});

test("a whole pass replaces a quick one left mid-way, and a quick pass looks at every selected album", async (t) => {
  const f = await galleryFixture(t, []);
  const r = f.replica;
  const camera = [];
  const trips = [];
  f.media.albums = async () => [
    { id: "camera", title: "Camera", assetCount: camera.length },
    { id: "trips", title: "Trips", assetCount: trips.length },
  ];
  const asked = [];
  f.media.page = async (query) => {
    asked.push(`${query.albumId}:${query.after || 0}:${query.recent ? "recent" : "whole"}`);
    const list = query.albumId === "camera" ? camera : trips;
    const after = Number(query.after || 0);
    return { assets: list.slice(after, after + 100), hasNextPage: after + 100 < list.length, endCursor: String(after + 100) };
  };
  f.media.export = async () => {
    throw new Error("Photo no longer accessible");
  };
  await r.gallery.configure(f.volume.id, { albums: [{ id: "camera", title: "Camera" }, { id: "trips", title: "Trips" }], videos: true }, true);
  await sync(f);
  const known = async (list, name, count) => {
    for (let n = 0; n < count; n++) {
      list.push({ id: `${name}-${n}`, filename: `${name}-${n}.jpg`, creationTime: 1750000000000 - n, modificationTime: 1 });
      await f.store.putGalleryAsset(r.scope, f.volume.id, { id: `${name}-${n}`, creationTime: 1750000000000 - n, modificationTime: 1, name: `${name}-${n}.jpg`, state: "accepted", resources: [] });
    }
  };
  await known(camera, "camera", 250);
  await known(trips, "trips", 250);
  trips.unshift({ id: "new-trip", filename: "new-trip.jpg", creationTime: 1750000000002, modificationTime: 2 });
  r.discoveryMs = 0;
  asked.length = 0;
  await r.sync(false, { scheduled: true });
  assert.deepEqual(asked, ["camera:0:recent", "trips:0:recent", "trips:100:recent"], "the first album ends on its known page and the second is still read");
  assert.ok(await f.store.galleryAsset(r.scope, f.volume.id, "new-trip"));

  for (let n = 0; n < 500; n++) camera.unshift({ id: `burst-${n}`, filename: `burst-${n}.jpg`, creationTime: 1750000001000 + n, modificationTime: 3 });
  await r.sync(false, { scheduled: true });
  const source = async () => galleryConfig(await f.store.folder(r.scope, f.volume.id));
  assert.equal((await source()).cursors.camera, "400", "four pages of new photos leave the quick pass mid-way");
  asked.length = 0;
  await r.sync(true);
  assert.equal(asked[0], "camera:0:whole", "Sync now starts over in capture order");
  assert.equal((await source()).whole, true);
  asked.length = 0;
  await r.sync(true);
  assert.equal(asked[0], "camera:400:whole", "a whole pass under way goes on from its cursor when another one falls due");
  await r.gallery.setEnabled(f.volume.id, false);
  await r.gallery.setEnabled(f.volume.id, true);
  asked.length = 0;
  await r.sync(false, { scheduled: true });
  assert.equal(asked[0], "camera:0:whole", "turning uploads off and on reads the library from the start");
});

test("uploads that keep losing the connection stop the batch without failing every photo, and resume", async (t) => {
  const f = await galleryFixture(
    t,
    [1, 2, 3].map((id) => ({
      id: `photo-${id}`,
      filename: `${id}.jpg`,
      creationTime: 1750000000000,
    })),
  );
  await f.enable();
  const r = f.replica;
  const upload = r.upload.bind(r);
  let attempts = 0;
  r.upload = async () => {
    attempts++;
    throw new Error("Network request failed");
  };
  r.retryDelay = () => 1;
  await r.sync();
  assert.equal(attempts, 3, "one photo per try, and a bounded number of tries while the hub answers");
  assert.equal(r.hubUnavailable, false);
  assert.match((await f.store.folder(r.scope, f.volume.id)).issue, /did not complete this folder's requests/);
  assert.equal((await f.store.gallerySummary(r.scope, f.volume.id)).failed, 0);
  r.upload = upload;
  await sync(f);
  assert.equal(r.hubUnavailable, false);
  assert.equal(
    (await f.store.gallerySummary(r.scope, f.volume.id)).accepted,
    3,
  );
});

test("native file transfer adapter resumes ranges and never returns payload bytes through JS", async (t) => {
  const f = await fixture(t);
  const data = crypto.randomBytes(CHUNK * 2 + 53);
  fs.writeFileSync(path.join(f.volume.path, "native.bin"), data);
  await f.daemon.engine.cycle();
  await f.client.refresh();
  await f.replica.select(f.client.state().catalog.volumes[0]);
  const raw = f.replica.client.raw;
  let downloads = 0,
    uploads = 0;
  f.replica.client.fileTransfers = true;
  f.replica.client.raw = async (route, options) => {
    const transfer = options?.transfer;
    if (!transfer) return raw(route, options);
    const offset = Number(transfer.offset),
      length = Number(transfer.length);
    if (transfer.source) {
      uploads++;
      return raw(route, {
        ...options,
        body: fs
          .readFileSync(transfer.source)
          .subarray(offset, offset + length),
      });
    }
    downloads++;
    const response = await raw(route, options);
    assert.equal(response.headers.get("content-range"), transfer.range);
    const bytes = new Uint8Array(await response.arrayBuffer());
    assert.equal(bytes.length, length);
    await f.files.write(transfer.destination, bytes, offset);
    return {
      ...response,
      bytesWritten: bytes.length,
      arrayBuffer() {
        throw new Error("Payload crossed JS bridge");
      },
    };
  };
  await sync(f);
  const local = f.files.work(f.replica.scope, f.volume.id, "native.bin");
  assert.deepEqual(fs.readFileSync(local), data);
  const changed = crypto.randomBytes(CHUNK + 29);
  fs.writeFileSync(local, changed);
  await sync(f);
  assert.deepEqual(
    fs.readFileSync(path.join(f.volume.path, "native.bin")),
    changed,
  );
  assert.ok(downloads >= 3 && uploads >= 2);
});

test("mobile cold start preserves Machines and recent History offline without repeated requests", async (t) => {
  const f = await fixture(t);
  fs.writeFileSync(path.join(f.volume.path, "hello.txt"), "offline content");
  await f.daemon.engine.cycle();
  await f.replica.select(f.client.state().catalog.volumes[0]);
  await sync(f);
  const reopened = new Replica({
    store: f.store,
    files: f.files,
    client: f.client,
  });
  await reopened.load();
  f.stall(() => {
    throw new Error(
      "Cannot reach the hub over the local network. Connect this device to the hub’s Wi-Fi or Ethernet network and try again.",
    );
  });
  await reopened.sync();
  assert.equal(reopened.hubUnavailable, true);
  const requests = f.requests.length;
  const machines = await reopened.remoteView("/v1/machines");
  assert.equal(machines.offline, true);
  assert.ok(machines.machines.some((m) => m.isHub));
  const history = await reopened.remoteView(
    `/v1/activity?limit=49&volume=${f.volume.id}&filter=revisions`,
  );
  assert.equal(history.offline, true);
  assert.ok(history.versions.some((r) => r.path === "hello.txt"));
  const file = await reopened.remoteView(
    `/v1/history?volume=${f.volume.id}&path=hello.txt&limit=50`,
  );
  assert.ok(file.versions.every((r) => r.path === "hello.txt"));
  assert.ok(file.versions.length);
  assert.equal(
    f.requests.length,
    requests,
    "offline navigation reads SQLite immediately",
  );
  f.stall(null);
  await reopened.sync();
  assert.equal(reopened.hubUnavailable, false);
  assert.ok(!(await reopened.remoteView("/v1/machines")).offline);
  const api = f.client.api;
  let rejectOld;
  f.client.api = (route, ...args) =>
    route === "/v1/machines"
      ? new Promise((_, reject) => {
          rejectOld = reject;
        })
      : api(route, ...args);
  const oldView = reopened.remoteView("/v1/machines");
  await reopened.sync();
  rejectOld(new Error("Network request failed"));
  assert.equal((await oldView).offline, true);
  assert.equal(
    reopened.hubUnavailable,
    false,
    "an older view failure cannot override a fresh successful sync",
  );
  f.client.api = api;
  await reopened.unselect(f.volume.id);
  assert.equal(
    (
      await f.store.db.getAllAsync(
        "SELECT route FROM view_cache WHERE scope=?",
        reopened.scope,
      )
    ).some(
      (v) =>
        new URLSearchParams(v.route.split("?")[1]).get("volume") ===
        f.volume.id,
    ),
    false,
  );
  t.mock.method(f.client, "api", async () => {
    throw new Error("401 Unauthorized");
  });
  await assert.rejects(reopened.remoteView("/v1/machines"), /401/);
});

test("the import picker opens without waiting for a settling cycle and the copy waits for it", async (t) => {
  const f = await fixture(t);
  await f.replica.select(f.volume);
  await sync(f);
  const work = f.files.work(f.replica.scope, f.volume.id, "local.txt");
  fs.writeFileSync(work, "local");
  const hash = f.files.hash;
  let entered, release;
  const hashing = new Promise((resolve) => {
    entered = resolve;
  });
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  f.files.hash = async (p) => {
    if (p === work) {
      entered();
      await gate;
    }
    return hash(p);
  };
  const active = f.replica.sync(true);
  await hashing;
  const source = path.join(f.root, "picked.txt");
  fs.writeFileSync(source, "picked");
  await f.replica.withImportPicker(async () => {
    assert.ok(
      f.replica.active,
      "the picker opens while the cycle is still settling",
    );
    assert.equal(await f.replica.sync(), undefined);
    const importing = f.replica.importFile(f.volume.id, "picked.txt", source);
    release();
    await importing;
    assert.equal(f.replica.active, null);
  });
  await active;
  f.files.hash = hash;
  assert.equal(
    fs.readFileSync(
      f.files.work(f.replica.scope, f.volume.id, "picked.txt"),
      "utf8",
    ),
    "picked",
  );
  await sync(f);
  assert.ok(f.daemon.engine.store.current(f.volume.id, "picked.txt"));
});

test("settle waits for the active cycle before local export work", async (t) => {
  const f = await fixture(t);
  await f.replica.select(f.volume);
  await sync(f);
  fs.writeFileSync(
    f.files.work(f.replica.scope, f.volume.id, "local.txt"),
    "local",
  );
  const hash = f.files.hash;
  let entered, release;
  const hashing = new Promise((resolve) => {
    entered = resolve;
  });
  f.files.hash = async (p) => {
    entered();
    await new Promise((resolve) => {
      release = resolve;
    });
    f.files.hash = hash;
    return hash(p);
  };
  const active = f.replica.sync(true);
  await hashing;
  let settled = false;
  const settling = f.replica.settle().then(() => {
    settled = true;
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settled, false);
  release();
  await settling;
  assert.equal(f.replica.active, null);
  await active;
});

test("a device rename while the hub is known offline is saved without a request", async (t) => {
  const f = await fixture(t);
  f.replica.hubUnavailable = true;
  const requests = f.requests.length;
  assert.equal(await f.replica.rename("Travel phone"), false);
  assert.equal(f.requests.length, requests);
  assert.equal(await f.store.get("name"), "Travel phone");
  f.replica.hubUnavailable = false;
  await sync(f);
  const report = JSON.parse(
    f.daemon.engine.store.db
      .prepare("SELECT report FROM machine_reports WHERE device=?")
      .get(f.client.state().connection.id).report,
  );
  assert.equal(report.name, "Travel phone");
});

test("a device rename during a pending disconnect is saved without a request or a report error", async (t) => {
  const f = await fixture(t);
  const state = f.client.state;
  f.client.state = () => ({ ...state(), connection: { ...state().connection, leaving: true } });
  t.after(() => {
    f.client.state = state;
  });
  const requests = f.requests.length;
  assert.equal(await f.replica.rename("Travel phone"), false);
  assert.equal(f.requests.length, requests);
  assert.equal(f.replica.nameReportError, null);
  assert.equal(await f.store.get("name"), "Travel phone");
});

test("stopping an initial snapshot keeps its hub lease for the next sync and releases it once complete", async (t) => {
  const f = await fixture(t);
  for (let i = 0; i < 3; i++)
    fs.writeFileSync(path.join(f.volume.path, `file-${i}.txt`), `file ${i}`);
  await f.daemon.engine.cycle();
  const sessions = () =>
    f.daemon.engine.store.db
      .prepare("SELECT id FROM snapshot_sessions")
      .all()
      .map((row) => row.id);
  await f.replica.select(f.volume);
  const replace = f.files.replace;
  f.files.replace = async (...args) => {
    f.files.replace = replace;
    assert.equal(sessions().length, 1);
    f.replica.stop();
    return replace(...args);
  };
  await f.replica.sync();
  const saved = await f.store.snapshotCursor(f.replica.scope, f.volume.id);
  assert.deepEqual(sessions(), [saved.session]);
  await sync(f);
  assert.ok((await f.store.folder(f.replica.scope, f.volume.id)).initialized);
  for (let i = 0; i < 200 && sessions().length; i++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(sessions(), []);
});

test("a busy snapshot capacity is a retryable wait, not a stored folder failure", async (t) => {
  const f = await fixture(t);
  const other = f.daemon.engine.store.addVolume("Other");
  fs.writeFileSync(path.join(other.path, "other.txt"), "other");
  await f.daemon.engine.cycle();
  await f.client.refresh();
  await f.replica.select(f.volume);
  await sync(f);
  await f.replica.select(
    f.client.state().catalog.volumes.find((v) => v.id === other.id),
  );
  const seed = f.daemon.engine.store.db.prepare(
    "INSERT INTO snapshot_sessions(id,owner,volume,expires) VALUES(?,?,?,?)",
  );
  for (let i = 0; i < 8; i++)
    seed.run(
      `seeded-${i}`,
      f.client.state().connection.id,
      `elsewhere-${i}`,
      Date.now() + 600000,
    );
  fs.writeFileSync(
    f.files.work(f.replica.scope, f.volume.id, "edit.txt"),
    "edit",
  );
  await f.replica.sync();
  assert.equal(f.replica.error, null);
  assert.equal(f.replica.hubUnavailable, false);
  assert.equal((await f.store.folder(f.replica.scope, other.id)).issue, null);
  assert.ok(f.daemon.engine.store.current(f.volume.id, "edit.txt"));
  f.daemon.engine.store.db
    .prepare("DELETE FROM snapshot_sessions WHERE id LIKE 'seeded-%'")
    .run();
  await sync(f);
  assert.ok((await f.store.folder(f.replica.scope, other.id)).initialized);
});

test("a file edited on the phone is renamed before its edit reaches the hub, and both the edit and the name arrive", async (t) => {
  const f = await fixture(t),
    s = f.daemon.engine.store;
  const sha = (text) => crypto.createHash("sha256").update(text).digest("hex");
  for (const name of ["note.txt", "raced.txt"]) fs.writeFileSync(path.join(f.volume.path, name), "first");
  await f.daemon.engine.cycle();
  await f.replica.select(f.volume);
  await sync(f);
  const work = (name) => f.files.work(f.replica.scope, f.volume.id, name);
  fs.writeFileSync(work("note.txt"), "edited on the phone");
  assert.deepEqual(await f.replica.renameFile(f.volume.id, "note.txt", "renamed.txt"), { path: "renamed.txt" });
  await sync(f);
  assert.equal(s.current(f.volume.id, "renamed.txt").hash, sha("edited on the phone"));
  assert.equal(s.current(f.volume.id, "note.txt").deleted, 1);
  assert.deepEqual(fs.readdirSync(f.files.folder(f.replica.scope, f.volume.id)).filter((name) => /note|renamed|conflict/.test(name)), ["renamed.txt"]);

  fs.writeFileSync(work("raced.txt"), "phone edit");
  fs.writeFileSync(path.join(f.volume.path, "raced.txt"), "another device's edit");
  await f.daemon.engine.cycle();
  const racedRev = s.current(f.volume.id, "raced.txt").rev;
  await f.replica.renameFile(f.volume.id, "raced.txt", "mine.txt");
  await f.replica.sync();
  await f.replica.sync();
  assert.equal(s.current(f.volume.id, "mine.txt").hash, sha("phone edit"), "the phone's edit arrives under its new name");
  assert.equal(s.current(f.volume.id, "raced.txt").hash, sha("another device's edit"), "the hub refuses the stale deletion");
  assert.equal(s.current(f.volume.id, "raced.txt").rev, racedRev, "and keeps the other device's revision as it was");
  assert.equal(s.current(f.volume.id, "raced.txt").deleted, 0);
  assert.equal(fs.readFileSync(work("raced.txt"), "utf8"), "another device's edit", "and the phone gets the other edit back");
  assert.equal(fs.readFileSync(work("mine.txt"), "utf8"), "phone edit");
  await sync(f);

  const current = f.store.current.bind(f.store);
  f.store.current = async (...args) => ({ ...(await current(...args)), unapplied: true });
  await assert.rejects(f.replica.renameFile(f.volume.id, "mine.txt", "later.txt"), /File changed\. Reload before renaming\./, "a file waiting for the hub's newer version is not renamed");
  f.store.current = current;
  assert.equal(fs.existsSync(work("mine.txt")), true);
});

test("an inbox file is moved into its folder without needing its size twice, and a sync that will not stop does not hold the import forever", async (t) => {
  const f = await fixture(t);
  const r = f.replica;
  await r.select(f.volume);
  await sync(f);
  const inbox = path.join(f.root, "inbox.bin");
  const picked = path.join(f.root, "picked.bin");
  const bytes = crypto.randomBytes(4096);
  fs.writeFileSync(inbox, bytes);
  fs.writeFileSync(picked, bytes);
  f.files.free = async () => HEADROOM + 4096;
  await assert.rejects(r.importFile(f.volume.id, "copied.bin", picked), /Not enough storage/);
  await r.importFile(f.volume.id, "moved.bin", inbox, { owned: true });
  assert.equal(fs.existsSync(inbox), false, "the inbox copy is the file now");
  assert.deepEqual(fs.readFileSync(f.files.work(r.scope, f.volume.id, "moved.bin")), bytes);
  f.files.free = async () => 1e12;

  let release;
  r.active = new Promise((resolve) => (release = resolve));
  await assert.rejects(r.quiet(30), { message: SYNC_FINISHING });
  assert.equal(r.stopped, true, "the running sync was asked to stop");
  r.quietMs = 30;
  fs.writeFileSync(picked, bytes);
  await assert.rejects(r.importFile(f.volume.id, "waits.bin", picked), { message: SYNC_FINISHING }, "an import gives a sync that will not stop a bounded time");
  assert.equal(fs.existsSync(f.files.work(r.scope, f.volume.id, "waits.bin")), false);
  release();
  await r.quiet(30);
  r.active = null;
  const files = fs.readFileSync(new URL("../apps/mobile/src/files.js", import.meta.url), "utf8");
  assert.match(files, /async adopt\(from, to\) \{\s+const staged = new File\(this\.staged\(to\)\);\s+try \{\s+await new File\(from\)\.move\(staged\);\s+if \(to\.startsWith\(root\.uri\)\) native\.replaceFile\(staged\.uri, to\);/, "the inbox file is flushed and published by the same native replace a copy uses");
  assert.match(files, /if \(staged\.exists\) await staged\.move\(new File\(from\)\);\s+throw error;/, "a failed publish puts the file back in the inbox");
  const app = fs.readFileSync(new URL("../apps/mobile/src/App.jsx", import.meta.url), "utf8");
  assert.match(app, /await replica\.quiet\(\);\s+const copied =/, "the wait comes before the copies, so a timeout costs none");
  assert.match(app, /asset\.uri,\s+\{ owned: !!copied \},/);
  const share = fs.readFileSync(new URL("../apps/mobile/src/IncomingShare.jsx", import.meta.url), "utf8");
  assert.match(share, /await r\.quiet\(\);\s+const local = await r\.store\.folder\(r\.scope, volume\.id\);/);
  assert.doesNotMatch(share, /if \(r\.active\) await r\.active;/);
  assert.match(share, /item\.uri,\s+\{ owned: true \},/);
});

test("a file added and renamed offline reaches the hub only under its new name", async (t) => {
  const f = await fixture(t);
  await f.replica.select(f.volume);
  await sync(f);
  f.offline();
  const source = path.join(f.root, "wrong-name.txt");
  fs.writeFileSync(source, "content");
  await f.replica.withImportPicker(() =>
    f.replica.importFile(f.volume.id, "wrong-name.txt", source),
  );
  await f.replica.sync();
  assert.equal(f.replica.hubUnavailable, true);
  await f.replica.renameFile(f.volume.id, "wrong-name.txt", "right-name.txt");
  f.online();
  await sync(f);
  assert.equal(
    f.daemon.engine.store.current(f.volume.id, "right-name.txt").hash,
    crypto.createHash("sha256").update("content").digest("hex"),
  );
  assert.equal(
    f.daemon.engine.store.current(f.volume.id, "wrong-name.txt"),
    undefined,
  );
});

test("a retried upload does not hash the pending file again", async (t) => {
  const f = await fixture(t);
  const stat = f.files.stat;
  f.files.stat = async (p) => {
    const info = await stat(p);
    return info && { ...info, mtime: fs.statSync(p).mtimeMs };
  };
  await f.replica.select(f.volume);
  await sync(f);
  const work = f.files.work(f.replica.scope, f.volume.id, "video.bin");
  fs.writeFileSync(work, crypto.randomBytes(CHUNK + 10));
  const hash = f.files.hash;
  let hashes = 0;
  f.files.hash = async (p) => {
    if (!p.endsWith(".arcaignore")) hashes++;
    return hash(p);
  };
  const base = `http://127.0.0.1:${f.daemon.port}`;
  f.stall((url, options) => {
    if (options.method === "PUT") throw new Error("Network request failed");
    return fetch(url.replace("https://fixture.invalid", base), options);
  });
  f.replica.retryDelay = () => 1;
  await f.replica.sync();
  assert.equal(f.replica.hubUnavailable, false);
  assert.equal(hashes, 3, "the first try hashes the file, its snapshot and its queued object; the two further tries hash nothing");
  assert.equal((await f.store.pending(f.replica.scope, f.volume.id)).length, 1);
  hashes = 0;
  await f.replica.sync();
  assert.equal(hashes, 0, "retry reuses the verified queued object");
  f.stall(null);
  await sync(f);
  assert.equal(
    f.daemon.engine.store.current(f.volume.id, "video.bin").hash,
    await hash(work),
  );
});

test("a slow optional view serves saved data without marking the hub offline", async (t) => {
  const f = await fixture(t);
  await f.replica.remoteView("/v1/machines");
  const api = f.client.api;
  f.client.api = (route, body, options) =>
    route === "/v1/machines"
      ? new Promise((_, reject) =>
          options.signal.addEventListener("abort", () =>
            reject(options.signal.reason),
          ),
        )
      : api(route, body, options);
  const view = await f.replica.remoteView("/v1/machines");
  f.client.api = api;
  assert.equal(view.offline, true);
  assert.equal(f.replica.hubUnavailable, false);
  assert.ok(!(await f.replica.remoteView("/v1/machines")).offline);
});

test("a Tailscale route failure is an outage with saved views, and a lost chunk is sent again without a folder issue or an offline hub", async (t) => {
  const f = await fixture(t);
  await f.replica.select(f.volume);
  await sync(f);
  await f.replica.remoteView("/v1/machines");
  f.stall(() => {
    throw Object.assign(
      new Error(
        "Cannot connect using this address. For local Wi-Fi, enter the hub’s private IP address. To use a Tailscale name or address, connect Tailscale on this device and the hub.",
      ),
      { code: "HUB_UNREACHABLE" },
    );
  });
  await f.replica.sync();
  assert.equal(f.replica.hubUnavailable, true);
  assert.equal((await f.replica.remoteView("/v1/machines")).offline, true);
  const base = `http://127.0.0.1:${f.daemon.port}`;
  let puts = 0;
  f.stall((url, options) => {
    if (options.method === "PUT" && ++puts === 2)
      throw Object.assign(
        new Error(
          "The connection to the hub was interrupted. Check the connection and try again.",
        ),
        { code: "CONNECTION_LOST" },
      );
    return fetch(url.replace("https://fixture.invalid", base), options);
  });
  fs.writeFileSync(
    f.files.work(f.replica.scope, f.volume.id, "large.bin"),
    crypto.randomBytes(CHUNK * 2 + 5),
  );
  f.replica.retryDelay = () => 1;
  await sync(f);
  assert.equal(f.replica.hubUnavailable, false);
  assert.equal(
    (await f.store.folder(f.replica.scope, f.volume.id)).issue,
    null,
  );
  assert.equal(puts > 2, true, "the lost chunk is sent again in the same sync");
  assert.ok(f.daemon.engine.store.current(f.volume.id, "large.bin"));
  f.stall(null);
});

test("a folder left alone after three failed tries is tried again in the same sync while another folder is still downloading", async (t) => {
  const f = await fixture(t),
    s = f.daemon.engine.store;
  const long = s.addVolume("Zeta");
  await f.replica.select(f.volume);
  await f.replica.select(long);
  await sync(f);
  fs.writeFileSync(path.join(f.volume.path, "stuck.txt"), "arrives after a rest");
  fs.writeFileSync(path.join(long.path, "large.bin"), crypto.randomBytes(CHUNK * 36 + 1));
  await f.daemon.engine.cycle();
  const base = `http://127.0.0.1:${f.daemon.port}`;
  const stuck = s.current(f.volume.id, "stuck.txt").hash;
  const tick = skewClock(t);
  let refused = 0;
  let blocks = 0;
  let arrivedAt = null;
  f.stall((url, options) => {
    if (url.includes(stuck) && refused < 3) {
      refused++;
      throw Object.assign(new Error("The connection to the hub was interrupted. Check the connection and try again."), { code: "CONNECTION_LOST" });
    }
    if (url.includes("/v1/blobs/") && !url.includes(stuck)) {
      // Ten seconds a block: the other folder's download lasts six minutes, in turns of a minute.
      blocks++;
      tick(10000);
      if (arrivedAt === null && fs.existsSync(f.files.work(f.replica.scope, f.volume.id, "stuck.txt"))) arrivedAt = blocks;
    }
    return fetch(url.replace("https://fixture.invalid", base), options);
  });
  f.replica.retryDelay = () => 1;
  f.replica.outageRestMs = 90000;
  let runs = 0;
  const clear = f.replica.folderOutages.clear.bind(f.replica.folderOutages);
  f.replica.folderOutages.clear = () => (runs++, clear());
  await f.replica.sync();
  f.stall(null);
  assert.equal(runs, 1, "one sync");
  assert.equal(refused, 3, "three tries, then the folder was left alone");
  assert.equal(fs.readFileSync(f.files.work(f.replica.scope, f.volume.id, "stuck.txt"), "utf8"), "arrives after a rest");
  assert.ok(arrivedAt !== null && arrivedAt > 21 && arrivedAt < 37, `it arrived after its rest, while the other folder was still downloading (block ${arrivedAt})`);
  assert.equal((await f.store.folder(f.replica.scope, f.volume.id)).issue, null);
  assert.equal(f.replica.error, null);
});

test("a folder whose requests keep failing while the hub answers never stops the folders after it", async (t) => {
  const f = await fixture(t),
    s = f.daemon.engine.store;
  const later = s.addVolume("Zeta");
  await f.replica.select(f.volume);
  await f.replica.select(later);
  await sync(f);
  fs.writeFileSync(path.join(f.volume.path, "stuck.txt"), "never arrives");
  fs.writeFileSync(path.join(later.path, "good.txt"), "healthy");
  await f.daemon.engine.cycle();
  const base = `http://127.0.0.1:${f.daemon.port}`;
  const stuck = s.current(f.volume.id, "stuck.txt").hash;
  let refused = 0;
  f.stall((url, options) => {
    if (url.includes(stuck)) {
      refused++;
      throw Object.assign(new Error("The connection to the hub was interrupted. Check the connection and try again."), { code: "CONNECTION_LOST" });
    }
    return fetch(url.replace("https://fixture.invalid", base), options);
  });
  const waits = [];
  f.replica.retryDelay = (attempt) => (waits.push(attempt), 1);
  const cycle = f.replica.cycle.bind(f.replica);
  let cycles = 0;
  f.replica.cycle = async () => {
    await cycle();
    if (++cycles === 3) f.replica.runAgain = true;
  };
  await f.replica.sync();
  assert.equal(cycles, 4, "a further cycle of the same sync leaves the folder alone");
  assert.equal(fs.readFileSync(f.files.work(f.replica.scope, later.id, "good.txt"), "utf8"), "healthy");
  assert.equal(f.replica.hubUnavailable, false, "the hub answered, so it is not shown as offline");
  assert.equal(refused, 3, "the folder is retried a bounded number of times in one sync");
  assert.deepEqual(waits, [0, 1], "each further try waits longer");
  assert.match((await f.store.folder(f.replica.scope, f.volume.id)).issue, /did not complete this folder's requests/);
  assert.equal((await f.store.folder(f.replica.scope, later.id)).issue, null);
  await f.store.issue(f.replica.scope, f.volume.id, "Could not sync 1 file: a.txt");
  await f.replica.sync();
  assert.equal(refused, 6, "the next sync tries the folder again from the start");
  assert.equal((await f.store.folder(f.replica.scope, f.volume.id)).issue, "Could not sync 1 file: a.txt", "a real issue is not replaced by the connection one");
  f.stall(null);
  await sync(f);
  assert.equal(fs.readFileSync(f.files.work(f.replica.scope, f.volume.id, "stuck.txt"), "utf8"), "never arrives");
  assert.equal((await f.store.folder(f.replica.scope, f.volume.id)).issue, null);
});

test("a cycle cut inside a folder starts the next one after it, so a folder that hangs every time does not starve the rest", async (t) => {
  const f = await fixture(t),
    s = f.daemon.engine.store;
  const later = s.addVolume("Zeta");
  await f.replica.select(f.volume);
  await f.replica.select(later);
  await sync(f);
  fs.writeFileSync(path.join(f.volume.path, "hangs.txt"), "held");
  fs.writeFileSync(path.join(later.path, "good.txt"), "healthy");
  await f.daemon.engine.cycle();
  const base = `http://127.0.0.1:${f.daemon.port}`;
  const held = s.current(f.volume.id, "hangs.txt").hash;
  f.stall((url, options) => {
    if (!url.includes(held)) return fetch(url.replace("https://fixture.invalid", base), options);
    return new Promise((resolve, reject) => {
      options.signal?.addEventListener("abort", () => reject(options.signal.reason));
      setTimeout(() => running.suspend(), 20);
    });
  });
  let running = f.replica;
  await f.replica.sync();
  assert.equal(fs.existsSync(f.files.work(f.replica.scope, later.id, "good.txt")), false, "the first cycle is cut before the later folder");
  assert.equal(await f.store.get(`syncTurn:${f.replica.scope}`), f.volume.id);
  const reopened = new Replica({ store: f.store, files: f.files, client: f.client, platform: "ios" });
  await reopened.load();
  running = reopened;
  await reopened.sync();
  assert.equal(fs.readFileSync(f.files.work(f.replica.scope, later.id, "good.txt"), "utf8"), "healthy", "a relaunched app starts after the folder it was cut in");
  assert.equal(await f.store.get(`syncTurn:${f.replica.scope}`), f.volume.id);
  f.stall(null);
  await sync(f);
  assert.equal(fs.readFileSync(f.files.work(f.replica.scope, f.volume.id, "hangs.txt"), "utf8"), "held");
  assert.equal(await f.store.get(`syncTurn:${f.replica.scope}`), null);
});

test("a photo export timeout fails that photo only and never marks the hub offline", async (t) => {
  const f = await galleryFixture(
    t,
    [1, 2].map((id) => ({
      id: `photo-${id}`,
      filename: `${id}.jpg`,
      creationTime: 1750000000000,
    })),
  );
  const zeta = f.daemon.engine.store.addVolume("Zeta");
  await f.daemon.engine.cycle();
  await f.client.refresh();
  await f.replica.select(
    f.client.state().catalog.volumes.find((v) => v.id === zeta.id),
  );
  await sync(f);
  await f.enable();
  const exporter = f.media.export;
  f.media.export = async (id, ...args) => {
    if (id === "photo-1")
      throw new Error("Original download timed out. Keep the app open and retry.");
    return exporter(id, ...args);
  };
  fs.writeFileSync(f.files.work(f.replica.scope, zeta.id, "z.txt"), "zeta");
  await f.replica.sync();
  assert.equal(f.replica.hubUnavailable, false);
  const summary = await f.store.gallerySummary(f.replica.scope, f.volume.id);
  assert.equal(summary.failed, 1);
  assert.equal(summary.accepted, 1);
  assert.ok(f.daemon.engine.store.current(zeta.id, "z.txt"));
});

test("changing the album of an existing gallery source works while the hub is offline", async (t) => {
  const f = await galleryFixture(t);
  await f.enable();
  await sync(f);
  f.offline();
  await f.replica.gallery.configure(
    f.volume.id,
    { albums: [], videos: true },
    true,
  );
  const source = await f.store.gallery(f.replica.scope, f.volume.id);
  assert.deepEqual(source.albums, []);
  assert.equal(source.mode, "source");
});

async function albumFixture(t, albums, videos = new Set()) {
  const every = Object.values(albums).flat();
  const f = await galleryFixture(t, every.map((id) => ({ id, filename: `${id}.jpg`, creationTime: 1750000000000 })));
  for (const id of ["a-2", "b-2", "b-3", "b-4", "v-1"]) {
    f.data.set(id, Buffer.from(`original ${id}`));
    f.assets.push({ id, filename: `${id}.jpg`, creationTime: 1750000000000 });
  }
  f.media.albums = async () => Object.keys(albums).map((id) => ({ id, title: id }));
  f.media.page = async (source) => {
    const list = (source.albumId ? albums[source.albumId] : Object.values(albums).flat()).filter((id) => source.videos || !videos.has(id));
    return { assets: list.map((id) => ({ id, filename: `${id}.jpg`, creationTime: 1750000000000 })), hasNextPage: false, endCursor: null };
  };
  const row = (id, state, extra = {}) => f.store.putGalleryAsset(f.replica.scope, f.volume.id, { id, name: `${id}.jpg`, prefix: "Machine-test", state, retryAt: 0, ...extra });
  const ids = async () => (await f.store.db.getAllAsync("SELECT asset FROM gallery_assets WHERE scope=? AND volume=? ORDER BY asset", f.replica.scope, f.volume.id)).map((r) => r.asset);
  return { ...f, row, ids };
}

test("changing albums with pending and failed uploads drops the queue of the unticked album and touches nothing uploaded", async (t) => {
  const albums = { a: ["a-1", "a-2"], b: ["b-1", "b-2", "b-3", "b-4"] };
  const f = await albumFixture(t, albums);
  const { replica: r, store, volume } = f;
  const pick = (...ids) => ids.map((id) => ({ id, title: id }));
  await r.gallery.configure(volume.id, { albums: pick("a", "b"), videos: false }, true);
  await r.sync(true);
  const before = await store.galleryAsset(r.scope, volume.id, "b-1");
  assert.equal(before.state, "accepted");
  const hubFile = f.daemon.engine.store.current(volume.id, before.resources[0].path);
  assert.ok(hubFile);
  const originals = new Map(f.data);
  for (const id of ["a-2", "b-2", "b-3", "b-4"]) await store.db.runAsync("DELETE FROM gallery_assets WHERE asset=?", id);
  await f.row("a-2", "pending");
  await f.row("b-2", "pending");
  await f.row("b-3", "failed", { issue: "Original download timed out." });
  await f.row("b-4", "uploading", { resources: [{ key: "original", path: "x/b-4.jpg", hash: "h", size: 1, accepted: false, attempted: true }] });
  const stage = f.files.galleryStage(r.scope, volume.id);
  fs.mkdirSync(stage, { recursive: true });
  fs.writeFileSync(path.join(stage, "original"), "half");
  f.exports.length = 0;

  await r.gallery.configure(volume.id, { albums: pick("a"), videos: false }, true);

  assert.deepEqual(await f.ids(), ["a-1", "b-1", "b-4"]);
  assert.equal(fs.existsSync(stage), false);
  const source = await store.gallery(r.scope, volume.id);
  assert.equal(source.issue, null);
  assert.equal(source.summary.failed, 0);
  assert.deepEqual(await store.galleryAsset(r.scope, volume.id, "b-1"), before);
  await r.sync(true).catch(() => {});
  assert.equal((await store.galleryAsset(r.scope, volume.id, "a-2")).state, "accepted");
  assert.equal(f.exports.includes("b-2"), false);
  assert.equal(f.exports.includes("b-3"), false);
  assert.equal(f.daemon.engine.store.current(volume.id, before.resources[0].path).rev, hubFile.rev);
  assert.deepEqual(f.data, originals);

  await r.gallery.configure(volume.id, { albums: pick("a", "b"), videos: false }, true);
  await r.sync(true).catch(() => {});
  assert.equal((await store.galleryAsset(r.scope, volume.id, "b-2")).state, "accepted");
  assert.equal((await store.galleryAsset(r.scope, volume.id, "b-3")).state, "accepted");
});

test("each exemption keeps its queued row on its own when the selection changes", async (t) => {
  const f = await albumFixture(t, { a: ["a-1"], b: ["b-1"] });
  const { replica: r, store, volume } = f;
  const pick = (...ids) => ids.map((id) => ({ id, title: id }));
  await r.gallery.configure(volume.id, { albums: pick("a", "b"), videos: false }, true);
  await store.db.runAsync("DELETE FROM gallery_assets");
  const res = (extra) => [{ key: "original", path: "x/y.jpg", hash: "h", size: 1, accepted: false, ...extra }];
  await f.row("edit-only", "pending", { previousResources: res({ accepted: true }) });
  await f.row("half-done", "pending", { resources: [{ ...res({ accepted: true })[0] }, { ...res()[0], key: "video" }] });
  await f.row("sent-only", "failed", { issue: "Network", resources: res({ attempted: true }) });
  await f.row("picked-only", "pending");
  await f.row("manual-only", "pending", { manual: true });
  await f.row("flag-only", "pending", { picked: { name: "p.jpg", key: "original" } });
  await f.row("plain", "pending", { resources: res() });
  await f.row("plain-failed", "failed", { issue: "x" });
  await r.gallery.configure(volume.id, { albums: pick("a"), videos: false }, true);
  assert.deepEqual(await f.ids(), ["edit-only", "flag-only", "half-done", "manual-only", "picked-only", "sent-only"]);
  const source = await store.gallery(r.scope, volume.id);
  assert.equal(source.summary.failed, 1);
  assert.match(source.issue, /could not be uploaded/);
});

test("a failure saving the new source after the drop leaves the old source and cursors so queued photos return", async (t) => {
  const f = await albumFixture(t, { a: ["a-1"], b: ["b-1"] });
  const { replica: r, store, volume } = f;
  const pick = (...ids) => ids.map((id) => ({ id, title: id }));
  await r.gallery.configure(volume.id, { albums: pick("a", "b"), videos: false }, true);
  await r.sync(true);
  const order = [];
  const set = store.setGallery.bind(store);
  const drop = store.dropQueuedGallery.bind(store);
  store.setGallery = async (...args) => { order.push("set"); return set(...args); };
  store.dropQueuedGallery = async (...args) => { order.push("drop"); return drop(...args); };
  await r.gallery.configure(volume.id, { albums: pick("a"), videos: false }, true);
  assert.deepEqual(order, ["set", "drop", "set"]);
});

test("switching videos off drops queued videos and switching on brings them into the flow", async (t) => {
  const f = await albumFixture(t, { all: ["a-1", "v-1"] }, new Set(["v-1"]));
  const { replica: r, store, volume } = f;
  await r.gallery.configure(volume.id, { albums: [], videos: true }, true);
  for (const id of ["a-1", "v-1"]) await store.db.runAsync("DELETE FROM gallery_assets WHERE asset=?", id);
  await f.row("v-1", "pending");
  await f.row("a-1", "failed", { issue: "Original download timed out." });
  f.exports.length = 0;

  await r.gallery.configure(volume.id, { albums: [], videos: false }, true);
  assert.deepEqual(await f.ids(), []);
  assert.equal((await store.gallery(r.scope, volume.id)).issue, null);
  await r.sync(true).catch(() => {});
  assert.equal((await store.galleryAsset(r.scope, volume.id, "a-1")).state, "accepted");
  assert.equal(f.exports.includes("v-1"), false);

  await r.gallery.configure(volume.id, { albums: [], videos: true }, true);
  await r.sync(true).catch(() => {});
  assert.equal((await store.galleryAsset(r.scope, volume.id, "v-1")).state, "accepted");
  assert.ok(f.data.has("v-1"));
});

test("a queued object the hub rejects is verified again before the next attempt", async (t) => {
  const f = await fixture(t);
  await f.replica.select(f.volume);
  await sync(f);
  const work = f.files.work(f.replica.scope, f.volume.id, "doc.bin");
  fs.writeFileSync(work, crypto.randomBytes(2048));
  const base = `http://127.0.0.1:${f.daemon.port}`;
  f.stall((url, options) => {
    if (options.method === "PUT")
      return Response.json(
        { error: "Upload verification failed" },
        { status: 409 },
      );
    return fetch(url.replace("https://fixture.invalid", base), options);
  });
  await f.replica.sync();
  assert.match(f.replica.error, /Upload verification failed/);
  const object = f.files.object(f.replica.scope, await f.files.hash(work));
  assert.equal(f.replica.verified.has(object), false);
  f.stall(null);
  await sync(f);
  assert.ok(f.daemon.engine.store.current(f.volume.id, "doc.bin"));
});

test("shared gallery deletion fails offline without queuing, suppresses rescans and preserves phone originals", async (t) => {
  const f = await galleryFixture(t),
    r = f.replica;
  await f.enable();
  await sync(f);
  const uploaded = await f.uploaded();
  await r.pause(true);
  f.offline();
  await assert.rejects(r.galleryDeletions.delete(f.volume.id, uploaded));
  // A saved request from an older build is inert: no hidden background deletion.
  await r.store.set(`gallery-deletions:${r.scope}:${f.volume.id}:requests`, [
    {
      id: "old_request_000001",
      volume: f.volume.id,
      path: uploaded.path,
      rev: uploaded.rev,
    },
  ]);
  await r.load();
  assert.equal(
    f.daemon.engine.store.current(f.volume.id, uploaded.path).deleted,
    0,
  );
  f.online();
  await r.pause(false);
  await sync(f);
  assert.equal(
    f.daemon.engine.store.current(f.volume.id, uploaded.path).deleted,
    0,
  );
  const removed = await r.galleryDeletions.delete(f.volume.id, uploaded);
  assert.ok(removed.some((row) => row.path === uploaded.path));
  await sync(f);
  assert.equal(
    (await f.store.galleryAsset(r.scope, f.volume.id, "photo-1")).state,
    "removed",
  );
  assert.equal(
    f.daemon.engine.store.current(f.volume.id, uploaded.path).deleted,
    1,
  );
  assert.ok(f.data.has("photo-1"));
  // Lose the local upload ledger: the hub still suppresses the same native asset.
  await f.store.db.runAsync(
    "DELETE FROM gallery_assets WHERE scope=? AND volume=?",
    r.scope,
    f.volume.id,
  );
  await r.sync(true);
  assert.equal(r.error, null);
  assert.equal(
    (await f.store.galleryAsset(r.scope, f.volume.id, "photo-1")).state,
    "removed",
  );
  assert.equal(
    f.daemon.engine.store.current(f.volume.id, uploaded.path).deleted,
    1,
  );
});

test("an inventory reuses the walk's size and time and reads a folder's hash records in one query", async (t) => {
  const f = await fixture(t),
    { replica: r, files, store, volume } = f;
  for (let i = 0; i < 12; i++) fs.writeFileSync(path.join(volume.path, `file-${i}.txt`), `content ${i}`);
  await f.daemon.engine.cycle();
  await r.select(f.client.state().catalog.volumes.find((v) => v.id === volume.id));
  await sync(f);
  await r.sync(true);
  const folder = await store.folder(r.scope, volume.id);
  r.hashCache.clear();
  const stat = files.stat,
    cachedHash = store.cachedHash.bind(store);
  let stats = 0,
    lookups = 0;
  files.stat = async (uri) => {
    if (String(uri).includes("file-")) stats++;
    return stat(uri);
  };
  store.cachedHash = async (key) => {
    lookups++;
    return cachedHash(key);
  };
  r.force = true;
  await r.scan(folder);
  r.force = false;
  files.stat = stat;
  store.cachedHash = cachedHash;
  assert.equal(stats, 0, "unchanged files are not statted again");
  assert.equal(lookups, 0, "and their records came from one folder query");
  assert.equal((await store.pending(r.scope, volume.id)).length, 0, "nothing looks changed");
  fs.writeFileSync(files.work(r.scope, volume.id, "file-3.txt"), "edited on the phone");
  await r.scan(folder);
  assert.deepEqual((await store.pending(r.scope, volume.id)).map((op) => op.path), ["file-3.txt"], "an edit is still found");
});

test("a plain request that joins a run's last cycle gets one more cycle, not a full inventory", async (t) => {
  const f = await galleryFixture(t),
    r = f.replica;
  const cycle = r.cycle.bind(r);
  let forced = [];
  let join = false;
  r.cycle = async () => {
    forced.push(r.force);
    await cycle();
    if (join && forced.length === 1) void r.sync();
  };
  await r.sync();
  forced = [];
  await r.sync();
  const alone = forced.length;
  forced = [];
  join = true;
  await r.sync();
  assert.equal(forced.length, alone + 1, "the joined request ran in the same run");
  assert.equal(forced.at(-1), false);
});

test("deleting shared photos during a long sync stops that sync instead of refusing, and a join never escalates to a full scan", async (t) => {
  const f = await galleryFixture(t),
    r = f.replica;
  await f.enable();
  await sync(f);
  const uploaded = await f.uploaded();
  const pull = r.pull.bind(r);
  let entered;
  const pulling = new Promise((resolve) => (entered = resolve));
  r.pull = async (folder) => {
    entered();
    const signal = r.syncAbort.signal;
    await new Promise((resolve, reject) => {
      if (signal.aborted) reject(signal.reason);
      signal.addEventListener("abort", () => reject(signal.reason));
    });
    return pull(folder);
  };
  const running = r.sync();
  await pulling;
  r.forceNext = false;
  void r.sync();
  assert.equal(r.forceNext, false, "a plain request joining a run does not turn it into a full scan");
  const removed = await r.galleryDeletions.delete(f.volume.id, uploaded).finally(() => r.stop());
  assert.ok(removed.some((row) => row.path === uploaded.path));
  await running;
  assert.equal(r.active, null);
  assert.equal(f.daemon.engine.store.current(f.volume.id, uploaded.path).deleted, 1);
  r.pull = pull;
  await sync(f);
});

test("another replica can delete a source photo without hub administration and without any download", async (t) => {
  const f = await galleryFixture(t),
    r = f.replica;
  await f.enable();
  await sync(f);
  const uploaded = await f.uploaded();
  const token = "another-replica-token";
  f.daemon.engine.store.db
    .prepare(
      "INSERT INTO devices(id,name,token_hash,role) VALUES(?,?,?,'replica')",
    )
    .run(
      "other-device",
      "Other device",
      crypto.createHash("sha256").update(token).digest("hex"),
    );
  const request = async (route) =>
    fetch(`http://127.0.0.1:${f.daemon.port}${route}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        id: "other_device_delete_0001",
        volume: f.volume.id,
        path: uploaded.path,
        rev: uploaded.rev,
      }),
    });
  assert.equal((await request("/v1/delete-file")).status, 403);
  assert.equal((await request("/v1/gallery/delete")).status, 409, "a replica that never reported the gallery is refused");
  f.daemon.engine.store.db
    .prepare("INSERT INTO machine_reports(device,report) VALUES(?,?)")
    .run("other-device", JSON.stringify({ folderIds: [f.volume.id] }));
  assert.equal((await request("/v1/gallery/delete")).status, 200);
  await sync(f);
  assert.equal(
    (await f.store.galleryAsset(r.scope, f.volume.id, "photo-1")).state,
    "removed",
  );
  assert.ok(f.data.has("photo-1"));
});

test("direct gallery deletion rejects stale selections and never deletes later content", async (t) => {
  const f = await galleryFixture(t),
    r = f.replica;
  await f.enable();
  await sync(f);
  const uploaded = await f.uploaded();
  fs.writeFileSync(
    path.join(f.volume.path, uploaded.path),
    "a newer desktop edit",
  );
  await f.daemon.engine.cycle();
  await assert.rejects(
    r.galleryDeletions.delete(f.volume.id, uploaded),
    /changed/,
  );
  assert.equal(r.importing, false);
  await sync(f);
  assert.equal(
    fs.readFileSync(path.join(f.volume.path, uploaded.path), "utf8"),
    "a newer desktop edit",
  );
  assert.ok(f.data.has("photo-1"));
});

test("direct gallery deletion reports partial successes and does not retry failed items during sync", async (t) => {
  const f = await galleryFixture(t),
    r = f.replica;
  await f.enable();
  await sync(f);
  const uploaded = await f.uploaded();
  await assert.rejects(
    r.galleryDeletions.delete(f.volume.id, [
      uploaded,
      { path: "missing.jpg", rev: uploaded.rev },
    ]),
    (error) => {
      assert.equal(error.status, 409);
      assert.deepEqual(
        error.deletedRows.map((row) => row.path),
        [uploaded.path],
      );
      return true;
    },
  );
  assert.equal(r.importing, false);
  await sync(f);
  assert.equal(r.error, null);
  assert.ok(f.data.has("photo-1"));
});

test("unverifiable historical gallery registration keeps originals without blocking new uploads", async (t) => {
  const f = await galleryFixture(t),
    r = f.replica;
  await f.enable();
  await sync(f);
  const item = await f.store.galleryAsset(r.scope, f.volume.id, "photo-1");
  item.registered = false;
  await f.store.putGalleryAsset(r.scope, f.volume.id, item);
  f.daemon.engine.store.db.exec(
    "DELETE FROM gallery_members; DELETE FROM gallery_assets;",
  );
  fs.rmSync(path.join(f.volume.path, item.resources[0].path));
  await f.daemon.engine.cycle();
  f.assets.push({
    id: "photo-new",
    filename: "new.jpg",
    creationTime: 1750000002000,
  });
  f.data.set("photo-new", Buffer.from("new original"));
  await r.sync(true);
  assert.equal(r.error, null);
  assert.equal(
    (await f.store.galleryAsset(r.scope, f.volume.id, "photo-new")).state,
    "accepted",
  );
  assert.ok(
    (await f.store.galleryAsset(r.scope, f.volume.id, "photo-1"))
      .registrationIssue,
  );
  assert.ok(f.data.has("photo-1"));
});

test("an incoming change keeps a local edit that the size and mtime cache cannot see", async (t) => {
  const f = await fixture(t),
    r = f.replica;
  fs.writeFileSync(path.join(f.volume.path, "note.txt"), "hub v1");
  await f.daemon.engine.cycle();
  await r.select(f.volume);
  await sync(f);
  r.force = false;
  const stat = f.files.stat;
  f.files.stat = async (file) => {
    const value = await stat(file);
    return value && { ...value, mtime: 1 };
  };
  const target = f.files.work(r.scope, f.volume.id, "note.txt");
  await r.localHash(target);
  fs.writeFileSync(target, "HUB V1");
  fs.writeFileSync(path.join(f.volume.path, "note.txt"), "hub v2 is longer");
  await f.daemon.engine.cycle();
  await r
    .pull(await f.store.folder(r.scope, f.volume.id))
    .catch((error) => assert.match(error.message, /Local changes are waiting/));
  const conflict = fs
    .readdirSync(path.dirname(target))
    .find((name) => name.startsWith("note.txt.conflict-mobile-"));
  assert.ok(conflict, "the hidden local edit is kept as a conflict copy");
  assert.equal(
    fs.readFileSync(path.join(path.dirname(target), conflict), "utf8"),
    "HUB V1",
  );
});

test("a remote deletion keeps a local edit that the size and mtime cache cannot see", async (t) => {
  const f = await fixture(t),
    r = f.replica;
  fs.writeFileSync(path.join(f.volume.path, "note.txt"), "hub v1");
  await f.daemon.engine.cycle();
  await r.select(f.volume);
  await sync(f);
  r.force = false;
  const stat = f.files.stat;
  f.files.stat = async (file) => {
    const value = await stat(file);
    return value && { ...value, mtime: 1 };
  };
  const target = f.files.work(r.scope, f.volume.id, "note.txt");
  await r.localHash(target);
  fs.writeFileSync(target, "HUB V1");
  fs.rmSync(path.join(f.volume.path, "note.txt"));
  await f.daemon.engine.cycle();
  await r
    .pull(await f.store.folder(r.scope, f.volume.id))
    .catch((error) => assert.match(error.message, /Local changes are waiting/));
  assert.equal(
    fs.readFileSync(target, "utf8"),
    "HUB V1",
    "the hidden local edit stays at its path",
  );
  assert.equal(
    fs.readdirSync(path.dirname(target)).some((name) => name.startsWith("note.txt.conflict-mobile-")),
    false,
  );
});

test("an initial snapshot resumes its lease and position after a yielded turn", async (t) => {
  const f = await fixture(t),
    r = f.replica;
  for (const name of ["a.txt", "b.txt"])
    fs.writeFileSync(path.join(f.volume.path, name), `hub ${name}`);
  await f.daemon.engine.cycle();
  await r.select(f.volume);
  await sync(f);
  for (const name of ["c.txt", "d.txt", "e.txt"])
    fs.writeFileSync(path.join(f.volume.path, name), `hub ${name}`);
  await f.daemon.engine.cycle();
  await f.store.resetCursor(r.scope, f.volume.id);
  const calls = [];
  const api = r.client.api.bind(r.client);
  r.client.api = (route, ...rest) => {
    calls.push(route);
    return api(route, ...rest);
  };
  const check = r.checkTransferTurn.bind(r);
  let transfers = 0;
  r.checkTransferTurn = () => {
    if (++transfers === 2)
      throw Object.assign(new Error("Continuing next turn"), { code: "SYNC_YIELD" });
    return check();
  };
  await assert.rejects(
    r.pull(await f.store.folder(r.scope, f.volume.id)),
    (error) => error.code === "SYNC_YIELD",
  );
  const saved = await f.store.snapshotCursor(r.scope, f.volume.id);
  assert.ok(saved?.session);
  const resumedAt = calls.length;
  await r.pull(await f.store.folder(r.scope, f.volume.id));
  const snapshots = calls.slice(resumedAt).filter((route) => route.startsWith("/v1/snapshot?"));
  assert.match(snapshots[0], new RegExp(`session=${saved.session}`));
  assert.equal(calls.filter((route) => /\/v1\/changes\?.*after=0/.test(route)).length, 1);
  for (const name of ["a.txt", "b.txt", "c.txt", "d.txt", "e.txt"])
    assert.equal(fs.readFileSync(f.files.work(r.scope, f.volume.id, name), "utf8"), `hub ${name}`);
  assert.equal(await f.store.snapshotCursor(r.scope, f.volume.id), null);
  await f.store.saveSnapshotCursor(r.scope, f.volume.id, saved);
  await f.store.resetCursor(r.scope, f.volume.id);
  assert.equal(await f.store.snapshotCursor(r.scope, f.volume.id), null);
});

test("a resumed snapshot never rolls back an edit this phone pushed between turns", async (t) => {
  const f = await fixture(t),
    r = f.replica;
  fs.writeFileSync(path.join(f.volume.path, "a.txt"), "hub a");
  await f.daemon.engine.cycle();
  await r.select(f.volume);
  await sync(f);
  for (const name of ["c.txt", "d.txt"])
    fs.writeFileSync(path.join(f.volume.path, name), `hub ${name}`);
  await f.daemon.engine.cycle();
  await f.store.resetCursor(r.scope, f.volume.id);
  const check = r.checkTransferTurn.bind(r);
  let transfers = 0;
  r.checkTransferTurn = () => {
    if (++transfers === 2)
      throw Object.assign(new Error("Continuing next turn"), { code: "SYNC_YIELD" });
    return check();
  };
  await assert.rejects(
    r.pull(await f.store.folder(r.scope, f.volume.id)),
    (error) => error.code === "SYNC_YIELD",
  );
  const target = f.files.work(r.scope, f.volume.id, "a.txt");
  fs.writeFileSync(target, "phone edit");
  const folder = await f.store.folder(r.scope, f.volume.id);
  await r.scan(folder);
  await r.push(folder);
  await r.pull(await f.store.folder(r.scope, f.volume.id));
  assert.equal(fs.readFileSync(target, "utf8"), "phone edit");
  assert.equal(fs.readFileSync(f.files.work(r.scope, f.volume.id, "d.txt"), "utf8"), "hub d.txt");
  await r.pull(await f.store.folder(r.scope, f.volume.id));
  assert.equal(fs.readFileSync(target, "utf8"), "phone edit");
});

test("an interrupted initial snapshot keeps its lease while a failed one drops its saved position", async (t) => {
  const f = await fixture(t),
    r = f.replica;
  await r.select(f.volume);
  await sync(f);
  for (const name of ["c.txt", "d.txt"])
    fs.writeFileSync(path.join(f.volume.path, name), `hub ${name}`);
  await f.daemon.engine.cycle();
  await f.store.resetCursor(r.scope, f.volume.id);
  const released = [];
  const api = r.interactiveClient.api.bind(r.interactiveClient);
  r.interactiveClient.api = (route, body, ...rest) => {
    if (route === "/v1/snapshot-release") released.push(body.session);
    return api(route, body, ...rest);
  };
  const check = r.checkTransferTurn.bind(r);
  let failure = null;
  r.checkTransferTurn = () => {
    const error = failure;
    failure = null;
    if (error) throw error;
    return check();
  };
  failure = Object.assign(new Error("Cannot reach the hub"), { code: "HUB_UNREACHABLE" });
  await assert.rejects(
    r.pull(await f.store.folder(r.scope, f.volume.id)),
    (error) => error.code === "HUB_UNREACHABLE",
  );
  const saved = await f.store.snapshotCursor(r.scope, f.volume.id);
  assert.ok(saved?.session);
  assert.deepEqual(released, []);
  const page = r.client.api;
  r.client.api = (route, ...rest) => {
    if (route.startsWith("/v1/snapshot?") && route.includes("session="))
      return Promise.reject(new Error("Disk failure"));
    return page(route, ...rest);
  };
  await assert.rejects(r.pull(await f.store.folder(r.scope, f.volume.id)), /Disk failure/);
  r.client.api = page;
  assert.equal(await f.store.snapshotCursor(r.scope, f.volume.id), null);
  assert.deepEqual(released, [saved.session]);
});

test("a snapshot whose listing finished drops its saved position before deferred rows apply", async (t) => {
  const f = await fixture(t),
    r = f.replica;
  fs.mkdirSync(path.join(f.volume.path, "a-dir"));
  fs.writeFileSync(path.join(f.volume.path, "a-dir", "x.txt"), "x");
  await f.daemon.engine.cycle();
  await r.select(f.volume);
  await sync(f);
  fs.rmSync(path.join(f.volume.path, "a-dir"), { recursive: true, maxRetries: 10, retryDelay: 100 });
  fs.writeFileSync(path.join(f.volume.path, "b.txt"), "hub b.txt");
  await f.daemon.engine.cycle();
  await f.store.resetCursor(r.scope, f.volume.id);
  await f.store.saveSnapshotCursor(r.scope, f.volume.id, { session: "stale", after: "", through: 0 });
  const apply = r.apply.bind(r);
  let yielded = false;
  r.apply = async (row, ...rest) => {
    if (row.path === "a-dir" && !yielded) {
      yielded = true;
      throw Object.assign(new Error("Continuing next turn"), { code: "SYNC_YIELD" });
    }
    return apply(row, ...rest);
  };
  await assert.rejects(
    r.pull(await f.store.folder(r.scope, f.volume.id)),
    (error) => error.code === "SYNC_YIELD",
  );
  assert.equal(await f.store.snapshotCursor(r.scope, f.volume.id), null);
  await r.pull(await f.store.folder(r.scope, f.volume.id));
  assert.equal(fs.existsSync(f.files.work(r.scope, f.volume.id, "a-dir")), false);
});

test("resuming a snapshot twice keeps one copy of each deferred directory deletion", async (t) => {
  const f = await fixture(t),
    r = f.replica;
  fs.mkdirSync(path.join(f.volume.path, "a-dir"));
  fs.writeFileSync(path.join(f.volume.path, "a-dir", "x.txt"), "x");
  await f.daemon.engine.cycle();
  await r.select(f.volume);
  await sync(f);
  fs.rmSync(path.join(f.volume.path, "a-dir"), { recursive: true, maxRetries: 10, retryDelay: 100 });
  for (const name of ["b.txt", "c.txt"])
    fs.writeFileSync(path.join(f.volume.path, name), `hub ${name}`);
  await f.daemon.engine.cycle();
  await f.store.resetCursor(r.scope, f.volume.id);
  const check = r.checkTransferTurn.bind(r);
  let transfers = 0;
  r.checkTransferTurn = () => {
    if ([2, 3].includes(++transfers))
      throw Object.assign(new Error("Continuing next turn"), { code: "SYNC_YIELD" });
    return check();
  };
  for (let turn = 0; turn < 2; turn++)
    await assert.rejects(
      r.pull(await f.store.folder(r.scope, f.volume.id)),
      (error) => error.code === "SYNC_YIELD",
    );
  const saved = await f.store.snapshotCursor(r.scope, f.volume.id);
  assert.deepEqual(saved.directoryDeletes.map((row) => row.path), ["a-dir"]);
  await r.pull(await f.store.folder(r.scope, f.volume.id));
  assert.equal(fs.existsSync(f.files.work(r.scope, f.volume.id, "a-dir")), false);
  assert.equal(fs.readFileSync(f.files.work(r.scope, f.volume.id, "c.txt"), "utf8"), "hub c.txt");
});

test("restarting an initial snapshot reuses verified local files and still preserves new edits", async (t) => {
  const f = await fixture(t),
    r = f.replica;
  fs.writeFileSync(
    path.join(f.volume.path, "large.bin"),
    Buffer.alloc(2 * 1024 * 1024, 7),
  );
  await f.daemon.engine.cycle();
  await r.select(f.volume);
  await sync(f);
  r.force = false;
  const stat = f.files.stat;
  f.files.stat = async (file) => {
    const value = await stat(file);
    return value && { ...value, mtime: fs.statSync(file).mtimeMs };
  };
  const target = f.files.work(r.scope, f.volume.id, "large.bin");
  await r.localHash(target);
  const originalHash = f.files.hash;
  let rereads = 0;
  f.files.hash = async (file) => {
    if (file === target) rereads++;
    return originalHash(file);
  };
  await f.store.resetCursor(r.scope, f.volume.id);
  await r.pull(await f.store.folder(r.scope, f.volume.id));
  assert.equal(
    rereads,
    0,
    "replayed snapshot must reuse unchanged local verification",
  );
  fs.writeFileSync(target, "new unsynchronized edit");
  await f.store.resetCursor(r.scope, f.volume.id);
  await assert.rejects(
    r.pull(await f.store.folder(r.scope, f.volume.id)),
    /Local changes are waiting/,
  );
  assert.ok(rereads > 0, "changed local content must be checked");
  const files = fs.readdirSync(path.dirname(target));
  const conflict = files.find((name) =>
    name.startsWith("large.bin.conflict-mobile-"),
  );
  assert.ok(conflict);
  assert.equal(
    fs.readFileSync(path.join(path.dirname(target), conflict), "utf8"),
    "new unsynchronized edit",
  );
});

function syncService(replica, options = {}) {
  const state = { visible: true, starts: 0, stops: 0 };
  replica.transfer = new TransferSession({
    visible: () => state.visible,
    start: async () => { state.starts++; await options.start?.(); },
    stop: async () => { state.stops++; },
    update: async () => {},
  });
  state.background = () => {
    state.visible = false;
    if (shouldStopSync('background', replica.transfer.active || replica.transfer.pending)) replica.stop();
  };
  return state;
}

test('ordinary initial downloads retain the Android service across screen-off and continuation turns', async (t) => {
  const f = await fixture(t), r = f.replica;
  const content = crypto.randomBytes(CHUNK * 2 + 11);
  fs.writeFileSync(path.join(f.volume.path, 'remote.bin'), content);
  await f.daemon.engine.cycle();
  await r.select(f.volume);
  const service = syncService(r);
  let writes = 0, yielded = false;
  const write = f.files.write;
  f.files.write = async (...args) => {
    assert.equal(r.transfer.active, true);
    if (++writes === 1) service.background();
    return write(...args);
  };
  const check = r.checkTransferTurn.bind(r);
  r.checkTransferTurn = () => {
    if (writes && !yielded) {
      yielded = true;
      throw Object.assign(new Error('Next turn'), { code: 'SYNC_YIELD' });
    }
    check();
  };
  await sync(f);
  assert.equal(yielded, true);
  assert.equal(service.visible, false);
  assert.equal(service.starts, 1);
  assert.equal(service.stops, 1);
  assert.equal(r.transfer.active, false);
  assert.deepEqual(fs.readFileSync(f.files.work(r.scope, f.volume.id, 'remote.bin')), content);
  assert.ok((await f.store.folder(r.scope, f.volume.id)).completed);
});

test('pausing a screen-off download releases its service and later resumes the verified copy', async (t) => {
  const f = await fixture(t), r = f.replica;
  const content = crypto.randomBytes(CHUNK + 11);
  fs.writeFileSync(path.join(f.volume.path, 'remote.bin'), content);
  await f.daemon.engine.cycle();
  await r.select(f.volume);
  const service = syncService(r);
  const write = f.files.write;
  let interrupted = false;
  f.files.write = async (...args) => {
    await write(...args);
    if (!interrupted) {
      interrupted = true;
      service.background();
      await r.pause(true);
    }
  };
  await r.sync();
  assert.equal(r.paused, true);
  assert.equal(service.stops, 1);
  assert.equal(r.transfer.active, false);
  service.visible = true;
  await r.pause(false);
  await sync(f);
  assert.equal(service.starts, 2);
  assert.equal(service.stops, 2);
  assert.deepEqual(fs.readFileSync(f.files.work(r.scope, f.volume.id, 'remote.bin')), content);
});

test('service refusal is reported before transfers and a foreground retry can recover', async (t) => {
  const f = await fixture(t), r = f.replica;
  fs.writeFileSync(path.join(f.volume.path, 'remote.bin'), crypto.randomBytes(CHUNK + 3));
  await f.daemon.engine.cycle();
  await r.select(f.volume);
  let refuse = true;
  const service = syncService(r, { start: async () => { if (refuse) throw new Error('Background service unavailable'); } });
  await r.sync();
  assert.match(r.error, /Background service unavailable/);
  assert.doesNotMatch(r.error, /Could not sync/, "a refusal ends the cycle instead of failing every file");
  assert.equal(service.starts, 1, "and it is asked once");
  assert.equal(r.transfer.active, false);
  assert.equal(service.stops, 0);
  refuse = false;
  await sync(f);
  assert.equal(service.starts, 2);
  assert.equal(service.stops, 1);
  f.offline();
  await r.sync();
  assert.ok(r.error);
  assert.equal(service.starts, 2, "a cycle whose refresh fails never starts the service");
  assert.equal(service.stops, 1);
  assert.equal(r.transfer.active, false);
});

test('paused and OS-background synchronization do not start a foreground service', async (t) => {
  const f = await fixture(t), r = f.replica;
  await r.select(f.volume);
  const service = syncService(r);
  await r.pause(true);
  await r.sync();
  assert.equal(service.starts, 0);
  await r.pause(false);
  service.visible = false;
  await sync(f);
  assert.equal(service.starts, 0);
  assert.equal(service.stops, 0);
});

test('ordinary uploads keep the transfer service when the screen turns off', async (t) => {
  const f = await fixture(t), r = f.replica;
  await r.select(f.volume);
  const content = crypto.randomBytes(CHUNK + 3);
  const target = f.files.work(r.scope, f.volume.id, 'document.bin');
  fs.writeFileSync(target, content);
  const service = syncService(r);
  const read = f.files.read;
  let reads = 0;
  f.files.read = async (...args) => {
    assert.equal(r.transfer.active, true);
    if (++reads === 1) service.background();
    return read(...args);
  };
  await sync(f);
  assert.ok(reads > 0);
  assert.equal(service.starts, 1);
  assert.equal(service.stops, 1);
  assert.deepEqual(fs.readFileSync(path.join(f.volume.path, 'document.bin')), content);
});

test("photo export storage failures remain local to uploads across cold starts and do not block shared downloads", async (t) => {
  const f = await galleryFixture(t), { replica: r, store, volume } = f;
  await f.enable();
  f.assets.push({ id: "photo-2", filename: "second.jpg", creationTime: 1750000000000 });
  let attempts = 0;
  f.media.export = async () => {
    attempts++;
    throw new Error("Call to function 'ArcaNetwork.exportGalleryAsset' has been rejected: Not enough storage for temporary photo transfer");
  };
  await r.sync();
  assert.equal(attempts, 1);
  assert.equal(r.moreGalleryWork, false);
  assert.equal(r.error, null);
  const issue = (await store.gallery(r.scope, volume.id)).issue;
  assert.match(issue, /Not enough storage/);
  await store.issue(r.scope, volume.id, issue);
  await r.load();
  fs.writeFileSync(path.join(volume.path, "another-device.txt"), "shared data");
  await f.daemon.engine.cycle();
  await sync(f);
  assert.equal(r.error, null);
  assert.equal((await store.folder(r.scope, volume.id)).issue, null);
  const latestIssue = (await store.gallery(r.scope, volume.id)).issue;
  assert.match(latestIssue, /Not enough storage/);
  const stale = await store.gallery(r.scope, volume.id);
  await store.setGallery(r.scope, volume.id, {
    ...stale,
    issue: "The selected album is unavailable. Choose an accessible album in Photo uploads.",
  });
  await r.load();
  await r.sync();
  const current = (await store.gallery(r.scope, volume.id)).issue;
  assert.match(current, /Not enough storage/);
  assert.doesNotMatch(current, /album is unavailable/);
  assert.equal(fs.readFileSync(f.files.work(r.scope, volume.id, "another-device.txt"), "utf8"), "shared data");
});

test("mobile pulls a large folder without reloading its full index for each file", async (t) => {
  const f = await fixture(t);
  for (let i = 0; i < 96; i++)
    fs.writeFileSync(path.join(f.volume.path, `photo-${i}.jpg`), `photo ${i}`);
  await f.daemon.engine.cycle();
  await f.client.refresh();
  await f.replica.select(f.client.state().catalog.volumes[0]);
  await sync(f);
  const rows = f.store.rows.bind(f.store);
  let reads = 0, repeatedWrites = 0;
  const journal = f.store.journal.bind(f.store);
  f.store.journal = async (...args) => {
    if (!args[1].directory && !args[1].deleted) repeatedWrites++;
    return journal(...args);
  };
  const paths = f.store.paths.bind(f.store);
  f.store.rows = async (...args) => { reads++; return rows(...args); };
  f.store.paths = async (...args) => { reads++; return paths(...args); };
  await f.store.resetCursor(f.replica.scope, f.volume.id);
  f.replica.aliasIndexes.clear();
  await f.replica.pull(await f.store.folder(f.replica.scope, f.volume.id));
  assert.equal(reads, 1, "read the local alias index once per pull, not once per file");
  assert.equal(repeatedWrites, 0, "unchanged verified rows need no new write journal");
  for (let i = 0; i < 96; i++)
    assert.equal(fs.readFileSync(f.files.work(f.replica.scope, f.volume.id, `photo-${i}.jpg`), "utf8"), `photo ${i}`);
  assert.equal((await f.store.folder(f.replica.scope, f.volume.id)).initialized, 1);
});

test("mobile keeps each synchronized file once and objects only while a transfer needs them", async (t) => {
  const f = await fixture(t);
  const { replica, volume, files, store, daemon } = f;
  const objects = () =>
    fs.existsSync(files.parent(files.object(replica.scope, "0".repeat(64))))
      ? fs.readdirSync(files.parent(files.object(replica.scope, "0".repeat(64))))
      : [];
  fs.writeFileSync(path.join(volume.path, "photo.jpg"), crypto.randomBytes(4096));
  fs.writeFileSync(path.join(volume.path, "same.jpg"), fs.readFileSync(path.join(volume.path, "photo.jpg")));
  await daemon.engine.cycle();
  await f.client.refresh();
  await replica.select(f.client.state().catalog.volumes[0]);
  await sync(f);
  assert.equal(
    await files.hash(files.work(replica.scope, volume.id, "photo.jpg")),
    await files.hash(path.join(volume.path, "photo.jpg")),
  );
  assert.ok(fs.existsSync(files.work(replica.scope, volume.id, "same.jpg")));
  assert.deepEqual(objects(), [], "downloaded files are not kept a second time as objects");
  const leftover = crypto.randomBytes(1024);
  const stale = crypto.createHash("sha256").update(leftover).digest("hex");
  fs.writeFileSync(files.object(replica.scope, stale), leftover);
  fs.writeFileSync(files.work(replica.scope, volume.id, "local.bin"), crypto.randomBytes(2048));
  const hold = f.stall;
  let captured = null;
  hold((url, options) => {
    if (options.method === "PUT") {
      captured = objects();
      throw new TypeError("Network request failed");
    }
    return fetch(url.replace("https://fixture.invalid", `http://127.0.0.1:${daemon.port}`), options);
  });
  replica.retryDelay = () => 1;
  await replica.sync();
  const pendingHash = (await store.pending(replica.scope, volume.id)).find((op) => op.path === "local.bin")?.hash;
  assert.ok(pendingHash, "the local edit waits for the hub");
  assert.ok(captured.includes(pendingHash), "an upload in flight keeps its captured object");
  hold(null);
  await sync(f);
  assert.ok(daemon.engine.store.current(volume.id, "local.bin"));
  assert.deepEqual(objects(), [], "accepted uploads and unreferenced leftovers are collected");
});

test("a folder that fails still lets the cycle free objects no transfer needs", async (t) => {
  const f = await fixture(t);
  const { replica, volume, files, daemon } = f;
  fs.writeFileSync(path.join(volume.path, "a.txt"), "a");
  await daemon.engine.cycle();
  await f.client.refresh();
  await replica.select(f.client.state().catalog.volumes[0]);
  await sync(f);
  const leftover = files.object(replica.scope, "b".repeat(64));
  fs.writeFileSync(leftover, "stale duplicate");
  const walk = files.walk;
  files.walk = async function* (root, ...rest) {
    if (root.startsWith(files.folder(replica.scope, volume.id))) throw new Error("disk error");
    yield* walk.call(this, root, ...rest);
  };
  try {
    await replica.sync(true);
  } finally {
    files.walk = walk;
  }
  assert.match(replica.error || "", /disk error/);
  assert.equal(fs.existsSync(leftover), false);
});

test("the phone index tells synced files from ones imported and not yet synced", async (t) => {
  const f = await fixture(t);
  const { replica, volume, daemon } = f;
  fs.writeFileSync(path.join(volume.path, "synced.jpg"), "synced photo");
  await daemon.engine.cycle();
  await f.client.refresh();
  await replica.select(f.client.state().catalog.volumes[0]);
  await sync(f);
  let known = await f.store.knownFiles(replica.scope, volume.id);
  assert.ok(known.has("synced.jpg"));
  assert.ok(Number.isSafeInteger(known.get("synced.jpg").rev), "the phone index carries the revision");
  assert.match(known.get("synced.jpg").hash, /^[0-9a-f]{64}$/, "and the hash");
  assert.equal(known.get("synced.jpg").size, "synced photo".length, "and the accepted size");
  const source = path.join(f.root, "imported.jpg");
  fs.writeFileSync(source, "imported photo");
  await replica.importFile(volume.id, "imported.jpg", source);
  known = await f.store.knownFiles(replica.scope, volume.id);
  assert.equal(known.has("imported.jpg"), false, "an imported file has no row until it is pushed");
  await sync(f);
  known = await f.store.knownFiles(replica.scope, volume.id);
  assert.ok(known.has("imported.jpg"), "after the push it is a known file");
});

test("applying a downloaded file moves the verified object instead of keeping two copies", async (t) => {
  const f = await fixture(t);
  const { replica, volume, daemon, files } = f;
  fs.writeFileSync(path.join(volume.path, "unique.bin"), "only one row needs these bytes");
  await daemon.engine.cycle();
  await f.client.refresh();
  await replica.select(f.client.state().catalog.volumes[0]);
  const copies = [];
  const copy = files.copy;
  files.copy = async (from, to) => {
    copies.push(from);
    return copy.call(files, from, to);
  };
  let objectAtReplace = null;
  const replace = files.replace;
  files.replace = async (from, to) => {
    if (to.endsWith("unique.bin")) {
      const hash = crypto.createHash("sha256").update("only one row needs these bytes").digest("hex");
      objectAtReplace = fs.existsSync(files.object(replica.scope, hash));
    }
    return replace.call(files, from, to);
  };
  await sync(f);
  files.copy = copy;
  files.replace = replace;
  assert.equal(fs.readFileSync(files.work(replica.scope, volume.id, "unique.bin"), "utf8"), "only one row needs these bytes");
  assert.equal(objectAtReplace, false, "the object was moved into place, so one copy exists while applying");
  assert.deepEqual(copies.filter((from) => from.includes(`${path.sep}objects${path.sep}`)), []);
});

test("a file edited after it was placed is not used as the source for a later identical row", async (t) => {
  const f = await fixture(t);
  const { replica, volume, daemon, files } = f;
  const same = "bytes shared by two files";
  const hash = crypto.createHash("sha256").update(same).digest("hex");
  fs.writeFileSync(path.join(volume.path, "a-first.txt"), same);
  fs.writeFileSync(path.join(volume.path, "z-later.txt"), same);
  for (let i = 0; i < 260; i++)
    fs.writeFileSync(path.join(volume.path, `m-${String(i).padStart(3, "0")}.txt`), `filler ${i}`);
  await daemon.engine.cycle();
  await f.client.refresh();
  await replica.select(f.client.state().catalog.volumes[0]);
  const api = f.client.api;
  f.client.api = async (route, ...args) => {
    if (route.startsWith("/v1/snapshot") && route.includes("after="))
      fs.writeFileSync(files.work(replica.scope, volume.id, "a-first.txt"), "edited on the phone");
    return api.call(f.client, route, ...args);
  };
  await sync(f);
  f.client.api = api;
  assert.equal(fs.readFileSync(files.work(replica.scope, volume.id, "z-later.txt"), "utf8"), same);
  assert.equal(f.requests.filter((route) => route === `/v1/blobs/${hash}`).length, 2, "the edited copy is never taken for the shared bytes");
});

test("moving a verified object survives a leftover temporary file and a crash before it is replaced", async (t) => {
  const f = await fixture(t);
  const { replica, volume, daemon, files } = f;
  const text = "bytes that must reach the folder";
  const hash = crypto.createHash("sha256").update(text).digest("hex");
  fs.writeFileSync(path.join(volume.path, "survivor.bin"), text);
  await daemon.engine.cycle();
  await f.client.refresh();
  await replica.select(f.client.state().catalog.volumes[0]);
  const move = files.move;
  files.move = async (from, to) => {
    if (fs.existsSync(to)) throw new Error("DestinationAlreadyExists");
    return move.call(files, from, to);
  };
  const folder = files.folder(replica.scope, volume.id);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, `.arca-transfer-${hash}`), "stale half file");
  const replace = files.replace;
  let crashes = 1;
  files.replace = async (from, to) => {
    if (to.endsWith("survivor.bin") && crashes-- > 0) throw new Error("killed before replace");
    return replace.call(files, from, to);
  };
  await replica.sync();
  assert.match(replica.error || "", /killed before replace/);
  await sync(f);
  files.move = move;
  files.replace = replace;
  assert.equal(fs.readFileSync(files.work(replica.scope, volume.id, "survivor.bin"), "utf8"), text);
});

test("a change queued while applying keeps its object out of the move", async (t) => {
  const f = await fixture(t);
  const { replica, volume, daemon, files } = f;
  fs.writeFileSync(path.join(volume.path, "seed.txt"), "seed");
  await daemon.engine.cycle();
  await f.client.refresh();
  await replica.select(f.client.state().catalog.volumes[0]);
  await sync(f);
  const local = path.join(f.root, "edited.txt");
  fs.writeFileSync(local, "queued bytes");
  const hash = crypto.createHash("sha256").update("queued bytes").digest("hex");
  replica.pulling = { retained: new Set(), placed: new Map() };
  await replica.snapshotLocal(volume.id, "edited.txt", local, 0);
  assert.ok(replica.pulling.retained.has(hash), "a hash queued during the pull is never moved away");
  replica.pulling = null;
});

test("changes-feed rows are moved into place too", async (t) => {
  const f = await fixture(t);
  const { replica, volume, daemon, files } = f;
  fs.writeFileSync(path.join(volume.path, "first.txt"), "first");
  await daemon.engine.cycle();
  await f.client.refresh();
  await replica.select(f.client.state().catalog.volumes[0]);
  await sync(f);
  const text = "arrives through the changes feed";
  const hash = crypto.createHash("sha256").update(text).digest("hex");
  fs.writeFileSync(path.join(volume.path, "later.bin"), text);
  await daemon.engine.cycle();
  let objectAtReplace = null;
  const replace = files.replace;
  files.replace = async (from, to) => {
    if (to.endsWith("later.bin")) objectAtReplace = fs.existsSync(files.object(replica.scope, hash));
    return replace.call(files, from, to);
  };
  await sync(f);
  files.replace = replace;
  assert.equal(fs.readFileSync(files.work(replica.scope, volume.id, "later.bin"), "utf8"), text);
  assert.equal(objectAtReplace, false);
});

for (const [name, names] of [
  ["in one snapshot page", ["a-first.txt", "a-second.txt"]],
  ["across snapshot pages after the first copy moved into place", ["a-first.txt", "z-later.txt"]],
]) {
  test(`identical files materialize from one download ${name}`, async (t) => {
    const f = await fixture(t);
    const { replica, volume, daemon, files } = f;
    const same = "identical bytes in two folders";
    const hash = crypto.createHash("sha256").update(same).digest("hex");
    for (const file of names) fs.writeFileSync(path.join(volume.path, file), same);
    for (let i = 0; i < 260; i++)
      fs.writeFileSync(path.join(volume.path, `m-${String(i).padStart(3, "0")}.txt`), `filler ${i}`);
    await daemon.engine.cycle();
    await f.client.refresh();
    await replica.select(f.client.state().catalog.volumes[0]);
    await sync(f);
    for (const file of names)
      assert.equal(fs.readFileSync(files.work(replica.scope, volume.id, file), "utf8"), same, file);
    assert.equal(f.requests.filter((route) => route === `/v1/blobs/${hash}`).length, 1, "the shared bytes came from the hub once");
  });
}

test("offline file detail puts the phone's own row first when the saved history lacks it or is older", async (t) => {
  const f = await fixture(t);
  const { replica, volume, daemon } = f;
  fs.writeFileSync(path.join(volume.path, "newer.txt"), "one");
  await daemon.engine.cycle();
  await f.client.refresh();
  await replica.select(f.client.state().catalog.volumes[0]);
  await sync(f);
  const first = (await f.store.current(replica.scope, volume.id, "newer.txt")).rev;
  fs.writeFileSync(path.join(volume.path, "newer.txt"), "two");
  fs.writeFileSync(path.join(volume.path, "outside.txt"), "new file");
  await daemon.engine.cycle();
  await sync(f);
  f.offline();
  const entry = (name) => ({ path: name, size: 3, mtime: Date.UTC(2026, 8, 30, 10) });
  const history = (name) =>
    replica.remoteView(`/v1/history?volume=${volume.id}&path=${name}&limit=50`);
  const outside = await history("outside.txt");
  assert.equal(outside.offline, true);
  assert.deepEqual(outside.versions, [], "the saved window never saw this file");
  const outsideRow = await f.store.current(replica.scope, volume.id, "outside.txt");
  const led = offlineFileHistory(outside, outsideRow, entry("outside.txt"));
  assert.equal(led.versions[0].local, true);
  assert.equal(led.versions[0].rev, outsideRow.rev);
  assert.equal(led.currentRev, outsideRow.rev, "the local revision is the current one");
  const older = await history("newer.txt");
  assert.equal(older.versions[0].rev, first, "the saved window stops at the first revision");
  const newerRow = await f.store.current(replica.scope, volume.id, "newer.txt");
  assert.ok(newerRow.rev > first, "the phone applied the second revision");
  const newer = offlineFileHistory(older, newerRow, entry("newer.txt"));
  assert.deepEqual(newer.versions.map((row) => row.rev), [newerRow.rev, first], "a newer local revision leads the saved window");
  assert.equal(newer.versions[0].local, true);
  assert.equal(newer.currentRev, newerRow.rev);
});

test("mobile relists a folder when a directory appears or disappears or a name changes only in case", async (t) => {
  const f = await fixture(t);
  const { replica, volume, daemon } = f;
  fs.writeFileSync(path.join(volume.path, "one.txt"), "1");
  await daemon.engine.cycle();
  await f.client.refresh();
  await replica.select(f.client.state().catalog.volumes[0]);
  await sync(f);
  let seen = replica.folderChanges.get(volume.id);
  fs.mkdirSync(path.join(volume.path, "album"));
  await daemon.engine.cycle();
  await sync(f);
  assert.ok(replica.folderChanges.get(volume.id) > seen, "a new directory relists");
  seen = replica.folderChanges.get(volume.id);
  fs.rmdirSync(path.join(volume.path, "album"));
  await daemon.engine.cycle();
  await sync(f);
  assert.ok(replica.folderChanges.get(volume.id) > seen, "a removed directory relists");
  seen = replica.folderChanges.get(volume.id);
  fs.renameSync(path.join(volume.path, "one.txt"), path.join(volume.path, "tmp-one.txt"));
  fs.renameSync(path.join(volume.path, "tmp-one.txt"), path.join(volume.path, "ONE.txt"));
  await daemon.engine.cycle();
  await sync(f);
  assert.ok(replica.folderChanges.get(volume.id) > seen, "a case-only rename relists");
  assert.ok(fs.readdirSync(replica.files.folder(replica.scope, volume.id)).includes("ONE.txt"));
});

test("mobile counts a folder's applied changes so views relist only when its files changed", async (t) => {
  const f = await fixture(t);
  const { replica, volume, daemon } = f;
  fs.writeFileSync(path.join(volume.path, "one.txt"), "1");
  await daemon.engine.cycle();
  await f.client.refresh();
  await replica.select(f.client.state().catalog.volumes[0]);
  await sync(f);
  const first = replica.folderChanges.get(volume.id);
  assert.ok(first > 0);
  await sync(f);
  assert.equal(replica.folderChanges.get(volume.id), first, "an idle cycle changes nothing");
  fs.renameSync(path.join(volume.path, "one.txt"), path.join(volume.path, "two.txt"));
  await daemon.engine.cycle();
  await sync(f);
  assert.ok(replica.folderChanges.get(volume.id) > first, "a remote rename relists");
});

const twoPhotos = [
  { id: "photo-1", filename: "IMG_1234.HEIC", creationTime: 1750000000000, modificationTime: 1 },
  { id: "photo-2", filename: "IMG_5678.HEIC", creationTime: 1750000001000, modificationTime: 1 },
];
const listed = (dir) =>
  fs.existsSync(dir)
    ? fs.readdirSync(dir, { recursive: true }).map((name) => String(name))
    : [];

test("a photo deleted from the library before it uploads leaves the pending counts, is never retried and touches no hub copy", async (t) => {
  const f = await galleryFixture(t, twoPhotos.map((a) => ({ ...a })));
  const { replica: r, store, volume } = f;
  f.media.exists = async (id) => f.data.has(id);
  const routes = [];
  const api = f.client.api.bind(f.client);
  f.client.api = (route, body, options) => {
    routes.push(route);
    return api(route, body, options);
  };
  f.data.delete("photo-1");
  await f.enable();
  await r.sync();
  const gone = await store.galleryAsset(r.scope, volume.id, "photo-1");
  assert.equal(gone.state, "unavailable");
  assert.equal(gone.issue, null);
  const summary = await store.gallerySummary(r.scope, volume.id);
  assert.equal(summary.pending, 0);
  assert.equal(summary.failed, 0);
  assert.equal(summary.accepted, 1, "the other photo still uploads in the same run");
  assert.equal((await store.gallery(r.scope, volume.id)).issue, null, "no failure is left on the album");
  assert.equal((await store.galleryPreview(r.scope, volume.id, false)).length, 0, "the Pending uploads row is empty");
  assert.equal(listed(volume.path).some((name) => name.includes("IMG_1234")), false, "nothing of it reached the hub");
  assert.equal(listed(volume.path).some((name) => name.includes("IMG_5678")), true);
  const attempts = f.exports.filter((id) => id === "photo-1").length;
  f.assets.splice(0, 1);
  await r.sync(true);
  await r.sync(true);
  assert.equal(f.exports.filter((id) => id === "photo-1").length, attempts, "it is not exported again");
  assert.equal((await store.galleryAsset(r.scope, volume.id, "photo-1")).state, "unavailable", "the row stays");
  assert.equal(routes.some((route) => /gallery\/(delete|remove)/.test(route)), false, "a library deletion is never published");
  assert.equal(r.error, null);
});

test("an unavailable photo that comes back with the same id uploads again", async (t) => {
  const f = await galleryFixture(t, twoPhotos.map((a) => ({ ...a })));
  const { replica: r, store, volume } = f;
  f.media.exists = async (id) => f.data.has(id);
  f.data.delete("photo-1");
  await f.enable();
  await r.sync();
  assert.equal((await store.galleryAsset(r.scope, volume.id, "photo-1")).state, "unavailable");
  f.data.set("photo-1", Buffer.from("original photo-1"));
  await r.sync(true);
  const back = await store.galleryAsset(r.scope, volume.id, "photo-1");
  assert.equal(back.state, "accepted");
  assert.equal((await store.gallerySummary(r.scope, volume.id)).accepted, 2);
  assert.equal(listed(volume.path).some((name) => name.includes("IMG_1234")), true);
});

test("limited photo access or a failed lookup never turns a missing export into a terminal state", async (t) => {
  const f = await galleryFixture(t, twoPhotos.map((a) => ({ ...a })));
  const { replica: r, store, volume } = f;
  f.data.delete("photo-1");
  f.media.exists = async () => false;
  f.media.permission = async () => ({ granted: true, accessPrivileges: "limited" });
  await f.enable();
  await r.sync();
  let row = await store.galleryAsset(r.scope, volume.id, "photo-1");
  assert.equal(row.state, "failed", "limited access cannot tell a deleted photo from a hidden one");
  assert.equal((await store.gallerySummary(r.scope, volume.id)).failed, 1);
  f.media.permission = async () => ({ granted: false, accessPrivileges: "limited" });
  await r.sync(true);
  assert.equal((await store.galleryAsset(r.scope, volume.id, "photo-1")).state, "failed", "also when the system reports limited as not granted");
  f.media.permission = async () => ({ granted: true, accessPrivileges: "all" });
  f.media.exists = async () => {
    throw new Error("Library unavailable");
  };
  await r.sync(true);
  row = await store.galleryAsset(r.scope, volume.id, "photo-1");
  assert.equal(row.state, "failed", "a lookup that cannot answer keeps the retry");
  assert.equal(r.error, null, "and the failed lookup does not fail the cycle");
  f.media.exists = async (id) => f.data.has(id);
  await r.sync(true);
  assert.equal((await store.galleryAsset(r.scope, volume.id, "photo-1")).state, "unavailable", "a confirmed deletion with full access is terminal");
  assert.equal((await store.gallerySummary(r.scope, volume.id)).failed, 0);
});

test("an accepted photo that was edited and then deleted goes back to accepted with its uploaded resources", async (t) => {
  const f = await galleryFixture(t, twoPhotos.map((a) => ({ ...a })));
  const { replica: r, store, volume } = f;
  f.media.exists = async (id) => f.data.has(id);
  await f.enable();
  await r.sync();
  const before = await store.galleryAsset(r.scope, volume.id, "photo-1");
  assert.equal(before.state, "accepted");
  const uploads = f.exports.filter((id) => id === "photo-1").length;
  f.assets[0].modificationTime = 2;
  f.data.delete("photo-1");
  await r.sync(true);
  const after = await store.galleryAsset(r.scope, volume.id, "photo-1");
  assert.equal(after.state, "accepted");
  assert.deepEqual(after.resources, before.resources, "the hub keeps the revision it accepted");
  assert.equal(after.previousResources, undefined);
  assert.equal(after.issue, null);
  const summary = await store.gallerySummary(r.scope, volume.id);
  assert.equal(summary.pending, 0);
  assert.equal(summary.failed, 0);
  f.assets.splice(0, 1);
  await r.sync(true);
  assert.equal((await store.galleryAsset(r.scope, volume.id, "photo-1")).state, "accepted");
  assert.equal(f.exports.filter((id) => id === "photo-1").length, uploads + 1, "only the attempted re-export of the edit");
});

test("a pick that fails stays failed, an unavailable id picked again leaves the terminal state, and a retry never revives unavailable rows", async (t) => {
  const f = await galleryFixture(t, twoPhotos.map((a) => ({ ...a })));
  const { replica: r, store, volume } = f;
  f.media.exists = async () => false;
  await f.enable();
  const uri = path.join(f.root, "vanishing.jpg");
  fs.writeFileSync(uri, "soon gone");
  f.offline();
  await assert.rejects(r.gallery.addPhotos(volume.id, [{ uri, fileName: "vanishing.jpg" }]));
  const durable = f.files.picked(r.scope, volume.id, (await store.galleryPreview(r.scope, volume.id, false, 24)).find((item) => item.picked).id);
  fs.rmSync(uri);
  fs.rmSync(durable);
  f.online();
  f.data.delete("photo-1");
  await r.sync(true);
  const failed = (await store.galleryPreview(r.scope, volume.id, false, 24)).filter((item) => item.picked);
  assert.equal(failed.length, 1);
  assert.equal(failed[0].state, "failed", "a picked file that is gone is not a library deletion");
  assert.equal((await store.galleryAsset(r.scope, volume.id, "photo-1")).state, "unavailable");
  await store.db.runAsync("UPDATE gallery_assets SET retryAt=999 WHERE asset=?", "photo-1");
  await store.retryGallery(r.scope, volume.id);
  const kept = await store.db.getFirstAsync("SELECT retryAt FROM gallery_assets WHERE asset=?", "photo-1");
  assert.equal(kept.retryAt, 999, "a retry does not revive an unavailable row");
  f.data.set("photo-1", Buffer.from("original photo-1"));
  f.offline();
  await assert.rejects(r.gallery.addPhotos(volume.id, [{ assetId: "photo-1", fileName: "IMG_1234.HEIC" }]));
  assert.equal((await store.galleryAsset(r.scope, volume.id, "photo-1")).state, "pending", "picking it again queues it");
  f.online();
  await r.sync(true);
  assert.equal((await store.galleryAsset(r.scope, volume.id, "photo-1")).state, "accepted");
});

test("an edit that reappears after the photo was gone uploads again, and a partly uploaded edit keeps its accepted resources", async (t) => {
  const f = await galleryFixture(t, twoPhotos.map((a) => ({ ...a })));
  const { replica: r, store, volume } = f;
  f.media.exists = async (id) => f.data.has(id);
  await f.enable();
  await r.sync();
  f.assets[0].modificationTime = 2;
  f.data.delete("photo-1");
  await r.sync(true);
  assert.equal((await store.galleryAsset(r.scope, volume.id, "photo-1")).state, "accepted");
  f.data.set("photo-1", Buffer.from("edited photo-1"));
  await r.sync(true);
  const edited = await store.galleryAsset(r.scope, volume.id, "photo-1");
  assert.equal(edited.state, "accepted");
  assert.equal(edited.modificationTime, 2, "the edit that came back was uploaded");
  const item = {
    id: "x",
    state: "pending",
    previousResources: [
      { key: "a", hash: "old-a", accepted: true },
      { key: "b", hash: "old-b", accepted: true },
    ],
    resources: [
      { key: "a", hash: "new-a", accepted: true },
      { key: "b", hash: "new-b", accepted: false },
    ],
  };
  await r.gallery.release(f.volume, item);
  assert.deepEqual(item.resources.map((resource) => resource.hash), ["new-a", "old-b"], "what the hub accepted wins, the rest keeps the old revision");
  assert.equal(item.state, "accepted");
});


test("manual library picks deleted before upload leave pending even with automatic uploads off", async (t) => {
  const f = await galleryFixture(t, twoPhotos.map((a) => ({ ...a })));
  const { replica: r, store, volume } = f;
  await f.enable();
  await r.gallery.setEnabled(volume.id, false);
  f.offline();
  await assert.rejects(r.gallery.addPhotos(volume.id, [{ assetId: "photo-1", fileName: "IMG_1234.HEIC" }]));
  f.data.delete("photo-1");
  f.media.exists = async (id) => f.data.has(id);
  f.media.permission = async () => ({ granted: true, accessPrivileges: "all" });
  f.online();
  await sync(f);
  assert.equal((await store.galleryAsset(r.scope, volume.id, "photo-1")).state, "unavailable");
  assert.equal((await store.gallerySummary(r.scope, volume.id)).failed, 0);
  assert.equal(f.daemon.engine.store.rows(volume.id).some((row) => row.deleted && row.path.includes("IMG_1234")), false);
});


for (const access of ["limited", "denied", "unavailable"]) {
  test(`manual missing library picks remain retryable when permission is ${access}`, async (t) => {
    const f = await galleryFixture(t, twoPhotos.map((a) => ({ ...a })));
    const { replica: r, store, volume } = f;
    await f.enable();
    await r.gallery.setEnabled(volume.id, false);
    f.offline();
    await assert.rejects(r.gallery.addPhotos(volume.id, [{ assetId: "photo-1", fileName: "IMG_1234.HEIC" }]));
    f.data.delete("photo-1");
    let lookups = 0;
    f.media.exists = async () => { lookups++; return false; };
    f.media.permission = async () => {
      if (access === "unavailable") throw new Error("Permission query failed");
      return { granted: access === "limited", accessPrivileges: access === "limited" ? "limited" : "none" };
    };
    f.online();
    await sync(f);
    assert.equal((await store.galleryAsset(r.scope, volume.id, "photo-1")).state, "failed");
    assert.equal(lookups, 0, "restricted access never proves a deletion");
  });
}

test("refused photo library access carries a code the screen can tell from other errors", async (t) => {
  const f = await galleryFixture(t);
  f.media.permission = async () => ({ granted: false, accessPrivileges: "none" });
  await assert.rejects(f.replica.gallery.options(false), (error) => {
    assert.equal(error.code, "PHOTO_PERMISSION");
    assert.match(error.message, /photo library access/);
    return true;
  });
  f.media.permission = async () => ({ granted: true, accessPrivileges: "limited" });
  f.media.albums = async () => {
    throw new Error("The library is busy");
  };
  await assert.rejects(f.replica.gallery.options(false), (error) => error.code === undefined);
});

test("a pick from before the name was kept beside its copy keeps the name its row carries, or takes its type from its bytes, never a blind photo.jpg", async (t) => {
  const heic = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypheic"), Buffer.alloc(32)]);
  for (const [saved, bytes, expected] of [
    ['{"id":"x","name":"IMG_9.HEIC","resources":"abc"}', Buffer.from("pick bytes"), "IMG_9.HEIC"],
    ["{broken", heic, "photo.heic"],
    ["{broken", Buffer.from("plain bytes"), "photo"],
  ]) {
    const f = await galleryFixture(t);
    const { replica: r, store, volume } = f;
    await f.enable();
    const uri = path.join(f.root, "pick.bin");
    fs.writeFileSync(uri, bytes);
    f.offline();
    await assert.rejects(r.gallery.addPhotos(volume.id, [{ uri, fileName: "pick.bin" }]));
    const pending = (await store.galleryPreview(r.scope, volume.id, false, 24)).find((item) => item.picked);
    await r.files.remove(r.files.picked(r.scope, volume.id, `${pending.id}-name`));
    await store.db.runAsync("UPDATE gallery_assets SET row=? WHERE asset=?", saved, pending.id);
    await store.clearInterrupted(r.scope);
    f.online();
    await r.sync(true);
    const recovered = await store.galleryAsset(r.scope, volume.id, pending.id);
    assert.ok(recovered, `${saved} is recovered`);
    assert.equal(recovered.name, expected);
    assert.equal(recovered.state, "accepted");
  }
  const { pickedExtension, recoveredPick } = await import("../apps/mobile/src/gallery.js");
  assert.equal(pickedExtension(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0])), ".jpg");
  assert.equal(pickedExtension(Buffer.concat([Buffer.from([0x89]), Buffer.from("PNG\r\n\x1a\n")])), ".png");
  assert.equal(pickedExtension(Buffer.from("GIF89a")), ".gif");
  assert.equal(pickedExtension(Buffer.from("RIFF\0\0\0\0WEBPVP8 ")), ".webp");
  assert.equal(pickedExtension(Buffer.concat([Buffer.alloc(4), Buffer.from("ftypqt  ")])), ".mov");
  assert.equal(pickedExtension(Buffer.concat([Buffer.alloc(4), Buffer.from("ftypisom")])), ".mp4");
  assert.equal(pickedExtension(Buffer.from("text")), "");
  assert.deepEqual(recoveredPick('{"name":"a.jpg","prefix":"P","creationTime":5,"x":1}'), { name: "a.jpg" });
  assert.deepEqual(recoveredPick("[1]"), {});
  assert.deepEqual(recoveredPick("{broken"), {});
});

test("a corrupt pick is sent again to the very path it was first given, so the hub never gets a second copy", async (t) => {
  const { galleryPath } = await import("../apps/mobile/src/gallery.js");
  const f = await galleryFixture(t);
  const { replica: r, store, volume } = f;
  await f.enable();
  const uri = path.join(f.root, "original.HEIC");
  fs.writeFileSync(uri, Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypheic"), Buffer.alloc(32)]));
  f.offline();
  await assert.rejects(r.gallery.addPhotos(volume.id, [{ uri, fileName: "original.HEIC" }]));
  const pending = (await store.galleryPreview(r.scope, volume.id, false, 24)).find((item) => item.picked);
  const expected = galleryPath(pending.prefix, pending, { name: pending.name, key: "original" });
  await store.db.runAsync("UPDATE gallery_assets SET row=? WHERE asset=?", "{broken", pending.id);
  await store.clearInterrupted(r.scope);
  f.online();
  await r.sync(true);
  const recovered = await store.galleryAsset(r.scope, volume.id, pending.id);
  assert.equal(recovered.name, "original.HEIC");
  assert.equal(recovered.resources[0].path, expected, "the path does not change");
  assert.equal(
    await r.files.stat(r.files.picked(r.scope, volume.id, `${pending.id}-name`)),
    null,
    "the kept name goes with the kept copy once the photo is accepted",
  );
});

test("the real picked-file helper accepts the name key a pick is stored under", () => {
  const source = fs
    .readFileSync(new URL("../apps/mobile/src/files.js", import.meta.url), "utf8")
    .replace(/^import .*;\r?$/gm, "")
    .replace("export const files", "const files");
  class Directory {
    constructor(parent, ...parts) {
      this.uri = [parent?.uri ?? parent, ...parts].join("/");
    }
  }
  class File extends Directory {}
  const files = vm.runInNewContext(`${source}\nfiles;`, { Directory, File, Paths: { document: "root", join: (...parts) => parts.join("/") } });
  const id = `picked-${"a".repeat(64)}`;
  assert.match(files.picked("scope-1", "volume-1", id), /picked\/volume-1\/picked-a+$/);
  assert.match(files.picked("scope-1", "volume-1", `${id}-name`), /picked-a+-name$/);
  assert.throws(() => files.picked("scope-1", "volume-1", `${id}.name`), /Invalid folder identity/, "a dotted key can never name a picked file");
});

test("a failed write of the kept name never deletes the copy a pending pick already has", async (t) => {
  const f = await galleryFixture(t);
  const { replica: r, store, volume } = f;
  await f.enable();
  const uri = path.join(f.root, "again.jpg");
  fs.writeFileSync(uri, "pick bytes");
  f.offline();
  await assert.rejects(r.gallery.addPhotos(volume.id, [{ uri, fileName: "again.jpg" }]));
  const pending = (await store.galleryPreview(r.scope, volume.id, false, 24)).find((item) => item.picked);
  const copy = r.files.picked(r.scope, volume.id, pending.id);
  const named = r.files.picked(r.scope, volume.id, `${pending.id}-name`);
  assert.ok(await r.files.stat(copy));
  const write = r.files.write;
  r.files.write = async () => {
    throw new Error("No space left on device");
  };
  await r.gallery.addPhotos(volume.id, [{ uri, fileName: "again.jpg" }]).catch(() => {});
  assert.ok(await r.files.stat(copy), "a same-name pick writes nothing and keeps its copy");
  assert.equal((await r.files.text(named)).trim(), "again.jpg");
  await r.files.remove(named);
  await r.gallery.addPhotos(volume.id, [{ uri, fileName: "again.jpg" }]).catch(() => {});
  assert.ok(await r.files.stat(copy), "a failed name write leaves the existing copy alone");
  assert.equal(await r.files.stat(named), null, "and no half-written name file");
  assert.equal((await store.galleryAsset(r.scope, volume.id, pending.id)).state, "pending");
  r.files.write = write;
  await r.files.write(named, new TextEncoder().encode("old.jpg"));
  r.files.write = async (uri, data, offset) => {
    if (uri === named && new TextDecoder().decode(data) !== "old.jpg") throw new Error("No space left on device");
    return write(uri, data, offset);
  };
  await r.gallery.addPhotos(volume.id, [{ uri, fileName: "again.jpg" }]).catch(() => {});
  assert.equal((await r.files.text(named)).trim(), "old.jpg", "a name file that could not be replaced keeps its previous content");
  r.files.write = write;
});

test("importing keeps every byte: edited conflict copies survive a reimport and an identical import changes nothing", async (t) => {
  const f = await fixture(t);
  const { replica: r, volume } = f;
  await f.client.refresh();
  await r.select(f.client.state().catalog.volumes[0]);
  await sync(f);
  await r.pause(true);
  const work = (name) => f.files.work(r.scope, volume.id, name);
  const source = path.join(f.root, "incoming.bin");
  const incoming = Buffer.from("incoming bytes");
  fs.writeFileSync(source, incoming);
  fs.mkdirSync(path.dirname(work("report.txt")), { recursive: true });
  fs.writeFileSync(work("report.txt"), "existing original");
  await r.importFile(volume.id, "report.txt", source);
  const hash = crypto.createHash("sha256").update(incoming).digest("hex").slice(0, 12);
  const conflict = `report.txt.conflict-import-${hash}`;
  assert.equal(fs.readFileSync(work("report.txt"), "utf8"), "existing original", "the original stays");
  assert.deepEqual(fs.readFileSync(work(conflict)), incoming);
  fs.writeFileSync(work(conflict), "my edits to the conflict copy");
  await r.importFile(volume.id, "report.txt", source);
  assert.equal(fs.readFileSync(work(conflict), "utf8"), "my edits to the conflict copy", "the edited conflict copy is never overwritten");
  assert.deepEqual(fs.readFileSync(work(`${conflict}-2`)), incoming, "the incoming bytes get an unused path");
  await r.importFile(volume.id, "report.txt", source);
  assert.deepEqual(
    fs.readdirSync(path.dirname(work("report.txt"))).filter((name) => name.startsWith("report.txt")).sort(),
    ["report.txt", conflict, `${conflict}-2`].sort(),
    "importing the same bytes again adds nothing",
  );
  fs.writeFileSync(work("same.txt"), incoming);
  const before = fs.statSync(work("same.txt")).mtimeMs;
  const copied = [];
  const copy = f.files.copy;
  f.files.copy = async (...args) => {
    copied.push(args[1]);
    return copy(...args);
  };
  await r.importFile(volume.id, "same.txt", source);
  assert.deepEqual(copied, [], "identical bytes are never copied again");
  assert.equal(fs.statSync(work("same.txt")).mtimeMs, before);
});

test("a failed import leaves the existing working file byte-identical and nothing partial behind", async (t) => {
  const f = await fixture(t);
  const { replica: r, volume } = f;
  await f.client.refresh();
  await r.select(f.client.state().catalog.volumes[0]);
  await sync(f);
  await r.pause(true);
  const work = (name) => f.files.work(r.scope, volume.id, name);
  const source = path.join(f.root, "incoming.bin");
  fs.writeFileSync(source, "new bytes");
  fs.mkdirSync(path.dirname(work("keep.txt")), { recursive: true });
  fs.writeFileSync(work("keep.txt"), "precious");
  const copy = f.files.copy;
  f.files.copy = async () => {
    throw new Error("No space left on device");
  };
  const conflict = `keep.txt.conflict-import-${crypto.createHash("sha256").update("new bytes").digest("hex").slice(0, 12)}`;
  await assert.rejects(r.importFile(volume.id, "keep.txt", source), /No space left/);
  assert.equal(fs.readFileSync(work("keep.txt"), "utf8"), "precious");
  assert.equal(fs.existsSync(work(conflict)), false, "no truncated conflict copy appears");
  f.files.copy = copy;
  const low = f.files.free;
  f.files.free = async () => 0;
  await assert.rejects(r.importFile(volume.id, "keep.txt", source));
  assert.equal(fs.readFileSync(work("keep.txt"), "utf8"), "precious", "low storage before copying changes nothing");
  f.files.free = low;
});

test("the production copy stages beside the destination, publishes atomically and never deletes the target on failure", async () => {
  const source = fs
    .readFileSync(new URL("../apps/mobile/src/files.js", import.meta.url), "utf8")
    .replace(/^import .*;\r?$/gm, "")
    .replace("export const files", "const files");
  const disk = new Map([["file:///app/arca/s/folders/v/keep.txt", "precious"], ["file:///cache/source.bin", "new bytes"]]);
  const replaced = [];
  let failCopy = false;
  let failMove = false;
  class File {
    constructor(...parts) {
      this.uri = parts.map((part) => part.uri ?? part).join("/");
    }
    get exists() {
      return disk.has(this.uri);
    }
    delete() {
      disk.delete(this.uri);
    }
    async copy(destination) {
      if (failCopy) {
        disk.set(destination.uri, "trunc");
        throw new Error("No space left on device");
      }
      disk.set(destination.uri, disk.get(this.uri));
    }
    async move(destination) {
      if (failMove) throw new Error("Move failed");
      disk.set(destination.uri, disk.get(this.uri));
      disk.delete(this.uri);
    }
  }
  class Directory {
    constructor(...parts) {
      this.uri = parts.map((part) => part.uri ?? part).join("/");
    }
  }
  const files = vm.runInNewContext(`${source}\nfiles;`, {
    File,
    Directory,
    Paths: { document: "file:///app", dirname: (uri) => uri.slice(0, uri.lastIndexOf("/")), join: (...parts) => parts.join("/") },
    native: {
      replaceFile(from, to) {
        replaced.push([from, to]);
        disk.set(to, disk.get(from));
        disk.delete(from);
      },
    },
    Date,
    Math,
  });
  const target = "file:///app/arca/s/folders/v/keep.txt";
  failCopy = true;
  await assert.rejects(files.copy("file:///cache/source.bin", target), /No space left/);
  assert.equal(disk.get(target), "precious", "a failed copy leaves the target alone");
  assert.deepEqual([...disk.keys()].sort(), [target, "file:///cache/source.bin"].sort(), "the half-written staging file is removed");
  failCopy = false;
  await files.copy("file:///cache/source.bin", target);
  assert.equal(disk.get(target), "new bytes");
  assert.equal(replaced.length, 1);
  assert.match(replaced[0][0], /^file:\/\/\/app\/arca\/s\/folders\/v\/\.arca-copy-/, "staged under a name the scanner skips");
  const outside = "file:///cache/arca-incoming/x";
  await files.copy("file:///cache/source.bin", outside);
  assert.equal(disk.get(outside), "new bytes", "a destination outside the app root is moved into place");
  assert.equal(replaced.length, 1);
  failMove = true;
  await assert.rejects(files.copy("file:///cache/source.bin", outside), /Move failed/, "a failing move is awaited and reported");
  assert.deepEqual([...disk.keys()].filter((uri) => uri.includes(".arca-copy-")), [], "and its staging file is removed");
});

test("importing stops with a clear error when every candidate name is taken, and a leftover staging file is swept", async (t) => {
  const f = await fixture(t);
  const { replica: r, volume } = f;
  await f.client.refresh();
  await r.select(f.client.state().catalog.volumes[0]);
  await sync(f);
  await r.pause(true);
  const work = (name) => f.files.work(r.scope, volume.id, name);
  const source = path.join(f.root, "incoming.bin");
  fs.writeFileSync(source, "incoming");
  const hash = crypto.createHash("sha256").update("incoming").digest("hex").slice(0, 12);
  const conflict = `full.txt.conflict-import-${hash}`;
  fs.mkdirSync(path.dirname(work("full.txt")), { recursive: true });
  fs.writeFileSync(work("full.txt"), "a");
  fs.writeFileSync(work(conflict), "b");
  for (let n = 2; n <= 99; n++) fs.writeFileSync(work(`${conflict}-${n}`), `c${n}`);
  fs.writeFileSync(path.join(path.dirname(work("full.txt")), ".arca-copy-left-behind"), "half");
  await assert.rejects(r.importFile(volume.id, "full.txt", source), /Too many conflicting copies/);
  fs.rmSync(work(`${conflict}-99`));
  await r.importFile(volume.id, "full.txt", source);
  assert.equal(fs.readFileSync(work(`${conflict}-99`), "utf8"), "incoming");
  assert.equal(fs.existsSync(path.join(path.dirname(work("full.txt")), ".arca-copy-left-behind")), false, "an orphaned staging file is removed before the next import");
});

test("iOS cancelling a request during session setup throws a cancellation instead of creating a task on an invalidated session", () => {
  const swift = fs.readFileSync(new URL("../apps/mobile/modules/arca-network/ios/ArcaNetworkModule.swift", import.meta.url), "utf8");
  const live = swift.slice(swift.indexOf("private func liveRequestSession"), swift.indexOf("private func cancelRequestSession"));
  assert.match(live, /requestLock\.lock\(\); defer \{ requestLock\.unlock\(\) \}/, "the flag is read under the lock");
  assert.ok(live.indexOf("cancelledRequests.contains(id)") < live.indexOf("requests[id]"), "the flag is checked before the session is handed out");
  assert.match(live, /throw URLError\(\.cancelled\)/);
  const cancel = swift.slice(swift.indexOf("private func cancelRequestSession"), swift.indexOf("private func endRequest"));
  assert.ok(cancel.indexOf("cancelledRequests.insert(id)") < cancel.indexOf("requestLock.unlock()"), "the flag is set under the lock");
  assert.ok(cancel.indexOf("requestLock.unlock()") < cancel.indexOf("session?.invalidateAndCancel()"), "the session is invalidated after the lock is released");
  assert.match(swift, /Function\("cancelRequest"\) \{ \(id: String\) in self\.cancelRequestSession\(id\) \}/);
  const request = swift.slice(swift.indexOf('AsyncFunction("request")'), swift.indexOf('AsyncFunction("exportDirectory")'));
  assert.match(request, /let session = try self\.liveRequestSession\(id\)\n\s+let \(data, response\) = try await session\.data\(for: request/, "the check sits right before the task is created");
  const end = swift.slice(swift.indexOf("private func endRequest"), swift.indexOf("private var documentController"));
  assert.match(end, /cancelledRequests\.remove\(id\)/, "a finished request leaves no flag behind");
});

test("iOS replaceFile reports every failed flush and a pre-rename failure never reaches the destination", () => {
  const swift = fs.readFileSync(new URL("../apps/mobile/modules/arca-network/ios/ArcaNetworkModule.swift", import.meta.url), "utf8");
  const start = swift.indexOf('Function("replaceFile")');
  const block = swift.slice(start, swift.indexOf('AsyncFunction("resolveLanHost")', start));
  assert.doesNotMatch(block, /if fd >= 0 \{ fsync/, "a failed open of the source is no longer ignored");
  assert.doesNotMatch(block, /if directory >= 0 \{ fsync/, "nor a failed open of the parent directory");
  const order = ["let fd = open(from.path, O_RDONLY)", "guard fd >= 0 else { throw NSError", "let flushed = fsync(fd)", "guard flushed == 0 else { throw NSError", "guard rename(from.path, to.path) == 0", "let directory = open(to.deletingLastPathComponent().path, O_RDONLY)", "guard directory >= 0 else { throw NSError", "let committed = fsync(directory)", "guard committed == 0 else { throw NSError"];
  let cursor = -1;
  for (const part of order) {
    const at = block.indexOf(part);
    assert.ok(at > cursor, `${part} comes in this order`);
    cursor = at;
  }
  assert.ok(block.indexOf("close(fd)") < block.indexOf("rename(from.path, to.path)"), "the source is closed before it is renamed");
  assert.ok(block.indexOf("guard flushed == 0") < block.indexOf("rename(from.path"), "every source failure is raised before the rename touches the destination");
});

test("a replacement that fails to flush keeps its recovery record and the old file, then completes on the next cycle", async (t) => {
  const f = await fixture(t);
  fs.writeFileSync(path.join(f.volume.path, "doc.txt"), "version one");
  await f.daemon.engine.scanHub();
  await f.replica.select(f.volume);
  await sync(f);
  const local = f.files.work(f.replica.scope, f.volume.id, "doc.txt");
  assert.equal(fs.readFileSync(local, "utf8"), "version one");
  fs.writeFileSync(path.join(f.volume.path, "doc.txt"), "version two");
  await f.daemon.engine.scanHub();
  const replace = f.files.replace;
  f.files.replace = async () => {
    throw new Error("fsync failed");
  };
  await f.replica.sync(true).catch(() => {});
  assert.equal(fs.readFileSync(local, "utf8"), "version one", "the destination is untouched");
  assert.ok((await f.store.applying(f.replica.scope, f.volume.id)).length > 0, "the recovery record stays until the replacement is complete");
  f.files.replace = replace;
  await sync(f);
  assert.equal(fs.readFileSync(local, "utf8"), "version two");
  assert.deepEqual(await f.store.applying(f.replica.scope, f.volume.id), []);
});

test("a replacement whose directory flush fails after the rename is reported, keeps its record and completes on the next cycle", async (t) => {
  const f = await fixture(t);
  fs.writeFileSync(path.join(f.volume.path, "doc.txt"), "version one");
  await f.daemon.engine.scanHub();
  await f.replica.select(f.volume);
  await sync(f);
  const local = f.files.work(f.replica.scope, f.volume.id, "doc.txt");
  fs.writeFileSync(path.join(f.volume.path, "doc.txt"), "version two");
  await f.daemon.engine.scanHub();
  const replace = f.files.replace;
  f.files.replace = async (from, to) => {
    await replace(from, to);
    throw new Error("directory fsync failed");
  };
  await f.replica.sync(true).catch(() => {});
  assert.equal(fs.readFileSync(local, "utf8"), "version two", "the rename already happened");
  assert.ok((await f.store.applying(f.replica.scope, f.volume.id)).length > 0, "the failure is not acknowledged: the recovery record stays");
  f.files.replace = replace;
  await sync(f);
  assert.equal(fs.readFileSync(local, "utf8"), "version two");
  assert.deepEqual(await f.store.applying(f.replica.scope, f.volume.id), []);
});

test("a phone without its hub drops a deleted track and follows a renamed one, deletes what never synced, then uploads exactly that", async (t) => {
  const f = await fixture(t),
    { volume, replica, files, daemon } = f;
  const { default: ffmpeg } = await import("ffmpeg-static");
  const { execFileSync } = await import("node:child_process");
  const { folderLibrary } = await import("../apps/mobile/src/music-sync.js");
  const local = path.join(f.root, "mobile");
  Object.assign(files, {
    musicLibrary: () => path.join(local, "music-library.json"),
    musicHistory: () => path.join(local, "music-history.json"),
    text: async (p) => fs.readFileSync(p, "utf8"),
    musicCovers: (scope) => path.join(local, scope, "music-covers"),
    musicCover: (scope, key, size) => path.join(local, scope, "music-covers", `${key}-${size}.jpg`),
    writeBase64: async (p, data) => fs.writeFileSync(p, Buffer.from(data, "base64")),
  });
  replica.player = { reload: async () => {} };
  const response = await fetch(`http://127.0.0.1:${daemon.port}/v1/music/mark`, {
    method: "POST",
    headers: { Authorization: `Bearer ${daemon.engine.config.adminToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ volume: volume.id }),
  });
  assert.equal(response.status, 200);
  for (const [name, title] of [["One", "One"], ["Two", "Two"], ["Three", "Three"]]) {
    const target = path.join(volume.path, "Ann", "First", `0${["One", "Two", "Three"].indexOf(name) + 1} ${name}.mp3`);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    execFileSync(ffmpeg, [
      "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", `sine=frequency=${400 + title.length * 50 + name.length}:duration=0.3`,
      "-metadata", `title=${title}`, "-metadata", "artist=Ann", "-metadata", "album=First", "-id3v2_version", "3", target,
    ]);
  }
  await daemon.engine.cycle();
  daemon.engine.music.prepare(volume.id);
  await daemon.engine.music.background;
  await replica.select(f.client.state().catalog.volumes[0]);
  await sync(f);
  const names = async () => [...(await folderLibrary(replica, volume.id)).library.tracks.values()].map((track) => track.path.replace(/^.*:/, "")).sort();
  assert.deepEqual(await names(), ["Ann/First/01 One.mp3", "Ann/First/02 Two.mp3", "Ann/First/03 Three.mp3"]);

  f.offline();
  const ticks = replica.musicTick || 0;
  await replica.renameFile(volume.id, "Ann/First/01 One.mp3", "01 Uno.mp3");
  await replica.removeFile(volume.id, "Ann/First/02 Two.mp3");
  assert.deepEqual(await names(), ["Ann/First/01 Uno.mp3", "Ann/First/03 Three.mp3"], "a rename and a deletion made offline show at once, with no reload from the hub");
  assert.ok(replica.musicTick > ticks, "and the open library is told to read again");
  const car = JSON.parse(fs.readFileSync(files.musicLibrary(), "utf8"));
  assert.ok(car.tracks.every((track) => fs.existsSync(track.uri)), "the car's file points only at files that exist");
  assert.equal(car.tracks.length, 2);

  const note = files.work(replica.scope, volume.id, "never-synced.txt");
  fs.writeFileSync(note, "only here");
  assert.equal(await replica.hasUnsyncedContent(volume.id, "never-synced.txt"), true);
  assert.equal(await replica.hasUnsyncedContent(volume.id, "Ann/First/01 Uno.mp3"), false, "a renamed file keeps content the hub already holds, so nothing is lost by deleting it");
  assert.equal(await replica.hasUnsyncedContent(volume.id, "Ann/First/03 Three.mp3"), false, "a synced file is not unsynced");
  await replica.removeFile(volume.id, "never-synced.txt");
  assert.equal(fs.existsSync(note), false, "a file the hub never received can be deleted");
  const edited = files.work(replica.scope, volume.id, "Ann/First/03 Three.mp3");
  fs.appendFileSync(edited, "edit");
  assert.equal(await replica.hasUnsyncedContent(volume.id, "Ann/First/03 Three.mp3"), true, "an edit that never synced says so");
  await replica.removeFile(volume.id, "Ann/First/03 Three.mp3");
  assert.deepEqual(await names(), ["Ann/First/01 Uno.mp3"]);
  assert.ok((await f.store.get(replica.journalKey(volume.id), [])).length >= 4);

  f.online();
  await sync(f);
  assert.deepEqual(await f.store.get(replica.journalKey(volume.id), []), [], "the journal empties once the hub has the changes");
  await daemon.engine.cycle();
  assert.deepEqual(
    fs.readdirSync(path.join(volume.path, "Ann", "First")).sort(),
    ["01 Uno.mp3"],
    "the hub received exactly the rename and the deletions",
  );
});

test("an idle sync of a phone with a music library does not rebuild the library, and a new file does", async (t) => {
  const f = await fixture(t),
    { volume, replica, files, daemon } = f;
  const local = path.join(f.root, "mobile");
  const covers = path.join(local, "covers");
  fs.mkdirSync(covers, { recursive: true });
  let rebuilt = 0;
  const listNames = files.listNames;
  Object.assign(files, {
    musicLibrary: () => path.join(local, "music-library.json"),
    musicCovers: () => covers,
    musicCover: (scope, key, size) => path.join(covers, `${key}-${size}.jpg`),
    text: async (p) => fs.readFileSync(p, "utf8"),
    listNames: async (p) => {
      if (p === covers) rebuilt++;
      return listNames(p);
    },
  });
  const response = await fetch(`http://127.0.0.1:${daemon.port}/v1/music/mark`, {
    method: "POST",
    headers: { Authorization: `Bearer ${daemon.engine.config.adminToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ volume: volume.id }),
  });
  assert.equal(response.status, 200);
  fs.writeFileSync(path.join(volume.path, "notes.txt"), "liner notes");
  await daemon.engine.cycle();
  await f.client.refresh();
  await replica.select(f.client.state().catalog.volumes.find((v) => v.id === volume.id));
  await sync(f);
  await sync(f);
  const before = rebuilt;
  assert.ok(before > 0, "the first complete cycles built it");
  await sync(f);
  await sync(f);
  assert.equal(rebuilt, before, "idle cycles reuse it");
  fs.writeFileSync(path.join(volume.path, "more.txt"), "more");
  await daemon.engine.cycle();
  await sync(f);
  assert.equal(rebuilt, before + 1, "a file that arrived rebuilds it");
});

test("a phone keeps the hub's audio library, its covers and the car's library file in step with its local copy", async (t) => {
  const f = await fixture(t),
    { volume, replica, files, daemon } = f;
  const { default: ffmpeg } = await import("ffmpeg-static");
  const { execFileSync } = await import("node:child_process");
  const { default: sharp } = await import("sharp");
  const local = path.join(f.root, "mobile");
  Object.assign(files, {
    musicLibrary: () => path.join(local, "music-library.json"),
    musicPositions: () => path.join(local, "music-positions.json"),
    musicHistory: () => path.join(local, "music-history.json"),
    text: async (p) => fs.readFileSync(p, "utf8"),
    musicCovers: (scope) => path.join(local, scope, "music-covers"),
    musicCover: (scope, key, size) => path.join(local, scope, "music-covers", `${key}-${size}.jpg`),
    writeBase64: async (p, data) => fs.writeFileSync(p, Buffer.from(data, "base64")),
  });
  const reloads = [];
  replica.player = { reload: async (uri) => reloads.push(uri ?? null) };
  const admin = async (route, body) => {
    const response = await fetch(`http://127.0.0.1:${daemon.port}${route}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${daemon.engine.config.adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, 200, await response.text());
  };
  await admin("/v1/music/mark", { volume: volume.id });
  const art = path.join(f.root, "art.jpg");
  fs.writeFileSync(art, await sharp({ create: { width: 500, height: 500, channels: 3, background: "teal" } }).jpeg().toBuffer());
  const track = (name, tags, cover = false) => {
    const target = path.join(volume.path, ...name.split("/"));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    execFileSync(ffmpeg, [
      "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=500:duration=0.3",
      ...(cover ? ["-i", art, "-map", "0:a", "-map", "1:v", "-disposition:v:0", "attached_pic"] : []),
      ...Object.entries(tags).flatMap(([key, value]) => ["-metadata", `${key}=${value}`]),
      ...(name.endsWith(".mp3") ? ["-id3v2_version", "3"] : []),
      target,
    ]);
  };
  track("Ann/First/01 One.mp3", { title: "One", artist: "Ann", album_artist: "Ann", album: "First", track: "1" }, true);
  track("Ann/First/02 Two.mp3", { title: "Two", artist: "Ann", album_artist: "Ann", album: "First", track: "2" }, true);
  track("Bo/Solo/01 Alone.flac", { title: "Alone", artist: "Bo", album: "Solo", track: "1" });
  fs.copyFileSync(art, path.join(volume.path, "Bo", "Solo", "folder.jpg"));
  await daemon.engine.cycle();
  daemon.engine.music.prepare(volume.id);
  await daemon.engine.music.background;
  await replica.select(f.client.state().catalog.volumes[0]);
  await sync(f);
  const saved = await f.store.musicLibrary(replica.scope, volume.id);
  assert.equal(saved.value.tracks.length, 3);
  const written = JSON.parse(fs.readFileSync(files.musicLibrary(), "utf8"));
  assert.equal(written.scope, replica.scope);
  assert.deepEqual(written.albums.map((album) => [album.title, album.artist, album.tracks.length]), [["First", "Ann", 2], ["Solo", "Bo", 1]]);
  assert.deepEqual(written.artists.map((artist) => artist.name), ["Ann", "Bo"]);
  const one = written.tracks.find((item) => item.title === "One");
  assert.equal(one.uri, files.work(replica.scope, volume.id, "Ann/First/01 One.mp3"));
  assert.ok(fs.existsSync(one.uri), "the car plays the phone's own copy");
  const keys = new Set(written.tracks.map((item) => item.cover));
  assert.equal(keys.size, 2, "the embedded cover is shared by both Ann tracks and Bo uses folder.jpg");
  for (const key of keys)
    for (const size of ["small", "large"]) {
      const meta = await sharp(files.musicCover(replica.scope, key, size)).metadata();
      assert.equal(meta.width, size === "small" ? 360 : 500);
    }
  assert.deepEqual(reloads, [files.musicLibrary()]);
  const covers = f.requests.filter((route) => route === "/v1/music/cover").length;
  assert.equal(covers, 4);
  const asked = [];
  const api = f.client.api;
  f.client.api = (route, ...rest) => {
    asked.push(route);
    return api.call(f.client, route, ...rest);
  };
  await f.store.setMusicIndexing(replica.scope, volume.id, true);
  await sync(f);
  f.client.api = api;
  assert.ok(asked.some((route) => route.startsWith("/v1/music/library?") && new URLSearchParams(route.split("?")[1]).get("version") === saved.version), "the phone sends the version it holds");
  assert.equal((await f.store.musicLibrary(replica.scope, volume.id)).indexing, false, "an unchanged answer still updates the indexing flag");
  assert.equal(f.requests.filter((route) => route === "/v1/music/cover").length, covers, "covers already on the phone are not fetched again");
  assert.equal(reloads.length, 1, "an unchanged library is not republished");

  fs.rmSync(path.join(volume.path, "Bo"), { recursive: true, maxRetries: 10, retryDelay: 100 });
  await daemon.engine.cycle();
  await sync(f);
  const after = JSON.parse(fs.readFileSync(files.musicLibrary(), "utf8"));
  assert.deepEqual(after.tracks.map((item) => item.title).sort(), ["One", "Two"]);
  assert.deepEqual(fs.readdirSync(files.musicCovers(replica.scope)).sort(), [...keys].filter((key) => key === one.cover).flatMap((key) => [`${key}-large.jpg`, `${key}-small.jpg`]));
  assert.equal(reloads.length, 2);

  const { folderLibrary } = await import("../apps/mobile/src/music-sync.js");
  const { playlistKey } = await import("../apps/mobile/src/music-library.js");
  Object.assign(files, { staged: (p) => path.join(path.dirname(p), `.arca-copy-${crypto.randomUUID()}`) });
  const lists = path.join(volume.path, "Playlists");
  const hubText = (name) => fs.readFileSync(path.join(lists, name), "utf8");
  fs.mkdirSync(lists);
  fs.writeFileSync(path.join(lists, "Mix.m3u8"), "#EXTM3U\r\n#PLAYLIST:Mix\r\n../Ann/First/02 Two.mp3\r\nhttp://radio/x\r\n../Ann/First/01 One.mp3\r\n../Ann/First/02 Two.mp3\r\n");
  fs.writeFileSync(path.join(lists, "old.m3u"), "../Ann/First/02 Two.mp3\n");
  await daemon.engine.cycle();
  await sync(f);
  const mix = playlistKey(volume.id, "Playlists/Mix.m3u8");
  const shown = (await folderLibrary(replica, volume.id)).library;
  assert.deepEqual(shown.playlists.get(mix).entries.map((entry) => entry.state), ["ready", "missing", "ready", "ready"], "a playlist made elsewhere downloads and appears in Playlists");
  const car = JSON.parse(fs.readFileSync(files.musicLibrary(), "utf8")).playlists;
  assert.deepEqual(car.find((item) => item.id === mix).tracks.map((id) => id.split("/").at(-1)), ["02 Two.mp3", "01 One.mp3", "02 Two.mp3"]);
  const mixFile = path.join(files.work(replica.scope, volume.id, "Playlists"), "Mix.m3u8");
  const mixBefore = fs.readFileSync(mixFile);
  for (const track of ["Ann/First/01 One.mp3", "Ann/First/02 Two.mp3"])
    await assert.rejects(replica.addToPlaylist(volume.id, "Playlists/Mix.m3u8", track), /This track is already in this playlist\./);
  assert.deepEqual(fs.readFileSync(mixFile), mixBefore, "a refused add leaves the file untouched and a made-elsewhere repeat stays");
  await replica.removeFromPlaylist(volume.id, "Playlists/Mix.m3u8", 2, "Ann/First/01 One.mp3");
  await replica.addToPlaylist(volume.id, "Playlists/Mix.m3u8", "Ann/First/01 One.mp3");
  await sync(f);
  assert.equal(
    hubText("Mix.m3u8"),
    "#EXTM3U\r\n#PLAYLIST:Mix\r\n../Ann/First/02 Two.mp3\r\nhttp://radio/x\r\n../Ann/First/02 Two.mp3\r\n../Ann/First/01 One.mp3\r\n",
    "an edit made on the phone uploads as an ordinary file change and keeps every other line",
  );
  await assert.rejects(replica.removeFromPlaylist(volume.id, "Playlists/Mix.m3u8", 1, "Ann/First/02 Two.mp3"), /This playlist changed/);
  await assert.rejects(replica.addToPlaylist(volume.id, "Playlists/old.m3u", "Ann/First/01 One.mp3"), /Only \.m3u8 playlists/);
  const mine = files.work(replica.scope, volume.id, "Playlists");
  fs.writeFileSync(path.join(mine, "Latin.m3u8"), Buffer.from([0x23, 0xe9, 0x0a]));
  await assert.rejects(replica.addToPlaylist(volume.id, "Playlists/Latin.m3u8", "Ann/First/01 One.mp3"), /not valid UTF-8/);
  fs.writeFileSync(path.join(mine, "Huge.m3u8"), Buffer.alloc(1024 * 1024 + 1, 0x23));
  await assert.rejects(replica.addToPlaylist(volume.id, "Playlists/Huge.m3u8", "Ann/First/01 One.mp3"), /too large/);
  for (const [name, reason] of [["Latin", /not valid UTF-8/], ["Huge", /too large/]])
    await assert.rejects(replica.renamePlaylist(volume.id, `Playlists/${name}.m3u8`, `${name} 2`), reason);
  assert.deepEqual(fs.readdirSync(mine).filter((name) => /^(Latin|Huge)/.test(name)).sort(), ["Huge.m3u8", "Latin.m3u8"], "a playlist that cannot be changed keeps its name too");
  assert.deepEqual(fs.readFileSync(path.join(mine, "Latin.m3u8")), Buffer.from([0x23, 0xe9, 0x0a]), "a refused edit leaves the file untouched");
  fs.rmSync(path.join(mine, "Latin.m3u8"));
  fs.rmSync(path.join(mine, "Huge.m3u8"));
  await replica.removeFromPlaylist(volume.id, "Playlists/Mix.m3u8", 2, "Ann/First/02 Two.mp3");
  await replica.renameFile(volume.id, "Ann/First/01 One.mp3", "01 Uno.mp3");
  await sync(f);
  assert.equal(
    hubText("Mix.m3u8"),
    "#EXTM3U\r\n#PLAYLIST:Mix\r\n../Ann/First/02 Two.mp3\r\nhttp://radio/x\r\n../Ann/First/01 Uno.mp3\r\n",
    "removing one appearance and renaming a track on the phone rewrite only those entries",
  );
  assert.equal(hubText("old.m3u"), "../Ann/First/02 Two.mp3\n", "an .m3u file is never rewritten");
  await replica.createPlaylist(volume.id, "Road trip", "Ann/First/02 Two.mp3");
  await assert.rejects(replica.createPlaylist(volume.id, "road TRIP", "Ann/First/02 Two.mp3"), /already exists/);
  await sync(f);
  assert.equal(hubText("Road trip.m3u8"), "#EXTM3U\n#PLAYLIST:Road trip\n../Ann/First/02 Two.mp3\n");
  await replica.addToPlaylist(volume.id, "Playlists/Road trip.m3u8", "Ann/First/01 Uno.mp3");
  await assert.rejects(replica.addToPlaylist(volume.id, "Playlists/Road trip.m3u8", "Ann/First/01 Uno.mp3"), /This track is already in this playlist\./, "an edit that has not synced yet counts too");
  await replica.renamePlaylist(volume.id, "Playlists/Road trip.m3u8", "Drive");
  await sync(f);
  assert.equal(fs.existsSync(path.join(lists, "Road trip.m3u8")), false);
  assert.equal(hubText("Drive.m3u8"), "#EXTM3U\n#PLAYLIST:Drive\n../Ann/First/02 Two.mp3\n../Ann/First/01 Uno.mp3\n", "an edit that has not synced yet moves with the rename");
  await replica.removeFile(volume.id, "Playlists/Drive.m3u8");
  await sync(f);
  assert.equal(fs.existsSync(path.join(lists, "Drive.m3u8")), false, "Delete playlist… is the phone's ordinary deletion");
  assert.deepEqual(fs.readdirSync(files.work(replica.scope, volume.id, "Playlists")).sort(), ["Mix.m3u8", "old.m3u"], "no staged file is left behind");
  await f.store.saveMusicLibrary(replica.scope, volume.id, { version: "stale", indexing: false, tracks: [] });
  f.client.api = async (route, ...rest) => {
    const value = await api.call(f.client, route, ...rest);
    return route.startsWith("/v1/music/library") && Array.isArray(value.tracks)
      ? { ...value, playlists: [{ path: "Playlists/Hub only.m3u8", name: "Hub only", hash: "c".repeat(64), editable: true, entries: ["Ann/First/02 Two.mp3", null] }] }
      : value;
  };
  await sync(f);
  f.client.api = api;
  assert.deepEqual((await f.store.musicLibrary(replica.scope, volume.id)).value.playlists.map((item) => item.name), ["Hub only"], "the phone keeps the hub's playlists with its tracks");
  const listed = (await folderLibrary(replica, volume.id)).library;
  assert.deepEqual(
    listed.playlistOrder.map((id) => [listed.playlists.get(id).name, listed.playlists.get(id).entries.map((entry) => entry.state)]),
    [["Hub only", ["ready", "missing"]], ["Mix", ["ready", "missing", "ready"]], ["old", ["ready"]]],
    "a playlist the phone has not downloaded yet comes from the hub's answer",
  );
  fs.writeFileSync(path.join(volume.path, ".arcaignore"), "Playlists/private.m3u8\n");
  await daemon.engine.cycle();
  await sync(f);
  const hidden = path.join(mine, "private.m3u8");
  fs.writeFileSync(hidden, "#EXTM3U\n../Ann/First/02 Two.mp3\n");
  assert.ok(
    !(await folderLibrary(replica, volume.id)).library.playlists.has(playlistKey(volume.id, "Playlists/private.m3u8")),
    "a playlist .arcaignore excludes is not listed",
  );
  await assert.rejects(replica.addToPlaylist(volume.id, "Playlists/private.m3u8", "Ann/First/01 Uno.mp3"), /Excluded files cannot be edited here/);
  await assert.rejects(replica.createPlaylist(volume.id, "private", "Ann/First/01 Uno.mp3"), /Excluded files cannot be edited here/);
  await replica.renameFile(volume.id, "Ann/First/02 Two.mp3", "02 Dos.mp3");
  assert.equal(fs.readFileSync(hidden, "utf8"), "#EXTM3U\n../Ann/First/02 Two.mp3\n", "renaming a track leaves an excluded playlist alone");
  await sync(f);
  assert.match(hubText("Mix.m3u8"), /\.\.\/Ann\/First\/02 Dos\.mp3/, "visible playlists still follow the rename");
  assert.equal(fs.existsSync(path.join(lists, "private.m3u8")), false, "the excluded playlist never uploads");
  fs.rmSync(hidden);
  const published = reloads.length;

  await replica.unselect(volume.id);
  assert.deepEqual(JSON.parse(fs.readFileSync(files.musicLibrary(), "utf8")).tracks, [], "a folder that stops syncing leaves the car's library at once");
  await sync(f);
  assert.deepEqual(fs.readdirSync(files.musicCovers(replica.scope)), [], "covers go once no music folder is left");
  assert.equal(reloads.length, published + 1);
  assert.equal(await f.store.musicLibrary(replica.scope, volume.id), null);
  replica.publishedMusic = "previous";
  replica.publishedSynced = "previous";
  replica.musicEpisodes = new Map();
  replica.audioPositions = new Map();
  let late;
  replica.musicPublishing = new Promise((resolve) => setTimeout(resolve, 30)).then(() => {
    late = true;
    fs.writeFileSync(files.musicLibrary(), "{}");
  });
  replica.musicHistoryWriting = Promise.reject(new Error("history write failed"));
  replica.musicHistoryWriting.catch(() => {});
  replica.lastFullScan = 123;
  fs.writeFileSync(files.musicPositions(), "{}");
  const { recordMusicPlay } = await import("../apps/mobile/src/music-sync.js");
  const clientDestroy = replica.client.destroy.bind(replica.client);
  replica.client.destroy = async () => {
    recordMusicPlay(replica, "album:late");
    await clientDestroy();
  };
  replica.player.reload = async (value) => {
    reloads.push(value ?? null);
    fs.mkdirSync(path.dirname(files.musicPositions()), { recursive: true });
    fs.writeFileSync(files.musicPositions(), "{}");
    throw new Error("service gone");
  };
  await assert.rejects(replica.destroy(true), /service gone/);
  assert.equal(await f.store.get("destroyPending"), true, "a failed player bridge keeps erasure pending");
  assert.equal(fs.existsSync(files.musicPositions()), false, "failed player reload still cleans its final writes");
  replica.player.reload = async () => reloads.push(null);
  await replica.destroy(true);
  assert.ok(late, "erasing waits for a car library write already running");
  assert.equal(replica.publishedMusic, null, "erasing forgets what the car was given");
  assert.deepEqual([replica.publishedSynced, replica.musicEpisodes, replica.audioPositions], [null, null, null], "and the synced places, so a re-pair to the same hub writes them again");
  assert.equal(reloads.at(-1), null, "and tells the car service to reload");
  assert.equal(replica.lastFullScan, 0, "a successful retry clears cached scan state");
  assert.equal(fs.existsSync(files.musicLibrary()), false);
  assert.equal(fs.existsSync(files.musicHistory()), false, "a play recorded while erasing does not survive it");
  assert.equal(fs.existsSync(files.musicPositions()), false, "queued positions, even one the service queued while reloading, do not survive an erase");
});


test("mobile pulls the newer own edit after an already accepted edit is retried", async (t) => {
  const f = await fixture(t);
  const { replica, volume, daemon, files } = f;
  fs.writeFileSync(path.join(volume.path, "note.txt"), "original");
  await daemon.engine.cycle();
  await f.client.refresh();
  await replica.select(f.client.state().catalog.volumes[0]);
  await sync(f);
  const base = daemon.engine.store.current(volume.id, "note.txt").rev;
  const device = { id: f.client.state().connection.id, role: "replica" };
  const proposal = (text) => {
    const hash = crypto.createHash("sha256").update(text).digest("hex");
    fs.writeFileSync(daemon.engine.store.blob(hash), text);
    return { volume: volume.id, path: "note.txt", base, hash, size: Buffer.byteLength(text) };
  };
  const first = proposal("first edit");
  const accepted = await daemon.engine.propose(first, device);
  const later = proposal("later edit");
  const newer = await daemon.engine.propose(later, device);
  assert.equal(newer.conflict, false);
  daemon.engine.store.db.exec("DELETE FROM proposals");
  fs.writeFileSync(files.work(replica.scope, volume.id, "note.txt"), "first edit");
  let acknowledgment;
  const api = f.client.api;
  f.client.api = async (route, ...args) => {
    const result = await api(route, ...args);
    if (route === "/v1/propose" && args[0].path === "note.txt") acknowledgment = result;
    return result;
  };
  await sync(f);
  assert.equal(acknowledgment.conflict, false);
  assert.equal(acknowledgment.row.rev, accepted.row.rev);
  assert.equal(acknowledgment.row.hash, first.hash);
  assert.equal(fs.readFileSync(files.work(replica.scope, volume.id, "note.txt"), "utf8"), "later edit");
  assert.equal((await f.store.current(replica.scope, volume.id, "note.txt")).hash, later.hash);
  assert.equal(daemon.engine.store.current(volume.id, "note.txt").rev, newer.row.rev);
  assert.equal((await f.store.rows(replica.scope, volume.id)).some((row) => row.path.includes(".conflict-")), false);
  assert.equal(fs.readdirSync(volume.path).some((name) => name.includes(".conflict-")), false);
});

test("a phone keeps a Movies & TV folder as a complete two-way copy fingerprinted like the hub", async (t) => {
  const f = await fixture(t),
    { volume, replica, files, daemon } = f;
  fs.writeFileSync(path.join(volume.path, "Heat (1995).mp4"), "film");
  daemon.engine.video.mark(volume.id);
  await daemon.engine.cycle();
  await f.client.refresh();
  const remote = f.client.state().catalog.volumes.find((v) => v.id === volume.id);
  assert.equal(remote.video, true);
  await replica.select(remote);
  await sync(f);
  assert.equal(fs.readFileSync(files.work(replica.scope, volume.id, "Heat (1995).mp4"), "utf8"), "film");
  fs.writeFileSync(path.join(volume.path, "Up (2009).mp4"), "second");
  await daemon.engine.cycle();
  await f.client.refresh();
  await sync(f);
  assert.equal(fs.readFileSync(files.work(replica.scope, volume.id, "Up (2009).mp4"), "utf8"), "second", "new titles arrive");
  fs.writeFileSync(files.work(replica.scope, volume.id, "Alien (1979).mp4"), "third");
  await sync(f);
  await daemon.engine.cycle();
  assert.equal(fs.readFileSync(path.join(volume.path, "Alien (1979).mp4"), "utf8"), "third", "a file added on the phone reaches the hub");
  assert.equal((await f.store.current(replica.scope, volume.id, "Alien (1979).mp4")).hash, quickHashFile(path.join(volume.path, "Alien (1979).mp4")));
  assert.equal((await f.store.folder(replica.scope, volume.id)).issue ?? null, null);
  await replica.unselect(volume.id);
  assert.ok(!(await f.store.folder(replica.scope, volume.id)), "Stop syncing removes the copy");
});
test("a phone's mass deletion held by the hub comes back to the phone, and stays after Keep files", async (t) => {
  const f = await fixture(t);
  const { volume, replica, daemon } = f;
  const album = Array.from({ length: 100 }, (_, i) => `album/${i}.jpg`);
  fs.mkdirSync(path.join(volume.path, "album"));
  for (const name of album) fs.writeFileSync(path.join(volume.path, name), name);
  for (let i = 0; i < 20; i++) fs.writeFileSync(path.join(volume.path, `k${i}.txt`), `k${i}`);
  await daemon.engine.exclusive(() => daemon.engine.cycle());
  await replica.select(volume);
  await sync(f);
  const phone = (name) => f.files.work(replica.scope, volume.id, name);
  fs.rmSync(phone("album"), { recursive: true });
  await sync(f);
  await sync(f);
  const live = album.filter((name) => daemon.engine.store.current(volume.id, name)?.deleted === 0);
  assert.equal(live.length, 51);
  assert.deepEqual(album.filter((name) => fs.existsSync(phone(name))), live);
  assert.equal((await f.store.rows(replica.scope, volume.id)).filter((row) => row.unapplied).length, 0);
  assert.equal(daemon.engine.status().volumes.find((v) => v.id === volume.id).sync.held.files, 51);
  await daemon.engine.reviewDeletions(volume.id, false);
  await sync(f);
  assert.deepEqual(album.filter((name) => fs.existsSync(phone(name))), live);
  assert.equal(daemon.engine.status().volumes.find((v) => v.id === volume.id).sync.held, undefined);
});

const realNow = Date.now;
const skewClock = (t) => {
  const before = Date.now;
  let skew = 0;
  Date.now = () => before() + skew;
  // The real clock, not the one before: a test that skews twice must not leave the first skew behind.
  t.after(() => {
    Date.now = realNow;
  });
  return (ms) => {
    skew += ms;
  };
};
const watchBlocks = (f, onBlock = () => {}) => {
  const seen = [];
  const raw = f.replica.client.raw;
  f.replica.client.raw = async (route, options) => {
    if (route.startsWith("/v1/blobs/")) {
      seen.push(f.replica.syncingVolume);
      await onBlock(seen.length);
    }
    return raw(route, options);
  };
  return seen;
};

test("two large downloads finish one after the other and the syncing folder never alternates", async (t) => {
  const f = await fixture(t);
  const zeta = f.daemon.engine.store.addVolume("Zeta");
  const first = crypto.randomBytes(CHUNK * 8 + 1);
  const second = crypto.randomBytes(CHUNK * 8 + 2);
  fs.writeFileSync(path.join(f.volume.path, "first.bin"), first);
  fs.writeFileSync(path.join(zeta.path, "second.bin"), second);
  await f.daemon.engine.cycle();
  await f.client.refresh();
  for (const volume of f.client.state().catalog.volumes) await f.replica.select(volume);
  const tick = skewClock(t);
  const seen = watchBlocks(f, () => tick(2000));
  await sync(f);
  assert.equal(seen.length, 18);
  assert.deepEqual(seen.filter((id, i) => id !== seen[i - 1]), [f.volume.id, zeta.id], "each folder downloads in one stretch");
  assert.deepEqual(fs.readFileSync(f.files.work(f.replica.scope, f.volume.id, "first.bin")), first);
  assert.deepEqual(fs.readFileSync(f.files.work(f.replica.scope, zeta.id, "second.bin")), second);
  assert.equal(f.replica.focus, null);
  assert.equal(await f.store.get(`syncFocus:${f.replica.scope}`), null);
});

test("a small change in a third folder lands within one quick round while a large file downloads", async (t) => {
  const f = await fixture(t);
  const s = f.daemon.engine.store;
  const large = s.addVolume("Beta");
  const small = s.addVolume("Alpha");
  fs.writeFileSync(path.join(small.path, "old.txt"), "old");
  await f.daemon.engine.cycle();
  await f.client.refresh();
  for (const volume of f.client.state().catalog.volumes) await f.replica.select(volume);
  await sync(f);
  const big = crypto.randomBytes(CHUNK * 20 + 3);
  fs.writeFileSync(path.join(large.path, "big.bin"), big);
  fs.writeFileSync(path.join(f.volume.path, "other.bin"), crypto.randomBytes(CHUNK * 20 + 4));
  await f.daemon.engine.cycle();
  const tick = skewClock(t);
  let landedAt = null;
  let askedAt = null;
  let electedAt = null;
  const seen = watchBlocks(f, async () => {
    tick(2000);
    const placed = fs.existsSync(f.files.work(f.replica.scope, small.id, "new.txt"));
    if (placed && landedAt === null) landedAt = seen.filter((id) => id === large.id).length;
    const largeBlocks = seen.filter((id) => id === large.id).length;
    if (electedAt === null && f.replica.focus === large.id) electedAt = largeBlocks;
    if (askedAt === null && electedAt !== null && largeBlocks >= electedAt + 6 && f.replica.syncingVolume === large.id) {
      fs.writeFileSync(path.join(small.path, "new.txt"), "from another device");
      await f.daemon.engine.cycle();
      askedAt = seen.filter((id) => id === large.id).length;
      void f.replica.sync(false, { scheduled: true, hubEvent: true });
    }
  });
  await sync(f);
  assert.ok(askedAt > electedAt, "the large folder became the focus and had its turn");
  assert.ok(landedAt !== null && landedAt <= askedAt + 1, `the change landed after ${landedAt} blocks of the large file`);
  assert.equal(fs.readFileSync(f.files.work(f.replica.scope, small.id, "new.txt"), "utf8"), "from another device");
  assert.deepEqual(fs.readFileSync(f.files.work(f.replica.scope, large.id, "big.bin")), big);
});

// What the Folders row says right now; the engine's part is read at once, before any wait.
const folderRow = async (f, id) => {
  const { syncingVolume: syncing, focus, activity: cycle } = f.replica;
  const waiting = [...f.replica.waiting];
  const { bytesLeft, downloadQueued, folderCaption, folderStatus } = await import("../apps/mobile/src/home-data.js");
  const folder = (await f.replica.store.folders(f.replica.scope)).find((row) => row.id === id);
  const left = bytesLeft(f.client.state().catalog.volumes.find((row) => row.id === id).bytes, folder.bytes);
  const state = folderStatus({
    connected: true,
    syncing: syncing === id,
    completed: folder.completed,
    queued: downloadQueued({ id, waiting, focus, cycle, left }),
    cycle,
  });
  return `${state} · ${folderCaption({ state, left, files: folder.files, local: folder.bytes })}`;
};

// A focus and waiting folders, each with one large file to download; `first` names waiting folders still on their first download,
// and without `queued` the engine starts with no focus and nobody waiting.
const focusAndWaiting = async (t, sizes, { onBlock: setup = () => {}, before = () => {}, first = [], queued = true } = {}) => {
  const f = await fixture(t);
  const s = f.daemon.engine.store;
  const names = ["Zulu", "Yankee"];
  const volumes = [f.volume, ...sizes.slice(1).map((_, index) => s.addVolume(names[index]))];
  const contents = sizes.map((blocks, index) => crypto.randomBytes(CHUNK * blocks + index + 1));
  await f.daemon.engine.cycle();
  await f.client.refresh();
  const later = volumes.filter((_, index) => first.includes("FAB"[index]));
  for (const volume of f.client.state().catalog.volumes)
    if (!later.includes(volumes.find((known) => known.id === volume.id))) await f.replica.select(volume);
  await sync(f);
  for (const [index, volume] of volumes.entries()) fs.writeFileSync(path.join(volume.path, "large.bin"), contents[index]);
  await f.daemon.engine.cycle();
  await f.client.refresh();
  for (const volume of later) await f.replica.select(f.client.state().catalog.volumes.find((known) => known.id === volume.id));
  const [focus, ...waiting] = volumes;
  await before(f, { focus, waiting });
  if (queued) {
    f.replica.focus = focus.id;
    f.replica.waiting = new Set(waiting.map((volume) => volume.id));
  }
  const tick = skewClock(t);
  const letters = new Map(volumes.map((volume, index) => [volume.id, "FAB"[index]]));
  const seq = [];
  watchBlocks(f, () => {
    tick(2000);
    seq.push(letters.get(f.replica.syncingVolume));
    setup(f.replica);
  });
  await sync(f);
  for (const [index, volume] of volumes.entries())
    assert.deepEqual(fs.readFileSync(f.files.work(f.replica.scope, volume.id, "large.bin")), contents[index]);
  assert.equal(f.replica.focus, null);
  assert.equal(f.replica.waiting.size, 0);
  // The stretches of blocks, as ["A", 5], ["F", 25], … in the order they ran.
  return seq.join("").match(/(.)\1*/g).map((run) => [run[0], run.length]);
};

test("a folder waiting behind the focus downloads for one turn a minute and the focus keeps the rest", async (t) => {
  for (const asked of [false, true]) {
    const runs = await focusAndWaiting(t, [40, 12], {
      // Hub events ask for a round at every block: the waiting folder's turn still comes once a minute.
      onBlock: (r) => {
        if (asked) r.roundAsked = true;
      },
    });
    const focusEnds = runs.findLastIndex(([letter]) => letter === "F");
    const turns = runs.slice(0, focusEnds).filter(([letter]) => letter === "A");
    assert.ok(turns.length >= 2, `the waiting folder downloaded while the focus was not done: ${runs.join(" ")}`);
    for (const [, blocks] of turns) assert.ok(blocks <= 6, `one ten-second turn at a time: ${runs.join(" ")}`);
    const first = runs.findIndex(([letter]) => letter === "A");
    const last = runs.findLastIndex(([letter], index) => letter === "A" && index < focusEnds);
    for (const [letter, blocks] of runs.slice(first + 1, last))
      if (letter === "F") assert.ok(blocks >= 20, `the focus keeps the rest of the minute: ${runs.join(" ")}`);
  }
});

test("waiting folders take the minute's download turn one after another, and one that finishes stops waiting", async (t) => {
  const runs = await focusAndWaiting(t, [60, 8, 3], {
    onBlock: (r) => {
      r.roundMs = 20000;
    },
  });
  const order = runs.filter(([letter]) => letter !== "F").map(([letter]) => letter);
  assert.deepEqual(order.slice(0, 3), ["A", "B", "A"], `the one that has waited longest goes first: ${runs.join(" ")}`);
  assert.equal(order.filter((letter) => letter === "B").length, 1, "a folder whose download finished in its turn is not waiting any more");
  const again = runs.findIndex(([letter], index) => letter === "A" && runs.slice(0, index).some(([earlier]) => earlier === "B"));
  assert.ok(again < runs.findLastIndex(([letter]) => letter === "F"), `and leaves the turn to the one still waiting: ${runs.join(" ")}`);
  for (const [index, [letter]] of runs.entries())
    if (letter !== "F" && runs[index + 1] && runs[index - 1])
      assert.ok(runs[index + 1][0] === "F" || runs[index - 1][0] === "F", `never two waiting folders in one round: ${runs.join(" ")}`);
});

test("a waiting folder whose turn never reaches its download leaves the next minute to another", async (t) => {
  const runs = await focusAndWaiting(t, [60, 8, 8], {
    onBlock: (r) => {
      r.roundMs = 20000;
    },
    // Its uploads outlast their turn for as long as the focus lasts.
    before: (f, { focus, waiting: [busy] }) => {
      const push = f.replica.push.bind(f.replica);
      f.replica.push = async (folder) => {
        if (folder.id === busy.id && f.replica.focus === focus.id)
          throw Object.assign(new Error("Continuing next turn"), { code: "SYNC_YIELD" });
        return push(folder);
      };
    },
  });
  const focusEnds = runs.findLastIndex(([letter]) => letter === "F");
  const others = runs.slice(0, focusEnds).filter(([letter]) => letter !== "F").map(([letter]) => letter);
  assert.ok(others.length >= 2 && others.every((letter) => letter === "B"), `the other waiting folder had the turns: ${runs.join(" ")}`);
});

test("a synced folder behind the focus reads Waiting with what is left, the focus too while another has its turn, and both end up to date", async (t) => {
  let f;
  let ids;
  const seen = { F: [], A: [] };
  await focusAndWaiting(t, [40, 12], {
    before: (fixture, { focus, waiting }) => {
      f = fixture;
      ids = { F: focus.id, A: waiting[0].id };
    },
    onBlock: (r) => {
      const [turn, other] = r.syncingVolume === ids.F ? ["F", "A"] : ["A", "F"];
      seen[turn].push(folderRow(f, ids[other]));
    },
  });
  const whileFocused = await Promise.all(seen.F);
  assert.ok(whileFocused.includes("Waiting · 12.0 MB to download"), `the folder behind the focus: ${[...new Set(whileFocused)].join(", ")}`);
  const duringTurn = await Promise.all(seen.A);
  assert.ok(duringTurn.includes("Waiting · 40.0 MB to download"), `the focus behind a minute's turn: ${[...new Set(duringTurn)].join(", ")}`);
  for (const id of Object.values(ids))
    assert.match(await folderRow(f, id), /^Up to date · 1 file · /);
});

test("a synced folder behind another's first download reads Waiting from its first block, between turns too, before the engine lists it", async (t) => {
  let f;
  let last;
  const seen = [];
  const between = [];
  let listed = false;
  const runs = await focusAndWaiting(t, [40, 50], {
    queued: false,
    before: (fixture, { waiting }) => {
      f = fixture;
      last = waiting[0].id;
      // What the screen is told: every change the engine announces, the ones with no folder in turn included.
      const changed = f.replica.changed;
      f.replica.changed = (...args) => {
        listed ||= f.replica.waiting.has(last);
        if (!listed && seen.length && f.replica.activity && !f.replica.syncingVolume) between.push(folderRow(f, last));
        return changed.apply(f.replica, args);
      };
    },
    onBlock: (r) => {
      listed ||= r.waiting.has(last);
      if (!listed && r.syncingVolume !== last) seen.push(folderRow(f, last));
    },
  });
  assert.equal(runs[0][0], "F", "the smaller download goes first");
  const rows = await Promise.all(seen);
  assert.ok(rows.length >= 20, `most of a minute passes before the engine lists it: ${rows.length}`);
  assert.deepEqual([...new Set(rows)], ["Waiting · 50.0 MB to download"]);
  const gaps = await Promise.all(between);
  assert.ok(gaps.length, "the engine announced a change with nobody in turn");
  assert.deepEqual([...new Set(gaps)], ["Waiting · 50.0 MB to download"], "the word does not blink between turns");
});

test("a folder still on its first download waits for the focus and takes no minute turn", async (t) => {
  const runs = await focusAndWaiting(t, [40, 12, 6], {
    onBlock: (r) => {
      r.roundMs = 20000;
    },
    first: ["A"],
  });
  const focusEnds = runs.findLastIndex(([letter]) => letter === "F");
  const whileFocused = runs.slice(0, focusEnds).map(([letter]) => letter);
  assert.equal(whileFocused.includes("A"), false, `first downloads still finish one after another: ${runs.join(" ")}`);
  assert.ok(whileFocused.includes("B"), `the synced folder behind it has its turn: ${runs.join(" ")}`);
});

test("album uploads of a waiting folder go before the focus's download, and between its minute turns its own download waits behind it", async (t) => {
  const f = await galleryFixture(t),
    { replica: r } = f;
  await f.enable();
  await sync(f);
  const focus = f.daemon.engine.store.addVolume("Alpha");
  const big = crypto.randomBytes(CHUNK * 6 + 5);
  fs.writeFileSync(path.join(focus.path, "film.bin"), big);
  fs.writeFileSync(path.join(f.volume.path, "from-another-device.bin"), crypto.randomBytes(CHUNK * 3 + 1));
  await f.daemon.engine.cycle();
  await f.client.refresh();
  await r.select(f.client.state().catalog.volumes.find((v) => v.id === focus.id));
  r.focus = focus.id;
  r.waiting = new Set([f.volume.id]);
  r.relievedAt = Date.now();
  const order = [];
  const cycle = r.gallery.cycle.bind(r.gallery);
  r.gallery.cycle = async (folder) => {
    order.push(`uploads ${folder.id}`);
    return cycle(folder);
  };
  watchBlocks(f, () => {
    if (order.at(-1) !== `download ${r.syncingVolume}`) order.push(`download ${r.syncingVolume}`);
  });
  await sync(f);
  assert.deepEqual(order, [`uploads ${f.volume.id}`, `download ${focus.id}`, `uploads ${f.volume.id}`, `download ${f.volume.id}`]);
  assert.deepEqual(fs.readFileSync(f.files.work(r.scope, focus.id, "film.bin")), big);
});

// Uploads at five seconds a block and downloads at two, as the stretches they ran in: ["U", 12], ["D", 30], …
const stretches = (t, r, onUpload = () => {}) => {
  const tick = skewClock(t);
  const seq = [];
  const raw = r.client.raw;
  r.client.raw = async (route, options) => {
    if (route.startsWith("/v1/uploads/")) {
      tick(5000);
      seq.push("U");
      onUpload();
    } else if (route.startsWith("/v1/blobs/")) {
      tick(2000);
      seq.push("D");
    }
    return raw(route, options);
  };
  return () => seq.join("").match(/(.)\1*/g).map((run) => [run[0], run.length]);
};
// Uploads take about a minute at a time (twelve blocks) and every download stretch between two of them about a minute too (thirty).
const assertAlternates = (runs, blocks) => {
  const sent = runs.filter(([letter]) => letter === "U");
  assert.equal(sent.reduce((n, [, count]) => n + count, 0), blocks, runs.join(" "));
  assert.ok(sent.length >= 2, runs.join(" "));
  for (const [, count] of sent.slice(0, -1))
    assert.ok(count >= 10 && count <= 13, `a minute of uploads, not one ten-second turn: ${runs.join(" ")}`);
  for (const [letter, count] of runs.slice(runs.indexOf(sent[0]) + 1, runs.indexOf(sent.at(-1))))
    if (letter === "D") assert.ok(count >= 26 && count <= 36, `the download keeps about a minute between them: ${runs.join(" ")}`);
};

test("photos queued behind another folder's long download upload for a minute of each round, and the download has a minute of its own", async (t) => {
  // On screen every photo the phone sends comes back as a hub event asking for a round.
  for (const events of [false, true]) {
    const f = await galleryFixture(t, albumAssets(24)),
      { replica: r, volume, store } = f;
    const focus = f.daemon.engine.store.addVolume(events ? "Bravo" : "Alpha");
    const film = crypto.randomBytes(CHUNK * 80 + 1);
    fs.writeFileSync(path.join(focus.path, "film.bin"), film);
    await f.daemon.engine.cycle();
    await f.client.refresh();
    await r.select(f.client.state().catalog.volumes.find((v) => v.id === focus.id));
    await f.enable();
    r.focus = focus.id;
    const runs = stretches(t, r, () => {
      if (events) r.roundAsked = true;
    });
    await sync(f);
    assertAlternates(runs(), 24);
    assert.equal((await store.gallerySummary(r.scope, volume.id)).pending, 0);
    assert.deepEqual(fs.readFileSync(f.files.work(r.scope, focus.id, "film.bin")), film);
  }
});

test("a photo cut by the end of its minute behind a download resumes from the same export, and the download still has its minute", async (t) => {
  const f = await galleryFixture(t, albumAssets(10)),
    { replica: r, volume, store } = f;
  for (const asset of f.assets) f.data.set(asset.id, crypto.randomBytes(CHUNK * 4 + Number(asset.id)));
  const focus = f.daemon.engine.store.addVolume("Alpha");
  const film = crypto.randomBytes(CHUNK * 150 + 1);
  fs.writeFileSync(path.join(focus.path, "film.bin"), film);
  await f.daemon.engine.cycle();
  await f.client.refresh();
  await r.select(f.client.state().catalog.volumes.find((v) => v.id === focus.id));
  await f.enable();
  r.focus = focus.id;
  const runs = stretches(t, r);
  await sync(f);
  assertAlternates(runs(), 50);
  assert.equal(f.exports.length, 10, "no photo was exported again after its upload was cut");
  assert.equal((await store.gallerySummary(r.scope, volume.id)).pending, 0);
});

test("a folder's own files queued behind another folder's long download upload for a minute of each round too", async (t) => {
  const f = await fixture(t),
    { replica: r } = f;
  const plain = f.daemon.engine.store.addVolume("Bravo");
  await f.daemon.engine.cycle();
  await f.client.refresh();
  for (const volume of f.client.state().catalog.volumes) await r.select(volume);
  await sync(f);
  const film = crypto.randomBytes(CHUNK * 80 + 1);
  fs.writeFileSync(path.join(f.volume.path, "film.bin"), film);
  await f.daemon.engine.cycle();
  for (let i = 0; i < 24; i++) fs.writeFileSync(f.files.work(r.scope, plain.id, `note-${i}.bin`), crypto.randomBytes(1000 + i));
  r.focus = f.volume.id;
  const runs = stretches(t, r);
  await sync(f);
  assertAlternates(runs(), 24);
  assert.deepEqual(await f.store.pending(r.scope, plain.id), []);
  assert.deepEqual(fs.readFileSync(f.files.work(r.scope, f.volume.id, "film.bin")), film);
});

test("an album pass that sent a photo does not spend the rest of its minute on photos that cannot be sent", async (t) => {
  const f = await galleryFixture(t, albumAssets(40)),
    { replica: r, volume, store } = f;
  const tick = skewClock(t);
  const exported = f.media.export;
  f.media.export = async (id, destination) => {
    if (id !== f.assets[0].id) {
      tick(2000);
      throw new Error("The original is in the cloud.");
    }
    tick(5000);
    return exported(id, destination);
  };
  await f.enable();
  await r.sync();
  const summary = await store.gallerySummary(r.scope, volume.id);
  assert.equal(summary.accepted, 1);
  assert.ok(summary.failed >= 2 && summary.failed <= 8, `the pass stops a turn after its last sending batch, not a minute later: ${summary.failed} failed`);
  assert.equal(r.moreGalleryWork, true, "the rest is owed to the next cycle");
});

test("an album with photos queued and uploads turned off leaves the focus its ordinary turn when a round is asked", async (t) => {
  const f = await galleryFixture(t, albumAssets(12)),
    { replica: r, volume, store } = f;
  f.media.export = async () => {
    throw new Error("The original is in the cloud.");
  };
  const turnMs = r.turnMs;
  r.turnMs = 0;
  await f.enable();
  await r.sync();
  r.turnMs = turnMs;
  await r.gallery.setEnabled(volume.id, false);
  assert.ok((await store.gallerySummary(r.scope, volume.id)).pending > 0, "photos stay queued while uploads are off");
  const focus = f.daemon.engine.store.addVolume("Alpha");
  fs.writeFileSync(path.join(focus.path, "film.bin"), crypto.randomBytes(CHUNK * 40 + 1));
  await f.daemon.engine.cycle();
  await f.client.refresh();
  await r.select(f.client.state().catalog.volumes.find((v) => v.id === focus.id));
  r.focus = focus.id;
  const cycles = [];
  const cycle = r.cycle.bind(r);
  r.cycle = async () => {
    cycles.push(0);
    return cycle();
  };
  const tick = skewClock(t);
  watchBlocks(f, () => {
    tick(2000);
    cycles[cycles.length - 1]++;
    // A hub event or an action on the phone at every block.
    r.roundAsked = true;
  });
  await r.sync();
  const downloading = cycles.filter((blocks) => blocks > 0);
  assert.ok(downloading.length >= 4 && Math.max(...downloading) <= 8, `the asked rounds come a turn apart, not a minute: ${downloading.join(" ")}`);
});

test("an album that is the focus alternates a minute of its uploads with a minute of its own download", async (t) => {
  for (const events of [false, true]) {
    const f = await galleryFixture(t, albumAssets(30)),
      { replica: r, volume, store } = f;
    const film = crypto.randomBytes(CHUNK * 70 + 1);
    fs.writeFileSync(path.join(volume.path, "from-another-device.bin"), film);
    await f.daemon.engine.cycle();
    await f.enable();
    r.focus = volume.id;
    const runs = stretches(t, r, () => {
      if (events) r.roundAsked = true;
    });
    await sync(f);
    assertAlternates(runs(), 30);
    assert.equal((await store.gallerySummary(r.scope, volume.id)).pending, 0);
    assert.deepEqual(fs.readFileSync(f.files.work(r.scope, volume.id, "from-another-device.bin")), film);
  }
});

test("the focus survives a new run and goes with pause, Stop syncing and a lost link", async (t) => {
  const f = await fixture(t);
  const zeta = f.daemon.engine.store.addVolume("Zeta");
  fs.writeFileSync(path.join(f.volume.path, "first.bin"), crypto.randomBytes(CHUNK * 8 + 1));
  fs.writeFileSync(path.join(zeta.path, "second.bin"), crypto.randomBytes(CHUNK * 8 + 2));
  await f.daemon.engine.cycle();
  await f.client.refresh();
  for (const volume of f.client.state().catalog.volumes) await f.replica.select(volume);
  const tick = skewClock(t);
  watchBlocks(f, () => {
    tick(4000);
    if (f.replica.focus) f.replica.stop();
  });
  await f.replica.sync();
  const saved = await f.store.get(`syncFocus:${f.replica.scope}`);
  assert.equal(saved?.focus, f.volume.id, "the folder that outlasted its turn is saved as the focus");
  const reopened = new Replica({ store: f.store, files: f.files, client: f.client, platform: "ios" });
  await reopened.load();
  assert.equal(reopened.focus, f.volume.id);
  await reopened.pause(true);
  assert.equal(reopened.focus, null);
  assert.equal(await f.store.get(`syncFocus:${f.replica.scope}`), null, "pausing drops it");
  await reopened.pause(false);
  reopened.focus = zeta.id;
  reopened.waiting = new Set([f.volume.id]);
  await reopened.saveFocus();
  await reopened.unselect(zeta.id);
  assert.deepEqual(await f.store.get(`syncFocus:${f.replica.scope}`), { focus: null, waiting: [f.volume.id] }, "Stop syncing drops that folder");
  await f.client.disconnect();
  await reopened.sync();
  assert.equal(await f.store.get(`syncFocus:${f.replica.scope}`), null, "a phone that left the hub keeps no focus");
});

test("an upload that yields behind the focus still reaches the hub in the same run", async (t) => {
  const f = await fixture(t);
  const b = f.daemon.engine.store.addVolume("Bravo");
  const c = f.daemon.engine.store.addVolume("Charlie");
  await f.daemon.engine.cycle();
  await f.client.refresh();
  for (const volume of f.client.state().catalog.volumes) await f.replica.select(volume);
  await sync(f);
  const tick = skewClock(t);
  const raw = f.replica.client.raw;
  f.replica.client.raw = async (route, options) => {
    if (route.startsWith("/v1/uploads/")) tick(2000);
    return raw(route, options);
  };
  const first = crypto.randomBytes(CHUNK * 8 + 1);
  const second = crypto.randomBytes(CHUNK * 8 + 2);
  fs.writeFileSync(f.files.work(f.replica.scope, b.id, "b.bin"), first);
  fs.writeFileSync(f.files.work(f.replica.scope, c.id, "c.bin"), second);
  await f.replica.sync();
  assert.equal(f.replica.error, null);
  assert.deepEqual(fs.readFileSync(path.join(b.path, "b.bin")), first);
  assert.deepEqual(fs.readFileSync(path.join(c.path, "c.bin")), second, "the folder behind the focus finished its upload");
  assert.deepEqual(await f.store.pending(f.replica.scope, c.id), []);
});

test("hub events from another folder's uploads leave the focus a full turn in every round", async (t) => {
  const f = await fixture(t);
  const b = f.daemon.engine.store.addVolume("Bravo");
  await f.daemon.engine.cycle();
  await f.client.refresh();
  for (const volume of f.client.state().catalog.volumes) await f.replica.select(volume);
  await sync(f);
  fs.writeFileSync(path.join(f.volume.path, "big.bin"), crypto.randomBytes(CHUNK * 40 + 1));
  await f.daemon.engine.cycle();
  const tick = skewClock(t);
  const raw = f.replica.client.raw;
  const api = f.replica.client.api;
  const seq = [];
  let started = false;
  f.replica.client.api = async (route, ...rest) => {
    const answer = await api(route, ...rest);
    if (route === "/v1/propose") void f.replica.sync(false, { scheduled: true, hubEvent: true });
    return answer;
  };
  f.replica.client.raw = async (route, options) => {
    if (route.startsWith("/v1/uploads/") || route.startsWith("/v1/blobs/")) {
      tick(2000);
      seq.push(f.replica.syncingVolume === b.id ? "B" : "A");
      if (!started && f.replica.focus === f.volume.id) {
        started = true;
        for (let i = 0; i < 20; i++) fs.writeFileSync(f.files.work(f.replica.scope, b.id, `p${i}.bin`), crypto.randomBytes(CHUNK * 2 + i));
        f.replica.lastInventory.delete(b.id);
        void f.replica.sync(false, { scheduled: true, hubEvent: true });
      }
    }
    return raw(route, options);
  };
  await sync(f);
  const stretches = seq.join("").match(/A+/g).slice(1, -1);
  assert.ok(stretches.length > 0, seq.join(""));
  for (const stretch of stretches) assert.ok(stretch.length >= 5, `the focus got ${stretch.length} blocks between rounds: ${seq.join("")}`);
});

test("a deleted path followed by a new one never lets a stale case-alias index through", async (t) => {
  const f = await fixture(t);
  await f.replica.select(f.client.state().catalog.volumes[0]);
  await sync(f);
  fs.writeFileSync(path.join(f.volume.path, "zz-last.txt"), "last");
  await f.daemon.engine.cycle();
  await sync(f);
  const before = await f.replica.aliasIndex(f.volume.id);
  const top = await f.store.db.getFirstAsync("SELECT path FROM files ORDER BY rowid DESC LIMIT 1");
  await f.store.forgetExcluded(f.replica.scope, f.volume.id, (name) => name === top.path);
  const known = await f.store.current(f.replica.scope, f.volume.id, ".arcaignore");
  await f.store.put(f.replica.scope, { ...known, volume: f.volume.id, path: "Photos/IMG_1.JPG", rev: 999999, hash: "a".repeat(64), size: 1 });
  const after = await f.replica.aliasIndex(f.volume.id);
  assert.notEqual(after, before);
  assert.ok(after.aliases.has("photos/img_1.jpg"));
  assert.equal(after.aliases.has(top.path.toLowerCase()), false);
});

const focusWithWaiting = async (t) => {
  const f = await fixture(t);
  const s = f.daemon.engine.store;
  const failing = s.addVolume("Bravo");
  const waiting = s.addVolume("Whiskey");
  await f.daemon.engine.cycle();
  await f.client.refresh();
  for (const volume of f.client.state().catalog.volumes) await f.replica.select(volume);
  await sync(f);
  await f.store.set(`lastSync:${f.replica.scope}`, null);
  const log = [];
  const set = f.store.set.bind(f.store);
  f.store.set = async (key, value) => {
    if (key === `lastSync:${f.replica.scope}`) log.push("lastSync");
    return set(key, value);
  };
  f.replica.focus = f.volume.id;
  f.replica.waiting = new Set([waiting.id]);
  // The waiting folder has just had its download turn of the minute.
  f.replica.relievedAt = Date.now();
  return { f, failing, waiting, log };
};

test("a folder that fails in a round is retried in another round before the run counts as synced", async (t) => {
  const { f, failing, waiting, log } = await focusWithWaiting(t);
  const pull = f.replica.pull.bind(f.replica);
  f.replica.pull = async (folder) => {
    log.push(folder.id);
    if (folder.id === failing.id) throw new Error("disk said no");
    return pull(folder);
  };
  await f.replica.sync();
  assert.ok(log.includes(waiting.id), "the waiting folder had its turn");
  assert.equal(log.filter((id) => id === failing.id).length, 2, log.join(" "));
  assert.match(f.replica.error, /Bravo: disk said no/);
  assert.ok(!log.includes("lastSync"), "a run that still has a failing folder never records a completed sync");
});

test("a folder whose requests failed in a round gets its retry in a round before the run counts as synced", async (t) => {
  const { f, failing, waiting, log } = await focusWithWaiting(t);
  f.replica.retryDelay = () => 0;
  const pull = f.replica.pull.bind(f.replica);
  f.replica.pull = async (folder) => {
    log.push(folder.id);
    if (folder.id === failing.id && log.filter((id) => id === failing.id).length === 1)
      throw Object.assign(new Error("hub dropped the request"), { hubUnavailable: true });
    return pull(folder);
  };
  await sync(f);
  assert.ok(log.includes(waiting.id), "the waiting folder had its turn");
  assert.equal(log.filter((id) => id === failing.id).length, 2, log.join(" "));
  assert.ok(log.lastIndexOf(failing.id) < log.indexOf("lastSync"), log.join(" "));
});

test("slow preparation before the focus's first block leaves it a full turn while rounds are asked continually", async (t) => {
  const f = await fixture(t);
  await f.replica.select(f.client.state().catalog.volumes[0]);
  await sync(f);
  for (let i = 0; i < 10; i++) fs.writeFileSync(path.join(f.volume.path, `ep${i}.bin`), crypto.randomBytes(CHUNK * 2 + i));
  await f.daemon.engine.cycle();
  const tick = skewClock(t);
  const api = f.replica.client.api;
  f.replica.client.api = async (route, ...rest) => {
    if (route.startsWith("/v1/changes")) tick(15000);
    return api(route, ...rest);
  };
  const stretches = [];
  const cycle = f.replica.cycle.bind(f.replica);
  f.replica.cycle = async () => {
    stretches.push(0);
    return cycle();
  };
  watchBlocks(f, () => {
    tick(2000);
    if (f.replica.focusTurn) stretches[stretches.length - 1]++;
    f.replica.roundAsked = true;
  });
  await sync(f);
  const focused = stretches.slice(1, -1);
  assert.ok(focused.length > 0, stretches.join(" "));
  for (const blocks of focused) assert.ok(blocks >= 5, `the focus got ${blocks} blocks in a cycle: ${stretches.join(" ")}`);
});

test("a hub lost during a round brings every folder back in a round before the run counts as synced", async (t) => {
  const { f, failing, waiting, log } = await focusWithWaiting(t);
  f.replica.retryDelay = () => 0;
  let lost = 0;
  const answers = f.replica.hubStillAnswers.bind(f.replica);
  f.replica.hubStillAnswers = async () => (lost === 1 && ++lost ? false : answers());
  const pull = f.replica.pull.bind(f.replica);
  f.replica.pull = async (folder) => {
    log.push(folder.id);
    if (folder.id === failing.id && !lost) {
      lost = 1;
      throw Object.assign(new Error("hub went away"), { hubUnavailable: true });
    }
    return pull(folder);
  };
  await f.replica.sync().catch(() => {});
  if (f.replica.active) await f.replica.active;
  assert.equal(lost, 2, "the hub stopped answering after the folder's request failed");
  assert.ok(log.includes(waiting.id), "the waiting folder had its turn");
  assert.equal(log.filter((id) => id === failing.id).length, 2, log.join(" "));
  assert.ok(log.lastIndexOf(failing.id) < log.indexOf("lastSync"), log.join(" "));
});

const tracing = (r) => {
  const lines = [];
  r.trace.print = (line) => lines.push(JSON.parse(line));
  return { take: (event) => lines.splice(0).filter((line) => !event || line.event === event) };
};

test("every cycle leaves one trace line saying how it ended", async (t) => {
  const f = await fixture(t);
  const { replica: r, volume } = f;
  await r.select(f.client.state().catalog.volumes[0]);
  await sync(f);
  const trace = tracing(r);
  const ended = async (run) => {
    await run();
    const cycles = trace.take("cycle");
    assert.equal(cycles.length, 1, JSON.stringify(cycles));
    return cycles[0];
  };
  const cycle = () => r.sync();

  const complete = await ended(cycle);
  assert.equal(complete.ended, "complete");
  assert.ok(Number.isFinite(complete.ms) && Number.isFinite(Date.parse(complete.at)));

  f.offline();
  const away = await ended(cycle);
  assert.equal(away.ended, "hub unreachable");
  assert.match(away.message, /Network request failed/);
  f.online();

  const pull = r.pull;
  const during = (work) => {
    r.pull = async () => {
      r.pull = pull;
      await work();
      r.check();
    };
  };
  for (const [stop, expected] of [
    [() => r.suspend(), "suspended"],
    [() => r.suspend("watchdog"), "watchdog"],
    [() => r.stop(), "stopped"],
    [() => r.pause(true), "paused"],
  ]) {
    during(stop);
    assert.equal((await ended(cycle)).ended, expected);
  }
  await r.pause(false);

  r.pull = async () => {
    r.pull = pull;
    throw Object.assign(new Error("disk is broken"), { code: "EIO" });
  };
  await r.sync();
  const failed = trace.take();
  const folder = failed.find((line) => line.event === "folder");
  assert.deepEqual(
    [folder.folder, folder.during, folder.ended, folder.code, folder.message],
    [volume.id, "download", "failed", "EIO", "disk is broken"],
  );
  assert.equal(failed.find((line) => line.event === "cycle").ended, "error");

  r.pull = async () => {
    r.pull = pull;
    throw Object.assign(new Error("Continuing next turn"), { code: "SYNC_YIELD" });
  };
  await r.sync();
  const turns = trace.take();
  assert.equal(turns.find((line) => line.event === "folder").ended, "yielded");
  assert.deepEqual(turns.filter((line) => line.event === "cycle").map((line) => line.ended), ["yielded", "complete"]);

  r.pull = async () => {
    r.pull = pull;
    throw Object.assign(new Error("busy"), { code: "SNAPSHOT_BUSY" });
  };
  await r.sync();
  assert.equal(trace.take("cycle")[0].ended, "more work");

  await f.store.set("onboarding", true);
  assert.equal((await ended(cycle)).ended, "not set up");
  await r.trace.writing;
  assert.equal((await f.store.traced()).at(-1).ended, "not set up", "the line is durable");
});

test("a run suspended while it waits for the hub ends there instead of retrying", async (t) => {
  const f = await fixture(t);
  const { replica: r } = f;
  await r.select(f.client.state().catalog.volumes[0]);
  await sync(f);
  r.transfer = { active: true, begin: async () => true, end: async () => {} };
  r.pull = async () => {
    f.offline();
    throw Object.assign(new Error("Network request failed"), { hubUnavailable: true });
  };
  r.retryDelay = () => 60000;
  const trace = tracing(r);
  const waiting = r.waitToRetry.bind(r);
  let waits = 0;
  r.waitToRetry = (ms) => {
    waits++;
    setTimeout(() => r.suspend(), 5);
    return waiting(ms);
  };
  await r.sync();
  const lines = trace.take();
  assert.equal(waits, 1);
  assert.deepEqual(lines.filter((line) => line.event === "run").map((line) => line.ended), ["suspended"]);
  assert.equal(lines.filter((line) => line.event === "cycle").length, 1);
});

test("the trace names each scanned page and each photo that failed, was released or is pending again", async (t) => {
  const f = await galleryFixture(t);
  const { replica: r, volume } = f;
  await f.enable();
  const trace = tracing(r);
  f.data.delete("photo-1");
  f.media.exists = async () => true;
  await r.sync(true);
  const first = trace.take();
  const [scan] = first.filter((line) => line.event === "scan");
  assert.deepEqual(
    [scan.folder, scan.album, scan.sort, scan.offset, scan.assets, scan.changed, scan.more],
    [volume.id, "camera", "created", null, 1, 1, false],
  );
  const photo = first.find((line) => line.event === "photo");
  assert.deepEqual([photo.folder, photo.photo, photo.ended, photo.code], [volume.id, "photo-1", "failed", "SOURCE_UNAVAILABLE"]);
  assert.match(photo.message, /no longer accessible/);
  assert.ok(first.some((line) => line.event === "folder" && line.during === "photos" && line.ended === "failed"));

  f.media.exists = async () => false;
  await r.sync(true);
  assert.equal(trace.take("photo")[0].ended, "released");

  f.data.set("photo-1", Buffer.from("original photo-1"));
  await r.sync(true);
  assert.equal(trace.take("photo")[0].ended, "pending: back in the library");

  f.assets[0].modificationTime = 1750000009000;
  await r.sync(true);
  const edited = trace.take();
  assert.equal(edited.find((line) => line.event === "photo").ended, "pending: edited after upload");
  assert.doesNotMatch(JSON.stringify(edited), /original photo-1/);
});

test("a run suspended while its retry is starting ends there, and the next sync runs behind it", async (t) => {
  const f = await fixture(t);
  const { replica: r, store } = f;
  await r.select(f.client.state().catalog.volumes[0]);
  await sync(f);
  r.transfer = { active: true, begin: async () => true, end: async () => {} };
  r.pull = async () => {
    f.offline();
    throw Object.assign(new Error("Network request failed"), { hubUnavailable: true });
  };
  r.retryDelay = () => 5;
  const trace = tracing(r);
  const get = store.get.bind(store);
  let reads = 0;
  let next;
  store.get = async (key, fallback) => {
    if (key === "onboarding" && ++reads === 2) r.suspend();
    return get(key, fallback);
  };
  const refresh = r.refreshCatalog.bind(r);
  r.refreshCatalog = () => {
    if (reads === 2 && !next) {
      assert.equal(r.stopped, false, "the starting cycle already cleared the stop");
      next = r.sync();
    }
    return refresh();
  };
  let waits = 0;
  const waiting = r.waitToRetry.bind(r);
  r.waitToRetry = (ms) => (waits++, waiting(ms));
  await r.sync();
  assert.equal(waits, 1, "a cut run never waits again");
  assert.deepEqual(trace.take("cycle").slice(0, 2).map((line) => line.ended), ["hub unreachable", "suspended"]);
  r.transfer.active = false;
  await next;
  assert.ok(reads >= 3, "the sync asked for meanwhile ran afterwards");
});

test("the trace names the phase a turn was cut in, and a run cut while it verifies files", async (t) => {
  const f = await galleryFixture(t);
  const { replica: r } = f;
  await f.enable();
  await sync(f);
  const trace = tracing(r);
  const cycle = r.gallery.cycle;
  r.gallery.cycle = async () => {
    r.suspend();
    r.check();
  };
  await r.sync();
  let folder = trace.take("folder")[0];
  assert.deepEqual([folder.during, folder.ended], ["photos", "suspended"]);
  r.gallery.cycle = async () => {
    f.offline();
    throw Object.assign(new Error("Network request failed"), { hubUnavailable: true });
  };
  await r.sync();
  folder = trace.take("folder")[0];
  assert.deepEqual([folder.during, folder.ended], ["photos", "failed"]);
  f.online();
  r.gallery.cycle = cycle;
  r.verifyHashes = async () => {
    r.suspend("watchdog");
    r.check();
  };
  await r.sync();
  assert.equal(trace.take("cycle").at(-1).ended, "watchdog");
});

test("a page of many changed photos and a retry of them all leave counts, not a line each", async (t) => {
  const assets = Array.from({ length: 30 }, (_, n) => ({
    id: `photo-${n}`,
    filename: `IMG_${n}.HEIC`,
    creationTime: 1750000000000 + n,
    modificationTime: 1750000000000,
  }));
  const f = await galleryFixture(t, assets);
  const { replica: r } = f;
  await f.enable();
  f.data.clear();
  f.media.exists = async () => true;
  const trace = tracing(r);
  await r.sync();
  trace.take();
  for (const asset of assets) asset.modificationTime += 1000;
  await r.sync(true);
  const lines = trace.take();
  assert.equal(lines.filter((line) => line.event === "photo" && line.ended.startsWith("pending")).length, 10);
  assert.equal(lines.find((line) => line.event === "scan").pending, 30);
  const retried = lines.filter((line) => line.event === "photos");
  assert.deepEqual(retried.map((line) => [line.ended, line.photos]), [["due again", 30]]);
});

const exporting = (f) => {
  const pending = new Map();
  const moves = new Map();
  f.media.cancelExport = (stage) => pending.get(stage)?.(new Error("Photo export cancelled"));
  f.media.exportMoves = (stage) => moves.get(stage) || 0;
  f.replica.gallery.exportPollMs = 5;
  f.media.export = (id, stage) => new Promise((resolve, reject) => pending.set(stage, reject));
  return { pending, moves };
};
const soon = async (ready) => {
  for (let i = 0; i < 400 && !ready(); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(ready());
};

test("an original that keeps arriving for longer than the watchdog allows is still a run that moves", async (t) => {
  const f = await galleryFixture(t);
  await f.enable();
  const r = f.replica;
  const { pending, moves } = exporting(f);
  const run = r.sync();
  await soon(() => pending.size);
  await new Promise((resolve) => setTimeout(resolve, 30));
  r.lastChangeAt = 0;
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(r.lastChangeAt, 0, "an export that stands still holds nothing off");
  moves.set([...pending.keys()][0], 1);
  await soon(() => r.lastChangeAt > 0);
  await r.suspend("test");
  await run;
});

test("stopping a run cancels the export it waits for, and the photo is sent later instead of failing", async (t) => {
  const f = await galleryFixture(t);
  await f.enable();
  const r = f.replica;
  const exporter = f.media.export;
  const { pending } = exporting(f);
  const run = r.sync();
  await soon(() => pending.size);
  await r.suspend("test");
  let timer;
  await Promise.race([run, new Promise((_, reject) => (timer = setTimeout(() => reject(new Error("the run still waits for the export")), 3000)))]);
  clearTimeout(timer);
  assert.equal((await f.store.gallerySummary(r.scope, f.volume.id)).failed, 0);
  f.media.export = exporter;
  await sync(f);
  const summary = await f.store.gallerySummary(r.scope, f.volume.id);
  assert.equal(summary.failed, 0);
  assert.ok(summary.accepted > 0);
});

test("a pause resumed before the cancelled export answers does not mark its photo as failed", async (t) => {
  const f = await galleryFixture(t);
  await f.enable();
  const r = f.replica;
  const { pending } = exporting(f);
  f.media.cancelExport = () => {};
  const run = r.sync();
  await soon(() => pending.size);
  const waiting = [...pending.values()];
  await r.pause(true);
  await r.pause(false);
  for (const reject of waiting) reject(new Error("Photo export cancelled"));
  await run;
  assert.equal((await f.store.gallerySummary(r.scope, f.volume.id)).failed, 0);
});

test("pausing while Add photos exports a library video cancels the export", async (t) => {
  const f = await galleryFixture(t);
  await f.enable();
  const r = f.replica;
  const { pending } = exporting(f);
  const adding = r.gallery.addPhotos(f.volume.id, [{ assetId: f.assets[0].id, fileName: f.assets[0].filename, uri: "file:///unused", type: "image" }]);
  adding.catch(() => {});
  await soon(() => pending.size);
  await r.pause(true);
  await assert.rejects(adding, { code: "SYNC_INTERRUPTED" });
  assert.equal(r.importing, false);
  assert.equal(r.syncAbort, null);
  assert.equal((await f.store.gallerySummary(r.scope, f.volume.id)).failed, 0);
});

test("an export is limited by the time without a new block, never by its total time, and says so on both systems", () => {
  const module = "../apps/mobile/modules/arca-network/";
  const swift = fs.readFileSync(new URL(`${module}ios/GalleryExport.swift`, import.meta.url), "utf8");
  const kotlin = fs.readFileSync(new URL(`${module}android/src/main/java/expo/modules/arcanetwork/GalleryExport.kt`, import.meta.url), "utf8");
  assert.match(swift, /try handle\.write\(contentsOf: data\)\s+movedAt = DispatchTime\.now\(\)\.uptimeNanoseconds/);
  assert.match(swift, /options\.progressHandler = \{ state\.downloaded\(\$0\) \}/);
  assert.match(swift, /if idle < stallSeconds \{ return watch\(state, after: stallSeconds - idle\) \}/);
  assert.match(swift, /if let error = state\.append\(data\) \{ state\.stop\(error\) \}/);
  assert.doesNotMatch(swift, /\.now\(\) \+ 90/);
  assert.match(swift, /"Original download timed out\. Keep the app open and retry\."/);
  assert.match(kotlin, /while \(true\) \{\s+check\(!state\.cancelled\) \{ "Photo export cancelled" \}\s+val asked = System\.nanoTime\(\)\s+val count = input\.read\(buffer\)\s+check\(System\.nanoTime\(\) - asked < 90_000_000_000L\) \{ "Photo export timed out\. Keep the app open and retry\." \}/);
  assert.doesNotMatch(kotlin, /deadline/);
  for (const file of ["ios/ArcaNetworkModule.swift", "android/src/main/java/expo/modules/arcanetwork/ArcaNetworkModule.kt"]) {
    const native = fs.readFileSync(new URL(module + file, import.meta.url), "utf8");
    for (const name of ["cancelGalleryExport", "galleryExportMoves"]) assert.ok(native.includes(`Function("${name}")`), `${file} ${name}`);
  }
});
