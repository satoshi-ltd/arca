// Persistent local work is acknowledged only after a successful synchronization.
import fs from "node:fs";
import path from "node:path";
import { validPath } from "./storage.js";
export const RECONCILE_MS = 6 * 60 * 60 * 1000;
export const ACTIVE_POLL_MS = 15000;
export const IDLE_POLL_MS = 60000;
export const IDLE_AFTER_MS = 5 * 60 * 1000;
export const SAFETY_POLL_MS = 10 * 60 * 1000;
export const EVENTS_FRESH_MS = 30000;
const usable = (name) => {
  try {
    validPath(name);
    return true;
  } catch {
    return false;
  }
};
const diskSpeller = (v) => {
  const listings = new Map();
  const list = (directory) => {
    if (!listings.has(directory)) {
      const exact = new Map(),
        folded = new Map();
      for (const entry of fs.readdirSync(directory)) {
        const name = entry.normalize("NFC");
        exact.set(name, entry);
        if (!folded.has(name.toLowerCase())) folded.set(name.toLowerCase(), name);
      }
      listings.set(directory, { exact, folded });
    }
    return listings.get(directory);
  };
  return (scope) => {
    const parts = scope.normalize("NFC").split("/");
    let directory = v.path;
    for (const [index, part] of parts.entries()) {
      try {
        const entries = list(directory);
        const name = entries.exact.has(part) ? part : entries.folded.get(part.toLowerCase());
        if (name === undefined) return { name: parts.join("/"), present: false };
        parts[index] = name;
        directory = path.join(directory, entries.exact.get(name));
        if (index < parts.length - 1 && fs.lstatSync(directory).isSymbolicLink())
          return { name: parts.join("/"), present: true };
      } catch (error) {
        return { name: parts.join("/"), present: !["ENOENT", "ENOTDIR"].includes(error.code) };
      }
    }
    return { name: parts.join("/"), present: true };
  };
};
export const coversExactly = (paths, name) =>
  paths === null || paths.some((p) => name === p || name.startsWith(p + "/"));
export function covers(paths, name) {
  return (
    paths === null ||
    paths.some((p) => {
      const a = p.toLowerCase(),
        b = name.toLowerCase();
      return b === a || b.startsWith(a + "/");
    })
  );
}
export function within(names) {
  const folded = new Set([...names].map((name) => name.toLowerCase()));
  return (name) => {
    if (!folded.size) return false;
    const parts = name.toLowerCase().split("/");
    for (let length = parts.length; length > 0; length--)
      if (folded.has(parts.slice(0, length).join("/"))) return true;
    return false;
  };
}
// What the hub's feed says about dates: 1 the photos' added date, 2 also when every file last changed.
export const datesFeed = (catalog) => (catalog.changedDates === true ? 2 : catalog.addedDates === true ? 1 : 0);
export class SyncWork {
  constructor(store) {
    this.store = store;
    this.retries = new Map();
  }
  retry(volume, name) {
    const names = this.retries.get(volume) || new Set();
    names.add(name);
    this.retries.set(volume, names);
  }
  mark(volume, name = "") {
    name = (name || "").normalize("NFC");
    // Missing filenames and policy changes require a complete reconciliation.
    if (
      !name ||
      name === ".arcaignore" ||
      name.split("/").some((p) => p === ".." || p === ".")
    )
      name = "";
    if (name.split("/").some((p) => p.startsWith(".arca-"))) return;
    const db = this.store.db;
    if (
      !db.prepare("SELECT 1 FROM volumes WHERE id=? AND selected=1").get(volume)
    )
      return;
    if (
      name &&
      db
        .prepare("SELECT 1 FROM sync_dirty WHERE volume=? AND path='' ")
        .get(volume)
    )
      name = "";
    if (!name) db.prepare("DELETE FROM sync_dirty WHERE volume=?").run(volume);
    db.prepare(
      "INSERT OR REPLACE INTO sync_dirty(volume,path) VALUES(?,?)",
    ).run(volume, name);
    if (
      db.prepare("SELECT COUNT(*) n FROM sync_dirty WHERE volume=?").get(volume)
        .n > 2048
    )
      this.mark(volume);
  }
  state(volume) {
    return (
      this.store.db
        .prepare("SELECT * FROM sync_state WHERE volume=?")
        .get(volume) || { cursor: 0, full_at: 0, policy: null, dates: 0 }
    );
  }
  plan(v, incremental = false, paths) {
    const entries = this.store.db
      .prepare("SELECT seq,path FROM sync_dirty WHERE volume=? ORDER BY seq")
      .all(v.id);
    const cutoff = entries.at(-1)?.seq || 0;
    const state = this.state(v.id);
    const full =
      !incremental ||
      !state.full_at ||
      Date.now() - state.full_at >= RECONCILE_MS ||
      entries.some((e) => e.path === "");
    const retried = paths === undefined ? [...(this.retries.get(v.id) || [])] : [];
    let scope = paths ?? (full ? null : [...entries.map((e) => e.path), ...retried]);
    let dropped = false;
    if (scope?.length) {
      const spell = diskSpeller(v);
      const spelled = scope
        .map((p) => ({ p, ...spell(p) }))
        .filter(({ p, present }) => paths !== undefined || usable(p) || present);
      dropped = spelled.length !== scope.length;
      // The reported spelling stays beside the disk's: the index may still hold rows under it that a rename left behind.
      scope = [...new Set(spelled.flatMap(({ p, name }) => (usable(p) ? [name, p.normalize("NFC")] : [name])))];
    }
    if (scope)
      scope = scope.filter(
        (p, i, scope) =>
          !scope.some(
            (other, j) =>
              j !== i && (p.startsWith(other + "/") || (other === p && j < i)),
          ),
      );
    return {
      paths: scope,
      cutoff,
      acknowledge: paths === undefined,
      full: scope === null,
      retried,
      dropped,
    };
  }
  complete(v, plan) {
    if (!plan.acknowledge) return;
    const names = this.retries.get(v.id);
    for (const name of plan.retried) names?.delete(name);
    const db = this.store.db;
    db.prepare("DELETE FROM sync_dirty WHERE volume=? AND seq<=?").run(
      v.id,
      plan.cutoff,
    );
    if (plan.full)
      db.prepare(
        "INSERT INTO sync_state(volume,full_at) VALUES(?,?) ON CONFLICT(volume) DO UPDATE SET full_at=excluded.full_at",
      ).run(v.id, Date.now());
  }
  cursor(volume, cursor) {
    this.store.db
      .prepare(
        "INSERT INTO sync_state(volume,cursor) VALUES(?,?) ON CONFLICT(volume) DO UPDATE SET cursor=excluded.cursor",
      )
      .run(volume, cursor);
  }
  dates(volume, dates) {
    this.store.db
      .prepare(
        "INSERT INTO sync_state(volume,dates) VALUES(?,?) ON CONFLICT(volume) DO UPDATE SET dates=excluded.dates",
      )
      .run(volume, dates);
  }
  epoch(volume, epoch) {
    this.store.db
      .prepare(
        "INSERT INTO sync_state(volume,epoch) VALUES(?,?) ON CONFLICT(volume) DO UPDATE SET epoch=excluded.epoch",
      )
      .run(volume, epoch);
  }
  policy(volume, policy) {
    this.store.db
      .prepare(
        "INSERT INTO sync_state(volume,policy) VALUES(?,?) ON CONFLICT(volume) DO UPDATE SET policy=excluded.policy",
      )
      .run(volume, policy);
  }
}

export function normalDelay({ role, now, eventsAnsweredAt, unwatched, lastActivity }) {
  if (role === "replica" && !unwatched && now - eventsAnsweredAt < EVENTS_FRESH_MS)
    return SAFETY_POLL_MS;
  return role === "hub" || now - lastActivity >= IDLE_AFTER_MS
    ? IDLE_POLL_MS
    : ACTIVE_POLL_MS;
}

export const RETRY_MAX_MS = 300000;
export const retryDelay = (failures) =>
  Math.min(RETRY_MAX_MS, ACTIVE_POLL_MS * 2 ** failures);
export const deviceWide = (error) =>
  !!(
    error?.hubUnavailable ||
    error?.syncInterrupted ||
    [401, 403, 412].includes(error?.status) ||
    error?.code === "ENOSPC"
  );
export class FolderBackoff {
  constructor() {
    this.folders = new Map();
  }
  failed(id, error, message = error.message, now = Date.now()) {
    if (deviceWide(error)) return false;
    const failures = Math.min((this.folders.get(id)?.failures || 0) + 1, 5);
    this.folders.set(id, { failures, message, at: now + retryDelay(failures) });
    return true;
  }
  succeeded(id) {
    this.folders.delete(id);
  }
  waiting(id, now = Date.now()) {
    const entry = this.folders.get(id);
    return entry && entry.at > now ? entry : null;
  }
  due(ids, now = Date.now()) {
    const times = ids
      .map((id) => this.folders.get(id)?.at)
      .filter((at) => at > now);
    return times.length ? Math.min(...times) : 0;
  }
  clear() {
    this.folders.clear();
  }
}
