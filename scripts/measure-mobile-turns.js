import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { init } from "../packages/daemon/storage.js";
import { start } from "../packages/daemon/server.js";
import { Replica } from "../apps/mobile/src/replica.js";
import { ReplicaStore } from "../apps/mobile/src/replica-store.js";
import { createClient } from "../apps/mobile/src/client.js";

const count = Number(process.env.ARCA_TEST_FILES || 5000);
const turnBlocks = Number(process.env.ARCA_TURN_BLOCKS || 250);
const roundBlocks = turnBlocks * 6;
if (!Number.isSafeInteger(count) || count < 1 || count > 20000) throw Error("Use 1–20000 files");
if (!Number.isSafeInteger(turnBlocks) || turnBlocks < 1) throw Error("Use a positive ARCA_TURN_BLOCKS");

const PATH_ONLY = new Set(["folder", "work", "object", "partial", "parent", "child", "audioDownload", "videoDownload"]);
const root = fs.mkdtempSync(path.join(os.tmpdir(), "arca-mobile-turns-"));
const blank = () => ({ requests: new Map(), files: new Map(), walked: 0, queries: new Map(), rowsLoaded: 0 });
let tally = blank();
const bump = (map, key, by = 1) => map.set(key, (map.get(key) || 0) + by);
const route = (url) =>
  new URL(url).pathname.replace(/\/[a-f0-9]{64}$/, "/:hash");
const sql = (text) => text.replace(/\s+/g, " ").trim().slice(0, 70);

let daemon;
const db = new DatabaseSync(path.join(root, "mobile.sqlite"));
try {
  init(path.join(root, "hub"), { port: 0 });
  daemon = await start(path.join(root, "hub"), { timer: false });
  const base = `http://127.0.0.1:${daemon.port}`;
  const counted = (kind, work) => async (s, ...v) => {
    await new Promise((resolve) => setImmediate(resolve));
    bump(tally.queries, /(FROM settings WHERE key=\?|INTO settings VALUES\(\?,\?\))$/.test(s) ? `${kind} settings ${String(v[0]).split(":")[0]}` : `${kind} ${sql(s)}`);
    const result = work(s, ...v);
    if (kind === "all" && /FROM files WHERE scope=\? AND volume=\?/.test(s)) tally.rowsLoaded += result.length;
    return result;
  };
  const store = new ReplicaStore({
    execAsync: counted("exec", (s) => db.exec(s)),
    runAsync: counted("run", (s, ...v) => db.prepare(s).run(...v)),
    getFirstAsync: counted("get", (s, ...v) => db.prepare(s).get(...v)),
    getAllAsync: counted("all", (s, ...v) => db.prepare(s).all(...v)),
  });
  let saved = null;
  let cached = null;
  const client = createClient({
    secrets: { read: async () => saved, write: async (v) => { saved = v; }, clear: async () => { saved = null; } },
    cache: { read: async () => cached, write: async (v) => { cached = v; } },
    fetcher: (url, options) => {
      bump(tally.requests, route(url));
      return fetch(url.replace("https://fixture.invalid", base), options);
    },
  });
  const local = path.join(root, "mobile");
  const native = {
    destroy: async () => fs.rmSync(local, { recursive: true, force: true }),
    folder: (s, v) => path.join(local, s, "folders", v),
    work: (s, v, p) => path.join(local, s, "folders", v, ...p.split("/")),
    object: (s, h) => path.join(local, s, "objects", h),
    partial: (s, h) => path.join(local, s, "partial", h),
    parent: path.dirname,
    child: path.join,
    mkdir: async (p) => fs.mkdirSync(p, { recursive: true }),
    exists: async (p) => fs.existsSync(p),
    listNames: async (p) => fs.readdirSync(p),
    stat: async (p) => {
      if (!fs.existsSync(p)) return null;
      const s = fs.statSync(p);
      return s.isDirectory() ? { directory: true, size: 0 } : { size: s.size, mtime: s.mtimeMs };
    },
    free: async () => 1e12,
    removeDirectory: async (p) => fs.rmdirSync(p),
    remove: async (p) => fs.rmSync(p, { force: true }),
    removeFolder: async (s, v) => fs.rmSync(path.join(local, s, "folders", v), { recursive: true, force: true }),
    copy: async (a, b) => fs.copyFileSync(a, b),
    clearStaged: async () => {},
    move: async (a, b) => fs.renameSync(a, b),
    replace: async (a, b) => fs.renameSync(a, b),
    text: async (p) => fs.readFileSync(p, "utf8"),
    hash: async (p) => crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex"),
    write: async (p, b, offset = 0) => {
      const fd = fs.openSync(p, fs.existsSync(p) ? "r+" : "w");
      try {
        fs.writeSync(fd, b, 0, b.length, offset);
      } finally {
        fs.closeSync(fd);
      }
    },
    read: async (p, o, l) => fs.readFileSync(p).subarray(o, o + l),
    async *walk(dir, prefix = "") {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.name.startsWith(".arca-")) continue;
        const p = path.join(dir, e.name);
        tally.walked++;
        if (e.isDirectory()) {
          yield { path: prefix + e.name, uri: p, size: 0, directory: true };
          yield* this.walk(p, prefix + e.name + "/");
        } else {
          const s = fs.statSync(p);
          yield { path: prefix + e.name, uri: p, size: s.size, mtime: s.mtimeMs };
        }
      }
    },
  };
  const files = new Proxy(native, {
    get(target, name) {
      const value = target[name];
      if (typeof value !== "function" || PATH_ONLY.has(name) || name === "walk") return value;
      return (...args) => {
        bump(tally.files, name);
        return value.apply(target, args);
      };
    },
  });
  const replica = new Replica({ store, files, client, platform: "android" });
  await replica.load();
  await client.load();
  const volumes = ["Big", "Notes", "Photos", "Music", "Books", "Work"].map((name) => daemon.engine.store.addVolume(name));
  for (const volume of volumes.slice(1))
    for (let i = 0; i < 20; i++) fs.writeFileSync(path.join(volume.path, `file-${i}.txt`), `${volume.id} ${i}`);
  await daemon.engine.cycle();
  const invite = await (
    await fetch(base + "/v1/pairing", {
      method: "POST",
      headers: { Authorization: `Bearer ${daemon.engine.config.adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Mobile" }),
    })
  ).json();
  await client.pair("https://fixture.invalid", invite.code);
  await replica.sync();
  for (const volume of client.state().catalog.volumes) await replica.select(volume);
  await replica.sync();
  if (replica.error) throw Error(replica.error);
  const big = volumes[0];
  for (let i = 0; i < count; i++) {
    const dir = path.join(big.path, `set-${Math.floor(i / 500)}`);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `item-${i}.bin`), crypto.randomBytes(64));
  }
  await daemon.engine.cycle();

  const cycles = [];
  const cycle = replica.cycle.bind(replica);
  replica.cycle = async () => {
    tally = blank();
    cycles.push(tally);
    return cycle();
  };
  const check = replica.checkTransferTurn.bind(replica);
  let blocks = 0;
  replica.checkTransferTurn = () => {
    blocks++;
    if (blocks % roundBlocks === 0) replica.roundAsked = true;
    if (blocks % turnBlocks === 0) {
      replica.turnTransferred = true;
      replica.turnDeadline = 1;
    }
    return check();
  };
  const started = Date.now();
  await replica.sync(false, { scheduled: true });
  if (replica.error) throw Error(replica.error);
  const placed = fs.readdirSync(native.folder(replica.scope, big.id), { recursive: true }).filter((name) => name.endsWith(".bin")).length;
  if (placed !== count) throw Error(`Expected ${count} files, found ${placed}`);

  const sum = (pick) => cycles.reduce((n, c) => n + pick(c), 0);
  const total = (map) => [...map.values()].reduce((n, v) => n + v, 0);
  const keys = (pick) => [...new Set(cycles.flatMap((c) => [...pick(c).keys()]))];
  const repeated = (label, pick) => {
    const rows = keys(pick)
      .map((key) => ({ key, n: sum((c) => pick(c).get(key) || 0), per: cycles.filter((c) => pick(c).has(key)).length }))
      .sort((a, b) => b.n - a.n)
      .slice(0, 20);
    console.log(`\n${label}`);
    for (const row of rows) console.log(`  ${String(row.n).padStart(7)}  in ${String(row.per).padStart(3)} cycles  ${row.key}`);
  };
  console.log(`${count} files, ${turnBlocks} blocks per turn, a round every ${roundBlocks} blocks, ${((Date.now() - started) / 1000).toFixed(1)} s`);
  console.log(`cycles ${cycles.length}`);
  console.log(`hub requests ${sum((c) => total(c.requests))} (without file blocks ${sum((c) => total(c.requests) - (c.requests.get("/v1/blobs/:hash") || 0))})`);
  console.log(`native file calls ${sum((c) => total(c.files))}, walked entries ${sum((c) => c.walked)}`);
  console.log(`store queries ${sum((c) => total(c.queries))}, index rows loaded ${sum((c) => c.rowsLoaded)}`);
  console.log("\nper cycle: requests without file blocks · native file calls · store queries · index rows loaded");
  cycles.forEach((c, i) =>
    console.log(`  ${String(i + 1).padStart(3)}  ${total(c.requests) - (c.requests.get("/v1/blobs/:hash") || 0)} · ${total(c.files)} · ${total(c.queries)} · ${c.rowsLoaded}`),
  );
  repeated("hub requests by route", (c) => c.requests);
  repeated("native file calls by method", (c) => c.files);
  repeated("store queries", (c) => c.queries);
} finally {
  await daemon?.close();
  db.close();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
