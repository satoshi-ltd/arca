import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import net from "node:net";
import http from "node:http";
import path from "node:path";
import { init, digest, Store, onContainerMount } from "../packages/daemon/storage.js";
import { start } from "../packages/daemon/server.js";
import { DEFAULT_IGNORE, readIgnore } from "../packages/daemon/exclusions.js";
import { applyFolderRetention } from "../packages/daemon/maintenance.js";
import { FIXED_POLICY } from "../packages/core/builtin-exclusions.js";
import { release } from "../packages/daemon/network.js";
import { machineReport } from "../packages/daemon/machines.js";
import { canWatchDirectory, withWatchEvent } from "./watch-support.js";

async function setup(t, options = { timer: false }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "arca-test-"));
  const nodes = [];
  t.after(async () => {
    for (const n of nodes.reverse()) await n.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  async function node(name, role) {
    const home = path.join(root, name);
    init(home, { name, role, port: 0 });
    const n = await start(home, options);
    nodes.push(n);
    n.api = async (route, data, credential = n.engine.config.adminToken) => {
      const r = await fetch(`http://127.0.0.1:${n.port}${route}`, {
        method: data === undefined ? "GET" : "POST",
        headers: {
          Authorization: `Bearer ${credential}`,
          "X-Arca-Directories": "1",
          "X-Arca-Path-Transitions": "1",
          "Content-Type": "application/json",
        },
        ...(data === undefined ? {} : { body: JSON.stringify(data) }),
      });
      const body = await r.json();
      if (!r.ok)
        throw Object.assign(new Error(body.error), { status: r.status });
      return body;
    };
    n.sync = () => n.engine.exclusive(() => n.engine.cycle());
    return n;
  }
  const hub = await node("hub", "hub");
  const volume = await hub.api("/v1/volumes", { name: "Documents" });
  const connect = async (name, role = "replica") => {
    const replica = await node(name, role);
    const invite = await hub.api("/v1/devices", { name, role });
    await replica.api("/v1/connect", {
      url: `http://127.0.0.1:${hub.port}`,
      token: invite.token,
    });
    await replica.api("/v1/select", { id: volume.id });
    replica.invite = invite;
    return replica;
  };
  return { root, hub, volume, connect, node };
}
test("a replica learns its own device id and the names of the hub's devices", async (t) => {
  const { hub, connect } = await setup(t);
  const replica = await connect("replica");
  const other = await connect("other");
  await replica.sync();
  const status = await replica.api("/v1/status");
  assert.ok(status.deviceId);
  assert.equal(status.hubDevices.find((d) => d.id === status.deviceId).name, "replica");
  assert.ok(status.hubDevices.some((d) => d.name === "other"));
  assert.equal(status.hubDevices.some((d) => "token_hash" in d || "token" in d), false);
  const hubStatus = await hub.api("/v1/status");
  assert.equal(hubStatus.deviceId, null);
  await replica.api("/v1/disconnect", { confirmed: true });
  const after = await replica.api("/v1/status");
  assert.deepEqual(after.hubDevices, []);
  assert.equal(after.deviceId, null);
});

test("selecting a folder waits for a catalog refresh in flight, so the refresh cannot drop it", async (t) => {
  const { hub, connect } = await setup(t);
  const replica = await connect("replica");
  const engine = replica.engine;
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const metadata = engine.metadata.bind(engine);
  let held = false;
  engine.metadata = async (route, ...rest) => {
    const answer = await metadata(route, ...rest);
    if (route === "/v1/catalog") {
      held = true;
      await gate;
    }
    return answer;
  };
  const cycle = replica.sync();
  while (!held) await new Promise((resolve) => setTimeout(resolve, 5));
  const photos = await hub.api("/v1/volumes", { name: "Photos" });
  const selection = replica.api("/v1/select", { id: photos.id });
  await new Promise((resolve) => setTimeout(resolve, 100));
  const waiting = !engine.store.volumes().some((row) => row.id === photos.id);
  release();
  await cycle;
  await selection;
  engine.metadata = metadata;
  assert.ok(waiting, "the selection waits behind the refresh");
  assert.ok(engine.config.catalog.some((row) => row.id === photos.id), "the saved catalog keeps the folder");
  assert.equal(engine.store.volume(photos.id).selected, 1);
  await replica.sync();
  assert.ok(engine.store.volumes().some((row) => row.id === photos.id), "the next refresh does not forget its volume");
});
const write = (n, v, name, content) => {
  const file = path.join(n.engine.store.volume(v.id).path, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
};
const read = (n, v, name) =>
  fs.readFileSync(path.join(n.engine.store.volume(v.id).path, name), "utf8");
const backedUp = (n, v, name) => {
  const store = n.engine.openBackup().store;
  const row = store.db
    .prepare("SELECT row FROM backup_history ORDER BY rev DESC")
    .all()
    .map((r) => JSON.parse(r.row))
    .find((r) => r.volume === v.id && r.path === name);
  return row && !row.deleted ? fs.readFileSync(store.blob(row.hash), "utf8") : null;
};

test("upload verification yields to HTTP reads while preserving content verification", async (t) => {
  const { hub } = await setup(t);
  const data = Buffer.alloc(1024 * 1024, 42);
  const hash = digest(data);
  const blob = hub.engine.store.blob(hash);
  fs.writeFileSync(blob, data);
  let entered, release;
  const started = new Promise((resolve) => { entered = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  const createReadStream = fs.createReadStream;
  t.mock.method(fs, "createReadStream", (file, options) => {
    const stream = createReadStream(file, options);
    if (file !== blob) return stream;
    return (async function* () {
      entered();
      await gate;
      yield* stream;
    })();
  });
  const pending = hub.api(`/v1/uploads/${hash}`);
  try {
    await Promise.race([
      started,
      pending.then(() => { throw new Error("Verification did not yield through the stream"); }),
    ]);
    const response = await fetch(`http://127.0.0.1:${hub.port}/.well-known/arca`, {
      signal: AbortSignal.timeout(10000),
    });
    assert.equal(response.status, 200);
    await response.json();
  } finally {
    release();
  }
  assert.equal((await pending).complete, true);
  // A matching filename is insufficient: corrupted stored bytes still fail verification.
  fs.writeFileSync(blob, Buffer.alloc(data.length, 43));
  const later = new Date(Date.now() + 5000);
  fs.utimesSync(blob, later, later);
  assert.equal((await hub.api(`/v1/uploads/${hash}`)).complete, false);
});

test("concurrent snapshot requests share a capture and retain independent leases", async (t) => {
  const { hub, volume } = await setup(t);
  write(hub, volume, "shared.txt", "one immutable capture");
  await hub.sync();
  const scan = hub.engine.scanHub.bind(hub.engine);
  const snapshot = hub.engine.scanner.snapshot.bind(hub.engine.scanner);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let scans = 0, captures = 0;
  t.mock.method(hub.engine, "scanHub", async (...args) => {
    await scan(...args);
    if (++scans === 3) setImmediate(release);
  });
  t.mock.method(hub.engine.scanner, "snapshot", async (...args) => {
    captures++;
    await gate;
    return snapshot(...args);
  });
  const pages = await Promise.all([1, 2, 3].map(() => hub.api(`/v1/snapshot?volume=${volume.id}`)));
  assert.equal(captures, 1);
  assert.equal(new Set(pages.map((page) => page.session)).size, 3);
  assert.deepEqual(pages[0].files, pages[1].files);
  assert.deepEqual(pages[1].files, pages[2].files);
});

test("full files, edits in both directions, deletion and historical restore", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const mac = await connect("mac");
  write(hub, volume, "nested/note.txt", "one");
  await hub.sync();
  await mac.sync();
  assert.equal(read(mac, volume, "nested/note.txt"), "one");
  write(mac, volume, "nested/note.txt", "two");
  await mac.sync();
  assert.equal(read(hub, volume, "nested/note.txt"), "two");
  const versions = hub.engine.store.history(volume.id, "nested/note.txt");
  assert.equal(versions.length, 2);
  fs.unlinkSync(
    path.join(mac.engine.store.volume(volume.id).path, "nested/note.txt"),
  );
  await mac.sync();
  assert.equal(
    hub.engine.store.current(volume.id, "nested/note.txt").deleted,
    1,
  );
  await mac.api("/v1/restore", {
    volume: volume.id,
    path: "nested/note.txt",
    rev: versions[1].rev,
  });
  await mac.sync();
  assert.equal(read(mac, volume, "nested/note.txt"), "one");
});

test("the older-versions count leaves out every file's current revision and current deletions", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const mac = await connect("mac");
  for (const name of ["untouched-a.txt", "untouched-b.txt", "edited.txt", "removed.txt"])
    write(hub, volume, name, "one");
  await hub.sync();
  await mac.sync();
  assert.equal(hub.engine.status().historyRevisions, 0, "untouched files have no older versions");
  write(hub, volume, "edited.txt", "two");
  await hub.sync();
  assert.equal(hub.engine.status().historyRevisions, 1);
  write(hub, volume, "edited.txt", "three");
  fs.unlinkSync(path.join(hub.engine.store.volume(volume.id).path, "removed.txt"));
  await hub.sync();
  assert.equal(hub.engine.store.current(volume.id, "removed.txt").deleted, 1);
  assert.equal(hub.engine.status().historyRevisions, 3, "two older edits and the version before the deletion");
  await mac.sync();
  assert.equal(mac.engine.status().historyRevisions, 0, "a device keeps no hub history of its own");
});

test("concurrent offline edits preserve both versions and stale deletion preserves edit", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const a = await connect("a");
  const b = await connect("b");
  write(hub, volume, "note.txt", "base");
  await hub.sync();
  await a.sync();
  await b.sync();
  write(a, volume, "note.txt", "alice");
  write(b, volume, "note.txt", "bob");
  await a.sync();
  await b.sync();
  assert.equal(read(b, volume, "note.txt"), "alice");
  const conflict = hub.engine.store
    .rows(volume.id)
    .find((r) => r.path.includes(".conflict-"));
  assert.ok(conflict);
  assert.equal(read(hub, volume, conflict.path), "bob");
  fs.unlinkSync(path.join(a.engine.store.volume(volume.id).path, "note.txt"));
  write(hub, volume, "note.txt", "hub-new");
  await hub.sync();
  await a.sync();
  assert.equal(read(a, volume, "note.txt"), "hub-new");
});

test("selection is complete and unselection retains disk", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const a = await connect("a");
  write(hub, volume, "a", "old");
  await hub.sync();
  write(hub, volume, "a", "new");
  await hub.sync();
  await a.sync();
  const oldPath = a.engine.store.volume(volume.id).path;
  await a.api("/v1/unselect", { id: volume.id });
  assert.equal(
    a.engine.store.volumes().some((v) => v.id === volume.id),
    false,
  );
  assert.equal(fs.existsSync(path.join(oldPath, ".arca-volume")), false);
  write(hub, volume, "a", "latest");
  await hub.sync();
  await a.sync();
  assert.equal(fs.readFileSync(path.join(oldPath, "a"), "utf8"), "new");
  await a.api("/v1/select", { id: volume.id, path: oldPath + "-relinked" });
  await a.sync();
  assert.equal(read(a, volume, "a"), "latest");
});

test("relinking treats the hub as the source of truth and moves outdated local files to the Trash", async (t) => {
  const { root, hub, volume, connect } = await setup(t);
  const a = await connect("a");
  write(hub, volume, "keep.txt", "shared");
  write(hub, volume, "edit.txt", "first");
  write(hub, volume, "gone.txt", "doomed");
  await hub.sync();
  await a.sync();
  const local = a.engine.store.volume(volume.id).path;
  await a.api("/v1/unselect", { id: volume.id, deleteFiles: false });
  write(hub, volume, "edit.txt", "second");
  fs.rmSync(path.join(hub.engine.store.volume(volume.id).path, "gone.txt"));
  await hub.sync();
  fs.writeFileSync(path.join(local, "new.txt"), "only here");
  const trash = path.join(root, "trash");
  fs.mkdirSync(trash);
  a.engine.moveToTrash = async (files) => {
    for (const file of files) fs.renameSync(file, path.join(trash, path.basename(file)));
  };
  await a.api("/v1/select", { id: volume.id, path: local });
  await a.sync();
  assert.equal(a.engine.error, null);
  assert.deepEqual(fs.readdirSync(trash).sort(), ["edit.txt", "gone.txt"]);
  assert.equal(fs.readFileSync(path.join(trash, "edit.txt"), "utf8"), "first");
  assert.equal(read(a, volume, "edit.txt"), "second");
  assert.equal(read(a, volume, "keep.txt"), "shared");
  assert.equal(fs.existsSync(path.join(local, "gone.txt")), false);
  const store = hub.engine.store;
  assert.ok(!store.current(volume.id, "gone.txt") || store.current(volume.id, "gone.txt").deleted, "a hub deletion is not undone");
  assert.equal(store.current(volume.id, "edit.txt").hash, a.engine.store.current(volume.id, "edit.txt").hash);
  assert.ok(store.current(volume.id, "new.txt"), "files the hub never had still upload");
  assert.equal(
    store.rows(volume.id).filter((row) => row.path.includes(".conflict-") && !row.deleted).length,
    0,
    "no conflict copies",
  );
  a.engine.moveToTrash = async () => { throw new Error("Trash unavailable"); };
  await a.api("/v1/unselect", { id: volume.id, deleteFiles: false });
  write(hub, volume, "keep.txt", "changed on hub");
  await hub.sync();
  await a.api("/v1/select", { id: volume.id, path: local });
  await assert.rejects(a.sync(), /Could not move 1 outdated local file to the Trash: Trash unavailable\. Move or delete it yourself \(keep\.txt\), then sync again\./);
  const pages = [];
  const json = a.engine.json.bind(a.engine);
  a.engine.json = (route, ...args) => {
    if (route.startsWith("/v1/changes?")) pages.push(route);
    return json(route, ...args);
  };
  await assert.rejects(a.sync(), /Could not move 1 outdated local file/);
  assert.deepEqual(pages, [], "a repeated Trash failure does not re-read the whole hub folder every cycle");
  assert.equal(fs.readFileSync(path.join(local, "keep.txt"), "utf8"), "shared", "nothing is proposed or overwritten when the Trash fails");
  assert.equal(store.current(volume.id, "keep.txt").hash, hub.engine.store.current(volume.id, "keep.txt").hash);
  assert.equal(
    store.rows(volume.id).filter((row) => row.path.includes(".conflict-") && !row.deleted).length,
    0,
  );
});

test("unlink with deleteFiles removes only files matching the hub and keeps everything else", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const a = await connect("a");
  write(hub, volume, ".arcaignore", "*.private\n");
  write(hub, volume, "changed.txt", "hub version");
  write(hub, volume, "dir/nested/synced.txt", "synced");
  write(hub, volume, "uncached.txt", "verified by hashing");
  write(hub, volume, "album/photo.jpg", "synced photo");
  await hub.sync();
  await a.sync();
  const store = a.engine.store;
  const v = store.volume(volume.id);
  const root = v.path;
  store.db.prepare("DELETE FROM scan_cache WHERE path=?").run(store.filePath(v, "uncached.txt"));
  fs.writeFileSync(path.join(root, "changed.txt"), "edited locally, not yet synced");
  fs.writeFileSync(path.join(root, "new.txt"), "never synced");
  fs.writeFileSync(path.join(root, "notes.private"), "excluded");
  fs.writeFileSync(path.join(root, "album", ".DS_Store"), "finder");
  fs.mkdirSync(path.join(root, "local-empty"));
  await assert.rejects(a.api("/v1/unselect", { id: volume.id, deleteFiles: "yes" }), /Choose whether/);
  await assert.rejects(hub.api("/v1/unselect", { id: volume.id, deleteFiles: true }), /Only a replica/);
  const result = await a.api("/v1/unselect", { id: volume.id, deleteFiles: true });
  assert.equal(result.deleted, 4);
  assert.equal(result.kept, 3);
  assert.equal(fs.existsSync(path.join(root, "album")), false, "a synced folder left with only Finder metadata goes");
  assert.equal(fs.existsSync(path.join(root, "local-empty")), true, "an empty folder never synced stays");
  assert.equal(a.engine.store.volumes().some((row) => row.id === volume.id), false);
  const left = [];
  (function walk(directory, prefix) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true }))
      if (entry.isDirectory()) walk(path.join(directory, entry.name), prefix + entry.name + "/");
      else left.push(prefix + entry.name);
  })(root, "");
  assert.deepEqual(left.sort(), ["changed.txt", "new.txt", "notes.private"]);
  assert.equal(fs.readFileSync(path.join(root, "changed.txt"), "utf8"), "edited locally, not yet synced");
  assert.equal(read(hub, volume, "dir/nested/synced.txt"), "synced");
  assert.equal(read(hub, volume, "changed.txt"), "hub version");
});

test("unlink and delete keeps files and folders that are excluded now", async (t) => {
  const { hub, volume, connect } = await setup(t);
  write(hub, volume, "private.txt", "keep me");
  write(hub, volume, "drafts/idea.txt", "keep this too");
  write(hub, volume, "shared.txt", "synced");
  await hub.sync();
  const mac = await connect("unlink-excluded");
  await mac.sync();
  const local = mac.engine.store.volume(volume.id).path;
  write(mac, volume, ".arcaignore", "private.txt\ndrafts/\n");
  await mac.sync();
  assert.equal(mac.engine.store.excluded(volume.id, "private.txt"), true);
  await mac.api("/v1/unselect", { id: volume.id, deleteFiles: true });
  assert.equal(fs.readFileSync(path.join(local, "private.txt"), "utf8"), "keep me");
  assert.equal(fs.readFileSync(path.join(local, "drafts", "idea.txt"), "utf8"), "keep this too");
  assert.equal(fs.existsSync(path.join(local, "shared.txt")), false);
});

test("Git data never syncs and unlink with deleteFiles keeps a worktree's Git pointer", async (t) => {
  const { hub, volume, connect } = await setup(t);
  write(hub, volume, "worktree/readme.md", "synced");
  write(hub, volume, "project/.git/config", "[core]");
  await hub.sync();
  assert.ok(!hub.engine.store.current(volume.id, "project/.git/config"));
  const mac = await connect("git-pointer");
  await mac.sync();
  const local = mac.engine.store.volume(volume.id).path;
  assert.equal(fs.existsSync(path.join(local, "project", ".git")), false);
  fs.writeFileSync(path.join(local, "worktree", ".git"), "gitdir: ../main/.git/worktrees/worktree");
  fs.writeFileSync(path.join(local, "worktree", ".DS_Store"), "finder");
  await mac.sync();
  assert.ok(!hub.engine.store.current(volume.id, "worktree/.git"));
  const locked = path.join(local, ".Spotlight-V100");
  fs.mkdirSync(locked);
  if (process.platform !== "win32") fs.chmodSync(locked, 0o000);
  try {
    await mac.api("/v1/unselect", { id: volume.id, deleteFiles: true });
  } finally {
    fs.chmodSync(locked, 0o700);
  }
  assert.equal(fs.existsSync(path.join(local, "worktree", "readme.md")), false);
  assert.equal(
    fs.readFileSync(path.join(local, "worktree", ".git"), "utf8"),
    "gitdir: ../main/.git/worktrees/worktree",
  );
});

test("a failure while deleting an unlinked copy never reaches the hub", async (t) => {
  const { root, hub, volume, connect } = await setup(t);
  const a = await connect("a");
  write(hub, volume, "a.txt", "first");
  write(hub, volume, "sub/b.txt", "second");
  await hub.sync();
  await a.sync();
  const local = a.engine.store.volume(volume.id).path;
  const elsewhere = path.join(root, "elsewhere");
  fs.renameSync(path.join(local, "sub"), elsewhere);
  try {
    fs.symlinkSync(elsewhere, path.join(local, "sub"), "dir");
  } catch {
    t.skip("symlinks need extra privileges on this platform");
    return;
  }
  await a.api("/v1/unselect", { id: volume.id, deleteFiles: true });
  assert.equal(fs.existsSync(path.join(local, "a.txt")), false);
  assert.equal(fs.readFileSync(path.join(elsewhere, "b.txt"), "utf8"), "second", "content behind a symlink is never deleted");
  await a.sync();
  await hub.sync();
  for (const name of ["a.txt", "sub/b.txt"])
    assert.equal(hub.engine.store.current(volume.id, name).deleted, 0, `${name} stays on the hub`);
});

test("a replica's interrupted upload leaves no second copy and resumes, and identical files download once", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const a = await connect("a");
  await a.sync();
  const store = a.engine.store;
  const big = Buffer.alloc(2 * 1024 * 1024, 7);
  write(a, volume, "big.bin", big);
  const upload = a.engine.upload.bind(a.engine);
  a.engine.upload = async (hash, size, stage) => {
    stage();
    throw Object.assign(new Error("Synchronization stopped"), { syncInterrupted: true });
  };
  await a.sync();
  assert.equal(fs.existsSync(store.blob(digest(big))), false, "an interrupted upload releases its staged copy");
  assert.ok((await a.api("/v1/status")).volumes.find((v) => v.id === volume.id).sync.lastCompleted, "an interrupted folder still knows when it last completed");
  a.engine.upload = upload;
  await a.sync();
  assert.equal(read(hub, volume, "big.bin"), big.toString());
  assert.equal(fs.existsSync(store.blob(digest(big))), false, "released once the hub accepts it");
  for (const name of ["one.bin", "two.bin", "three.bin"]) write(hub, volume, name, "same content");
  await hub.sync();
  const downloads = [];
  const download = a.engine.download.bind(a.engine);
  a.engine.download = (hash, size) => {
    if (!fs.existsSync(store.blob(hash))) downloads.push(hash);
    return download(hash, size);
  };
  await a.sync();
  assert.equal(read(a, volume, "three.bin"), "same content");
  assert.equal(downloads.length, 1, "identical files share one download");
});

test("trusted content is re-hashed periodically and the hub repairs a corrupt object", async (t) => {
  const { hub, volume } = await setup(t);
  write(hub, volume, "note.txt", "bbbb");
  await hub.sync();
  const hubStore = hub.engine.store;
  const hash = hubStore.current(volume.id, "note.txt").hash;
  fs.writeFileSync(hubStore.blob(hash), "xxxx");
  hubStore.db.prepare("UPDATE scan_cache SET verified=?").run(Date.now() - 30 * 86400000);
  await hub.sync();
  assert.equal(fs.readFileSync(hubStore.blob(hash), "utf8"), "bbbb", "the hub rewrites a corrupt object from its folder");
});

test("a replica keeps no second copy of synced files and never transfers unchanged ones again", async (t) => {
  const { hub, volume, connect } = await setup(t);
  write(hub, volume, "photo.jpg", "hub photo bytes");
  write(hub, volume, "dir/doc.txt", "document");
  await hub.sync();
  const a = await connect("a");
  await a.sync();
  const store = a.engine.store;
  const objects = () => fs.readdirSync(store.objects).filter((name) => /^[a-f0-9]{64}$/.test(name));
  assert.deepEqual(objects(), [], "a synced replica holds nothing in its object store");
  assert.equal(read(a, volume, "photo.jpg"), "hub photo bytes");
  const downloads = [];
  const download = a.engine.download.bind(a.engine);
  a.engine.download = (hash, size) => {
    downloads.push(hash);
    return download(hash, size);
  };
  const cached = () => store.db.prepare("SELECT path,verified FROM scan_cache ORDER BY path").all().map((row) => ({ ...row }));
  const before = cached();
  await a.sync();
  assert.deepEqual(downloads, [], "a full reconciliation downloads nothing already on disk");
  assert.deepEqual(cached(), before, "unchanged files are neither copied nor hashed again");
  write(a, volume, "photo.jpg", "edited on the replica");
  await a.sync();
  assert.equal(fs.readFileSync(path.join(hub.engine.store.volume(volume.id).path, "photo.jpg"), "utf8"), "edited on the replica");
  assert.deepEqual(objects(), [], "the upload snapshot is released once the hub accepts it");
  write(hub, volume, "dir/doc.txt", "changed on the hub");
  await hub.sync();
  await a.sync();
  assert.equal(read(a, volume, "dir/doc.txt"), "changed on the hub");
  assert.deepEqual(objects(), [], "a downloaded object is released once it is written to the folder");
  const orphan = digest("left behind");
  fs.writeFileSync(store.blob(orphan), "left behind");
  await a.sync();
  assert.equal(fs.existsSync(store.blob(orphan)), false, "orphaned objects are collected every cycle");
  await a.api("/v1/unselect", { id: volume.id });
  assert.deepEqual(objects(), [], "unlinking releases everything the folder held");
});

test("hub content collection only forgets the scan signatures of removed objects", async (t) => {
  const { hub, volume } = await setup(t);
  write(hub, volume, "kept.txt", "kept");
  write(hub, volume, "old.txt", "first");
  await hub.sync();
  write(hub, volume, "old.txt", "second");
  await hub.sync();
  const store = hub.engine.store;
  const first = digest("first");
  const old = new Date(Date.now() - 48 * 3600000);
  fs.utimesSync(store.blob(first), old, old);
  const keptPath = store.filePath(store.volume(volume.id), "kept.txt");
  assert.ok(store.db.prepare("SELECT 1 FROM scan_cache WHERE path=?").get(keptPath));
  const { applyRetention } = await import("../packages/daemon/maintenance.js");
  assert.equal(applyRetention(store, { versions: 1 }).objectsRemoved, 1);
  assert.equal(fs.existsSync(store.blob(first)), false);
  assert.ok(
    store.db.prepare("SELECT 1 FROM scan_cache WHERE path=?").get(keptPath),
    "unchanged hub files are not re-copied after history cleanup",
  );
});

test("authentication, role permissions, revocation and unsafe paths", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const a = await connect("a");
  await assert.rejects(hub.api("/v1/status", undefined, "wrong"), {
    status: 401,
  });
  await assert.rejects(
    hub.api("/v1/devices", { name: "intruder" }, a.invite.token),
    { status: 403 },
  );
  await assert.rejects(
    hub.api(
      "/v1/propose",
      { volume: volume.id, path: "../escape", base: 0 },
      a.invite.token,
    ),
    { status: 400 },
  );
  await assert.rejects(
    hub.api("/v1/devices", { name: "obsolete", role: "backup" }),
    { status: 400 },
  );
  await hub.api("/v1/revoke", { id: a.invite.id });
  await a.sync();
  assert.equal(a.engine.config.hub, null);
});

test("resumable upload verifies hashes and range downloads", async (t) => {
  const { hub, connect } = await setup(t);
  const a = await connect("a");
  const data = Buffer.from("abcdefghijklmnop");
  const hash = digest(data);
  const put = (offset, content) =>
    fetch(
      `http://127.0.0.1:${hub.port}/v1/uploads/${hash}?offset=${offset}&size=${data.length}`,
      {
        method: "PUT",
        headers: { Authorization: `Bearer ${a.invite.token}` },
        body: content,
      },
    );
  assert.equal((await put(0, data.subarray(0, 5))).status, 200);
  assert.equal(
    (await hub.api(`/v1/uploads/${hash}`, undefined, a.invite.token)).offset,
    5,
  );
  assert.equal((await put(0, data)).status, 409);
  assert.equal((await put(5, data.subarray(5))).status, 200);
  const r = await fetch(`http://127.0.0.1:${hub.port}/v1/blobs/${hash}`, {
    headers: { Authorization: `Bearer ${a.invite.token}`, Range: "bytes=5-" },
  });
  assert.equal(r.status, 206);
  assert.equal(await r.text(), "fghijklmnop");
});

test("missing marker or symlink stops scan without publishing deletions", async (t) => {
  const { hub, volume, root } = await setup(t);
  write(hub, volume, "a", "safe");
  await hub.sync();
  fs.unlinkSync(path.join(volume.path, ".arca-volume"));
  await assert.rejects(hub.sync());
  assert.equal(hub.engine.store.current(volume.id, "a").deleted, 0);
  fs.writeFileSync(path.join(volume.path, ".arca-volume"), volume.id);
  fs.symlinkSync(root, path.join(volume.path, "outside"));
  await assert.rejects(hub.sync(), /Symlink/);
});

const incrementalCycle = (n) => {
  n.engine.folderBackoff.clear();
  return n.engine.exclusive(() => n.engine.cycle({ incremental: true }));
};
const linkAway = (n, v, name, root, as = name) => {
  const folder = n.engine.store.volume(v.id).path;
  const moved = path.join(root, `moved-${path.basename(name)}`);
  fs.renameSync(path.join(folder, name), moved);
  fs.symlinkSync(moved, path.join(folder, as), fs.statSync(moved).isDirectory() ? "dir" : "file");
};
const linkBack = (n, v, name, root, as = name) => {
  const folder = n.engine.store.volume(v.id).path;
  fs.rmSync(path.join(folder, as));
  fs.renameSync(path.join(root, `moved-${path.basename(name)}`), path.join(folder, name));
};
const live = (n, v, names) => names.map((name) => n.engine.store.current(v.id, name)?.deleted);

test("a synced folder or file replaced by a symlink stops an incremental hub scan instead of recording deletions", async (t) => {
  const { hub, volume, root, connect } = await setup(t);
  write(hub, volume, "album/a.jpg", "a");
  write(hub, volume, "album/2023/b.jpg", "b");
  write(hub, volume, "note.txt", "note");
  await hub.sync();
  const mac = await connect("mirror");
  await mac.sync();
  const names = ["album", "album/a.jpg", "album/2023", "album/2023/b.jpg", "note.txt"];
  linkAway(hub, volume, "album", root);
  hub.engine.work.mark(volume.id, "album/2023/b.jpg");
  await assert.rejects(incrementalCycle(hub), /Symlink requires attention: album$/, "a path below the link names the link");
  hub.engine.work.mark(volume.id, "album");
  await assert.rejects(incrementalCycle(hub), /Symlink requires attention: album$/);
  assert.deepEqual(live(hub, volume, names), [0, 0, 0, 0, 0]);
  linkBack(hub, volume, "album", root);
  const fullAt = hub.engine.work.state(volume.id).full_at;
  await incrementalCycle(hub);
  assert.equal(hub.engine.store.db.prepare("SELECT COUNT(*) n FROM sync_dirty WHERE volume=?").get(volume.id).n, 0, "the error clears");
  assert.equal(hub.engine.work.state(volume.id).full_at, fullAt, "without a full scan");
  linkAway(hub, volume, "note.txt", root);
  hub.engine.work.mark(volume.id, "note.txt");
  await assert.rejects(incrementalCycle(hub), /Symlink requires attention: note\.txt$/);
  assert.deepEqual(live(hub, volume, names), [0, 0, 0, 0, 0]);
  linkBack(hub, volume, "note.txt", root);
  await incrementalCycle(hub);
  await mac.sync();
  assert.equal(read(mac, volume, "album/2023/b.jpg"), "b");
  assert.equal(read(mac, volume, "note.txt"), "note");
});

test("a link that differs from the synced folder only by letter case still stops the scan", async (t) => {
  const { hub, volume, root } = await setup(t);
  write(hub, volume, "album/a.jpg", "a");
  await hub.sync();
  linkAway(hub, volume, "album", root, "Album");
  hub.engine.work.mark(volume.id, "album");
  await assert.rejects(incrementalCycle(hub), /Symlink requires attention: Album$/);
  assert.deepEqual(live(hub, volume, ["album", "album/a.jpg"]), [0, 0]);
});

test("a synced folder or file replaced by a symlink on a replica stops its incremental cycle instead of proposing deletions", async (t) => {
  const { hub, volume, root, connect } = await setup(t);
  write(hub, volume, "album/a.jpg", "a");
  write(hub, volume, "album/2023/b.jpg", "b");
  write(hub, volume, "note.txt", "note");
  await hub.sync();
  const mac = await connect("mirror");
  await mac.sync();
  const names = ["album", "album/a.jpg", "album/2023", "album/2023/b.jpg", "note.txt"];
  assert.equal(await mac.engine.unchangedCopy(volume.id, "note.txt"), true);
  linkAway(mac, volume, "album", root);
  mac.engine.work.mark(volume.id, "album");
  await assert.rejects(incrementalCycle(mac), /Symlink requires attention: album/);
  linkBack(mac, volume, "album", root);
  await incrementalCycle(mac);
  linkAway(mac, volume, "note.txt", root);
  mac.engine.work.mark(volume.id, "note.txt");
  await assert.rejects(incrementalCycle(mac), /Symlink requires attention: note\.txt/);
  assert.equal(await mac.engine.unchangedCopy(volume.id, "note.txt"), false, "a link is never an unchanged copy");
  await hub.sync();
  assert.deepEqual(live(hub, volume, names), [0, 0, 0, 0, 0]);
  assert.equal(read(hub, volume, "album/2023/b.jpg"), "b");
  assert.equal(read(hub, volume, "note.txt"), "note");
});

test("pending write recovery preserves external edit and restores intended revision", async (t) => {
  const { hub, volume } = await setup(t);
  write(hub, volume, "a", "base");
  await hub.sync();
  const base = hub.engine.store.current(volume.id, "a");
  const object = hub.engine.store.capture(path.join(volume.path, "a"));
  write(hub, volume, "a", "external");
  const pending = { ...base, hash: object.hash, rev: base.rev };
  hub.engine.store.queue(pending, "not-the-current-hash");
  hub.engine.store.recover();
  assert.equal(read(hub, volume, "a"), "base");
  const alternative = fs
    .readdirSync(volume.path)
    .find((n) => n.includes(".conflict-local-"));
  assert.equal(read(hub, volume, alternative), "external");
});

test("empty files and resumed partial download finish as full verified files", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const a = await connect("a");
  write(hub, volume, "empty", "");
  write(hub, volume, "large", "0123456789".repeat(150000));
  await hub.sync();
  const row = hub.engine.store.current(volume.id, "large");
  fs.writeFileSync(
    path.join(a.engine.store.uploads, `${row.hash}.download`),
    Buffer.from("0123456789".repeat(1000)),
  );
  await a.sync();
  assert.equal(read(a, volume, "empty"), "");
  assert.equal(read(a, volume, "large").length, 1500000);
});

test("proposal retries are idempotent; directory collision does not poison pending writes", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const a = await connect("a");
  write(a, volume, "a", "new");
  await a.sync();
  const row = hub.engine.store.current(volume.id, "a");
  const before = hub.engine.store.history(volume.id, "a").length;
  await hub.api(
    "/v1/propose",
    { volume: volume.id, path: "a", base: 0, hash: row.hash, size: row.size },
    a.invite.token,
  );
  assert.equal(hub.engine.store.history(volume.id, "a").length, before);
  fs.mkdirSync(path.join(volume.path, "directory"));
  await assert.rejects(
    hub.api(
      "/v1/propose",
      {
        volume: volume.id,
        path: "directory",
        base: 0,
        hash: row.hash,
        size: row.size,
      },
      a.invite.token,
    ),
    { status: 409 },
  );
  assert.equal(
    hub.engine.store.db.prepare("SELECT COUNT(*) AS count FROM pending").get()
      .count,
    0,
  );
});

test("only the hub creates shares; replicas choose existing destinations and sync both ways", async (t) => {
  const { root, hub, connect } = await setup(t);
  const a = await connect("mac"),
    b = await connect("second");
  await assert.rejects(
    a.api("/v1/volumes", {
      name: "Forbidden",
      path: path.join(root, "forbidden"),
    }),
    /Only the hub/,
  );
  assert.equal(fs.existsSync(path.join(root, "forbidden")), false);
  const source = path.join(root, "hub-external");
  fs.mkdirSync(source);
  fs.writeFileSync(path.join(source, "hub.txt"), "hub content");
  const v = await hub.api("/v1/volumes", { name: "Workspace", path: source });
  const dest = path.join(root, "mac-documents");
  fs.mkdirSync(dest);
  fs.writeFileSync(path.join(dest, "mac.txt"), "mac content");
  await a.api("/v1/select", { id: v.id, path: dest });
  await a.sync();
  assert.equal(read(a, v, "hub.txt"), "hub content");
  assert.equal(read(hub, v, "mac.txt"), "mac content");
  await b.api("/v1/select", {
    id: v.id,
    path: path.join(root, "different-name"),
  });
  await b.sync();
  assert.equal(read(b, v, "mac.txt"), "mac content");
  await assert.rejects(
    a.api("/v1/select", { id: v.id, path: path.join(root, "move") }),
    /separate migration/,
  );
  await assert.rejects(
    hub.api("/v1/volumes", { name: "Relative", path: "relative/path" }),
    /absolute/,
  );
  await assert.rejects(
    hub.api("/v1/volumes", {
      name: "Overlap",
      path: path.join(source, "nested"),
    }),
    /overlap/,
  );
  if (fs.existsSync("/.dockerenv"))
    assert.throws(
      () => a.engine.store.resolveLocation("~/Documents/arca-alpi"),
      /absolute path of a mounted folder/,
    );
  else
    assert.equal(
      a.engine.store.resolveLocation("~/Documents/arca-alpi"),
      path.join(fs.realpathSync(os.homedir()), "Documents/arca-alpi"),
    );
});

test("replica can independently back up all folders and history while continuing to edit", async (t) => {
  const { root, hub, volume, connect } = await setup(t);
  const mac = await connect("dual-purpose");
  const other = await hub.api("/v1/volumes", { name: "Not selected" });
  write(hub, volume, "note", "old");
  write(hub, other, "secret", "backup only");
  await hub.sync();
  await mac.sync();
  const backupPath = path.join(root, "dedicated-backup");
  await assert.rejects(
    mac.api("/v1/backup", {
      enabled: true,
      path: mac.engine.store.volume(volume.id).path,
    }),
    /outside/,
  );
  await mac.api("/v1/backup", { enabled: true, path: backupPath });
  write(mac, volume, "note", "edited on Mac");
  await mac.sync();
  assert.equal(read(hub, volume, "note"), "edited on Mac");
  assert.equal(mac.engine.config.role, "replica");
  assert.equal(mac.engine.store.volumes().length, 1);
  assert.equal(mac.engine.status().backup.folders, 2);
  assert.equal(mac.engine.status().backup.error, null);
  assert.equal(backedUp(mac, other, "secret"), "backup only");
  assert.equal(fs.existsSync(path.join(backupPath, "files")), false, "the backup keeps no browsable duplicate");
  await assert.rejects(
    mac.api("/v1/select", {
      id: other.id,
      path: path.join(backupPath, "nested"),
    }),
    /overlap/,
  );
  fs.unlinkSync(path.join(mac.engine.store.volume(volume.id).path, "note"));
  await mac.sync();
  assert.equal(hub.engine.store.current(volume.id, "note").deleted, 1);
  await mac.api("/v1/backup", { enabled: false });
  const { recoverBackup } = await import("../packages/daemon/recovery.js");
  const recoveredPath = path.join(root, "restored-hub");
  recoverBackup(path.join(backupPath, "state"), recoveredPath);
  const { Store } = await import("../packages/daemon/storage.js");
  const recovered = new Store(recoveredPath);
  try {
    assert.equal(recovered.history(volume.id, "note").length, 3);
    assert.equal(
      fs.readFileSync(
        path.join(recovered.volume(other.id).path, "secret"),
        "utf8",
      ),
      "backup only",
    );
  } finally {
    recovered.close();
  }
  write(mac, volume, "later", "sync remains active");
  await mac.sync();
  assert.equal(read(hub, volume, "later"), "sync remains active");
  await mac.api("/v1/backup", { enabled: true });
  await mac.sync();
  assert.equal(mac.engine.status().backup.enabled, true);
  const cycle = mac.engine.backupEngine.cycle;
  mac.engine.backupEngine.cycle = async () => {
    throw new Error("Backup disk unavailable");
  };
  write(mac, volume, "independent", "still syncing");
  await mac.sync();
  assert.equal(read(hub, volume, "independent"), "still syncing");
  assert.equal(mac.engine.status().backup.error, "Backup disk unavailable");
  assert.equal(mac.engine.status().error, null);
  mac.engine.backupEngine.cycle = cycle;
  await mac.sync();
  assert.equal(mac.engine.status().backup.error, null);
});

test("backup starts in an empty mounted folder and restarts there after its data disappears", async (t) => {
  const { root, hub, volume, connect } = await setup(t);
  const mac = await connect("mounted-backup");
  write(hub, volume, "note", "kept");
  await hub.sync();
  await mac.sync();
  const occupied = path.join(root, "occupied");
  fs.mkdirSync(occupied);
  fs.writeFileSync(path.join(occupied, "unrelated"), "x");
  await assert.rejects(
    mac.api("/v1/backup", { enabled: true, path: occupied }),
    /Choose a new dedicated backup directory/,
  );
  const mount = path.join(root, "backup-mount");
  fs.mkdirSync(mount);
  await mac.api("/v1/backup", { enabled: true, path: mount });
  await mac.sync();
  assert.equal(mac.engine.status().backup.error, null);
  assert.equal(backedUp(mac, volume, "note"), "kept");
  mac.engine.closeBackup();
  for (const entry of fs.readdirSync(mount))
    fs.rmSync(path.join(mount, entry), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  await mac.sync();
  assert.match(mac.engine.status().backup.error, /Backup data is missing from .*Disable and enable backup/);
  await mac.api("/v1/backup", { enabled: false });
  const device = mac.engine.config.backup.device;
  assert.ok(device, "the backup remembers the disk it lives on");
  mac.engine.config.backup.device = "0";
  await assert.rejects(mac.api("/v1/backup", { enabled: true }), /not mounted/, "an empty mount point on another disk is never reused");
  mac.engine.config.backup.device = device;
  await mac.api("/v1/backup", { enabled: true });
  await mac.sync();
  assert.equal(mac.engine.status().backup.error, null);
  assert.equal(backedUp(mac, volume, "note"), "kept");
  await mac.api("/v1/backup", { enabled: false });
  fs.rmSync(mount, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  await assert.rejects(mac.api("/v1/backup", { enabled: true }), /unavailable/);
  assert.equal(fs.existsSync(mount), false, "a missing backup disk is never recreated on the system disk");
});

test("a backup in Docker must live on a mounted folder", () => {
  const mountinfo = [
    "636 541 0:52 / / rw,relatime - overlay overlay rw",
    "645 636 259:4 /srv/arca/data/state /data/state rw,relatime - ext4 /dev/nvme0n1p4 rw",
    "646 636 259:4 /srv/arca/data/files /data/files rw,relatime - ext4 /dev/nvme0n1p4 rw",
    "647 636 259:4 /mnt/disk /data/my\\040backup rw,relatime - ext4 /dev/sda1 rw",
  ].join("\n");
  assert.equal(onContainerMount("/data/backup", mountinfo), false);
  assert.equal(onContainerMount("/data", mountinfo), false);
  assert.equal(onContainerMount("/data/files/backup", mountinfo), true);
  assert.equal(onContainerMount("/data/my backup", mountinfo), true);
  assert.equal(onContainerMount("/data/statefile", mountinfo), false);
});

test("a full backup mirrors the hub's retention, keeps deleted shares and holds no duplicate copy", async (t) => {
  const { root, hub, volume, connect } = await setup(t);
  const mac = await connect("mirror");
  const other = await hub.api("/v1/volumes", { name: "Archive" });
  write(hub, volume, "note", "v1");
  write(hub, other, "old", "archived");
  await hub.sync();
  await mac.sync();
  await mac.api("/v1/backup", { enabled: true, path: path.join(root, "mirror-backup") });
  await mac.sync();
  const store = mac.engine.openBackup().store;
  assert.ok(fs.existsSync(store.blob(digest("v1"))));
  write(hub, volume, "note", "v2");
  await hub.sync();
  await mac.sync();
  const set = async (mode) => {
    const preview = await hub.api("/v1/folder-retention", { id: volume.id, mode });
    await hub.api("/v1/folder-retention", { id: volume.id, mode, apply: true, confirmation: preview.confirmation });
  };
  await set("off");
  const listings = [];
  const backup = mac.engine.openBackup();
  const request = backup.json.bind(backup);
  backup.json = (route, ...args) => {
    if (route.includes("retained=1")) listings.push(route);
    return request(route, ...args);
  };
  await mac.sync();
  assert.equal(listings.length, 0, "pruning waits between passes");
  backup.prunedAt = 0;
  backup.json = async (route, ...args) => {
    if (route.includes("retained=1")) listings.push(route);
    const result = await request(route, ...args);
    return route === "/v1/catalog" ? { ...result, retainedRevisions: undefined } : result;
  };
  await mac.sync();
  assert.equal(listings.length, 0, "a hub that cannot list retained revisions is never asked");
  backup.json = (route, ...args) => {
    if (route.includes("retained=1")) listings.push(route);
    return request(route, ...args);
  };
  await mac.sync();
  assert.ok(listings.length > 0);
  assert.equal(backedUp(mac, volume, "note"), "v2");
  assert.equal(fs.existsSync(store.blob(digest("v1"))), false, "a version the hub pruned leaves the backup too");
  assert.ok(fs.existsSync(store.blob(digest("v2"))));
  await hub.api("/v1/delete-share", { id: other.id, confirmedName: "Archive" });
  const reused = await hub.api("/v1/volumes", { name: "Archive" });
  write(hub, reused, "new", "reused name");
  await hub.sync();
  backup.prunedAt = 0;
  await mac.sync();
  assert.equal(backedUp(mac, other, "old"), "archived", "a deleted share stays in existing backups");
  assert.equal(fs.existsSync(path.join(root, "mirror-backup", "files")), false);
  const { recoverBackup } = await import("../packages/daemon/recovery.js");
  await mac.api("/v1/backup", { enabled: false });
  const recovered = path.join(root, "recovered");
  recoverBackup(path.join(root, "mirror-backup", "state"), recovered);
  const hubStore = new Store(recovered);
  try {
    assert.equal(fs.readFileSync(path.join(hubStore.volume(volume.id).path, "note"), "utf8"), "v2");
    assert.equal(fs.readFileSync(path.join(hubStore.volume(reused.id).path, "new"), "utf8"), "reused name");
    assert.equal(fs.readFileSync(path.join(hubStore.volume(other.id).path, "old"), "utf8"), "archived", "a reused name does not block recovery");
  } finally {
    hubStore.close();
  }
});

async function pruneOldVersions(hub, volume) {
  const options = { id: volume.id, mode: "off" };
  const { confirmation } = await hub.api("/v1/folder-retention", options);
  await hub.api("/v1/folder-retention", { ...options, apply: true, confirmation });
}

test("backup cleanup racing a hub edit keeps the file restorable until the next archive arrives", async (t) => {
  const { root, hub, volume, connect } = await setup(t);
  const { recoverBackup } = await import("../packages/daemon/recovery.js");
  const mac = await connect("backup-race");
  const destination = path.join(root, "backup");
  write(hub, volume, "note", "original");
  write(hub, volume, "ready", "superseded");
  write(hub, volume, "remove", "shared");
  write(hub, volume, "keep", "shared");
  await hub.sync();
  await mac.api("/v1/backup", { enabled: true, path: destination });
  await mac.sync();
  write(hub, volume, "ready", "already verified");
  await hub.sync();
  const backup = mac.engine.openBackup();
  const request = backup.json.bind(backup);
  backup.prunedAt = 0;
  backup.json = async (route, ...args) => {
    if (route.includes("retained=1")) {
      backup.json = request;
      write(hub, volume, "note", "replacement");
      fs.unlinkSync(path.join(volume.path, "remove"));
      await hub.sync();
      await pruneOldVersions(hub, volume);
    }
    return request(route, ...args);
  };
  await mac.sync();
  assert.equal(mac.engine.backupState().error, null);
  assert.equal(hub.engine.store.history(volume.id, "note").length, 1);
  assert.equal(read(hub, volume, "note"), "replacement");
  assert.equal(fs.existsSync(backup.store.blob(digest("superseded"))), false, "a verified replacement allows cleanup");
  const restore = (name) => {
    mac.engine.closeBackup();
    const target = path.join(root, name);
    recoverBackup(path.join(destination, "state"), target);
    const restored = new Store(target);
    try {
      return restored.volume(volume.id).path;
    } finally {
      restored.close();
    }
  };
  const before = restore("before");
  assert.equal(fs.readFileSync(path.join(before, "note"), "utf8"), "original");
  assert.equal(fs.readFileSync(path.join(before, "ready"), "utf8"), "already verified");
  assert.equal(fs.readFileSync(path.join(before, "remove"), "utf8"), "shared");
  await mac.sync();
  assert.equal(mac.engine.backupState().error, null);
  assert.equal(fs.existsSync(mac.engine.openBackup().store.blob(digest("original"))), false);
  const after = restore("after");
  assert.equal(fs.readFileSync(path.join(after, "note"), "utf8"), "replacement");
  assert.equal(fs.existsSync(path.join(after, "remove")), false, "the archived deletion wins");
  assert.equal(fs.readFileSync(path.join(after, "keep"), "utf8"), "shared");
});

test("backup cleanup keeps a share deleted between pages of retained revisions", async (t) => {
  const { root, hub, volume, connect } = await setup(t);
  const mac = await connect("backup-pages");
  write(hub, volume, "first", "one");
  await hub.sync();
  write(hub, volume, "last", "two");
  await hub.sync();
  await mac.api("/v1/backup", { enabled: true, path: path.join(root, "backup") });
  await mac.sync();
  const backup = mac.engine.openBackup();
  const request = backup.json.bind(backup);
  let pages = 0;
  backup.json = async (route, ...args) => {
    const page = await request(route, ...args);
    if (!route.includes("retained=1") || ++pages > 1) return page;
    const next = hub.engine.store.current(volume.id, "first").rev;
    await hub.api("/v1/delete-share", { id: volume.id, confirmedName: volume.name });
    return { revs: page.revs.filter((rev) => rev <= next), next };
  };
  backup.prunedAt = 0;
  await mac.sync();
  assert.equal(mac.engine.backupState().error, null);
  assert.equal(pages, 2);
  assert.equal(backedUp(mac, volume, "first"), "one");
  assert.equal(backedUp(mac, volume, "last"), "two");
});

test("backup cleanup keeps a verification failure when a share disappears before the retained list", async (t) => {
  const { root, hub, volume, connect } = await setup(t);
  const { recoverBackup } = await import("../packages/daemon/recovery.js");
  const mac = await connect("backup-deleted");
  const destination = path.join(root, "backup");
  write(hub, volume, "note", "original");
  await hub.sync();
  await mac.api("/v1/backup", { enabled: true, path: destination });
  await mac.sync();
  write(hub, volume, "note", "replacement");
  await hub.sync();
  const backup = mac.engine.openBackup();
  const request = backup.json.bind(backup);
  backup.download = async () => {
    throw new Error("Downloaded content failed integrity verification");
  };
  backup.json = async (route, ...args) => {
    if (route.includes("retained=1"))
      await hub.api("/v1/delete-share", { id: volume.id, confirmedName: volume.name });
    return request(route, ...args);
  };
  backup.prunedAt = 0;
  await mac.sync();
  assert.match(mac.engine.backupState().error, /failed verification/);
  assert.equal(backedUp(mac, volume, "note"), "original");
  mac.engine.closeBackup();
  assert.throws(() => recoverBackup(path.join(destination, "state"), path.join(root, "recovered")), /latest version of 1 file is damaged/);
});

test("backup cleanup keeps the last good copy of a damaged replacement while other paths prune", async (t) => {
  const { root, hub, volume, connect } = await setup(t);
  const mac = await connect("backup-damage");
  write(hub, volume, "note", "good");
  write(hub, volume, "other", "obsolete");
  await hub.sync();
  await mac.api("/v1/backup", { enabled: true, path: path.join(root, "backup") });
  await mac.sync();
  const backup = mac.engine.openBackup();
  const download = backup.download.bind(backup);
  write(hub, volume, "note", "new note");
  write(hub, volume, "other", "new other");
  await hub.sync();
  await pruneOldVersions(hub, volume);
  backup.download = async (hash, size) => {
    if (hash === digest("new note"))
      throw Object.assign(new Error("Downloaded content failed integrity verification"), { status: 409 });
    return download(hash, size);
  };
  backup.prunedAt = 0;
  await mac.sync();
  assert.match(mac.engine.backupState().error, /failed verification/);
  assert.equal(backedUp(mac, volume, "note"), "good");
  assert.equal(fs.existsSync(backup.store.blob(digest("obsolete"))), false);
  backup.download = download;
  backup.scrubbedAt = backup.prunedAt = 0;
  await mac.sync();
  assert.equal(mac.engine.backupState().error, null);
  assert.equal(backedUp(mac, volume, "note"), "new note");
  assert.equal(fs.existsSync(backup.store.blob(digest("good"))), false);
});

test("a damaged object never stops the backup or counts as backed up, and is retried until it verifies", async (t) => {
  const { root, hub, volume, connect } = await setup(t);
  const mac = await connect("scrub");
  write(hub, volume, "a", "secret a");
  write(hub, volume, "b", "plain b");
  await hub.sync();
  await mac.sync();
  await mac.api("/v1/backup", { enabled: true, path: path.join(root, "scrub-backup") });
  const backup = mac.engine.openBackup();
  const download = backup.download.bind(backup);
  const bad = digest("secret a");
  backup.download = async (hash, size) => {
    if (hash === bad) throw Object.assign(new Error("Downloaded content failed integrity verification"), { status: 409 });
    return download(hash, size);
  };
  await mac.sync();
  const aRev = hub.engine.store.current(volume.id, "a").rev;
  const ack = () => hub.engine.store.db.prepare("SELECT revision FROM backup_ack").get().revision;
  assert.equal(backedUp(mac, volume, "b"), "plain b", "unrelated objects keep being copied");
  assert.equal(backedUp(mac, volume, "a"), null);
  assert.equal(ack(), aRev - 1, "the hub is told everything below the damaged revision, never the revision itself");
  const error = mac.engine.status().backup.error;
  assert.match(error, new RegExp(bad.slice(0, 12)));
  assert.doesNotMatch(error, /secret a/);
  const { recoverBackup } = await import("../packages/daemon/recovery.js");
  const copy = path.join(root, "scrub-copy");
  backup.store.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  fs.cpSync(path.join(root, "scrub-backup", "state"), copy, { recursive: true, filter: (file) => path.basename(file) !== "daemon.lock" });
  assert.throws(() => recoverBackup(copy, path.join(root, "scrub-recovered")), new RegExp(`latest version of 1 file is damaged or missing in this backup \\(${bad.slice(0, 12)}\\)`), "recovery never brings back an older version in its place");
  let fetched = 0;
  backup.download = async (hash, size) => {
    if (hash === bad) fetched++;
    if (hash === bad) throw Object.assign(new Error("Hub 404: Object not found"), { status: 404 });
    return download(hash, size);
  };
  await mac.sync();
  assert.equal(fetched, 0, "a damaged object waits for the hourly retry instead of downloading every cycle");
  backup.scrubbedAt = 0;
  await mac.sync();
  assert.equal(fetched, 1);
  assert.match(mac.engine.status().backup.error, /1 backed-up object is no longer on the hub/);
  backup.download = download;
  backup.scrubbedAt = 0;
  await mac.sync();
  assert.equal(backedUp(mac, volume, "a"), "secret a", "the next cycle retries it");
  assert.ok(ack() >= aRev);
  assert.equal(mac.engine.status().backup.error, null);
  const older = "f".repeat(64);
  backup.store.db
    .prepare("INSERT INTO backup_damaged(rev,row,hash,missing) VALUES(?,?,?,1)")
    .run(0, JSON.stringify({ rev: 0, volume: volume.id, path: "a", hash: older, size: 1, deleted: 0 }), older);
  backup.store.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  const again = path.join(root, "scrub-copy-2");
  fs.cpSync(path.join(root, "scrub-backup", "state"), again, { recursive: true, filter: (file) => path.basename(file) !== "daemon.lock" });
  const recovered = recoverBackup(again, path.join(root, "scrub-recovered-2"));
  assert.deepEqual(recovered.damagedOlderVersions, [older.slice(0, 12)], "a damaged older version is left out and named");
});

test("hourly maintenance finds a damaged object in the backup, reports it and repairs it from the hub", async (t) => {
  const { root, hub, volume, connect } = await setup(t);
  const mac = await connect("scrub-disk");
  write(hub, volume, "a", "kept a");
  await hub.sync();
  await mac.sync();
  await mac.api("/v1/backup", { enabled: true, path: path.join(root, "scrub-disk-backup") });
  await mac.sync();
  const backup = mac.engine.openBackup();
  const hash = digest("kept a");
  fs.writeFileSync(backup.store.blob(hash), "rotten");
  const found = await backup.scrubBackup();
  assert.deepEqual(found, [hash]);
  assert.match(mac.engine.status().backup.error || "", new RegExp(hash.slice(0, 12)), "the damage is reported before repair");
  backup.scrubbedAt = 0;
  await mac.sync();
  assert.equal(fs.readFileSync(backup.store.blob(hash), "utf8"), "kept a", "the next cycle downloads a verified copy");
  assert.equal(mac.engine.status().backup.error, null);
  assert.deepEqual(await backup.scrubBackup(), []);
  fs.writeFileSync(backup.store.blob(hash), "rotten again");
  backup.scrubbedAt = 0;
  await mac.sync();
  assert.equal(fs.readFileSync(backup.store.blob(hash), "utf8"), "kept a", "the hourly pass in the cycle finds and repairs it");
  fs.rmSync(backup.store.blob(hash));
  fs.mkdirSync(backup.store.blob(hash));
  assert.deepEqual(await backup.scrubBackup(), [hash], "an object that cannot be read is damage, not a failed pass");
  backup.scrubbedAt = 0;
  await mac.sync();
  assert.equal(fs.readFileSync(backup.store.blob(hash), "utf8"), "kept a");
  assert.equal(mac.engine.status().backup.error, null);
});

test("damage the hourly check finds holds its revision on the hub until the backup repairs it", async (t) => {
  const { root, hub, volume, connect } = await setup(t);
  const mac = await connect("hold");
  write(hub, volume, "note", "first");
  await hub.sync();
  write(hub, volume, "note", "second");
  await hub.sync();
  await mac.sync();
  await mac.api("/v1/backup", { enabled: true, path: path.join(root, "hold-backup") });
  await mac.sync();
  const backup = mac.engine.openBackup();
  const old = digest("first");
  const oldRev = hub.engine.store.history(volume.id, "note").find((row) => row.hash === old).rev;
  const ack = () => hub.engine.store.db.prepare("SELECT revision,hold FROM backup_ack").get();
  assert.ok(ack().revision > oldRev, "the old version was acknowledged before any damage");
  fs.writeFileSync(backup.store.blob(old), "rotten");
  const download = backup.download.bind(backup);
  backup.download = async (hash, size) => {
    if (hash === old) throw Object.assign(new Error("Downloaded content failed integrity verification"), { status: 409 });
    return download(hash, size);
  };
  backup.scrubbedAt = 0;
  await mac.sync();
  assert.equal(ack().hold, oldRev, "the backup asks the hub to keep the revision it must repair");
  const prune = async () => {
    const preview = await hub.api("/v1/folder-retention", { id: volume.id, mode: "off" });
    await hub.api("/v1/folder-retention", { id: volume.id, mode: "off", apply: true, confirmation: preview.confirmation });
  };
  await prune();
  assert.ok(hub.engine.store.history(volume.id, "note").some((row) => row.rev === oldRev), "retention keeps the held revision");
  backup.download = download;
  backup.scrubbedAt = 0;
  await mac.sync();
  assert.equal(ack().hold, null, "a repaired backup releases its hold");
  assert.equal(fs.readFileSync(backup.store.blob(old), "utf8"), "first");
  await prune();
  assert.equal(hub.engine.store.history(volume.id, "note").some((row) => row.rev === oldRev), false, "then retention proceeds");
  await assert.rejects(mac.engine.openBackup().json("/v1/backup-ack", { enabled: true, revision: 0, hold: 0 }), /Invalid backup acknowledgement/);
});

test("reading the archive never makes a replica a backup, so retention still prunes", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const mac = await connect("archive-reader");
  write(hub, volume, "note", "first");
  await hub.sync();
  const oldRev = hub.engine.store.current(volume.id, "note").rev;
  write(hub, volume, "note", "second");
  await hub.sync();
  const archive = await hub.api("/v1/archive?limit=500&after=0", undefined, mac.invite.token);
  assert.ok(archive.revisions.some((row) => row.rev === oldRev));
  await hub.api("/v1/archive?retained=1&after=0", undefined, mac.invite.token);
  assert.equal(hub.engine.store.db.prepare("SELECT COUNT(*) AS n FROM backup_ack").get().n, 0);
  const preview = await hub.api("/v1/folder-retention", { id: volume.id, mode: "off" });
  await hub.api("/v1/folder-retention", { id: volume.id, mode: "off", apply: true, confirmation: preview.confirmation });
  assert.equal(hub.engine.store.history(volume.id, "note").some((row) => row.rev === oldRev), false);
});

test("a phone is refused the archive and backup acknowledgements", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const phone = await connect("archive-phone");
  write(hub, volume, "note", "first");
  await hub.sync();
  for (const platform of ["android", "ios"]) {
    await hub.api("/v1/machine-report", { ...machineReport(phone.engine), platform, lastSync: null }, phone.invite.token);
    await assert.rejects(hub.api("/v1/archive?limit=500&after=0", undefined, phone.invite.token), { status: 403 });
    await assert.rejects(hub.api("/v1/archive?retained=1&after=0", undefined, phone.invite.token), { status: 403 });
    await assert.rejects(hub.api("/v1/backup-ack", { enabled: true, revision: 0 }, phone.invite.token), { status: 403 });
  }
  assert.equal(hub.engine.store.db.prepare("SELECT COUNT(*) AS n FROM backup_ack").get().n, 0);
});

test("a backup acknowledges itself before its first archive read and keeps backing up", async (t) => {
  const { root, hub, volume, connect } = await setup(t);
  const mac = await connect("ack-first");
  write(hub, volume, "note", "first");
  await hub.sync();
  await mac.sync();
  await mac.api("/v1/backup", { enabled: true, path: path.join(root, "ack-first-backup") });
  hub.engine.store.db.prepare("DELETE FROM backup_ack").run();
  const backup = mac.engine.openBackup();
  const json = backup.json.bind(backup);
  const seen = [];
  backup.json = (route, ...rest) => {
    if (route.startsWith("/v1/archive"))
      seen.push(hub.engine.store.db.prepare("SELECT revision,enabled FROM backup_ack").get());
    return json(route, ...rest);
  };
  await mac.sync();
  assert.deepEqual({ ...seen[0] }, { revision: 0, enabled: 1 });
  assert.equal(backedUp(mac, volume, "note"), "first");
  const row = hub.engine.store.db.prepare("SELECT revision,enabled FROM backup_ack").get();
  assert.deepEqual({ ...row }, { revision: hub.engine.store.current(volume.id, "note").rev, enabled: 1 });
});

test("a backup acknowledgement stores only an integer revision, whatever enabled is", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const mac = await connect("ack-revision");
  write(hub, volume, "note", "first");
  await hub.sync();
  const highest = hub.engine.store.current(volume.id, "note").rev;
  const send = (body) => hub.api("/v1/backup-ack", body, mac.invite.token);
  const row = () => hub.engine.store.db.prepare("SELECT revision,enabled,updated,hold FROM backup_ack").get();
  await send({ enabled: true, revision: highest });
  const stored = row();
  assert.deepEqual([stored.revision, stored.enabled], [highest, 1]);
  for (const enabled of [false, true])
    for (const revision of ['<form data-action="revoke"></form>', "1", 0.5, -1, highest + 1, null, true, [1], {}]) {
      await assert.rejects(
        send({ enabled, revision }),
        { status: 400, message: "Invalid backup acknowledgement" },
        `enabled ${enabled}, revision ${JSON.stringify(revision)}`,
      );
      assert.deepEqual(row(), stored);
    }
  await assert.rejects(send({ enabled: true }), { status: 400 });
  assert.deepEqual(row(), stored);
  await send({ enabled: false });
  assert.deepEqual([row().revision, row().enabled], [highest, 0], "disabling without a revision keeps the acknowledged one");
  await send({ enabled: false, revision: 0 });
  assert.deepEqual([row().revision, row().enabled], [highest, 0]);
  assert.equal(typeof row().revision, "number");
});

test("a hold the hub can never satisfy expires instead of freezing retention", async (t) => {
  const { root, hub, volume, connect } = await setup(t);
  const mac = await connect("hold-bound");
  write(hub, volume, "note", "first");
  await hub.sync();
  write(hub, volume, "note", "second");
  await hub.sync();
  await mac.sync();
  await mac.api("/v1/backup", { enabled: true, path: path.join(root, "hold-bound-backup") });
  await mac.sync();
  const backup = mac.engine.openBackup();
  const old = digest("first");
  const ack = () => hub.engine.store.db.prepare("SELECT hold FROM backup_ack").get().hold;
  fs.writeFileSync(backup.store.blob(old), "rotten");
  const download = backup.download.bind(backup);
  let answer = { status: 404, message: "Hub 404: Object not found" };
  backup.download = async (hash, size) => {
    if (hash === old) throw Object.assign(new Error(answer.message), { status: answer.status });
    return download(hash, size);
  };
  backup.scrubbedAt = 0;
  await mac.sync();
  assert.equal(ack(), null, "an object the hub no longer has is never held");
  answer = { status: 409, message: "Downloaded content failed integrity verification" };
  backup.scrubbedAt = 0;
  await mac.sync();
  assert.ok(ack() > 0, "a corrupt hub copy is held while retries may still help");
  backup.store.db.prepare("UPDATE backup_damaged SET attempts=24").run();
  backup.scrubbedAt = 0;
  await mac.sync();
  assert.equal(ack(), null, "after a day of failed hourly retries the hold is released");
  assert.match(mac.engine.status().backup.error, /failed verification/, "the damage is still reported");
});

test("a backup left with selected folders by an older layout never publishes edits", async (t) => {
  const { root, hub, volume, connect } = await setup(t);
  write(hub, volume, "note.txt", "hub data");
  await hub.sync();
  const mac = await connect("upgrade");
  const destination = path.join(root, "old-backup");
  await mac.api("/v1/backup", { enabled: true, path: destination });
  await mac.sync();
  const s = mac.engine.openBackup().store;
  s.db.prepare("DELETE FROM volumes WHERE id=?").run(volume.id);
  const v = s.addVolume(volume.name, path.join(destination, "files", volume.name), volume.id);
  for (const row of hub.engine.store.rows(volume.id)) {
    if (row.hash) fs.copyFileSync(hub.engine.store.blob(row.hash), s.blob(row.hash));
    s.queue(row, null);
    s.materialize(row, null);
  }
  fs.writeFileSync(path.join(v.path, "note.txt"), "backup-only edit");
  fs.unlinkSync(path.join(v.path, ".arcaignore"));
  await mac.sync();
  assert.equal(read(hub, volume, "note.txt"), "hub data");
  assert.equal(hub.engine.store.current(volume.id, ".arcaignore").deleted, 0);
});

test("backup reports its progress and waits without an error while the hub is unreachable", async (t) => {
  const { root, hub, volume, connect } = await setup(t);
  const mac = await connect("backup-progress");
  write(hub, volume, "note", "kept");
  await hub.sync();
  await mac.sync();
  await mac.api("/v1/backup", { enabled: true, path: path.join(root, "full-backup") });
  await mac.sync();
  const backup = mac.engine.openBackup();
  let seen;
  backup.cycle = async function () {
    this.progress = { stage: "history", filesDone: 2 };
    seen = mac.engine.status().backup.progress;
    this.progress = null;
  };
  await mac.sync();
  assert.deepEqual(seen, { revisions: 2 });
  assert.equal(mac.engine.status().backup.progress, null);
  backup.cycle = async () => {
    throw Object.assign(new Error("fetch failed"), { hubUnavailable: true });
  };
  await mac.sync();
  assert.equal(mac.engine.status().backup.error, null);
  assert.equal(mac.engine.status().backup.waiting, true);
  backup.cycle = async () => {
    throw new Error("Backup disk unavailable");
  };
  await mac.sync();
  assert.equal(mac.engine.status().backup.error, "Backup disk unavailable");
  assert.equal(mac.engine.status().backup.waiting, false);
});

test("one-time pairing connects a replica and rejects reuse", async (t) => {
  const { hub, node } = await setup(t),
    mac = await node("paired", "replica");
  const invitation = await hub.api("/v1/pairing", { name: "Paired Mac" });
  await mac.api("/v1/connect", {
    url: `http://127.0.0.1:${hub.port}`,
    code: invitation.code,
  });
  assert.equal(mac.engine.config.hub.id, hub.engine.config.id);
  const other = await node("other-pair", "replica");
  await assert.rejects(
    other.api("/v1/connect", {
      url: `http://127.0.0.1:${hub.port}`,
      code: invitation.code,
    }),
    /expired/,
  );
});

test("replica promotion preserves files and reconnects another replica with divergent edits", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const mac = await connect("new-hub"),
    other = await connect("other");
  write(hub, volume, "note", "original");
  await hub.sync();
  await mac.sync();
  await other.sync();
  assert.equal((await mac.api("/v1/promotion-plan")).ready, true);
  await assert.rejects(
    mac.api("/v1/promote", { confirmed: true }),
    /reachable/,
  );
  // Simulate the old hub being unavailable without closing the fixture twice.
  mac.engine.config.hub.url = "http://127.0.0.1:1";
  const result = await mac.api("/v1/promote", { confirmed: true });
  assert.equal(result.promoted, true);
  assert.equal(read(mac, volume, "note"), "original");
  const promoted = mac.engine.store;
  for (const row of promoted.rows(volume.id).filter((r) => r.hash && !r.deleted))
    assert.ok(fs.existsSync(promoted.blob(row.hash)), `${row.path} content is in the new hub's object store`);
  assert.notEqual(mac.engine.config.id, hub.engine.config.id);
  write(mac, volume, "note", "new hub edit");
  await mac.sync();
  write(other, volume, "note", "offline other edit");
  const invite = await mac.api("/v1/devices", {
    name: "other",
    role: "replica",
  });
  await other.api("/v1/connect", {
    url: `http://127.0.0.1:${mac.port}`,
    token: invite.token,
    reconcile: true,
  });
  await other.sync();
  assert.equal(read(other, volume, "note"), "new hub edit");
  const files = fs.readdirSync(other.engine.store.volume(volume.id).path);
  assert.ok(
    files.some(
      (f) =>
        f.includes("conflict") &&
        read(other, volume, f) === "offline other edit",
    ),
  );
});

test("the hub keeps each device's version, folder count and local bytes and leaves out what an older device never sent", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const mac = await connect("Report Mac");
  write(hub, volume, "report.txt", "content");
  await hub.sync();
  await mac.sync();
  const roster = await mac.api("/v1/machines");
  const own = roster.machines.find((m) => m.isHub);
  assert.equal(own.version, release.version, "the hub row carries the hub's own version");
  assert.equal(own.selectedFolders, hub.engine.store.volumes().length);
  assert.equal(own.indexedBytes, hub.engine.status().volumes.reduce((n, v) => n + v.bytes, 0));
  const reported = roster.machines.find((m) => m.machineId === mac.engine.config.id);
  assert.equal(reported.version, release.version);
  assert.equal(reported.selectedFolders, 1);
  assert.equal(reported.indexedBytes, mac.engine.status().volumes.filter((v) => v.selected).reduce((n, v) => n + v.bytes, 0));
  assert.ok(reported.indexedBytes > 0);
  const { version, ...older } = machineReport(mac.engine);
  assert.equal(version, release.version);
  await hub.api("/v1/machine-report", { ...older, lastSync: null }, mac.invite.token);
  const after = (await mac.api("/v1/machines")).machines.find((m) => m.machineId === mac.engine.config.id);
  assert.equal("version" in after, false, "an older device that sends no version shows none");
  assert.equal(after.selectedFolders, 1);
  for (const bad of ["", "latest", "1.2", "1.2.3; rm", 7]) {
    await hub.api("/v1/machine-report", { ...older, selectedFolders: 0, folderIds: [], lastSync: null, version: bad }, mac.invite.token);
    const kept = (await mac.api("/v1/machines")).machines.find((m) => m.machineId === mac.engine.config.id);
    assert.equal("version" in kept, false, `a malformed version ${JSON.stringify(bad)} is dropped`);
    assert.equal(kept.selectedFolders, 0, "and the rest of the report is still accepted");
    assert.deepEqual(kept.folderIds, []);
    await hub.api("/v1/machine-report", { ...older, lastSync: null }, mac.invite.token);
  }
});

test("an unavailable folder does not block a different healthy folder", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const mac = await connect("mac");
  const missing = await hub.api("/v1/volumes", { name: "Unavailable" });
  fs.unlinkSync(path.join(missing.path, ".arca-volume"));
  write(hub, volume, "healthy", "still syncs");
  await mac.sync();
  assert.equal(read(mac, volume, "healthy"), "still syncs");
});

test("machine roster is read-only for replicas and excludes credentials and filesystem paths", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const mac = await connect("Report Mac");
  write(hub, volume, "report.txt", "content");
  await hub.sync();
  await mac.sync();
  const roster = await mac.api("/v1/machines");
  const reported = roster.machines.find(
    (m) => m.machineId === mac.engine.config.id,
  );
  assert.equal(reported.freshness, "recent");
  assert.equal(reported.selectedFolders, 1);
  assert.equal(reported.indexedFiles, 2);
  assert.equal(reported.linkState, "authenticated");
  const serialized = JSON.stringify(roster);
  assert.equal(serialized.includes(mac.invite.token), false);
  assert.equal(serialized.includes(hub.engine.config.adminToken), false);
  assert.equal(serialized.includes(hub.engine.config.root), false);
  await assert.rejects(
    hub.api("/v1/pairing", { name: "Forbidden" }, mac.invite.token),
    (e) => e.status === 403,
  );
  await hub.api("/v1/revoke", { id: mac.invite.id });
  await assert.rejects(mac.api("/v1/machines"), (e) => e.status === 409);
});

test("case-colliding names identify both paths without changing files or accepted history", async (t) => {
  const { hub, volume } = await setup(t);
  write(hub, volume, "keep.txt", "retained");
  await hub.sync();
  fs.mkdirSync(path.join(volume.path, "BACK"));
  if (fs.existsSync(path.join(volume.path, "back"))) {
    t.skip("Requires a case-sensitive filesystem; verified on Linux");
    return;
  }
  fs.mkdirSync(path.join(volume.path, "back"));
  await assert.rejects(
    hub.sync(),
    /"BACK" and "back" differ only by letter case/,
  );
  assert.equal(read(hub, volume, "keep.txt"), "retained");
  assert.equal(hub.engine.store.current(volume.id, "keep.txt").deleted, 0);
  assert.ok(fs.existsSync(path.join(volume.path, "BACK")));
  assert.ok(fs.existsSync(path.join(volume.path, "back")));
});

test(
  "local sockets are skipped without blocking files or overwriting endpoints",
  { skip: process.platform === "win32" && "Requires filesystem Unix sockets" },
  async (t) => {
    const { hub, connect } = await setup(t);
    const root = fs.mkdtempSync("/tmp/arca-socket-");
    const servers = [];
    t.after(async () => {
      for (const server of servers)
        await new Promise((resolve) => server.close(resolve));
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    });
    const v = await hub.api("/v1/volumes", {
      name: "Runtime",
      path: path.join(root, "hub"),
    });
    const mac = await connect("mac");
    await mac.api("/v1/select", { id: v.id, path: path.join(root, "mac") });
    const socket = async (machine, name) => {
      const file = path.join(machine.engine.store.volume(v.id).path, name);
      const server = net.createServer();
      servers.push(server);
      await new Promise((resolve, reject) =>
        server.once("error", reject).listen(file, resolve),
      );
      return file;
    };
    const hubSocket = await socket(hub, "hub.sock");
    const macSocket = await socket(mac, "local.sock");
    write(hub, v, "ordinary.sock", "A regular file, despite its extension");
    write(mac, v, "note.txt", "local data");
    await hub.sync();
    await mac.sync();
    assert.equal(read(hub, v, "note.txt"), "local data");
    assert.equal(
      read(mac, v, "ordinary.sock"),
      "A regular file, despite its extension",
    );
    assert.equal(hub.engine.store.current(v.id, "hub.sock"), undefined);
    assert.equal(hub.engine.store.current(v.id, "local.sock"), undefined);
    assert.ok(fs.lstatSync(hubSocket).isSocket());
    assert.ok(fs.lstatSync(macSocket).isSocket());
    write(hub, v, "local.sock", "remote content");
    await hub.sync();
    await assert.rejects(mac.sync(), /not a regular file/);
    assert.ok(fs.lstatSync(macSocket).isSocket());
  },
);

test(
  "a synced file replaced by a socket does not publish a deletion",
  { skip: process.platform === "win32" && "Requires filesystem Unix sockets" },
  async (t) => {
    const { hub } = await setup(t);
    const root = fs.mkdtempSync("/tmp/arca-socket-");
    const v = await hub.api("/v1/volumes", { name: "Runtime", path: root });
    write(hub, v, "endpoint", "retained data");
    await hub.sync();
    const before = hub.engine.store.current(v.id, "endpoint");
    fs.unlinkSync(path.join(root, "endpoint"));
    const server = net.createServer();
    t.after(async () => {
      await new Promise((resolve) => server.close(resolve));
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    });
    await new Promise((resolve, reject) =>
      server.once("error", reject).listen(path.join(root, "endpoint"), resolve),
    );
    await assert.rejects(hub.sync(), /replaced by a local socket/);
    assert.deepEqual(hub.engine.store.current(v.id, "endpoint"), before);
    assert.ok(fs.lstatSync(path.join(root, "endpoint")).isSocket());
  },
);

test("machine renames reach hub records while paused and reports survive scan errors", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const mac = await connect("Old name");
  mac.engine.paused = true;
  await mac.api("/v1/settings", { name: "macbook-pro" });
  for (let i = 0; i < 100 && hub.engine.status().devices[0].name !== "macbook-pro"; i++)
    await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(hub.engine.status().devices[0].name, "macbook-pro");
  for (let i = 0; i < 100 && !mac.engine.lastReport; i++)
    await new Promise((resolve) => setTimeout(resolve, 20));
  mac.engine.paused = false;
  fs.symlinkSync(
    "missing",
    path.join(mac.engine.store.volume(volume.id).path, "link"),
  );
  mac.engine.config.name = "Renamed offline";
  mac.engine.lastReport = null;
  await assert.rejects(mac.sync(), /Symlink/);
  assert.equal(hub.engine.status().devices[0].name, "Renamed offline");
  const roster = await hub.api("/v1/machines");
  const report = roster.machines.find(
    (m) => m.machineId === mac.engine.config.id,
  );
  assert.equal(report.name, "Renamed offline");
  assert.equal(report.phase, "error");
});

test("fixed exclusions skip caches before symlinks, forget indexed rows and keep disk copies", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const replica = await connect("exclusions");
  write(hub, volume, "keep.txt", "shared");
  write(hub, volume, ".cache/legacy.txt", "old cache");
  const store = hub.engine.store;
  const cached = store.capture(
    path.join(store.volume(volume.id).path, ".cache/legacy.txt"),
  );
  store.commit(volume.id, ".cache/legacy.txt", cached, store.config.id);
  const old = store.current(volume.id, ".cache/legacy.txt");
  for (const name of [
    ".DS_Store",
    ".localized",
    "vault/.obsidian/workspace.json",
    "Thumbs.db",
    "desktop.ini",
    ".Trashes/file",
    "nested/.cache/file",
    "node_modules/file",
    ".venv/file",
  ])
    write(hub, volume, name, "local only");
  const hubRoot = store.volume(volume.id).path;
  fs.symlinkSync("/does-not-exist", path.join(hubRoot, ".cache/model-link"));
  fs.mkdirSync(path.join(hubRoot, ".venv/bin"));
  fs.symlinkSync("/does-not-exist", path.join(hubRoot, ".venv/bin/python"));
  const spotlight = path.join(hubRoot, ".Spotlight-V100");
  fs.mkdirSync(spotlight);
  if (process.platform !== "win32") {
    fs.writeFileSync(path.join(hubRoot, "Icon\r"), "");
    fs.chmodSync(spotlight, 0o000);
  }
  write(replica, volume, ".cache/legacy.txt", "replica cache");
  write(replica, volume, "node_modules/local.txt", "replica dependencies");
  try {
    await hub.sync();
    await replica.sync();
  } finally {
    fs.chmodSync(spotlight, 0o700);
  }
  assert.equal(hub.engine.error, null);
  assert.equal(read(replica, volume, "keep.txt"), "shared");
  assert.equal(read(replica, volume, ".cache/legacy.txt"), "replica cache");
  assert.equal(store.current(volume.id, ".cache/legacy.txt"), undefined);
  assert.equal(store.history(volume.id, ".cache/legacy.txt").length, 1);
  assert.equal(read(hub, volume, ".cache/legacy.txt"), "old cache");
  assert.equal(store.current(volume.id, "node_modules/local.txt"), undefined);
  assert.equal(
    replica.engine.store.current(volume.id, ".cache/legacy.txt"),
    undefined,
  );
  store.queue({ ...old, deleted: 1 }, old.hash);
  store.recover();
  assert.equal(read(hub, volume, ".cache/legacy.txt"), "old cache");
});

test("folder progress advances across empty files and snapshot totals are reported", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const replica = await connect("progress");
  for (const name of ["a", "b", "c"]) write(replica, volume, name, "");
  const observed = [];
  const upload = replica.engine.upload.bind(replica.engine);
  replica.engine.upload = async (...args) => {
    observed.push({ ...replica.engine.progress });
    return upload(...args);
  };
  await replica.sync();
  assert.deepEqual(
    observed.map((p) => p.filesDone),
    [0, 1, 2],
  );
  assert.ok(observed.every((p) => p.filesTotal === 3 && p.stage === "upload"));
  const snapshot = await hub.api(`/v1/snapshot?volume=${volume.id}&limit=500`);
  assert.equal(snapshot.total, 4);
});

test("folder progress counts files and bytes, never directories", async (t) => {
  const { volume, connect } = await setup(t);
  const sender = await connect("sender");
  write(sender, volume, "nested/deep/a.txt", "hello");
  write(sender, volume, "b.txt", "abc");
  const sent = [];
  const upload = sender.engine.upload.bind(sender.engine);
  sender.engine.upload = async (...args) => {
    sent.push({ ...sender.engine.progress });
    return upload(...args);
  };
  await sender.sync();
  assert.equal(sent.length, 2);
  assert.ok(sent.every((p) => p.filesTotal === 2 && p.sizeTotal === 8));
  const receiver = await connect("receiver");
  const received = [];
  const download = receiver.engine.download.bind(receiver.engine);
  receiver.engine.download = async (hash, size) => {
    received.push({ ...receiver.engine.progress });
    return download(hash, size);
  };
  await receiver.sync();
  const policy = fs.statSync(path.join(receiver.engine.store.volume(volume.id).path, ".arcaignore")).size;
  const files = received.filter((p) => p.stage === "receive");
  assert.deepEqual(files.map((p) => p.path), ["b.txt", "nested/deep/a.txt"]);
  assert.ok(files.every((p) => p.filesTotal === 3 && p.sizeTotal === policy + 8));
  assert.deepEqual(files.map((p) => [p.filesDone, p.sizeDone]), [[1, policy], [2, policy + 3]]);
});

test("a full receipt's totals match the hub after the same cycle's uploads and never fall below the count", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const replica = await connect("totals");
  for (const name of ["a.txt", "b.txt", "c.txt"]) write(replica, volume, name, name);
  write(hub, volume, "a.txt", "a.txt");
  write(hub, volume, "hub.txt", "hub");
  await hub.sync();
  const seen = [];
  const count = replica.engine.countProgress.bind(replica.engine);
  replica.engine.countProgress = (size) => {
    if (replica.engine.progress.stage === "receive") seen.push({ ...replica.engine.progress });
    count(size);
  };
  const complete = replica.engine.work.complete.bind(replica.engine.work);
  let finished;
  replica.engine.work.complete = (...args) => {
    finished = { ...replica.engine.progress };
    return complete(...args);
  };
  await replica.sync();
  const policy = fs.statSync(path.join(replica.engine.store.volume(volume.id).path, ".arcaignore")).size;
  assert.ok(seen.length > 0);
  assert.ok(seen.every((p) => p.filesTotal === 5 && p.sizeTotal === policy + 18));
  assert.equal(finished.filesDone, 5);
  assert.equal(finished.filesTotal, 5);
  assert.equal(finished.sizeDone, policy + 18);
  assert.equal(finished.sizeTotal, policy + 18);
  replica.engine.progress = { filesDone: 2, filesTotal: 2, sizeDone: 10, sizeTotal: 10 };
  count(5);
  assert.deepEqual(replica.engine.progress, { filesDone: 3, filesTotal: 3, sizeDone: 15, sizeTotal: 15 });
  replica.engine.progress = { filesDone: 0, filesTotal: null, sizeDone: 0, sizeTotal: 0 };
  count(5);
  assert.deepEqual(replica.engine.progress, { filesDone: 1, filesTotal: null, sizeDone: 5, sizeTotal: 0 });
  replica.engine.progress = null;
});

test("unlink interrupts an active upload before publishing and retains local files", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const replica = await connect("unlink-active");
  write(replica, volume, "keep.txt", "local content");
  let release, entered;
  const gate = new Promise((r) => {
    release = r;
  });
  const started = new Promise((r) => {
    entered = r;
  });
  replica.engine.upload = async () => {
    entered();
    await gate;
  };
  const localPath = replica.engine.store.volume(volume.id).path;
  const cycle = replica.sync();
  await started;
  const unlink = replica.api("/v1/unselect", { id: volume.id });
  for (let i = 0; i < 100 && !replica.engine.stopVolumes.has(volume.id); i++)
    await new Promise((r) => setTimeout(r, 5));
  assert.equal(replica.engine.stopVolumes.has(volume.id), true);
  release();
  await cycle;
  await unlink;
  assert.equal(
    replica.engine.store.volumes().some((v) => v.id === volume.id),
    false,
  );
  assert.equal(fs.existsSync(path.join(localPath, ".arca-volume")), false);
  assert.equal(
    fs.readFileSync(path.join(localPath, "keep.txt"), "utf8"),
    "local content",
  );
  assert.equal(hub.engine.store.current(volume.id, "keep.txt"), undefined);
  assert.equal(replica.engine.error, null);
});

test("arcaignore rules arrive before scanning and ignored tracked files never become deletions", async (t) => {
  const { hub, volume, connect } = await setup(t);
  write(hub, volume, ".arcaignore", "private/\n*.tmp\n");
  write(hub, volume, "keep.txt", "kept");
  await hub.sync();
  const replica = await connect("rules-first");
  write(replica, volume, "private/token", "must stay local");
  fs.symlinkSync(
    "/missing",
    path.join(replica.engine.store.volume(volume.id).path, "private/link"),
  );
  await replica.sync();
  assert.equal(replica.engine.error, null);
  assert.equal(hub.engine.store.current(volume.id, "private/token"), undefined);
  assert.equal(read(replica, volume, ".arcaignore"), "private/\n*.tmp\n");
  assert.equal(read(replica, volume, "keep.txt"), "kept");
  write(replica, volume, "report.txt", "local report");
  await replica.sync();
  write(hub, volume, ".arcaignore", "private/\n*.tmp\nreport.txt\n");
  await hub.sync();
  await replica.sync();
  assert.equal(replica.engine.store.current(volume.id, "report.txt"), undefined);
  fs.unlinkSync(
    path.join(replica.engine.store.volume(volume.id).path, "report.txt"),
  );
  await replica.sync();
  assert.equal(replica.engine.error, null);
  assert.equal(hub.engine.store.current(volume.id, "report.txt"), undefined);
  assert.ok(hub.engine.store.history(volume.id, "report.txt").length > 0);
  assert.equal(read(hub, volume, "report.txt"), "local report");
});

test("a fixed-list upgrade forgets rows indexed by an older version", async (t) => {
  const { hub, volume } = await setup(t);
  write(hub, volume, "keep.txt", "kept");
  await hub.sync();
  const store = hub.engine.store;
  const legacy = "app/node_modules/pkg/index.js";
  write(hub, volume, legacy, "dependency");
  store.commit(volume.id, legacy, store.capture(path.join(volume.path, legacy)), store.config.id);
  const v = store.volume(volume.id);
  assert.equal(
    hub.engine.policyKey(v),
    digest(`${FIXED_POLICY}\n${readIgnore(v.path)}`),
  );
  hub.engine.work.policy(volume.id, "older fixed list");
  await hub.sync();
  assert.equal(store.current(volume.id, legacy), undefined);
  assert.equal(store.history(volume.id, legacy).length, 1);
  assert.equal(read(hub, volume, legacy), "dependency");
  assert.equal(read(hub, volume, "keep.txt"), "kept");
});

test("re-including a forgotten path adopts identical replica copies without conflicts", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const replica = await connect("re-include");
  write(hub, volume, "notes/a.txt", "same");
  await hub.sync();
  await replica.sync();
  write(hub, volume, ".arcaignore", "notes/\n");
  await hub.sync();
  await replica.sync();
  assert.equal(replica.engine.store.current(volume.id, "notes/a.txt"), undefined);
  assert.equal(read(replica, volume, "notes/a.txt"), "same");
  write(hub, volume, ".arcaignore", "");
  await hub.sync();
  await replica.sync();
  await hub.sync();
  assert.equal(replica.engine.error, null);
  assert.equal(
    replica.engine.store.current(volume.id, "notes/a.txt").hash,
    hub.engine.store.current(volume.id, "notes/a.txt").hash,
  );
  assert.equal(
    hub.engine.store.rows(volume.id).some((r) => r.path.includes(".conflict-")),
    false,
  );
});

test("forgotten history follows folder retention from the moment a path is excluded", async (t) => {
  const { hub, volume } = await setup(t);
  const store = hub.engine.store;
  for (const name of ["off/a.txt", "week/a.txt", "forever/a.txt"])
    write(hub, volume, name, "old");
  await hub.sync();
  for (const name of ["off/a.txt", "week/a.txt", "forever/a.txt"])
    write(hub, volume, name, "new");
  await hub.sync();
  write(hub, volume, ".arcaignore", "off/\nweek/\nforever/\n");
  await hub.sync();
  const history = (name) => store.history(volume.id, name).length;
  assert.equal(history("off/a.txt"), 2);
  const retain = (mode) => {
    store.config.folderRetention = { [volume.id]: mode };
    applyFolderRetention(store);
  };
  retain("forever");
  assert.equal(history("forever/a.txt"), 2);
  retain("1w");
  assert.equal(history("week/a.txt"), 2);
  store.db
    .prepare("UPDATE revisions SET created=? WHERE volume=? AND path=?")
    .run(new Date(Date.now() - 9 * 86400000).toISOString(), volume.id, "week/a.txt");
  store.db
    .prepare("UPDATE forgotten SET at=? WHERE volume=? AND path=?")
    .run(Date.now() - 8 * 86400000, volume.id, "week/a.txt");
  retain("1w");
  assert.equal(history("week/a.txt"), 0);
  assert.equal(history("off/a.txt"), 2);
  retain("off");
  assert.equal(history("off/a.txt"), 0);
  assert.equal(
    store.db.prepare("SELECT count(*) AS n FROM forgotten WHERE path IN ('off/a.txt','week/a.txt')").get().n,
    0,
  );
  assert.equal(read(hub, volume, "off/a.txt"), "new");
});

test("a replica stores the policy key it applied, not one read after the cycle", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const replica = await connect("applied-policy");
  await hub.sync();
  const policyKey = replica.engine.policyKey.bind(replica.engine);
  let applied, calls = 0;
  replica.engine.policyKey = (v) => {
    calls++;
    return calls === 1 ? (applied = policyKey(v)) : "changed during the cycle";
  };
  await replica.sync();
  assert.equal(replica.engine.work.state(volume.id).policy, applied);
});

test("re-including a path with different replica content keeps both versions", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const replica = await connect("re-include-edit");
  write(hub, volume, "notes/a.txt", "original");
  await hub.sync();
  await replica.sync();
  write(hub, volume, ".arcaignore", "notes/\n");
  await hub.sync();
  await replica.sync();
  write(replica, volume, "notes/a.txt", "replica edit");
  write(hub, volume, ".arcaignore", "");
  await hub.sync();
  await replica.sync();
  await hub.sync();
  await replica.sync();
  assert.equal(replica.engine.error, null);
  const rows = hub.engine.store.rows(volume.id).filter((r) => r.path.startsWith("notes/a.txt"));
  const contents = rows.map((r) => read(hub, volume, r.path)).sort();
  assert.deepEqual(contents, ["original", "replica edit"]);
});

test("empty arcaignore removes default cache exclusions and rule edits synchronize", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const replica = await connect("editable-rules");
  await hub.sync();
  await replica.sync();
  write(replica, volume, ".arcaignore", "");
  write(replica, volume, "cache/wanted.txt", "intentional content");
  await replica.sync();
  assert.equal(replica.engine.error, null);
  assert.equal(read(hub, volume, ".arcaignore"), "");
  assert.equal(read(hub, volume, "cache/wanted.txt"), "intentional content");
});

test("divergent initial ignore rules stop transfers and preserve local exclusions across retries", async (t) => {
  const { hub, volume, connect } = await setup(t);
  await hub.sync();
  const replica = await connect("custom-policy");
  const rules = ".env\nalp/\n";
  write(replica, volume, ".arcaignore", rules);
  write(replica, volume, ".env", "private test fixture");
  write(replica, volume, "public.txt", "also waits for policy");
  for (let i = 0; i < 2; i++) {
    await assert.rejects(replica.sync(), /arcaignore differs/);
    assert.match(replica.engine.error, /arcaignore differs/);
    assert.equal(read(replica, volume, ".arcaignore"), rules);
    assert.equal(hub.engine.store.current(volume.id, ".env"), undefined);
    assert.equal(hub.engine.store.current(volume.id, "public.txt"), undefined);
    assert.equal(
      hub.engine.store
        .rows(volume.id)
        .some((r) => r.path.includes(".conflict-")),
      false,
    );
  }
  write(hub, volume, ".arcaignore", rules);
  await hub.sync();
  await replica.sync();
  assert.equal(replica.engine.error, null);
  assert.equal(read(hub, volume, "public.txt"), "also waits for policy");
  assert.equal(hub.engine.store.current(volume.id, ".env"), undefined);
});

test("stale ignore proposals are rejected without creating conflict files", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const replica = await connect("policy-race");
  await hub.sync();
  await replica.sync();
  const old = hub.engine.store.current(volume.id, ".arcaignore");
  write(hub, volume, ".arcaignore", "private/\n");
  await hub.sync();
  const hash = hub.engine.store.current(volume.id, ".arcaignore").hash;
  await assert.rejects(
    hub.engine.propose(
      {
        volume: volume.id,
        path: ".arcaignore",
        base: old.rev,
        hash: old.hash,
        size: old.size,
      },
      { id: "race" },
    ),
    /arcaignore differs/,
  );
  assert.equal(hub.engine.store.current(volume.id, ".arcaignore").hash, hash);
  assert.equal(
    hub.engine.store.rows(volume.id).some((r) => r.path.includes(".conflict-")),
    false,
  );
});

test("an empty hub .arcaignore is written to a replica that has none and is never proposed as deleted", async (t) => {
  const { hub, volume, connect } = await setup(t);
  write(hub, volume, ".arcaignore", "");
  await hub.sync();
  const first = await connect("first");
  await first.sync();
  await first.sync();
  await hub.sync();
  const policy = path.join(first.engine.store.volume(volume.id).path, ".arcaignore");
  assert.equal(fs.readFileSync(policy, "utf8"), "", "a replica linking to an empty policy gets the empty file");
  assert.equal(hub.engine.store.current(volume.id, ".arcaignore").deleted, 0);
  assert.ok(fs.existsSync(path.join(volume.path, ".arcaignore")));

  fs.rmSync(path.join(volume.path, ".arcaignore"));
  await hub.sync();
  await first.sync();
  assert.equal(fs.existsSync(policy), false);
  write(hub, volume, ".arcaignore", "");
  await hub.sync();
  await first.sync();
  await first.sync();
  await hub.sync();
  assert.equal(fs.readFileSync(policy, "utf8"), "", "an empty policy recreated on the hub is written again");
  assert.equal(hub.engine.store.current(volume.id, ".arcaignore").deleted, 0, "and the hub keeps it");
  assert.ok(fs.existsSync(path.join(volume.path, ".arcaignore")));
});

test("a hub .arcaignore deleted and created again reaches replicas without an empty or absent local policy stopping them", async (t) => {
  const { hub, volume, connect } = await setup(t);
  await hub.sync();
  const absent = await connect("absent-policy");
  const empty = await connect("empty-policy");
  const edited = await connect("edited-policy");
  const replicas = [absent, empty, edited];
  for (const replica of replicas) await replica.sync();
  fs.unlinkSync(path.join(volume.path, ".arcaignore"));
  write(hub, volume, "kept.txt", "content");
  await hub.sync();
  for (const replica of replicas) {
    await replica.sync();
    assert.equal(replica.engine.error, null);
    assert.equal(replica.engine.store.current(volume.id, ".arcaignore").deleted, 1);
    assert.equal(fs.existsSync(path.join(replica.engine.store.volume(volume.id).path, ".arcaignore")), false);
  }
  write(empty, volume, ".arcaignore", "");
  write(edited, volume, ".arcaignore", "mine/\n");
  write(hub, volume, ".arcaignore", "private/\n");
  write(hub, volume, "private/secret.txt", "hub only");
  await hub.sync();
  for (const replica of [absent, empty]) {
    await replica.sync();
    assert.equal(replica.engine.error, null);
    assert.equal(read(replica, volume, ".arcaignore"), "private/\n");
    assert.equal(
      replica.engine.store.current(volume.id, ".arcaignore").hash,
      hub.engine.store.current(volume.id, ".arcaignore").hash,
    );
    assert.equal(fs.existsSync(path.join(replica.engine.store.volume(volume.id).path, "private", "secret.txt")), false);
  }
  await assert.rejects(edited.sync(), /arcaignore differs/);
  assert.match(edited.engine.error, /arcaignore differs/);
  assert.equal(read(edited, volume, ".arcaignore"), "mine/\n");
  assert.equal(read(hub, volume, ".arcaignore"), "private/\n");
});

test("hub deletion removes only its catalog, preserves files and lets replicas detach and reuse destinations", async (t) => {
  const { hub, volume, connect } = await setup(t);
  write(hub, volume, "keep.txt", "original");
  await hub.sync();
  const replica = await connect("delete-share-client");
  await replica.sync();
  const localPath = replica.engine.store.volume(volume.id).path;
  write(replica, volume, "offline.txt", "offline edit retained");
  const other = await hub.api("/v1/volumes", { name: "Other" });
  await assert.rejects(
    replica.api("/v1/delete-share", {
      id: volume.id,
      confirmedName: volume.name,
    }),
    /hub/i,
  );
  await assert.rejects(
    hub.api("/v1/delete-share", { id: volume.id, confirmedName: "wrong" }),
    /confirm/i,
  );
  assert.ok(hub.engine.store.volume(volume.id));
  const location = hub.engine.store.volume(volume.id).path;
  await hub.api("/v1/delete-share", {
    id: volume.id,
    confirmedName: volume.name,
  });
  assert.equal(
    hub.engine.store.db
      .prepare("SELECT count(*) n FROM revisions WHERE volume=?")
      .get(volume.id).n,
    0,
  );
  assert.ok(hub.engine.store.volume(other.id));
  assert.equal(
    fs.readFileSync(path.join(location, "keep.txt"), "utf8"),
    "original",
  );
  assert.equal(fs.existsSync(path.join(location, ".arca-volume")), false);
  await replica.sync();
  assert.equal(
    replica.engine.store.volumes().some((v) => v.id === volume.id),
    false,
  );
  assert.equal(
    fs.readFileSync(path.join(localPath, "offline.txt"), "utf8"),
    "offline edit retained",
  );
  assert.equal(fs.existsSync(path.join(localPath, ".arca-volume")), false);
  const replacement = await hub.api("/v1/volumes", {
    name: volume.name,
    path: location,
  });
  assert.notEqual(replacement.id, volume.id);
  await replica.api("/v1/select", { id: replacement.id, path: localPath });
  assert.equal(replica.engine.store.volume(replacement.id).path, localPath);
});

test("new hub folders get a rule-free .arcaignore that scans and replicas never recreate", async (t) => {
  const { hub, connect } = await setup(t);
  const plain = await hub.api("/v1/volumes", { name: "Plain" });
  const seeded = path.join(plain.path, ".arcaignore");
  assert.equal(fs.readFileSync(seeded, "utf8"), DEFAULT_IGNORE);
  fs.unlinkSync(seeded);
  await hub.sync();
  await hub.sync();
  assert.equal(fs.existsSync(seeded), false);
  const replica = await connect("no-template");
  await replica.api("/v1/select", { id: plain.id });
  await replica.sync();
  await hub.sync();
  assert.equal(fs.existsSync(seeded), false);
  assert.equal(
    fs.existsSync(path.join(replica.engine.store.volume(plain.id).path, ".arcaignore")),
    false,
  );
  const existing = path.join(hub.engine.config.root, "existing");
  fs.mkdirSync(existing);
  fs.writeFileSync(path.join(existing, ".arcaignore"), "custom/\n");
  await hub.api("/v1/volumes", { name: "Existing", path: existing });
  assert.equal(fs.readFileSync(path.join(existing, ".arcaignore"), "utf8"), "custom/\n");
});

test("hub serves status while a large scan is committing files", async (t) => {
  const { hub, volume } = await setup(t);
  const folder = hub.engine.store.volume(volume.id).path;
  for (let i = 0; i < 100; i++)
    fs.writeFileSync(path.join(folder, `entry-${i}.txt`), "content");
  const commit = hub.engine.store.commit.bind(hub.engine.store);
  let response,
    commits = 0,
    observed;
  hub.engine.store.commit = (...args) => {
    const result = commit(...args);
    commits++;
    if (!response)
      response = hub.api("/v1/status").then(() => {
        observed = commits;
      });
    return result;
  };
  await hub.sync();
  await response;
  assert.ok(observed < commits, `status returned after all ${commits} commits`);
});

test("snapshot reads do not wait behind an active hub cycle", async (t) => {
  const { hub, volume } = await setup(t);
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const held = hub.engine.exclusive(async () => {
    hub.engine.phase = "syncing";
    await gate;
  });
  await new Promise((resolve) => setImmediate(resolve));
  try {
    const response = await fetch(
      `http://127.0.0.1:${hub.port}/v1/snapshot?volume=${volume.id}&limit=10`,
      {
        headers: { Authorization: `Bearer ${hub.engine.config.adminToken}` },
        signal: AbortSignal.timeout(10000),
      },
    );
    assert.equal(response.status, 200);
    assert.ok((await response.json()).session);
  } finally {
    release();
    await held;
    hub.engine.phase = "idle";
  }
});

test("hub rename propagates by ID without moving either working copy", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const mac = await connect("Rename Mac");
  write(hub, volume, "keep.txt", "preserved");
  await hub.sync();
  await mac.sync();
  const localPath = mac.engine.store.volume(volume.id).path;
  await assert.rejects(
    hub.api(
      "/v1/rename-share",
      { id: volume.id, name: "Forbidden" },
      mac.invite.token,
    ),
    (e) => e.status === 403,
  );
  await assert.rejects(
    mac.api("/v1/rename-share", { id: volume.id, name: "Forbidden" }),
    (e) => e.status === 409,
  );
  await hub.api("/v1/volumes", { name: "Taken" });
  await assert.rejects(
    hub.api("/v1/rename-share", { id: volume.id, name: "taken" }),
  );
  await assert.rejects(
    hub.api("/v1/rename-share", { id: volume.id, name: "../unsafe" }),
  );
  await hub.api("/v1/rename-share", { id: volume.id, name: "Renamed" });
  await mac.sync();
  assert.equal(mac.engine.store.volume(volume.id).name, "Renamed");
  assert.equal(mac.engine.store.volume(volume.id).path, localPath);
  assert.equal(hub.engine.store.volume(volume.id).path, volume.path);
  assert.equal(read(mac, volume, "keep.txt"), "preserved");
});

test("hub ignore editor versions rules, rejects stale edits and preserves excluded files", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const mac = await connect("Rules Mac");
  write(hub, volume, "keep.txt", "preserved");
  await hub.sync();
  await mac.sync();
  const route = `/v1/ignore-policy?id=${volume.id}`;
  await assert.rejects(
    hub.api(route, undefined, mac.invite.token),
    (e) => e.status === 403,
  );
  const policy = await hub.api(route);
  await hub.api("/v1/ignore-policy", {
    id: volume.id,
    text: "keep.txt\n",
    version: policy.version,
  });
  await assert.rejects(
    hub.api("/v1/ignore-policy", {
      id: volume.id,
      text: "",
      version: policy.version,
    }),
    (e) => e.status === 409,
  );
  await mac.sync();
  assert.equal(read(mac, volume, ".arcaignore"), "keep.txt\n");
  assert.equal(read(mac, volume, "keep.txt"), "preserved");
  assert.ok(!hub.engine.store.current(volume.id, "keep.txt").deleted);
  const current = await hub.api(route);
  await assert.rejects(
    hub.api("/v1/ignore-policy", {
      id: volume.id,
      text: "x".repeat(65537),
      version: current.version,
    }),
  );
  write(hub, volume, ".arcaignore", "external\n");
  await assert.rejects(
    hub.api("/v1/ignore-policy", {
      id: volume.id,
      text: "",
      version: current.version,
    }),
    (e) => e.status === 409,
  );
  assert.equal(read(hub, volume, ".arcaignore"), "external\n");
  const fresh = await hub.api(route);
  await hub.api("/v1/ignore-policy", {
    id: volume.id,
    text: "",
    version: fresh.version,
  });
  assert.equal(read(hub, volume, ".arcaignore"), "");
});

test("copy reports agree through the hub and update selection while paused", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const mac = await connect("Copies Mac");
  const find = (roster) =>
    roster.machines.find((m) => m.machineId === mac.engine.config.id);
  assert.deepEqual(find(await hub.api("/v1/machines")).folderIds, [volume.id]);
  assert.deepEqual(find(await mac.api("/v1/machines")).folderIds, [volume.id]);
  await mac.api("/v1/pause", { paused: true });
  await mac.api("/v1/unselect", { id: volume.id });
  assert.deepEqual(find(await hub.api("/v1/machines")).folderIds, []);
  assert.equal(mac.engine.paused, true);
  await mac.api("/v1/select", { id: volume.id });
  assert.deepEqual(find(await hub.api("/v1/machines")).folderIds, [volume.id]);
});

test("a folder selected while paused is in the saved catalog, so History includes it before the next cycle", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const mac = await connect("Paused Mac");
  await mac.api("/v1/pause", { paused: true });
  const added = await hub.api("/v1/volumes", { name: "Added while paused" });
  assert.equal(
    mac.engine.config.catalog.some((row) => row.id === added.id),
    false,
    "the saved catalog has not seen it yet",
  );
  await mac.api("/v1/select", { id: added.id });
  assert.equal(mac.engine.paused, true);
  const entry = mac.engine.config.catalog.find((row) => row.id === added.id);
  assert.equal(entry.name, "Added while paused");
  assert.equal(entry.historyRetention, "1m");
  const history = await mac.api(`/v1/activity?volume=${added.id}&limit=4`);
  assert.deepEqual(
    history.versions,
    [],
    "History answers for the new folder instead of refusing it",
  );
  const count = () =>
    mac.engine.config.catalog.filter((row) => row.id === added.id).length;
  assert.equal(count(), 1);
  await mac.api("/v1/select", { id: added.id });
  assert.equal(count(), 1, "selecting again never duplicates the entry");
  mac.engine.config.catalog = mac.engine.config.catalog.filter(
    (row) => row.id !== added.id,
  );
  await mac.api("/v1/select", { id: added.id });
  assert.equal(count(), 1, "selecting an already selected folder restores a missing entry");
  assert.ok(
    mac.engine.config.catalog.some((row) => row.id === volume.id),
    "other folders stay",
  );
});

test("hub scan releases the operation queue for a pending deletion without deleting unscanned files", async (t) => {
  const { hub, volume } = await setup(t);
  const other = await hub.api("/v1/volumes", { name: "Other" });
  write(hub, volume, "keep.txt", "existing");
  write(hub, other, "retain.txt", "retained on disk");
  await hub.sync();
  for (let i = 0; i < 12; i++) write(hub, volume, `new-${i}.txt`, "new");
  const store = hub.engine.store;
  const location = store.volume(other.id).path;
  const original = store.commit.bind(store);
  let commits = 0,
    deletion;
  store.commit = (...args) => {
    const result = original(...args);
    if (++commits === 1) {
      // Same stop flag and serialized mutation as the delete endpoint, targeting
      // another folder while this one is midway through durable commits.
      hub.engine.stopVolumes.add(other.id);
      deletion = hub.engine
        .exclusive(() => store.forgetVolume(other.id))
        .finally(() => hub.engine.stopVolumes.delete(other.id));
    }
    return result;
  };
  await hub.sync();
  await deletion;
  store.commit = original;
  assert.equal(
    commits,
    1,
    "the scan yields before processing the remaining files",
  );
  assert.equal(hub.engine.error, null);
  assert.equal(store.current(volume.id, "keep.txt").deleted, 0);
  assert.equal(
    fs.readFileSync(path.join(location, "retain.txt"), "utf8"),
    "retained on disk",
  );
  assert.equal(
    store.volumes().some((v) => v.id === other.id),
    false,
  );
  await hub.sync();
  assert.ok(
    store.current(volume.id, "new-11.txt"),
    "next cycle completes remaining work",
  );
});

test("incremental synchronization visits dirty paths only and receives changes with durable cursors", async (t) => {
  const { hub, volume, connect } = await setup(t);
  write(hub, volume, "first.txt", "one");
  write(hub, volume, "untouched.txt", "keep");
  await hub.sync();
  const mac = await connect("incremental");
  const incremental = (n) =>
    n.engine.exclusive(() => n.engine.cycle({ incremental: true }));
  await incremental(mac);
  assert.equal(read(mac, volume, "first.txt"), "one");
  const scan = mac.engine.scanner.scan.bind(mac.engine.scanner);
  const calls = [];
  mac.engine.scanner.scan = (v, paths) => {
    calls.push(paths);
    return scan(v, paths);
  };
  await incremental(mac);
  assert.equal(calls.length, 0, "an empty remote check does not scan files");
  write(mac, volume, "first.txt", "two");
  mac.engine.work.mark(volume.id, "first.txt");
  await incremental(mac);
  assert.equal(read(hub, volume, "first.txt"), "two");
  assert.equal(read(mac, volume, "untouched.txt"), "keep");
  assert.deepEqual(calls[0], ["first.txt"]);
  const cursor = mac.engine.work.state(volume.id).cursor;
  assert.ok(cursor > 0);
  const empty = await hub.api(
    `/v1/changes?volume=${volume.id}&after=${cursor}`,
  );
  assert.equal(empty.files.length, 0);
  write(hub, volume, "untouched.txt", "remote");
  hub.engine.work.mark(volume.id, "untouched.txt");
  await incremental(hub);
  await incremental(mac);
  assert.equal(read(mac, volume, "untouched.txt"), "remote");
  assert.ok(mac.engine.work.state(volume.id).cursor > cursor);
  assert.ok(
    calls.every((paths) => paths !== null),
    "no full scan after initial reconciliation",
  );
});

test("incremental delete and directory rename preserve unrelated files", async (t) => {
  const { hub, volume, connect } = await setup(t);
  write(hub, volume, "old/child.txt", "child");
  write(hub, volume, "keep.txt", "keep");
  await hub.sync();
  const mac = await connect("incremental-move");
  const incremental = (n) =>
    n.engine.exclusive(() => n.engine.cycle({ incremental: true }));
  await incremental(mac);
  const root = mac.engine.store.volume(volume.id).path;
  fs.renameSync(path.join(root, "old"), path.join(root, "new"));
  mac.engine.work.mark(volume.id, "old");
  mac.engine.work.mark(volume.id, "new");
  await incremental(mac);
  assert.equal(read(hub, volume, "new/child.txt"), "child");
  assert.equal(hub.engine.store.current(volume.id, "old/child.txt").deleted, 1);
  assert.equal(read(hub, volume, "keep.txt"), "keep");
});

test("missed local events cannot be overwritten by incremental remote changes", async (t) => {
  const { hub, volume, connect } = await setup(t);
  write(hub, volume, "note.txt", "base");
  await hub.sync();
  const mac = await connect("incremental-conflict");
  const incremental = (n) =>
    n.engine.exclusive(() => n.engine.cycle({ incremental: true }));
  await incremental(mac);
  const cursor = mac.engine.work.state(volume.id).cursor;
  write(mac, volume, "note.txt", "offline"); // Deliberately omit the watcher event.
  write(hub, volume, "note.txt", "remote");
  hub.engine.work.mark(volume.id, "note.txt");
  await incremental(hub);
  await incremental(mac);
  assert.equal(read(mac, volume, "note.txt"), "offline");
  assert.equal(
    mac.engine.work.state(volume.id).cursor,
    cursor,
    "interrupted work does not acknowledge remote changes",
  );
  await incremental(mac);
  const rows = mac.engine.store.rows(volume.id).filter((r) => !r.deleted);
  const contents = rows
    .filter((r) => r.path.startsWith("note.txt"))
    .map((r) => read(mac, volume, r.path));
  assert.ok(contents.includes("offline"));
  assert.ok(contents.includes("remote"));
});

test("dirty work survives reopening and events during a full scan are not acknowledged", async (t) => {
  const { hub, volume } = await setup(t);
  const { Store } = await import("../packages/daemon/storage.js");
  const { SyncWork } = await import("../packages/daemon/sync-work.js");
  hub.engine.work.mark(volume.id);
  const plan = hub.engine.work.plan(volume, true);
  hub.engine.work.mark(volume.id, "changed-during-scan.txt");
  hub.engine.work.complete(volume, plan);
  assert.equal(hub.engine.work.plan(volume, true).full, true);
  const another = new Store(hub.engine.store.home);
  try {
    assert.equal(new SyncWork(another).plan(volume, true).full, true);
  } finally {
    another.close();
  }
});

test("scanner cancellation discards partial results and leaves files intact", async (t) => {
  const { hub, volume } = await setup(t);
  write(hub, volume, "keep.txt", "keep");
  const pending = hub.engine.scanner.scan(hub.engine.store.volume(volume.id));
  hub.engine.scanner.interrupt();
  await assert.rejects(pending, (e) => e.syncInterrupted === true);
  assert.equal(read(hub, volume, "keep.txt"), "keep");
  const disk = await hub.engine.scanner.scan(
    hub.engine.store.volume(volume.id),
  );
  assert.ok(disk.has("keep.txt"));
});

test("incremental policy changes reconcile newly included history", async (t) => {
  const { hub, volume, connect } = await setup(t);
  write(hub, volume, "hidden.txt", "preserved");
  await hub.sync();
  write(hub, volume, ".arcaignore", "hidden.txt\n");
  await hub.sync();
  const mac = await connect("incremental-policy");
  const incremental = (n) =>
    n.engine.exclusive(() => n.engine.cycle({ incremental: true }));
  await incremental(mac);
  assert.equal(
    fs.existsSync(
      path.join(mac.engine.store.volume(volume.id).path, "hidden.txt"),
    ),
    false,
  );
  write(hub, volume, ".arcaignore", "");
  hub.engine.work.mark(volume.id, ".arcaignore");
  await incremental(hub);
  await incremental(mac);
  assert.equal(read(mac, volume, "hidden.txt"), "preserved");
});

test("change pagination has a stable upper bound and catches edits made between pages", async (t) => {
  const { hub, volume } = await setup(t);
  const db = hub.engine.store.db;
  db.exec("BEGIN IMMEDIATE");
  try {
    const revision = db.prepare(
      "INSERT INTO revisions(volume,path,hash,size,deleted,author,created) VALUES(?,?,NULL,0,1,?,?)",
    );
    for (let i = 0; i < 1001; i++) {
      const name = `old-${i}.txt`;
      const { lastInsertRowid } = revision.run(
        volume.id,
        name,
        hub.engine.config.id,
        new Date().toISOString(),
      );
      hub.engine.store.setFile({
        volume: volume.id,
        path: name,
        hash: null,
        size: 0,
        deleted: 1,
        rev: Number(lastInsertRowid),
      });
    }
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  let page = await hub.api(`/v1/changes?volume=${volume.id}&after=0`);
  assert.equal(page.files.length, 500);
  const through = page.through;
  const changed = hub.engine.store.commit(
    volume.id,
    "old-999.txt",
    null,
    hub.engine.config.id,
  );
  const seen = page.files.map((r) => r.path);
  while (page.next !== null) {
    page = await hub.api(
      `/v1/changes?volume=${volume.id}&after=${page.next}&through=${through}`,
    );
    seen.push(...page.files.map((r) => r.path));
  }
  assert.equal(new Set(seen).size, seen.length);
  const next = await hub.api(
    `/v1/changes?volume=${volume.id}&after=${through}`,
  );
  assert.ok(next.files.some((r) => r.rev === changed.rev));
  await assert.rejects(
    hub.api(`/v1/changes?volume=${volume.id}&after=${next.through + 1}`),
    /cursor/,
  );
});

test("real watcher debounces local edits into a partial scan and remains quiet afterwards", async (t) => {
  if (!(await canWatchDirectory(2))) {
    t.skip("the operating system cannot deliver folder watcher events here");
    return;
  }
  const { hub, volume } = await setup(t, { timer: true });
  write(hub, volume, "node_modules/ignored.txt", "one");
  const waitFor = async (predicate) => {
    const deadline = Date.now() + 10000;
    while (!predicate()) {
      if (Date.now() > deadline) assert.fail("Timed out waiting for watcher");
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  await waitFor(
    () =>
      hub.engine.store.volume(volume.id).last_sync &&
      !hub.engine.store.db.prepare("SELECT 1 FROM sync_dirty LIMIT 1").get(),
  );
  await new Promise((r) => setTimeout(r, 1300));
  const calls = [];
  const scan = hub.engine.scanner.scan.bind(hub.engine.scanner);
  hub.engine.scanner.scan = (v, paths) => {
    calls.push(paths);
    return scan(v, paths);
  };
  write(hub, volume, "node_modules/ignored.txt", "two");
  await new Promise((r) => setTimeout(r, 1300));
  assert.equal(calls.length, 0, "ignored events do not schedule scans");
  if (!(await withWatchEvent(t, hub.engine.store.volume(volume.id).path, "event.txt", async () => {
    write(hub, volume, "event.txt", "one");
    write(hub, volume, "event.txt", "two");
  }, async () => {
    await waitFor(
      () =>
        hub.engine.store.current(volume.id, "event.txt")?.hash === digest("two"),
    );
  }))) return;
  assert.ok(calls.length > 0);
  assert.ok(
    calls.every((paths) => Array.isArray(paths) && paths.includes("event.txt")),
  );
  const count = calls.length;
  await new Promise((r) => setTimeout(r, 1700));
  assert.equal(calls.length, count, "no repeated scan while nothing changes");
});

test("disconnect retains replica files and destinations; fresh pairing reconnects the original hub", async (t) => {
  const { root, hub, volume, connect, node } = await setup(t);
  const mac = await connect("portable");
  write(hub, volume, "note.txt", "before");
  await hub.sync();
  await mac.sync();
  const before = mac.engine.store.volume(volume.id);
  const oldToken = mac.engine.config.hub.token;
  const backupPath = path.join(root, "portable-backup");
  await mac.api("/v1/backup", { enabled: true, path: backupPath });
  await assert.rejects(mac.api("/v1/disconnect", {}), { status: 400 });
  await assert.rejects(hub.api("/v1/disconnect", { confirmed: true }), {
    status: 409,
  });
  await assert.rejects(
    mac.api("/v1/disconnect", { confirmed: true }, oldToken),
    { status: 401 },
  );
  mac.engine.paused = true;
  await mac.api("/v1/disconnect", { confirmed: true });
  assert.equal(
    hub.engine.store.db
      .prepare("SELECT id FROM devices WHERE id=?")
      .get(mac.invite.id),
    undefined,
  );
  assert.equal(mac.engine.paused, true);
  assert.equal(mac.engine.status().phase, "unlinked");
  assert.equal(mac.engine.config.hub, null);
  assert.equal(mac.engine.config.backup.enabled, false);
  assert.equal(
    JSON.parse(
      fs.readFileSync(path.join(backupPath, "state", "config.json"), "utf8"),
    ).hub.token,
    undefined,
  );
  assert.equal(mac.engine.store.volume(volume.id).path, before.path);
  assert.equal(mac.engine.store.volume(volume.id).selected, before.selected);
  assert.equal(read(mac, volume, "note.txt"), "before");
  const persisted = JSON.parse(
    fs.readFileSync(mac.engine.store.configPath, "utf8"),
  );
  assert.equal(persisted.hub, null);
  assert.equal(JSON.stringify(persisted).includes(oldToken), false);
  write(mac, volume, "note.txt", "offline edit");
  mac.engine.paused = false;
  await mac.sync();
  assert.equal(read(hub, volume, "note.txt"), "before");
  const other = await node("other-hub", "hub");
  const otherInvite = await other.api("/v1/devices", {
    name: "portable",
    role: "replica",
  });
  await assert.rejects(
    mac.api("/v1/connect", {
      url: `http://127.0.0.1:${other.port}`,
      token: otherInvite.token,
    }),
    { status: 409 },
  );
  assert.equal(mac.engine.config.hub, null);
  const code = await hub.api("/v1/pairing", {
    name: "portable",
    role: "replica",
  });
  await mac.api("/v1/connect", {
    url: `http://127.0.0.1:${hub.port}`,
    code: code.code,
  });
  assert.equal(mac.engine.config.disconnectedHub, undefined);
  assert.notEqual(mac.engine.config.hub.token, oldToken);
  await mac.sync();
  assert.equal(read(hub, volume, "note.txt"), "offline edit");
  assert.equal(mac.engine.store.volume(volume.id).path, before.path);
});

test("removing a machine deletes registration and reports, rejects an in-flight upload and preserves history", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const mac = await connect("old-machine");
  write(mac, volume, "keep.txt", "retained");
  await mac.sync();
  const store = hub.engine.store;
  const id = mac.invite.id;
  await hub.api(
    "/v1/backup-ack",
    { enabled: true, revision: 1 },
    mac.invite.token,
  );
  await hub.api(
    `/v1/snapshot?volume=${volume.id}&limit=1`,
    undefined,
    mac.invite.token,
  );
  const part = path.join(store.uploads, `${id}-${digest("partial")}.part`);
  fs.writeFileSync(part, "partial");
  const history = store.history(volume.id, "keep.txt");
  const hash = digest("late upload");
  const reached = new Promise((resolve) => hub.server.once("request", resolve));
  let request;
  const response = new Promise((resolve, reject) => {
    request = http.request(
      `http://127.0.0.1:${hub.port}/v1/uploads/${hash}?offset=0&size=11`,
      {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${mac.invite.token}`,
          "Content-Length": 11,
        },
      },
      (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode));
      },
    );
    request.on("error", reject);
    request.flushHeaders();
  });
  await reached;
  await hub.api("/v1/revoke", { id });
  request.end("late upload");
  assert.equal(await response, 401);
  assert.equal(fs.existsSync(part), false);
  assert.equal(fs.existsSync(store.blob(hash)), false);
  for (const [table, column] of [
    ["devices", "id"],
    ["machine_reports", "device"],
    ["backup_ack", "device"],
    ["snapshot_sessions", "owner"],
  ])
    assert.equal(
      store.db
        .prepare(`SELECT COUNT(*) n FROM ${table} WHERE ${column}=?`)
        .get(id).n,
      0,
    );
  assert.equal(
    (await hub.api("/v1/machines")).machines.some((m) => m.credentialId === id),
    false,
  );
  assert.deepEqual(store.history(volume.id, "keep.txt"), history);
  assert.equal(read(hub, volume, "keep.txt"), "retained");
  assert.equal(read(mac, volume, "keep.txt"), "retained");
  await assert.rejects(hub.api("/v1/catalog", undefined, mac.invite.token), {
    status: 401,
  });
});

test("pairing over a verified tailnet address needs no manual HTTP flag", async (t) => {
  const detector = {
    read: async () => ({
      state: "connected",
      self: { addresses: [] },
      peers: [{ addresses: ["100.70.0.2"] }],
    }),
  };
  const { hub, node } = await setup(t, { timer: false, network: { detector } });
  const mac = await node("automatic-network", "replica");
  const originalFetch = globalThis.fetch;
  const forwarded = [];
  globalThis.fetch = (url, options) => {
    const address = String(url);
    if (address.startsWith(`http://100.70.0.2:${hub.port}/`)) {
      forwarded.push({ address, redirect: options.redirect });
      return originalFetch(address.replace("100.70.0.2", "127.0.0.1"), options);
    }
    return originalFetch(url, options);
  };
  try {
    const invitation = await hub.api("/v1/pairing", {
      name: "automatic-network",
    });
    await mac.api("/v1/connect", {
      url: `http://100.70.0.2:${hub.port}`,
      code: invitation.code,
    });
    assert.equal(mac.engine.config.hub.url, `http://100.70.0.2:${hub.port}`);
    assert.equal(forwarded.length, 2);
    assert.ok(forwarded.every((call) => call.redirect === "error"));
    await assert.rejects(
      mac.api("/v1/connect", {
        url: `http://100.70.0.3:${hub.port}`,
        code: "000000",
      }),
      /not verified/,
    );
    assert.equal(forwarded.length, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("hub disconnect clears the replica credential and preserves local copies on next contact", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const mac = await connect("departing");
  const other = await connect("remaining");
  write(mac, volume, "keep.txt", "keep");
  await mac.sync();
  await assert.rejects(hub.api("/v1/leave", {}), { status: 403 });
  await hub.api("/v1/revoke", { id: mac.invite.id });
  await mac.sync();
  assert.equal(mac.engine.status().phase, "unlinked");
  assert.equal(mac.engine.config.hub, null);
  assert.equal(read(mac, volume, "keep.txt"), "keep");
  await other.sync();
  assert.ok(other.engine.config.hub);
});

test("failed desktop disconnect keeps credentials and pause state so it can be retried", async (t) => {
  const { hub, connect } = await setup(t);
  const mac = await connect("offline");
  const original = mac.engine.config.hub;
  mac.engine.config.hub = { ...original, url: "http://127.0.0.1:1" };
  mac.engine.paused = true;
  await assert.rejects(mac.api("/v1/disconnect", { confirmed: true }), {
    status: 503,
  });
  assert.equal(mac.engine.config.hub.token, original.token);
  assert.equal(mac.engine.paused, true);
  mac.engine.config.hub = original;
  await mac.api("/v1/disconnect", { confirmed: true });
  assert.equal(mac.engine.config.hub, null);
  assert.equal(
    hub.engine.store.db
      .prepare("SELECT id FROM devices WHERE id=?")
      .get(mac.invite.id),
    undefined,
  );
});

test("a machine can disconnect only itself even when another ID is supplied", async (t) => {
  const { hub, connect } = await setup(t);
  const first = await connect("first");
  const second = await connect("second");
  await hub.api("/v1/leave", { id: second.invite.id }, first.invite.token);
  await first.sync();
  assert.equal(first.engine.config.hub, null);
  await second.sync();
  assert.ok(second.engine.config.hub);
});

test("backup size includes retained versions and counts duplicate content once", async (t) => {
  const { root, hub, volume, connect } = await setup(t);
  const mac = await connect("size-check");
  write(hub, volume, "first.txt", "original bytes");
  await hub.sync();
  await mac.api("/v1/backup", {
    enabled: true,
    path: path.join(root, "full-backup"),
  });
  await mac.sync();
  const initial = mac.engine.status().backup.contentBytes;
  assert.ok(initial >= Buffer.byteLength("original bytes"));
  write(hub, volume, "duplicate.txt", "original bytes");
  await hub.sync();
  await mac.sync();
  assert.equal(mac.engine.status().backup.contentBytes, initial);
  write(hub, volume, "first.txt", "new version");
  await hub.sync();
  await mac.sync();
  assert.equal(
    mac.engine.status().backup.contentBytes,
    initial + Buffer.byteLength("new version"),
  );
});

test("content flushes use writable handles for Windows compatibility", async (t) => {
  const open = fs.openSync;
  const flush = fs.fsyncSync;
  const handles = new Map();
  let contentFlushes = 0;
  t.mock.method(fs, "openSync", function (file, flags, ...args) {
    const fd = open.call(this, file, flags, ...args);
    handles.set(fd, flags);
    return fd;
  });
  t.mock.method(fs, "fsyncSync", function (fd) {
    if (fs.fstatSync(fd).isFile()) {
      contentFlushes++;
      if (handles.get(fd) === "r")
        throw Object.assign(new Error("EPERM: read-only file flush"), {
          code: "EPERM",
        });
    }
    return flush.call(this, fd);
  });
  const { hub, volume, connect } = await setup(t);
  const replica = await connect("Windows replica");
  const source = path.join(
    replica.engine.store.volume(volume.id).path,
    "flush.txt",
  );
  fs.writeFileSync(source, "replica upload");
  fs.chmodSync(source, 0o400);
  await replica.sync();
  assert.equal(fs.statSync(source).mode & 0o200, 0);
  fs.chmodSync(source, 0o600);
  await hub.sync();
  const destination = path.join(
    hub.engine.store.volume(volume.id).path,
    "flush.txt",
  );
  assert.equal(fs.readFileSync(destination, "utf8"), "replica upload");
  fs.writeFileSync(destination, "hub update");
  await hub.sync();
  await replica.sync();
  assert.equal(fs.readFileSync(source, "utf8"), "hub update");
  assert.ok(contentFlushes > 0);
});

test("empty directories synchronize bidirectionally, browse and survive restore without metadata files", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const mac = await connect("mac"),
    other = await connect("other");
  const directory = (node, name) =>
    path.join(node.engine.store.volume(volume.id).path, name);
  fs.mkdirSync(directory(hub, "doc/Coros"), { recursive: true });
  fs.writeFileSync(directory(hub, "doc/Coros/.DS_Store"), "excluded");
  await hub.sync();
  await mac.sync();
  assert.deepEqual(fs.readdirSync(directory(mac, "doc/Coros")), []);
  const browse = await hub.api(`/v1/browse?volume=${volume.id}&prefix=doc`);
  assert.equal(browse.entries.find((e) => e.name === "Coros").files, 0);
  assert.equal(browse.entries.find((e) => e.name === "Coros").directory, 1);
  fs.mkdirSync(directory(mac, "workouts/empty"), { recursive: true });
  await mac.sync();
  await other.sync();
  assert.ok(fs.statSync(directory(hub, "workouts/empty")).isDirectory());
  assert.ok(fs.statSync(directory(other, "workouts/empty")).isDirectory());
  const revision = hub.engine.store.current(volume.id, "workouts/empty");
  fs.rmSync(directory(mac, "workouts"), { recursive: true, maxRetries: 10, retryDelay: 100 });
  await mac.sync();
  await other.sync();
  assert.equal(fs.existsSync(directory(hub, "workouts")), false);
  assert.equal(fs.existsSync(directory(other, "workouts")), false);
  await hub.engine.restore(volume.id, revision.path, revision.rev);
  await other.sync();
  assert.ok(fs.statSync(directory(other, "workouts/empty")).isDirectory());
  assert.equal(
    hub.engine.store.rows(volume.id).some((r) => r.path.endsWith(".DS_Store")),
    false,
  );
});

test("directory removal clears OS metadata, keeps unmanaged local contents and older clients are rejected", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const mac = await connect("mac");
  const root = hub.engine.store.volume(volume.id).path;
  fs.mkdirSync(path.join(root, "empty"));
  fs.mkdirSync(path.join(root, "kept"));
  await hub.sync();
  await mac.sync();
  const row = hub.engine.store.current(volume.id, "empty");
  fs.writeFileSync(path.join(root, "empty", ".DS_Store"), "metadata");
  const removed = await hub.engine.propose(
    { volume: volume.id, path: "empty", base: row.rev },
    { id: mac.engine.config.id },
  );
  assert.equal(removed.conflict, false);
  assert.equal(fs.existsSync(path.join(root, "empty")), false);
  const kept = hub.engine.store.current(volume.id, "kept");
  fs.mkdirSync(path.join(root, "kept", "node_modules"));
  fs.writeFileSync(path.join(root, "kept", "node_modules", "cache.js"), "excluded");
  await hub.engine.propose(
    { volume: volume.id, path: "kept", base: kept.rev },
    { id: mac.engine.config.id },
  );
  assert.equal(hub.engine.store.current(volume.id, "kept").deleted, 1);
  assert.equal(
    fs.readFileSync(path.join(root, "kept", "node_modules", "cache.js"), "utf8"),
    "excluded",
  );
  await hub.sync();
  assert.equal(hub.engine.store.current(volume.id, "kept").deleted, 1, "unmanaged leftovers never revive the directory");
  const unsupported = await fetch(
    `http://127.0.0.1:${hub.port}/v1/snapshot?volume=${volume.id}`,
    { headers: { Authorization: `Bearer ${mac.invite.token}` } },
  );
  assert.equal(unsupported.status, 412);
});

test("stale directory deletion preserves a recreated directory and excluded empty directories stay untracked", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const mac = await connect("mac");
  const root = hub.engine.store.volume(volume.id).path;
  fs.mkdirSync(path.join(root, "keep"));
  fs.mkdirSync(path.join(root, "ignored"));
  write(hub, volume, ".arcaignore", "ignored/\n");
  await hub.sync();
  const original = hub.engine.store.current(volume.id, "keep");
  const removed = hub.engine.store.commit(
    volume.id,
    "keep",
    null,
    hub.engine.config.id,
    true,
  );
  const restored = hub.engine.store.commit(
    volume.id,
    "keep",
    { directory: 1, hash: null, size: 0 },
    hub.engine.config.id,
    true,
  );
  const result = await hub.engine.propose(
    { volume: volume.id, path: "keep", base: original.rev },
    { id: mac.engine.config.id },
  );
  assert.equal(result.row.rev, restored.rev);
  assert.ok(fs.statSync(path.join(root, "keep")).isDirectory());
  assert.equal(hub.engine.store.current(volume.id, "ignored"), undefined);
  await mac.sync();
  assert.equal(
    fs.existsSync(
      path.join(mac.engine.store.volume(volume.id).path, "ignored"),
    ),
    false,
  );
  assert.ok(removed.directory);
});

test("indexed path collision checks preserve Unicode, literal prefixes and file/directory boundaries", async (t) => {
  const { hub, volume } = await setup(t),
    s = hub.engine.store;
  const dir = { directory: 1, hash: null, size: 0 },
    file = { hash: digest("fixture"), size: 7 };
  const commit = (name, item) =>
    s.commit(volume.id, name, item, hub.engine.config.id);
  commit("Äpfel", dir);
  assert.throws(() => commit("äPFEL", dir), /collision/);
  commit("über.txt", file);
  assert.throws(() => commit("ÜBER.TXT/child", file), /collision/);
  commit("100%/note", file);
  assert.throws(() => commit("100%", file), /collision/);
  commit("100%", dir);
  commit("100other", file);
  assert.throws(() => commit("100%", null), /contains synchronized/);
  commit("100%/note", null);
  commit("100%", null);
  assert.equal(s.current(volume.id, "100other").deleted, 0);
});

test("file deletion rejects stale content, preserves history and propagates from hub and replica", async (t) => {
  const { hub, volume, connect } = await setup(t);
  write(hub, volume, "delete.txt", "retained");
  await hub.sync();
  const replica = await connect("replica");
  await replica.sync();
  const first = hub.engine.store.current(volume.id, "delete.txt");
  await assert.rejects(
    hub.api("/v1/delete-file", {
      volume: volume.id,
      path: "delete.txt",
      rev: first.rev - 1,
    }),
    /changed/,
  );
  await assert.rejects(
    hub.api(
      "/v1/delete-file",
      { volume: volume.id, path: "delete.txt", rev: first.rev },
      replica.invite.token,
    ),
    /video and audio libraries/,
  );
  await hub.api("/v1/delete-file", {
    volume: volume.id,
    path: "delete.txt",
    rev: first.rev,
  });
  await replica.sync();
  assert.equal(
    fs.existsSync(
      path.join(replica.engine.store.volume(volume.id).path, "delete.txt"),
    ),
    false,
  );
  await hub.api("/v1/restore", {
    volume: volume.id,
    path: "delete.txt",
    rev: first.rev,
  });
  await replica.sync();
  assert.equal(read(replica, volume, "delete.txt"), "retained");
  const row = replica.engine.store.current(volume.id, "delete.txt");
  write(replica, volume, "delete.txt", "unsynced");
  const trashed = [];
  replica.engine.moveToTrash = async (files) => {
    for (const file of files) {
      trashed.push(path.basename(file));
      fs.unlinkSync(file);
    }
  };
  await replica.api("/v1/delete-file", {
    volume: volume.id,
    path: "delete.txt",
    rev: row.rev,
  });
  assert.deepEqual(trashed, ["delete.txt"], "an edit the hub never received goes to the Trash, not into the void");
  await replica.sync();
  assert.equal(hub.engine.store.current(volume.id, "delete.txt").deleted, 1);
});

test("ignore changes forget excluded files from browse and totals, keep history for retention and disk copies", async (t) => {
  const { hub, volume } = await setup(t);
  write(hub, volume, "smith/repos/core/a.txt", "retained");
  write(hub, volume, "notes/keep.txt", "visible");
  await hub.sync();
  const original = hub.engine.store.current(
    volume.id,
    "smith/repos/core/a.txt",
  );
  write(hub, volume, ".arcaignore", "/smith/repos/*\n");
  await hub.sync();
  for (const endpoint of ["/v1/status", "/v1/catalog", "/v1/remote"]) {
    const data = await hub.api(endpoint);
    const v = data.volumes.find((v) => v.id === volume.id);
    assert.equal(v.files, 2, endpoint);
  }
  const browse = await hub.api(
    `/v1/browse?volume=${volume.id}&prefix=smith/repos`,
  );
  assert.equal(browse.entries.length, 0);
  const search = await hub.api(`/v1/search?q=a.txt&type=files`);
  assert.equal(search.groups.length, 0, "the one search never finds an excluded file");
  assert.equal(read(hub, volume, "smith/repos/core/a.txt"), "retained");
  assert.equal(hub.engine.store.current(volume.id, original.path), undefined);
  assert.equal(hub.engine.store.history(volume.id, original.path).length, 1);
  write(hub, volume, ".arcaignore", "");
  await hub.sync();
  assert.equal(
    (await hub.api("/v1/catalog")).volumes.find((v) => v.id === volume.id)
      .files,
    3,
  );
  assert.equal(hub.engine.store.current(volume.id, original.path).hash, original.hash);
});

test("replica history is restricted to selected folders, including paused selections", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const hidden = await hub.api("/v1/volumes", { name: "Hidden" });
  write(hub, volume, "visible.txt", "visible");
  write(hub, hidden, "private.txt", "hidden");
  await hub.sync();
  const replica = await connect("history-replica");
  await replica.sync();
  const page = await replica.api("/v1/activity?limit=100");
  assert.ok(page.versions.length);
  assert.ok(page.versions.every((r) => r.volume === volume.id));
  await assert.rejects(
    replica.api(`/v1/history?volume=${hidden.id}&path=private.txt&limit=10`),
  );
  await replica.api("/v1/pause", { paused: true });
  assert.ok((await replica.api("/v1/activity?limit=100")).versions.length);
  await replica.api("/v1/unselect", { id: volume.id });
  assert.deepEqual((await replica.api("/v1/activity?limit=100")).versions, []);
  await assert.rejects(
    replica.api(`/v1/history?volume=${volume.id}&path=visible.txt&limit=10`),
    /Select/,
  );
});

test("current contract rejects standalone backups, paginates snapshots and never reseeds ignore rules", async (t) => {
  const { hub, volume, node } = await setup(t);
  await assert.rejects(
    node("standalone-backup", "backup"),
    /Only hub and replica/,
  );
  fs.unlinkSync(path.join(volume.path, ".arcaignore"));
  write(hub, volume, "kept.txt", "current");
  await hub.sync();
  assert.equal(fs.existsSync(path.join(volume.path, ".arcaignore")), false);
  const page = await hub.api(`/v1/snapshot?volume=${volume.id}`);
  assert.equal(typeof page.session, "string");
  assert.equal(page.next, null);
  assert.ok(page.files.some((row) => row.path === "kept.txt"));
  await hub.api("/v1/snapshot-release", { session: page.session });
});

test(
  "file actions interrupt stalled background requests and preserve sync intent",
  { timeout: 10000 },
  async (t) => {
    const { hub, volume, connect } = await setup(t);
    write(hub, volume, "action.txt", "recoverable");
    await hub.sync();
    const replica = await connect("interactive");
    await replica.sync();
    const original = hub.engine.store.current(volume.id, "action.txt");
    const hubURL = replica.engine.config.hub.url;
    for (const operation of ["delete-file", "restore"]) {
      let entered;
      const started = new Promise((resolve) => {
        entered = resolve;
      });
      const slow = http.createServer(() => entered());
      await new Promise((resolve) => slow.listen(0, "127.0.0.1", resolve));
      try {
        replica.engine.config.hub.url = `http://127.0.0.1:${slow.address().port}`;
        const cycle = replica.sync();
        await started;
        replica.engine.config.hub.url = hubURL;
        await replica.api(`/v1/${operation}`, {
          volume: volume.id,
          path: "action.txt",
          rev: original.rev,
        });
        await cycle;
        assert.equal(replica.engine.error, null);
        assert.equal(replica.engine.paused, false);
        await replica.sync();
        assert.equal(
          hub.engine.store.current(volume.id, "action.txt").deleted,
          operation === "delete-file" ? 1 : 0,
        );
      } finally {
        replica.engine.config.hub.url = hubURL;
        slow.closeAllConnections();
        await new Promise((resolve) => slow.close(resolve));
      }
    }
    assert.equal(read(replica, volume, "action.txt"), "recoverable");
  },
);

test("activity separates revisions, pending conflicts and deletions before pagination", async (t) => {
  const { hub, volume, connect } = await setup(t);
  write(hub, volume, "note.md", "first");
  await hub.sync();
  write(hub, volume, "note.md", "second");
  write(hub, volume, "note.md.conflict-test", "conflict");
  write(hub, volume, "removed.md", "retained");
  await hub.sync();
  const s = hub.engine.store;
  await hub.api("/v1/delete-file", {
    volume: volume.id,
    path: "removed.md",
    rev: s.current(volume.id, "removed.md").rev,
  });
  const replica = await connect("history-filters");
  await replica.sync();
  const expected = s.db
    .prepare(
      "SELECT rev FROM revisions WHERE volume=? AND directory=0 AND deleted=0 AND instr(path,'.conflict-')=0 ORDER BY rev DESC",
    )
    .all(volume.id)
    .map((r) => r.rev);
  for (const node of [hub, replica]) {
    const seen = [];
    let before = "";
    do {
      const page = await node.api(
        `/v1/activity?volume=${volume.id}&limit=1${before ? `&before=${before}` : ""}`,
      );
      seen.push(...page.versions.map((r) => r.rev));
      before = page.next;
    } while (before);
    assert.deepEqual(seen, expected);
    const conflicts = await node.api(
      `/v1/activity?volume=${volume.id}&filter=conflicts`,
    );
    assert.deepEqual(
      conflicts.versions.map((r) => r.path),
      ["note.md.conflict-test"],
    );
    const deleted = await node.api(
      `/v1/activity?volume=${volume.id}&filter=deleted`,
    );
    assert.deepEqual(
      deleted.versions.map((r) => r.path),
      ["removed.md"],
    );
    const history = await node.api(
      `/v1/history?volume=${volume.id}&path=removed.md`,
    );
    assert.deepEqual(
      history.versions.map((r) => r.deleted),
      [1, 0],
    );
  }
  const conflict = s.current(volume.id, "note.md.conflict-test");
  const original = s.current(volume.id, "note.md");
  await hub.api("/v1/conflict-choice", {
    volume: volume.id,
    path: conflict.path,
    choice: "original",
    originalRev: original.rev,
    conflictRev: conflict.rev,
  });
  assert.deepEqual(
    (await hub.api(`/v1/activity?volume=${volume.id}&filter=conflicts`))
      .versions,
    [],
  );
  assert.ok(
    (await hub.api(`/v1/history?volume=${volume.id}&path=${conflict.path}`))
      .versions.length,
  );
});

test("replicas keep the hub's file count and size for folders they have not selected", async (t) => {
  const { hub, connect } = await setup(t);
  const other = await hub.api("/v1/volumes", { name: "Photos" });
  write(hub, other, "a.jpg", "aaaa");
  write(hub, other, path.join("b", "c.jpg"), "cc");
  await hub.sync();
  const replica = await connect("sizer");
  await replica.sync();
  const listed = (await replica.api("/v1/remote")).volumes.find(
    (v) => v.id === other.id,
  );
  const published = (await hub.api("/v1/catalog")).volumes.find(
    (v) => v.id === other.id,
  );
  assert.ok(published.files >= 2);
  assert.equal(listed.files, published.files);
  assert.equal(listed.bytes, published.bytes);
});

test("folder history policy is hub-owned, reaches replicas and survives saved catalog reads", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const replica = await connect("history-reader");
  await replica.sync();
  assert.equal(
    replica.engine.status().volumes.find((v) => v.id === volume.id)
      .historyRetention,
    "1m",
  );
  for (const mode of ["1d", "1w", "forever", "off"]) {
    const preview = await hub.api("/v1/folder-retention", {
      id: volume.id,
      mode,
    });
    await hub.api("/v1/folder-retention", {
      id: volume.id,
      mode,
      apply: true,
      confirmation: preview.confirmation,
    });
    await replica.sync();
    assert.equal(
      hub.engine.status().volumes.find((v) => v.id === volume.id)
        .historyRetention,
      mode,
    );
    assert.equal(
      replica.engine.status().volumes.find((v) => v.id === volume.id)
        .historyRetention,
      mode,
    );
    assert.equal(
      replica.engine.config.catalog.find((v) => v.id === volume.id)
        .historyRetention,
      mode,
    );
    await assert.rejects(
      replica.api("/v1/folder-retention", { id: volume.id, mode: "forever" }),
      { status: 409 },
    );
  }
  const saved = new Store(replica.engine.store.home);
  try {
    assert.equal(
      saved.config.catalog.find((v) => v.id === volume.id).historyRetention,
      "off",
    );
  } finally {
    saved.close();
  }
});

test("desktop overlaps at most three uploads, negotiates larger blocks and verifies originals", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const replica = await connect("large-gallery");
  for (let i = 0; i < 4; i++) write(replica, volume, `clip-${i}.mp4`, Buffer.alloc(9 * 1024 ** 2, i + 1));
  const request = replica.engine.request.bind(replica.engine);
  let active = 0, maximum = 0;
  const lengths = [];
  replica.engine.request = async (route, options) => {
    if (options?.method !== "PUT" || !route.startsWith("/v1/uploads/")) return request(route, options);
    active++; maximum = Math.max(maximum, active); lengths.push(options.body.length);
    try {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return await request(route, options);
    } finally { active--; }
  };
  await replica.sync();
  assert.equal(replica.engine.error, null);
  assert.equal(maximum, 3);
  assert.equal(lengths.length, 8);
  assert.equal(Math.max(...lengths), 8 * 1024 ** 2);
  for (let i = 0; i < 4; i++) {
    const name = `clip-${i}.mp4`;
    const row = hub.engine.store.current(volume.id, name);
    assert.equal(row.hash, digest(Buffer.alloc(9 * 1024 ** 2, i + 1)));
    assert.equal(fs.statSync(hub.engine.store.blob(row.hash)).size, 9 * 1024 ** 2);
  }
});

test("pausing desktop drains three in-flight uploads without publishing their files", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const replica = await connect("pause-gallery");
  for (let i = 0; i < 3; i++) write(replica, volume, `photo-${i}.jpg`, Buffer.alloc(100, i));
  let release, ready;
  const gate = new Promise((resolve) => { release = resolve; });
  const started = new Promise((resolve) => { ready = resolve; });
  let active = 0;
  const upload = replica.engine.upload.bind(replica.engine);
  replica.engine.upload = async (...args) => {
    if (++active === 3) ready();
    await gate;
    return upload(...args);
  };
  const syncing = replica.sync();
  await started;
  replica.engine.setPaused(true);
  release();
  await syncing;
  assert.equal(replica.engine.paused, true);
  for (let i = 0; i < 3; i++) assert.equal(hub.engine.store.current(volume.id, `photo-${i}.jpg`), undefined);
  replica.engine.setPaused(false);
  await replica.sync();
  for (let i = 0; i < 3; i++) assert.ok(hub.engine.store.current(volume.id, `photo-${i}.jpg`));
});


test("machine removal interrupts background work without waiting for an offline replica", { timeout: 10000 }, async (t) => {
  const { hub, volume, connect } = await setup(t);
  write(hub, volume, "kept.txt", "retained history");
  await hub.sync();
  const first = await connect("remove-from-hub");
  const second = await connect("leave-from-replica");
  const revision = hub.engine.store.current(volume.id, "kept.txt").rev;
  for (const [replica, route] of [[first, "/v1/revoke"], [second, "/v1/leave"]]) {
    let release;
    let entered;
    const started = new Promise((resolve) => { entered = resolve; });
    const controller = new AbortController();
    const blocked = hub.engine.exclusive(async () => {
      hub.engine.cycleAborts.add(controller);
      await new Promise((resolve) => {
        release = resolve;
        controller.signal.addEventListener("abort", resolve, { once: true });
        entered();
      });
    });
    await started;
    try {
      const response = await fetch(`http://127.0.0.1:${hub.port}${route}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${route === "/v1/revoke" ? hub.engine.config.adminToken : replica.invite.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ id: replica.invite.id }),
        signal: AbortSignal.timeout(1500),
      });
      assert.equal(response.status, 200);
      assert.equal(hub.engine.store.db.prepare("SELECT id FROM devices WHERE id=?").get(replica.invite.id), undefined);
      assert.equal(hub.engine.store.current(volume.id, "kept.txt").rev, revision);
      assert.equal(read(hub, volume, "kept.txt"), "retained history");
      await assert.rejects(hub.api("/v1/catalog", undefined, replica.invite.token), { status: 401 });
    } finally {
      release();
      await blocked;
      hub.engine.cycleAborts.delete(controller);
    }
  }
});


test("interrupting sync does not abort an independent interface request", { timeout: 60000 }, async (t) => {
  const { connect } = await setup(t);
  const replica = await connect("request-isolation");
  let entered, uiEntered, uiResponse;
  const started = new Promise((resolve) => { entered = resolve; });
  const uiStarted = new Promise((resolve) => { uiEntered = resolve; });
  const remote = http.createServer((req, res) => {
    if (req.url === "/v1/interface") { uiResponse = res; uiEntered(); }
    else entered();
  });
  await new Promise((resolve) => remote.listen(0, "127.0.0.1", resolve));
  const previous = replica.engine.config.hub.url;
  try {
    replica.engine.config.hub.url = `http://127.0.0.1:${remote.address().port}`;
    const cycle = replica.sync();
    await started;
    const interactive = replica.engine.request("/v1/interface");
    await uiStarted;
    replica.engine.interruptCycle();
    await cycle;
    uiResponse.end("interface ready");
    assert.equal(await (await interactive).text(), "interface ready");
    assert.equal(replica.engine.error, null);
  } finally {
    replica.engine.config.hub.url = previous;
    remote.closeAllConnections();
    await new Promise((resolve) => remote.close(resolve));
  }
});

test("file rename validates names and stale revisions, preserves history and syncs from hub and replica", async (t) => {
  const { hub, volume, connect } = await setup(t);
  write(hub, volume, "nested/original.txt", "retained");
  write(hub, volume, "nested/taken.txt", "keep");
  await hub.sync();
  const replica = await connect("rename-replica");
  await replica.sync();
  const first = hub.engine.store.current(volume.id, "nested/original.txt");
  const target = { volume: volume.id, path: first.path, rev: first.rev };
  for (const name of [
    "../escape",
    "a/b",
    "a\\b",
    "",
    "CON.txt",
    "bad.",
    "taken.txt",
    "TAKEN.TXT",
  ])
    await assert.rejects(hub.api("/v1/rename-file", { ...target, name }));
  await assert.rejects(
    hub.api("/v1/rename-file", {
      ...target,
      name: "new.txt",
      rev: first.rev - 1,
    }),
    /changed/,
  );
  await assert.rejects(
    hub.api(
      "/v1/rename-file",
      { ...target, name: "new.txt" },
      replica.invite.token,
    ),
    /administrator/,
  );
  assert.equal(read(hub, volume, first.path), "retained");
  assert.equal(read(hub, volume, "nested/taken.txt"), "keep");
  await hub.api("/v1/rename-file", { ...target, name: "renamed.txt" });
  assert.equal(hub.engine.store.current(volume.id, first.path).deleted, 1);
  assert.ok(
    hub.engine.store
      .history(volume.id, first.path)
      .some((r) => r.rev === first.rev),
  );
  await replica.sync();
  assert.equal(read(replica, volume, "nested/renamed.txt"), "retained");
  const local = replica.engine.store.current(volume.id, "nested/renamed.txt");
  write(replica, volume, local.path, "pending edit");
  await replica.api("/v1/rename-file", {
    volume: volume.id,
    path: local.path,
    rev: local.rev,
    name: "RENAMED.txt",
  });
  assert.equal(read(replica, volume, "nested/RENAMED.txt"), "pending edit", "an edit not yet synced moves with the rename");
  await replica.sync();
  assert.equal(read(hub, volume, "nested/RENAMED.txt"), "pending edit");
  const renamed = hub.engine.store.current(volume.id, "nested/RENAMED.txt");
  await hub.api("/v1/rename-file", {
    volume: volume.id,
    path: renamed.path,
    rev: renamed.rev,
    name: "Final.txt",
  });
  await replica.sync();
  assert.equal(read(replica, volume, "nested/Final.txt"), "pending edit");
});

test("locating a folder the hub stopped syncing here materializes what replicas uploaded meanwhile", async (t) => {
  const { hub, volume, connect } = await setup(t);
  write(hub, volume, "kept.txt", "kept");
  await hub.sync();
  const replica = await connect("locate-requeue");
  await replica.sync();
  await hub.api("/v1/unselect", { id: volume.id });
  write(replica, volume, "uploaded.txt", "while stopped");
  await replica.sync();
  assert.equal(hub.engine.store.current(volume.id, "uploaded.txt").deleted, 0);
  const original = hub.engine.store.volume(volume.id).path;
  const moved = original + "-moved";
  fs.renameSync(original, moved);
  await hub.api("/v1/locate-folder", { id: volume.id, path: moved });
  await hub.sync();
  assert.equal(
    hub.engine.store.history(volume.id, "uploaded.txt").some((row) => row.deleted),
    false,
    "no deletion is recorded",
  );
  assert.equal(fs.readFileSync(path.join(moved, "uploaded.txt"), "utf8"), "while stopped");
  await replica.sync();
  assert.equal(read(replica, volume, "uploaded.txt"), "while stopped");
  assert.equal(read(hub, volume, "kept.txt"), "kept");
});

test("the hub's next incremental cycle scans a folder it located, picking up what changed on its disk", async (t) => {
  const { hub, volume } = await setup(t);
  write(hub, volume, "kept.txt", "kept");
  await hub.sync();
  for (const stopped of [true, false]) {
    if (stopped) await hub.api("/v1/unselect", { id: volume.id });
    const original = hub.engine.store.volume(volume.id).path;
    const moved = `${original}-${stopped ? "stopped" : "selected"}`;
    fs.renameSync(original, moved);
    const name = stopped ? "added-while-stopped.txt" : "added-after-move.txt";
    fs.writeFileSync(path.join(moved, name), name);
    await hub.api("/v1/locate-folder", { id: volume.id, path: moved });
    await hub.engine.exclusive(() => hub.engine.cycle({ incremental: true }));
    assert.equal(hub.engine.store.current(volume.id, name)?.deleted, 0, `${name} is indexed by the next incremental cycle`);
  }
});

test("catalog-only hub rename keeps content and rejects exclusions and directory targets", async (t) => {
  const { hub, volume, connect } = await setup(t);
  write(hub, volume, "original.txt", "archive");
  write(hub, volume, ".arcaignore", "*.private\n");
  write(hub, volume, "directory/child.txt", "child");
  await hub.sync();
  const replica = await connect("catalog-rename");
  await replica.sync();
  const original = hub.engine.store.current(volume.id, "original.txt");
  await hub.api("/v1/unselect", { id: volume.id });
  for (const name of ["secret.private", ".arcaignore", "directory"])
    await assert.rejects(
      hub.api("/v1/rename-file", {
        volume: volume.id,
        path: original.path,
        rev: original.rev,
        name,
      }),
    );
  await hub.api("/v1/rename-file", {
    volume: volume.id,
    path: original.path,
    rev: original.rev,
    name: "archived.txt",
  });
  await replica.sync();
  assert.equal(read(replica, volume, "archived.txt"), "archive");
  assert.equal(
    read(hub, volume, "original.txt"),
    "archive",
    "unselected disk contents are untouched",
  );
  const current = hub.engine.store.current(volume.id, "archived.txt");
  await hub.api("/v1/rename-file", {
    volume: volume.id,
    path: current.path,
    rev: current.rev,
    name: "Archived.txt",
  });
  await replica.sync();
  assert.equal(read(replica, volume, "Archived.txt"), "archive");
});

test("hub rename journals both paths and recovers after interrupted materialization", async (t) => {
  const { hub, volume } = await setup(t);
  write(hub, volume, "source.txt", "durable");
  await hub.sync();
  const s = hub.engine.store,
    original = s.current(volume.id, "source.txt");
  const materialize = s.materialize.bind(s);
  s.materialize = () => {
    throw new Error("disk unavailable");
  };
  await assert.rejects(
    hub.api("/v1/rename-file", {
      volume: volume.id,
      path: original.path,
      rev: original.rev,
      name: "destination.txt",
    }),
    /Internal error/,
  );
  assert.equal(
    s.db
      .prepare("SELECT count(*) AS n FROM pending WHERE volume=?")
      .get(volume.id).n,
    2,
  );
  s.materialize = (row, expected) => {
    if (!row.deleted) throw new Error("disk still unavailable");
    return materialize(row, expected);
  };
  assert.throws(() => s.recover(volume.id), /disk still unavailable/);
  assert.equal(read(hub, volume, "source.txt"), "durable", "recovery keeps the source until the destination can be written");
  s.materialize = materialize;
  s.recover(volume.id);
  assert.equal(read(hub, volume, "destination.txt"), "durable");
  assert.equal(s.current(volume.id, "source.txt").deleted, 1);
  assert.equal(
    s.db
      .prepare("SELECT count(*) AS n FROM pending WHERE volume=?")
      .get(volume.id).n,
    0,
  );
});

test("status totals come from the index and drop excluded files once the policy applies", async (t) => {
  const { hub, volume } = await setup(t);
  const store = hub.engine.store;
  write(hub, volume, "cached.txt", "visible");
  await hub.sync();
  const before = store.visibleTotals(volume.id);
  before.files = -1;
  assert.equal(store.visibleTotals(volume.id).files, 2);
  write(hub, volume, ".arcaignore", "cached.txt\n");
  await hub.sync();
  assert.equal(store.visibleTotals(volume.id).files, 1);
  assert.equal(store.current(volume.id, "cached.txt"), undefined);
  assert.equal(read(hub, volume, "cached.txt"), "visible");
  write(hub, volume, "added.txt", "another");
  await hub.sync();
  assert.equal(store.visibleTotals(volume.id).files, 2);
});

test("offline replica keeps local browsing, file actions and saved remote views available", async (t) => {
  const { hub, volume, connect } = await setup(t);
  write(hub, volume, "offline.txt", "kept locally");
  await hub.sync();
  const replica = await connect("offline-viewer");
  await replica.sync();
  const machines = await replica.api("/v1/machines");
  const historyRoute = `/v1/history?volume=${volume.id}&path=offline.txt&limit=50`;
  const history = await replica.api(historyRoute);
  replica.engine.config.hub.url = "http://127.0.0.1:1";
  await assert.rejects(replica.sync());
  assert.equal(replica.engine.status().hubUnavailable, true);
  const local = await replica.api(`/v1/browse?volume=${volume.id}`);
  assert.ok(local.entries.some((row) => row.path === "offline.txt"));
  assert.ok(
    (await replica.api("/v1/remote")).volumes.some(
      (row) => row.id === volume.id,
    ),
  );
  const savedMachines = await replica.api("/v1/machines");
  assert.equal(savedMachines.offline, true);
  assert.deepEqual(savedMachines.machines, machines.machines);
  assert.deepEqual(
    (await replica.api(historyRoute)).versions,
    history.versions,
  );
  const localHistory = await replica.api(
    historyRoute.replace("limit=50", "limit=49"),
  );
  assert.equal(localHistory.offline, true);
  assert.equal(localHistory.localOnly, undefined);
  assert.equal(localHistory.versions[0].path, "offline.txt");
  replica.engine.store.db.prepare("DELETE FROM history_views").run();
  const unsaved = await replica.api(historyRoute.replace("limit=50", "limit=48"));
  assert.equal(unsaved.localOnly, true);
  assert.equal(unsaved.versions[0].path, "offline.txt");
  const activity = await replica.api("/v1/activity?limit=50");
  assert.equal(activity.offline, true);

  const current = replica.engine.store.current(volume.id, "offline.txt");
  await replica.api("/v1/rename-file", {
    volume: volume.id,
    path: "offline.txt",
    name: "renamed.txt",
    rev: current.rev,
  });
  assert.equal(read(replica, volume, "renamed.txt"), "kept locally");
});

test("event-channel failure does not mark sync offline and reconnection clears offline state", async (t) => {
  const { volume, connect } = await setup(t);
  const replica = await connect("connection-state");
  const engine = replica.engine;
  const url = engine.config.hub.url;
  engine.config.hub.url = "http://127.0.0.1:1";
  await assert.rejects(engine.request("/v1/events", { trackConnection: false }));
  assert.equal(engine.status().hubUnavailable, false);
  engine.folderStates.set(volume.id, { state: "syncing", lastCompleted: null });
  engine.phase = "syncing";
  await assert.rejects(engine.request("/v1/catalog"));
  assert.equal(engine.status().phase, "offline");
  assert.equal(engine.status().volumes[0].sync.state, "pending");
  assert.equal(engine.status().progress, null);
  engine.setPaused(true);
  assert.equal(engine.status().phase, "paused");
  engine.setPaused(false);
  assert.equal(engine.status().phase, "offline", "resume does not invent a successful connection");
  engine.config.hub.url = url;
  await engine.request("/.well-known/arca");
  assert.equal(engine.status().hubUnavailable, false);
  await replica.sync();
  assert.equal(engine.status().phase, "idle");
  assert.ok(engine.status().volumes.every(v => !["syncing", "scanning"].includes(v.sync.state)));
});

test("a remote view timeout cannot override a newer successful hub response", async (t) => {
  const { hub, connect } = await setup(t);
  const replica = await connect("overlapping-remote-views");
  let rejectOlder, entered;
  const started = new Promise((resolve) => { entered = resolve; });
  const fetcher = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (url, options) => {
    if (url === `http://127.0.0.1:${hub.port}/v1/machines`)
      return new Promise((resolve, reject) => {
        rejectOlder = reject;
        entered();
      });
    return fetcher(url, options);
  });
  const older = replica.api("/v1/machines");
  await started;
  await replica.engine.request("/.well-known/arca");
  rejectOlder(new DOMException("View timed out", "TimeoutError"));
  assert.equal((await older).offline, true);
  assert.equal(replica.engine.status().hubUnavailable, false);
});

test("a late failed request cannot override a newer successful hub response", async (t) => {
  const { connect } = await setup(t);
  const { engine } = await connect("overlapping-connection-checks");
  let rejectOlder;
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.endsWith("/older")) return new Promise((resolve, reject) => { rejectOlder = reject; });
    return new Response("{}", { status: 200 });
  });
  const older = engine.request("/older");
  const rejected = assert.rejects(older, TypeError);
  await engine.request("/newer");
  rejectOlder(new TypeError("fetch failed"));
  await rejected;
  assert.equal(engine.status().hubUnavailable, false);
  t.mock.restoreAll();
});


test("replica prepares bounded offline history without opening History and refreshes changed retention", async (t) => {
  const { hub, volume, connect } = await setup(t);
  write(hub, volume, "cached-history.txt", "first");
  await hub.sync();
  write(hub, volume, "cached-history.txt", "second");
  await hub.sync();
  const replica = await connect("offline-history");
  await replica.sync();
  await replica.api(`/v1/activity?filter=revisions&volume=${volume.id}&limit=49`);
  const address = replica.engine.config.hub.url;
  replica.engine.hubUnavailable = true;
  replica.engine.config.hub.url = "http://127.0.0.1:1";
  const page = await replica.api(`/v1/activity?filter=revisions&volume=${volume.id}&limit=49`);
  assert.equal(page.offline, true);
  assert.equal(page.versions.filter((r) => r.path === "cached-history.txt").length, 2);
  const small = await replica.api(`/v1/activity?volume=${volume.id}&limit=1&filter=revisions`);
  assert.equal(small.versions.length, 1);
  assert.equal(small.next, small.versions[0].rev);
  replica.engine.config.hub.url = address;
  const preview = await hub.api("/v1/folder-retention", { id: volume.id, mode: "off" });
  await hub.api("/v1/folder-retention", { id: volume.id, mode: "off", apply: true, confirmation: preview.confirmation });
  await replica.sync();
  replica.engine.hubUnavailable = true;
  const refreshed = await replica.api(`/v1/activity?volume=${volume.id}&limit=49&filter=revisions`);
  assert.equal(refreshed.versions.filter((r) => r.path === "cached-history.txt").length, 1);
  const count = replica.engine.store.db.prepare("SELECT COUNT(*) n FROM history_views").get().n;
  assert.equal(count, 3, "one bounded page per filter for the selected folder");
});

test("a busy folder's saved file history is hole-free offline and says it is partial", async (t) => {
  const { hub, volume, connect } = await setup(t);
  for (let i = 1; i <= 20; i++) {
    write(hub, volume, "busy.txt", `draft ${i}`);
    write(hub, volume, `noise-${i}.txt`, `noise ${i}`);
    await hub.sync();
    if (i === 2) {
      fs.rmSync(path.join(volume.path, "busy.txt"));
      await hub.sync();
    }
  }
  for (let i = 1; i <= 20; i++) {
    write(hub, volume, `late-${i}.txt`, `late ${i}`);
    await hub.sync();
  }
  const replica = await connect("busy-history");
  await replica.sync();
  const live = await hub.api(`/v1/history?volume=${volume.id}&path=busy.txt&limit=50`);
  const address = replica.engine.config.hub.url;
  replica.engine.hubUnavailable = true;
  replica.engine.config.hub.url = "http://127.0.0.1:1";
  const saved = await replica.api(`/v1/history?volume=${volume.id}&path=busy.txt&limit=50`);
  assert.equal(saved.offline, true);
  assert.equal(saved.truncated, true, "older revisions of the busy file exist on the hub beyond the saved windows");
  assert.ok(saved.versions.length > 0 && saved.versions.length < live.versions.length);
  const shown = saved.versions.map((r) => r.rev);
  const floor = Math.min(...shown);
  const expected = live.versions.filter((r) => r.rev >= floor).map((r) => r.rev);
  assert.deepEqual(shown, expected, "every hub revision of the file above the oldest shown row is present, deletions included");
  assert.ok(live.versions.some((r) => r.deleted && r.rev < floor), "the early deletion sits below the floor, where a plain union would show it with a hole above");
  assert.equal(saved.next, null);
  const page = await replica.api(`/v1/history?volume=${volume.id}&path=busy.txt&limit=50&before=${shown[0]}`);
  assert.deepEqual(page.versions.map((r) => r.rev), shown.slice(1), "a before cursor continues without repeating the first row");
  const exhausted = await replica.api(`/v1/history?volume=${volume.id}&path=busy.txt&limit=50&before=${floor}`);
  assert.deepEqual({ ...exhausted, local: undefined }, { versions: [], next: null, truncated: true, offline: true, local: undefined }, "a continuation past the saved windows ends empty but still says older rows exist");
  replica.engine.config.hub.url = address;
});

test("saved history windows are written together, so a hub that drops out mid-pass leaves nothing half-saved", async (t) => {
  const { hub, volume, connect } = await setup(t);
  write(hub, volume, "pair.txt", "one");
  await hub.sync();
  const replica = await connect("half-saved");
  const original = replica.engine.request.bind(replica.engine);
  replica.engine.request = async (route, options) => {
    if (String(route).includes("filter=deleted")) throw new Error("hub dropped out");
    return original(route, options);
  };
  await replica.sync();
  const count = () => replica.engine.store.db.prepare("SELECT COUNT(*) n FROM history_views WHERE volume=?").get(volume.id).n;
  assert.equal(count(), 0, "a pass that lost the hub saves none of the folder's windows");
  replica.engine.request = original;
  await replica.sync();
  assert.equal(count(), 3);
});

test("a replica's daemon refuses to link a gallery: only the hub sets a folder's gallery type", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const replica = await connect("no-gallery-proxy");
  await replica.api("/v1/select", { id: volume.id });
  await assert.rejects(replica.api("/v1/gallery/link", { volume: volume.id }), /This device is not the hub/);
  assert.equal((await hub.api("/v1/catalog")).volumes[0].gallery, false);
});

test("a failed saved-history write never fails the file sync", async (t) => {
  const { hub, volume, connect } = await setup(t);
  write(hub, volume, "kept.txt", "one");
  await hub.sync();
  const replica = await connect("full-disk");
  const db = replica.engine.store.db;
  const prepare = db.prepare.bind(db);
  db.prepare = (sql) => (sql.includes("INTO history_views") ? { run() { throw new Error("disk I/O error"); } } : prepare(sql));
  t.after(() => { db.prepare = prepare; });
  await replica.sync();
  assert.equal(replica.engine.status().phase, "idle");
  assert.equal(replica.engine.folderStates.get(volume.id)?.state, "synced", "the folder's files synced; only the optional history is missing");
  assert.equal(fs.readFileSync(path.join(replica.engine.store.volume(volume.id).path, "kept.txt"), "utf8"), "one");
  const count = () => db.prepare("SELECT COUNT(*) n FROM history_views WHERE volume=?").get(volume.id).n;
  assert.equal(count(), 0);
  db.prepare = prepare;
  await replica.sync();
  assert.equal(count(), 3, "the next pass saves the windows once writes succeed again");
});

test("Stop syncing cleanup never follows a planned directory or an ancestor replaced by a link", async (t) => {
  const { deleteSyncedCopy } = await import("../packages/daemon/storage.js");
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "arca-unlink-")));
  t.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const root = path.join(base, "root");
  const outside = path.join(base, "outside");
  fs.mkdirSync(path.join(root, "plain"), { recursive: true });
  fs.mkdirSync(path.join(root, "swapped"), { recursive: true });
  fs.mkdirSync(path.join(root, "ancestor", "child"), { recursive: true });
  fs.mkdirSync(path.join(outside, "child"), { recursive: true });
  for (const directory of [path.join(root, "plain"), path.join(root, "swapped"), path.join(root, "ancestor", "child"), outside, path.join(outside, "child")])
    fs.writeFileSync(path.join(directory, ".DS_Store"), "metadata");
  const plan = {
    root,
    files: [],
    directories: [path.join(root, "plain"), path.join(root, "swapped"), path.join(root, "ancestor", "child"), path.join(root, "ancestor")],
  };
  fs.rmSync(path.join(root, "swapped"), { recursive: true, maxRetries: 10, retryDelay: 100 });
  fs.symlinkSync(outside, path.join(root, "swapped"), "junction");
  fs.rmSync(path.join(root, "ancestor"), { recursive: true, maxRetries: 10, retryDelay: 100 });
  fs.symlinkSync(outside, path.join(root, "ancestor"), "junction");
  await deleteSyncedCopy(plan);
  assert.equal(fs.existsSync(path.join(outside, ".DS_Store")), true, "the directory behind the link keeps its files");
  assert.equal(fs.existsSync(path.join(outside, "child", ".DS_Store")), true, "so does a directory reached through a linked ancestor");
  assert.equal(fs.existsSync(path.join(root, "plain")), false, "a verified directory holding only disposable metadata is still removed");
});

test("a hostile .arcaignore never reaches the hub, and one already on its disk stops the folder fast", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const replica = await connect("replica");
  const hostile = "**/".repeat(12) + "zzz\n";
  const hash = digest(hostile);
  fs.writeFileSync(hub.engine.store.blob(hash), hostile);
  await assert.rejects(
    hub.api("/v1/propose", { volume: volume.id, path: ".arcaignore", base: hub.engine.store.current(volume.id, ".arcaignore")?.rev || 0, hash, size: Buffer.byteLength(hostile) }, replica.invite.token),
    { status: 409, message: /too many wildcards/ },
  );
  await assert.rejects(
    hub.api("/v1/propose", { volume: volume.id, path: ".ARCAIGNORE", base: 0, hash, size: Buffer.byteLength(hostile) }, replica.invite.token),
    { status: 409, message: /too many wildcards/ },
    "a case alias is the same policy on a case-insensitive hub",
  );
  const { version } = await hub.api(`/v1/ignore-policy?id=${volume.id}`);
  await assert.rejects(hub.api("/v1/ignore-policy", { id: volume.id, text: hostile, version }), { status: 400, message: /too many wildcards/ });
  write(hub, volume, Array(32).fill("a").join("/") + "/file.txt", "deep");
  write(hub, volume, ".arcaignore", hostile);
  const started = performance.now();
  await assert.rejects(hub.sync(), /too many wildcards/);
  assert.ok(performance.now() - started < 5000, "the cycle stops before evaluating the rule");
  const folder = (await hub.api("/v1/status")).volumes.find((v) => v.id === volume.id);
  assert.match(folder.policyError || folder.sync?.error || "", /too many wildcards/);
});

test("a replica deletion re-checks the file after hashing and never deletes an edit that landed meanwhile", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const replica = await connect("replica");
  write(hub, volume, "doc.txt", "synced");
  await hub.sync();
  await replica.sync();
  const row = replica.engine.store.current(volume.id, "doc.txt");
  const file = path.join(replica.engine.store.volume(volume.id).path, "doc.txt");
  const holds = replica.engine.store.holds.bind(replica.engine.store);
  replica.engine.store.holds = async (...args) => {
    const held = await holds(...args);
    fs.appendFileSync(file, " and an edit made while it was hashed");
    return held;
  };
  await assert.rejects(replica.api("/v1/delete-file", { volume: volume.id, path: "doc.txt", rev: row.rev }), { status: 409, message: /Local file changed/ });
  assert.equal(fs.readFileSync(file, "utf8"), "synced and an edit made while it was hashed");
  replica.engine.store.holds = holds;
  replica.engine.moveToTrash = async (files) => files.forEach((target) => fs.unlinkSync(target));
  await replica.api("/v1/delete-file", { volume: volume.id, path: "doc.txt", rev: row.rev });
  assert.equal(fs.existsSync(file), false);
});

test("a replica deletion of a file another process holds answers 409 and keeps the file", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const replica = await connect("replica");
  write(hub, volume, "open.txt", "held");
  await hub.sync();
  await replica.sync();
  const row = replica.engine.store.current(volume.id, "open.txt");
  const file = path.join(replica.engine.store.volume(volume.id).path, "open.txt");
  const unlink = fs.unlinkSync;
  fs.unlinkSync = (target, ...rest) => {
    if (target === file) throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
    return unlink(target, ...rest);
  };
  try {
    await assert.rejects(replica.api("/v1/delete-file", { volume: volume.id, path: "open.txt", rev: row.rev }), { status: 409, message: /in use/ });
  } finally {
    fs.unlinkSync = unlink;
  }
  assert.equal(fs.readFileSync(file, "utf8"), "held");
});

test("renaming on a replica works where the disk has no hard links", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const replica = await connect("replica");
  write(hub, volume, "plain.txt", "content");
  await hub.sync();
  await replica.sync();
  const row = replica.engine.store.current(volume.id, "plain.txt");
  const link = fs.linkSync;
  fs.linkSync = () => {
    throw Object.assign(new Error("EPERM: operation not permitted, link"), { code: "EPERM" });
  };
  try {
    await replica.api("/v1/rename-file", { volume: volume.id, path: "plain.txt", name: "renamed.txt", rev: row.rev });
  } finally {
    fs.linkSync = link;
  }
  assert.equal(read(replica, volume, "renamed.txt"), "content");
  assert.equal(fs.existsSync(path.join(replica.engine.store.volume(volume.id).path, "plain.txt")), false);
});

test("a hub scan keeps working when a later version adds columns to its tables", async (t) => {
  const { hub, volume } = await setup(t);
  hub.engine.store.db.exec("ALTER TABLE scan_cache ADD COLUMN later TEXT");
  write(hub, volume, "after-upgrade.txt", "still scanned");
  await hub.sync();
  assert.equal(hub.engine.store.current(volume.id, "after-upgrade.txt").deleted, 0);
});

test("a replica without room for the hub's files reports the bytes to free, and freeing exactly that lets the cycle finish", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const tight = await connect("tight");
  const exact = await connect("exact");
  await tight.sync();
  await exact.sync();
  write(hub, volume, "a.bin", "a".repeat(1000));
  write(hub, volume, "b.bin", "b".repeat(2000));
  await hub.sync();
  const disks = [tight, exact].map((replica) => {
    const s = replica.engine.store;
    const roots = [s.objects, s.uploads, s.volume(volume.id).path];
    const used = () => {
      const files = new Set();
      for (const root of roots)
        for (const name of fs.readdirSync(root, { recursive: true })) {
          const file = path.join(root, name);
          if (fs.statSync(file).isFile()) files.add(file);
        }
      return [...files].reduce((total, file) => total + fs.statSync(file).size, 0);
    };
    return { replica, roots, used, capacity: 0 };
  });
  const MiB = 1024 * 1024;
  for (const disk of disks) disk.capacity = disk.used() + 10 * MiB;
  const statfs = fs.statfsSync;
  t.after(() => (fs.statfsSync = statfs));
  fs.statfsSync = (where, options) => {
    const disk = disks.find((candidate) => candidate.roots.some((root) => where.startsWith(root)));
    return disk ? { ...statfs(where, options), bavail: BigInt(Math.max(0, disk.capacity - disk.used())), bsize: 1n } : statfs(where, options);
  };
  const state = async (replica) => (await replica.api("/v1/status")).volumes.find((row) => row.id === volume.id).sync;
  for (const { replica } of disks) await replica.sync().catch(() => {});
  const missing = await state(tight);
  assert.equal(missing.state, "error");
  assert.match(missing.error, /Insufficient free disk space/);
  assert.equal(missing.needed, 2 * 3000 + 6 * MiB, "each file needs its object and then its working copy on the same disk");
  assert.equal((await state(exact)).needed, missing.needed);
  disks[0].capacity += missing.needed - 1;
  disks[1].capacity += missing.needed;
  for (const { replica } of disks) await replica.sync().catch(() => {});
  assert.equal((await state(tight)).state, "error", "one byte less is not enough");
  const synced = await state(exact);
  assert.equal(synced.state, "synced");
  assert.equal("needed" in synced, false, "the amount leaves with the error");
  assert.equal(read(exact, volume, "b.bin"), "b".repeat(2000));
});

test("a replica that downloaded a file but has no room to write it counts the file once, with only its working copy left to write", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const replica = await connect("tight");
  await replica.sync();
  write(hub, volume, "a.bin", "a".repeat(1000));
  await hub.sync();
  const s = replica.engine.store;
  const roots = [s.objects, s.uploads, s.volume(volume.id).path];
  const used = () => {
    const files = new Set();
    for (const root of roots)
      for (const name of fs.readdirSync(root, { recursive: true })) {
        const file = path.join(root, name);
        if (fs.statSync(file).isFile()) files.add(file);
      }
    return [...files].reduce((total, file) => total + fs.statSync(file).size, 0);
  };
  const MiB = 1024 * 1024;
  let capacity = used() + 16 * MiB + 1500;
  const statfs = fs.statfsSync;
  t.after(() => (fs.statfsSync = statfs));
  fs.statfsSync = (where, options) =>
    roots.some((root) => where.startsWith(root)) ? { ...statfs(where, options), bavail: BigInt(Math.max(0, capacity - used())), bsize: 1n } : statfs(where, options);
  const state = async () => (await replica.api("/v1/status")).volumes.find((row) => row.id === volume.id).sync;
  await replica.sync().catch(() => {});
  let sync = await state();
  assert.match(sync.error, /Insufficient free disk space/);
  assert.equal(sync.needed, 500);
  await replica.sync().catch(() => {});
  sync = await state();
  assert.equal(sync.error.match(/a\.bin: Insufficient/g).length, 2, "recovery and the page both failed on it");
  assert.equal(sync.needed, 500, "a pending row that recovery and the page both retry counts once");
  capacity += sync.needed;
  await replica.sync().catch(() => {});
  assert.equal((await state()).state, "synced");
  assert.equal(read(replica, volume, "a.bin"), "a".repeat(1000));
});

test("a hub that cannot write a replica's file to its own folder reports the bytes to free until it can", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const replica = await connect("writer");
  await replica.sync();
  const root = hub.engine.store.volume(volume.id).path;
  const used = () =>
    fs
      .readdirSync(root, { recursive: true })
      .map((name) => path.join(root, name))
      .filter((file) => fs.statSync(file).isFile())
      .reduce((total, file) => total + fs.statSync(file).size, 0);
  const MiB = 1024 * 1024;
  let capacity = used() + 16 * MiB + 500;
  const statfs = fs.statfsSync;
  t.after(() => (fs.statfsSync = statfs));
  fs.statfsSync = (where, options) =>
    where.startsWith(root) ? { ...statfs(where, options), bavail: BigInt(Math.max(0, capacity - used())), bsize: 1n } : statfs(where, options);
  const state = async () => (await hub.api("/v1/status")).volumes.find((row) => row.id === volume.id).sync;
  write(replica, volume, "big.bin", "x".repeat(1000));
  const scanHub = hub.engine.scanHub;
  hub.engine.scanHub = async () => {};
  await replica.sync().catch(() => {});
  hub.engine.scanHub = scanHub;
  let sync = await state();
  assert.match(sync.error, /big\.bin: Insufficient free disk space/);
  assert.equal(sync.needed, 500, "the accepted upload that did not fit");
  write(replica, volume, "big.bin", "y".repeat(700));
  hub.engine.scanHub = async () => {};
  await replica.sync().catch(() => {});
  hub.engine.scanHub = scanHub;
  sync = await state();
  assert.equal(sync.needed, 200, "a newer upload of the same file replaces what the older one needed");
  await hub.sync().catch(() => {});
  sync = await state();
  assert.match(sync.error, /big\.bin: Insufficient free disk space/);
  assert.equal(sync.needed, 200, "the hub's own retry reports it too");
  capacity += sync.needed;
  await hub.sync().catch(() => {});
  sync = await state();
  assert.equal(sync.state, "synced");
  assert.equal("needed" in sync, false);
  assert.equal(read(hub, volume, "big.bin"), "y".repeat(700));
});

test("a replica whose unwritten file has a newer, smaller version on the hub counts only the newer one", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const replica = await connect("tight");
  await replica.sync();
  write(hub, volume, "a.bin", "a".repeat(1000));
  await hub.sync();
  const s = replica.engine.store;
  const roots = [s.objects, s.uploads, s.volume(volume.id).path];
  const used = () => {
    const files = new Set();
    for (const root of roots)
      for (const name of fs.readdirSync(root, { recursive: true })) {
        const file = path.join(root, name);
        if (fs.statSync(file).isFile()) files.add(file);
      }
    return [...files].reduce((total, file) => total + fs.statSync(file).size, 0);
  };
  const MiB = 1024 * 1024;
  let capacity = used() + 16 * MiB + 1500;
  const statfs = fs.statfsSync;
  t.after(() => (fs.statfsSync = statfs));
  fs.statfsSync = (where, options) =>
    roots.some((root) => where.startsWith(root)) ? { ...statfs(where, options), bavail: BigInt(Math.max(0, capacity - used())), bsize: 1n } : statfs(where, options);
  const state = async () => (await replica.api("/v1/status")).volumes.find((row) => row.id === volume.id).sync;
  await replica.sync().catch(() => {});
  assert.equal((await state()).needed, 500);
  write(hub, volume, "a.bin", "b".repeat(400));
  await hub.sync();
  await replica.sync().catch(() => {});
  const sync = await state();
  assert.equal(sync.error.match(/a\.bin: Insufficient/g).length, 2, "recovery tried the older version and the page the newer one");
  assert.equal(sync.needed, 300, "only the newer version's working copy, not the older version's larger one");
  capacity += sync.needed;
  await replica.sync().catch(() => {});
  assert.equal((await state()).state, "synced");
  assert.equal(read(replica, volume, "a.bin"), "b".repeat(400));
});
