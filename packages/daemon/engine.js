import { reportedPlatform } from "./platform.js";
import { assertGalleryUpload } from "./gallery-actions.js";
import { warmHistory } from "./history-cache.js";
import { renamedPath } from "../core/file-rename.js";
import { AsyncLocalStorage } from "node:async_hooks";
import {
  resetTargets,
  beginInstallationReset,
  finishInstallationReset,
} from "./installation-reset.js";
import { entryKey, directoryItem } from "../core/entries.js";
import { FIXED_POLICY } from "../core/builtin-exclusions.js";
import { validateIgnore } from "../core/ignore-limits.js";
import { mediaKind } from "../core/gallery-date.js";
import {
  PLAYLIST_BYTES,
  PLAYLIST_DIRECTORY,
  editableText,
  isEditablePlaylist,
  playlistPath,
  createPlaylist,
  appendEntry,
  removeEntry,
  renamePlaylist,
  moveTrack,
} from "../core/playlist.js";
import { audioType } from "./music.js";
import {
  IGNORE_FILE,
  DEFAULT_IGNORE,
  MAX_IGNORE_BYTES,
  ensureIgnore,
  readIgnore,
} from "./exclusions.js";
import { machineReport } from "./machines.js";
import { RESUME_MIN_SECONDS } from "./audio-positions.js";
import {
  cleanupTransfers,
  applyFolderRetention,
  releaseReplicaObjects,
} from "./maintenance.js";
import { datesFeed, FolderBackoff, SyncWork, covers, coversExactly, within } from "./sync-work.js";
import { Scanner } from "./scanner.js";
import { moveToTrash } from "./trash.js";
import { fileHeld } from "./open-files.js";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import {
  Store,
  init,
  digest,
  fail,
  fingerprintMatches,
  hashFileAsync,
  validPath,
  atomic,
  requireSpace,
  neededSpace,
  SpaceShortfall,
  requirePersistentBackup,
  syncDirectory,
  overlapPath,
  fileSignature,
  CONTENT_DAMAGED,
} from "./storage.js";

export const ACCESS_LOST =
  "This device no longer has access to the hub. Connect it again with a new pairing code.";
const EXCLUSIVE_GRACE_MS = 1000;
const INDEX_BUSY_RETRIES = 2;
const INDEX_BUSY_WAIT_MS = 200;
const FOLDER_OUTAGE = "The hub did not complete this folder’s requests. Arca retries it shortly.";
const FOLDER_OUTAGE_TRIES = 3;
const FOLDER_OUTAGE_WAIT_MS = 2000;
const indexBusy = (error) => /^database is locked$/i.test(error?.message || "");
const CHUNK = 1024 * 1024;
const INTEGRITY_FAILED = "Downloaded content failed integrity verification";
const HOLD_ATTEMPTS = 24;
const MIN_UPLOAD_CHUNK = 256 * 1024;
const STALE_HISTORY_REQUESTS = 8;
export const HISTORY_BACK =
  "The hub went back to an earlier state. The next sync links this folder to it again: files the hub lacks are uploaded, changed ones are kept as conflict copies and outdated ones go to the Trash.";
const contradicts = (indexed, row) =>
  row.rev < indexed.rev ||
  (row.rev === indexed.rev &&
    (row.hash !== indexed.hash || !!row.deleted !== !!indexed.deleted));
const fileCount = (n) => (n === 1 ? "1 file" : `${n} files`);
const MASS_DELETE_FILES = 50;
const DELETION_WINDOW_MS = 60 * 60 * 1000;
export const DELETION_HELD =
  "The hub kept this file because a large deletion in this folder waits for review on the hub.";
const unreadIssue = (unreadable) =>
  unreadable.size
    ? `Could not read ${fileCount(unreadable.size)} in this folder: ${[...unreadable]
        .slice(0, 3)
        .map(([name, reason]) => `${name}: ${reason}`)
        .join("; ")}`
    : null;
const hubIdentity = (hub) => (hub ? hub.id || hub.url : null);
export const HUB_UNAVAILABLE = "Hub unavailable. Try again when it is reachable.";
const MISSING_LOCAL =
  "This file is no longer in the local copy.";
function fileDate(file) {
  const time = fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs;
  return time > Date.UTC(1990, 0, 1) && time < Date.now() + 86400000
    ? new Date(time).toISOString()
    : null;
}
export const MEDIA_MODES = ["stream", "keep"];
export const MEDIA_SWITCH = "Stop syncing this library before choosing again.";
export const STREAMED_EDIT = "Keep this folder on this device to edit it";
export const STREAM_ONLY_EDIT = "Rename or move files of a Movies & TV folder on the hub’s disk; the library picks the change up.";
export class Engine {
  constructor(home) {
    this.store = new Store(home);
    this.config = this.store.config;
    this.moveToTrash = moveToTrash;
    this.staleHeads = new Map();
    this.localDirty = new Map();
    this.localSeen = new Set();
    if (this.config.destroyPending) {
      try {
        this.gallery?.close();
        this.gallery = null;
        finishInstallationReset(this.store);
      } catch {
        /* Keep the journal available for explicit retry. */
      }
    }
    const transition = path.join(this.store.home, "promotion.json");
    if (fs.existsSync(transition)) {
      const journal = JSON.parse(fs.readFileSync(transition, "utf8"));
      if (
        this.store.db
          .prepare("SELECT id FROM transitions WHERE id=?")
          .get(journal.id)
      ) {
        this.store.config = journal.config;
        this.store.saveConfig();
        this.config = journal.config;
      }
      fs.unlinkSync(transition);
    }

    this.scanner = new Scanner(this.store.home);
    this.work = new SyncWork(this.store);
    this.folderBackoff = new FolderBackoff();
    this.activity = 0;
    this.folderStates = new Map();
    this.folderIssues = new Map();
    this.fingerprinting = new Set();
    this.progress = null;
    this.phase =
      this.config.role !== "hub" && !this.config.hub ? "unlinked" : "idle";
    this.error = null;
    this.lastSync =
      this.phase === "unlinked"
        ? null
        : this.store
            .volumes()
            .filter((v) => v.selected && v.last_sync)
            .map((v) => v.last_sync)
            .sort()
            .at(-1) || null;
    this.hubVerified = null;
    this.paused = Boolean(this.config.paused);
    this.pauseUntil = this.config.pauseUntil || null;
    this.stopVolumes = new Set();
    this.transferred = 0;
    this.tail = Promise.resolve();
    this.transferIdleMs = 60000;
    this.requestContext = new AsyncLocalStorage();
    this.lockContext = new AsyncLocalStorage();
    this.cycleAborts = new Set();
    this.folderTails = new Map();
    this.keyedWork = new Map();
    this.store.db.exec(
      "CREATE TABLE IF NOT EXISTS proposals(id TEXT PRIMARY KEY,response TEXT NOT NULL)",
    );
  }
  setPaused(paused, until = null) {
    const previous = {
      paused: this.config.paused,
      pauseUntil: this.config.pauseUntil,
    };
    this.config.paused = Boolean(paused);
    this.config.pauseUntil = paused ? until : null;
    try {
      this.store.saveConfig();
    } catch (error) {
      Object.assign(this.config, previous);
      throw error;
    }
    this.paused = this.config.paused;
    this.pauseUntil = this.config.pauseUntil;
    if (this.paused) this.interruptCycle();
  }
  interruptCycle() {
    for (const abort of this.cycleAborts)
      abort.abort(
        Object.assign(new Error("Synchronization yielded to a user action"), {
          syncInterrupted: true,
        }),
      );
    this.scanner.interrupt();
    this.backupEngine?.interruptCycle();
  }
  checkSyncInterrupted() {
    const abort = this.requestContext.getStore();
    if (abort?.signal.aborted) throw abort.signal.reason;
    if (this.paused || this.stopVolumes.size)
      throw Object.assign(new Error("Synchronization stopped"), {
        syncInterrupted: true,
      });
  }
  exclusive(work) {
    const next = this.tail.then(async () => {
      let release;
      const turn = new Promise((resolve) => (release = resolve));
      const claim = () => (this.running = turn);
      // Keyed work that arrives after this grace waits for the queued exclusive, so steady traffic cannot starve it.
      const grace = setTimeout(claim, EXCLUSIVE_GRACE_MS);
      try {
        const others = () => [...this.keyedWork].filter(([, gate]) => gate !== turn).map(([done]) => done);
        for (let waiting = others(); waiting.length; waiting = others()) await Promise.all(waiting);
        claim();
        return await this.held({ all: true }, work);
      } finally {
        clearTimeout(grace);
        this.running = null;
        release();
      }
    });
    this.tail = next.catch(() => {});
    return next;
  }
  async held(lock, work) {
    lock.held = true;
    try {
      return await this.lockContext.run(lock, work);
    } finally {
      lock.held = false;
    }
  }
  holding(volume) {
    const lock = this.lockContext.getStore();
    return Boolean(lock?.held && (lock.all || (volume !== undefined && lock.volume === volume)));
  }
  locked(work) {
    return this.holding() ? work() : this.exclusive(work);
  }
  // Keyed work (a hub folder, an upload) runs beside other keys and waits only for exclusive work already running; exclusive work waits until no key is busy.
  folderWork(key, work) {
    if (this.holding(key)) return work();
    const gate = this.running;
    const next = Promise.all([gate, this.folderTails.get(key)]).then(() =>
      this.held({ volume: key }, work),
    );
    const done = next.catch(() => {});
    this.folderTails.set(key, done);
    this.keyedWork.set(done, gate);
    done.then(() => {
      this.keyedWork.delete(done);
      if (this.folderTails.get(key) === done) this.folderTails.delete(key);
    });
    return next;
  }
  backupState() {
    return {
      enabled: false,
      ...this.config.backup,
      error: this.backupError || this.backupEngine?.damage || null,
      waiting: Boolean(this.backupWaiting),
      progress: this.backupProgress(),
    };
  }
  status(visibleTotals) {
    const s = this.store;
    return {
      protocol: 1,
      platform: reportedPlatform(),
      nodeVersion: process.versions.node,
      statePath: s.home,
      port: this.listeningPort || this.config.port,
      id: this.config.id,
      name: this.config.name,
      role: this.config.role,
      phase:
        this.config.role === "hub" && !s.volumes().length
          ? "needs-folder"
          : this.config.role !== "hub" && !this.config.hub
            ? "unlinked"
            : this.paused
              ? "paused"
              : this.hubUnavailable
                ? "offline"
                : this.phase,
      needsSetup: !!this.config.needsSetup,
      onboarding: !!this.config.onboarding,
      destroyPending: !!this.config.destroyPending,
      setupRequired: this.config.role === "hub" && !s.volumes().length,
      root: this.config.root,
      retention: this.config.retention || { days: 0, versions: 0 },
      folderRetention: this.config.folderRetention || {},
      backup: this.backupState(),
      error: this.error,
      pauseUntil: this.paused ? this.pauseUntil || null : null,
      hubUnavailable: !!this.hubUnavailable,
      lastSync: this.lastSync,
      transferred: this.transferred,
      progress: this.paused || this.hubUnavailable ? null : this.progress,
      hub: this.config.hub?.url || null,
      hubId: this.config.hub?.id || null,
      hubName: this.config.hub?.name || null,
      deviceId: this.config.hub?.deviceId || null,
      hubDevices: this.config.hubDevices || [],
      disconnectedHub: this.config.disconnectedHub || null,
      volumes: s.volumes().map((v) => {
        const totals = visibleTotals?.get(v.id) || s.visibleTotals(v.id);
        return {
          ...v,
          historyRetention:
            this.config.role === "hub"
              ? this.config.folderRetention?.[v.id] || "1m"
              : (this.config.catalog?.find((row) => row.id === v.id)
                  ?.historyRetention ?? "1m"),
          gallery:
            this.config.role === "hub"
              ? !!s.db
                  .prepare("SELECT 1 FROM gallery_folders WHERE volume=?")
                  .get(v.id)
              : !!this.config.catalog?.find((row) => row.id === v.id)?.gallery,
          music:
            this.config.role === "hub"
              ? !!s.db
                  .prepare("SELECT 1 FROM music_folders WHERE volume=?")
                  .get(v.id)
              : !!this.config.catalog?.find((row) => row.id === v.id)?.music,
          video:
            this.config.role === "hub"
              ? !!s.db
                  .prepare("SELECT 1 FROM video_folders WHERE volume=?")
                  .get(v.id)
              : !!this.config.catalog?.find((row) => row.id === v.id)?.video,
          sync: (() => {
            const state = totals.policyError
              ? { state: "error", error: totals.policyError, lastCompleted: null }
              : (this.paused || this.hubUnavailable) && v.selected
                ? {
                    state: this.paused ? "paused" : "pending",
                    lastCompleted: v.last_sync,
                  }
                : this.folderStates.get(v.id) || {
                    state: v.selected ? "pending" : "unselected",
                    lastCompleted: v.last_sync,
                  };
            const held = v.selected ? s.heldDeletions(v) : null;
            return held ? { ...state, held: { ...held, ...this.heldFrom(v.id) } } : state;
          })(),
          ...totals,
          conflictRevision:
            this.config.role === "hub"
              ? s.conflictRevision(v.id)
              : (this.config.catalog?.find((row) => row.id === v.id)
                  ?.conflictRevision ?? s.conflictRevision(v.id)),
          conflicts:
            this.config.role === "hub"
              ? s.unresolvedConflicts(v.id)
              : (this.config.catalog?.find((row) => row.id === v.id)
                  ?.conflicts ?? s.unresolvedConflicts(v.id)),
        };
      }),
      media: this.config.role === "hub" ? {} : s.mediaModes(),
      downloaded: this.config.role === "hub" ? {} : this.videoDownloads?.doneCounts() || {},
      devices: s.db
        .prepare(
          "SELECT d.id,d.name,d.role,d.revoked,d.last_seen,d.last_address,a.enabled AS backup_enabled,a.revision AS backup_revision,a.updated AS backup_updated FROM devices d LEFT JOIN backup_ack a ON a.device=d.id",
        )
        .all(),
      historyRevisions: s.historyRevisions(),
      backupRevisions: s.backupRevisions(),
    };
  }
  connectionLost(error, hub = null, version = null) {
    if (
      this.requestContext.getStore()?.signal.aborted ||
      !(error?.name === "TimeoutError" || error instanceof TypeError)
    )
      return error;
    error.hubUnavailable = true;
    if (
      hub &&
      this.config.hub === hub &&
      version === (this.connectionVersion || 0)
    )
      this.hubUnavailable = true;
    return error;
  }
  async hubStillAnswers() {
    try {
      await this.metadata("/v1/catalog");
      return true;
    } catch (error) {
      if (error.syncInterrupted) throw error;
      return false;
    }
  }
  async request(route, options = {}) {
    const {
      trackConnection = true,
      timeoutUnavailable = true,
      ...fetchOptions
    } = options;
    const connectionVersion = this.connectionVersion || 0;
    const hub = this.config.hub;
    if (!hub) fail("Connect this node to a hub first");
    const tracked = trackConnection ? hub : null;
    let response;
    try {
      response = await fetch(`${hub.url}${route}`, {
        ...fetchOptions,
        redirect: "error",
        headers: {
          Authorization: `Bearer ${hub.token}`,
          "X-Arca-Directories": "1",
          "X-Arca-Path-Transitions": "1",
          "X-Arca-Unpublished": "1",
          ...options.headers,
        },
        signal: AbortSignal.any([
          options.signal || AbortSignal.timeout(60000),
          ...(this.requestContext.getStore()
            ? [this.requestContext.getStore().signal]
            : []),
        ]),
      });
    } catch (error) {
      if (error.name === "TimeoutError" && !timeoutUnavailable) throw error;
      throw this.connectionLost(error, tracked, connectionVersion);
    }
    // A gateway answers for a hub it cannot reach.
    const unavailable = [502, 503, 504].includes(response.status);
    if (trackConnection && this.config.hub === hub) {
      if (!unavailable) {
        this.connectionVersion = (this.connectionVersion || 0) + 1;
        this.hubUnavailable = false;
        this.hubVerified = hubIdentity(hub);
      } else if (connectionVersion === (this.connectionVersion || 0))
        this.hubUnavailable = true;
    }
    if (
      response.status === 401 &&
      this.config.role === "replica" &&
      this.config.hub === hub
    ) {
      this.clearHubConnection();
      this.error = ACCESS_LOST;
    }
    if (!response.ok) {
      const version = this.connectionVersion || 0;
      const message = await response.text().catch((error) => {
        throw this.connectionLost(error, tracked, version);
      });
      const detail =
        /text\/html/i.test(response.headers.get("content-type") || "") ||
        /^\s*<(!doctype|html)\b/i.test(message)
          ? ""
        : message.trim().slice(0, 200);
      const error = new Error(
        detail ? `Hub ${response.status}: ${detail}` : `Hub ${response.status}`,
      );
      throw Object.assign(error, {
        status: response.status,
        fromHub: true,
        ...(unavailable && { hubUnavailable: true }),
      });
    }
    return response;
  }
  async json(route, body, options = {}) {
    const hub = options.trackConnection === false ? null : this.config.hub;
    const r = await this.request(route, {
      ...options,
      ...(body === undefined
        ? {}
        : {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }),
    });
    const version = this.connectionVersion || 0;
    return r.json().catch((error) => {
      throw this.connectionLost(error, hub, version);
    });
  }
  // A folder that becomes a video library changes how its files are identified: what the hub renamed is not an edit to upload.
  async adoptFingerprints(v, disk, known) {
    const s = this.store;
    if (!s.videoFolder(v.id)) return;
    const waiting = new Map();
    for (const [name, item] of disk) {
      const old = known.get(name);
      if (item.hash && old?.hash && !old.deleted && old.hash !== item.hash && old.size === item.size) waiting.set(name, item);
    }
    if (!waiting.size) return;
    const heads = new Map();
    let after = [...waiting.keys()].reduce((lowest, name) => Math.min(lowest, known.get(name).rev), Infinity);
    let through;
    try {
      do {
        const page = await this.metadata(
          `/v1/changes?volume=${encodeURIComponent(v.id)}&after=${after}${through === undefined ? "" : `&through=${through}`}`,
        );
        for (const row of page.files) if (waiting.has(row.path)) heads.set(row.path, row);
        ({ through } = page);
        after = page.next;
      } while (after);
    } catch (error) {
      if (error.status !== 409) throw error;
    }
    for (const [name, item] of waiting) {
      this.checkSyncInterrupted();
      const head = heads.get(name);
      const old = known.get(name);
      if (!head || head.rev <= old.rev) continue;
      if (entryKey(head) === item.hash) {
        s.setFile(head);
        known.set(name, head);
      } else if ((await hashFileAsync(s.filePath(v, name))) === old.hash)
        // An unedited file the hub has since deleted or replaced: the hub's revision lands on it instead of losing to it.
        known.set(name, { ...old, hash: item.hash });
    }
  }
  // Small metadata reads get a short deadline so a hub that accepts connections but never answers reads as offline within seconds; snapshots and transfers keep the 60 s budget.
  metadata(route) {
    return this.json(route, undefined, {
      signal: AbortSignal.timeout(this.metadataTimeoutMs ?? 10000),
    });
  }
  hubAction(route, body, timeout = 10000) {
    if (this.hubUnavailable) fail(HUB_UNAVAILABLE, 503);
    return this.json(route, body, { signal: AbortSignal.timeout(timeout) });
  }
  async upload(hash, size, stage, onProgress) {
    const file = this.store.blob(hash);
    const hub = this.config.hub;
    const progress = (done) => {
      if (onProgress) onProgress(done, size);
      else if (this.progress)
        Object.assign(this.progress, {
          direction: "upload",
          bytesDone: done,
          bytesTotal: size,
        });
    };
    progress(0);
    let { offset, complete, maxChunkBytes } = await this.json(
      `/v1/uploads/${hash}`,
    );
    const limit =
      Number.isSafeInteger(maxChunkBytes) && maxChunkBytes > 0
        ? Math.min(maxChunkBytes, 8 * CHUNK)
        : CHUNK;
    progress(offset);
    if (complete) {
      progress(size);
      return;
    }
    stage();
    const fd = await fs.promises.open(file, "r");
    try {
      do {
        this.checkSyncInterrupted();
        const chunk = Math.min(limit, this.uploadChunk || limit);
        const length = Math.min(chunk, size - offset);
        const buffer = Buffer.alloc(length);
        let read = 0;
        while (read < length) {
          const { bytesRead } = await fd.read(
            buffer,
            read,
            length - read,
            offset + read,
          );
          if (!bytesRead) fail("Upload content changed while reading", 409);
          read += bytesRead;
        }
        const started = Date.now();
        let r;
        try {
          // The hub keeps only complete blocks, so a slow link needs smaller blocks rather than a longer wait.
          r = await this.request(
            `/v1/uploads/${hash}?offset=${offset}&size=${size}`,
            {
              method: "PUT",
              body: buffer,
              signal: AbortSignal.timeout(this.transferIdleMs),
              timeoutUnavailable: length <= MIN_UPLOAD_CHUNK,
            },
          );
        } catch (error) {
          if (error.name !== "TimeoutError" || length <= MIN_UPLOAD_CHUNK)
            throw error;
          this.uploadChunk = Math.max(MIN_UPLOAD_CHUNK, Math.floor(length / 2));
          ({ offset, complete } = await this.json(`/v1/uploads/${hash}`));
          progress(offset);
          continue;
        }
        const version = this.connectionVersion || 0;
        ({ offset, complete } = await r.json().catch((error) => {
          throw this.connectionLost(error, hub, version);
        }));
        if (Date.now() - started < this.transferIdleMs / 6)
          this.uploadChunk = Math.min(limit, chunk * 2);
        this.transferred += length;
        progress(offset);
      } while (!complete);
    } finally {
      await fd.close();
    }
  }
  async repairDamaged(v, disk, unreadable) {
    const s = this.store;
    for (const [name, reason] of [...(disk.unreadable ?? [])]) {
      if (reason !== CONTENT_DAMAGED) continue;
      const row = s.current(v.id, name);
      if (!row || row.deleted || row.directory) continue;
      const file = s.filePath(v, name);
      if (s.db.prepare("SELECT hash FROM scan_cache WHERE path=?").get(file)?.hash !== row.hash) continue;
      if (s.db.prepare("SELECT 1 FROM pending WHERE volume=? AND path=?").get(v.id, name)) continue;
      if (this.config.role === "hub") {
        if (s.streamOnly(v.id) || !fs.existsSync(s.blob(row.hash))) continue;
      } else
        try {
          await this.download(row.hash, row.size);
        } catch (error) {
          if (error.syncInterrupted || this.syncAbort?.signal.aborted) throw error;
          continue;
        }
      try {
        s.queue(row, row.hash);
        s.materializeRow(row, row.hash);
      } catch {
        // A leftover journal row would cap the change feed below its old revision for every replica.
        s.db.prepare("DELETE FROM pending WHERE volume=? AND path=?").run(v.id, name);
        continue;
      }
      if (this.config.role !== "hub") s.releaseObject(row.hash);
      unreadable.delete(name);
      disk.set(name, { hash: row.hash, size: row.size });
    }
  }
  async download(hash, size) {
    const file = this.store.blob(hash);
    if (fs.existsSync(file)) {
      if (await fingerprintMatches(file, hash).catch(() => false)) return;
      // Keep the damaged object until a verified replacement is ready.
    }
    if (this.progress)
      Object.assign(this.progress, {
        direction: "download",
        bytesDone: 0,
        bytesTotal: size,
      });
    const tmp = path.join(this.store.uploads, `${hash}.download`);
    let offset = fs.existsSync(tmp) ? fs.statSync(tmp).size : 0;
    if (offset > size) {
      fs.unlinkSync(tmp);
      offset = 0;
    }
    if (offset < size || !fs.existsSync(tmp)) {
      requireSpace(this.store.uploads, size - offset);
      const hub = this.config.hub;
      const stalled = new AbortController();
      let idle;
      const wait = () => {
        clearTimeout(idle);
        idle = setTimeout(
          () =>
            stalled.abort(
              new DOMException("Hub transfer stalled", "TimeoutError"),
            ),
          this.transferIdleMs,
        );
      };
      wait();
      try {
        const response = await this.request(`/v1/blobs/${hash}`, {
          headers: offset ? { Range: `bytes=${offset}-` } : {},
          signal: stalled.signal,
        });
        const version = this.connectionVersion || 0;
        if (offset && response.status !== 206)
          fail("Hub did not honor the requested download range", 502);
        const fd = await fs.promises.open(tmp, offset ? "a" : "w");
        try {
          try {
            for await (const chunk of response.body) {
              wait();
              await fd.writeFile(chunk);
              this.transferred += chunk.length;
              if (this.progress)
                this.progress.bytesDone =
                  (this.progress.bytesDone || offset) + chunk.length;
            }
          } catch (error) {
            throw this.connectionLost(error, hub, version);
          }
          await fd.sync();
        } finally {
          await fd.close();
        }
      } finally {
        clearTimeout(idle);
      }
    }
    if (fs.statSync(tmp).size !== size || !(await fingerprintMatches(tmp, hash))) {
      fs.unlinkSync(tmp);
      fail(INTEGRITY_FAILED, 409);
    }
    if (fs.lstatSync(file, { throwIfNoEntry: false })?.isDirectory()) fs.rmSync(file, { recursive: true, force: true });
    fs.renameSync(tmp, file);
    syncDirectory(this.store.objects);
  }
  async propose(body, device, { unpublished = false } = {}) {
    let result;
    try {
      result = await this.proposal(body, device);
    } finally {
      if (typeof body.hash === "string") this.store.unprepare(body.volume, body.hash);
    }
    const row = result.row;
    const waiting =
      !result.conflict &&
      !!row &&
      row.rev > (this.store.current(body.volume, row.path)?.rev ?? 0);
    const { unpublished: _, ...answer } = result;
    if (!waiting) return answer;
    if (!unpublished)
      fail(
        `The hub accepted this change but cannot write it to its own folder yet: ${row.path}`,
        409,
      );
    return { ...answer, unpublished: true };
  }
  async proposal(body, device) {
    const s = this.store;
    const {
      volume,
      path: requestedPath,
      base = 0,
      hash = null,
      size = 0,
      directory = false,
    } = body;
    if (
      ![false, true, 0, 1].includes(directory) ||
      (directory && (hash !== null || size !== 0))
    )
      fail("Invalid directory metadata");
    const item = directory ? directoryItem() : hash ? { hash, size } : null;
    if (
      !Number.isSafeInteger(base) ||
      base < 0 ||
      !Number.isSafeInteger(size) ||
      size < 0
    )
      fail("Invalid revision or size");
    const v = s.volume(volume);
    const name = validPath(requestedPath);
    if (hash)
      assertGalleryUpload(s, volume, name, device?.id || this.config.id);
    const policyFile = name.toLowerCase() === IGNORE_FILE;
    if (policyFile && size > MAX_IGNORE_BYTES)
      fail(".arcaignore exceeds 64 KiB", 409);
    if (
      s.excluded(volume, name, directory || s.current(volume, name)?.directory)
    )
      fail("Path is excluded from synchronization", 409);
    if (v.selected) s.filePath(v, name);
    if (
      hash &&
      (!fs.existsSync(s.blob(hash)) || fs.statSync(s.blob(hash)).size !== size)
    )
      fail("Upload content before proposing", 409);
    if (policyFile && hash)
      try {
        validateIgnore(fs.readFileSync(s.blob(hash), "utf8"));
      } catch (error) {
        fail(error.message, 409);
      }
    await this.scanHub(volume, {
      paths: s.caseAlias(volume, name) ? null : [name, IGNORE_FILE],
    });
    const revision = () =>
      Number(
        s.db
          .prepare(
            "SELECT COALESCE(MAX(rev),0) n FROM revisions WHERE volume=?",
          )
          .get(volume).n,
      );
    const op = digest(
      JSON.stringify([device.id, volume, name, base, hash, directory]),
    );
    // Content this path does not hold is about to be written, unless the proposal was already answered or accepted.
    if (
      hash &&
      v.selected &&
      (s.unwritten(volume, name) ?? s.pathHead(volume, name))?.hash !== hash &&
      !s.db.prepare("SELECT 1 FROM proposals WHERE id=?").get(op) &&
      !s.db.prepare("SELECT 1 FROM accepted_proposals WHERE id=?").get(op)
    )
      await s.prepare(volume, name, hash);
    const cached = s.db
      .prepare("SELECT response FROM proposals WHERE id=?")
      .get(op);
    const old = s.pathHead(volume, name);
    const head = s.unwritten(volume, name) ?? old;
    if (cached) {
      const saved = JSON.parse(cached.response);
      if (saved.revision === revision()) return saved.result;
    }
    const replayed = s.db
      .prepare("SELECT revision,volume,device,base FROM accepted_proposals WHERE id=?")
      .get(op);
    // Persist before a mutation: a crash can cause a conservative conflict, never an unsafe replay.
    const remember = () =>
      s.db
        .prepare(
          "INSERT OR IGNORE INTO accepted_proposals(id,volume,device,base) VALUES(?,?,?,?)",
        )
        .run(op, volume, device.id, base);
    let refused = null,
      refusal = null;
    const accept = (entry, ...rest) => {
      remember();
      try {
        return s.commit(volume, name, entry, device.id, true, ...rest);
      } catch (error) {
        if (!error.accepted) throw error;
        refused = `${name}: ${error.message}`;
        refusal = error;
        return error.accepted;
      }
    };
    const unwrittenAt = (target) =>
      fail(
        `The hub accepted this change but cannot write it to its own folder yet: ${target}`,
        409,
      );
    // A failed write at another path still records its revision, so a repeat is answered from it instead of committing another.
    const elsewhere = (target, entry, ...rest) => {
      try {
        return s.commit(volume, target, entry, device.id, true, ...rest);
      } catch (error) {
        if (error.accepted)
          s.db
            .prepare("UPDATE accepted_proposals SET revision=? WHERE id=?")
            .run(error.accepted.rev, op);
        throw error;
      }
    };
    const landed = replayed?.revision
      ? s.db
          .prepare("SELECT volume,path,hash,size,deleted,directory,rev FROM revisions WHERE rev=? AND volume=?")
          .get(replayed.revision, volume)
      : null;
    const relocated =
      hash && landed && landed.path !== name && landed.hash === hash && !landed.deleted
        ? landed
        : null;
    // An applied request cannot take the lost-reply mutation shortcut.
    // A same-content revision, such as a held deletion's, does not make proposals based on the one before it stale.
    const keptSince =
      !!head?.hash &&
      head.path === name &&
      s.db
        .prepare("SELECT rev,hash FROM revisions WHERE volume=? AND path=? AND rev<? ORDER BY rev DESC LIMIT 1")
        .get(volume, name, head.rev)?.rev === base &&
      s.db.prepare("SELECT hash FROM revisions WHERE volume=? AND rev=?").get(volume, base)?.hash === head.hash;
    const stale =
      (head?.rev ?? 0) !== base &&
      !keptSince &&
      !(
        !replayed &&
        !directory &&
        name !== IGNORE_FILE &&
        this.ownProposalAtBase(volume, name, head, base, device)
      );
    let result;
    if (
      !item &&
      !stale &&
      !replayed &&
      body.checked !== true &&
      head === old &&
      old?.path === name &&
      !old.deleted &&
      !old.directory &&
      name !== IGNORE_FILE &&
      v.selected &&
      this.holdProposedDeletion(volume, old, device)
    )
      return { row: s.current(volume, name), conflict: true, reason: DELETION_HELD };
    const moved = stale && hash && !replayed && name !== IGNORE_FILE
      ? this.renameTarget(volume, name, head, base, { hash, size })
      : null;
    // Replaying an acknowledged write must not conflict with its own later
    // write on the same base. Return the original ACK so replicas can pull the
    // newer head using the content they actually proposed as their baseline.
    const superseded = hash && !directory && name !== IGNORE_FILE &&
      replayed?.revision > base && replayed.revision < head?.rev &&
      replayed.volume === volume && replayed.device === device.id && replayed.base === base &&
      this.ownProposalAtBase(volume, name, head, base, device);
    if (relocated && s.unwritten(volume, relocated.path)?.hash === hash)
      unwrittenAt(relocated.path);
    const arrived = relocated && s.current(volume, relocated.path);
    if (arrived && !arrived.deleted && arrived.hash === hash)
      result = { row: arrived, conflict: false };
    else if (superseded)
      result = {
        row: { volume, path: name, hash, size, rev: replayed.revision, deleted: 0, directory: 0 },
        conflict: false,
      };
    else if (head?.path === name && entryKey(head) === entryKey(item))
      result = { row: head || null, conflict: false };
    else if (!item && head?.directory && !head.deleted && s.liveDescendant(volume, name))
      result = {
        row: old,
        conflict: true,
        reason: "Directory has newer contents; they were kept",
      };
    else if (stale && (directory || head?.directory)) {
      if (head?.deleted && item)
        result = { row: accept(item, old?.hash), conflict: false };
      else if (head?.directory && !item)
        result = head.deleted
          ? { row: head, conflict: false }
          : { row: old, conflict: true };
      else
        fail(
          "Path type changed on the hub; reconcile the local path before retrying",
          409,
        );
    } else if (moved) {
      remember();
      result = {
        row: elsewhere(
          moved.path,
          moved.item,
          moved.expected,
          null,
          moved.renameFrom,
        ),
        conflict: false,
      };
    } else if (stale && hash && head?.deleted && !replayed && name !== IGNORE_FILE)
      result = { row: accept(item, old?.hash), conflict: false };
    else if (stale) {
      if (name === IGNORE_FILE)
        fail(
          "Sync paused: .arcaignore differs between this device and the hub. Use the same rules on both before retrying.",
          409,
        );
      if (!hash)
        result = {
          row: old,
          conflict: true,
          reason: "Remote edit preserved; stale deletion rejected",
        };
      else {
        const conflictName = `${name}.conflict-${device.id.slice(0, 8)}-${op.slice(0, 8)}-${head?.rev || 0}`;
        const existing = s.current(volume, conflictName);
        const row =
          existing?.hash === hash
            ? existing
            : s.unwritten(volume, conflictName)?.hash === hash
              ? unwrittenAt(conflictName)
              : s.commit(volume, conflictName, { hash, size }, device.id, true);
        // A conflict is no longer a verified complete native asset group.
        const member = s.db
          .prepare(
            "SELECT source,asset FROM gallery_members WHERE volume=? AND path=? AND source=?",
          )
          .get(volume, name, device.id);
        if (member) {
          s.db
            .prepare(
              "DELETE FROM gallery_members WHERE volume=? AND source=? AND asset=?",
            )
            .run(volume, member.source, member.asset);
          s.db
            .prepare(
              "DELETE FROM gallery_assets WHERE volume=? AND source=? AND asset=?",
            )
            .run(volume, member.source, member.asset);
        }
        result = { row: old || null, conflict: true, conflictPath: row.path };
      }
    } else
      result = {
        row: accept(
          item,
          old?.hash,
          null,
          old?.path !== name ? old?.path : null,
        ),
        conflict: false,
      };
    if (!result.conflict) {
      remember();
      if (result.row && result.row.rev !== head?.rev)
        s.db
          .prepare("UPDATE accepted_proposals SET revision=? WHERE id=?")
          .run(result.row.rev, op);
    }
    if (refused) {
      const known = this.folderIssues.get(volume);
      const space = known?.space ?? new SpaceShortfall();
      space.forget(name);
      space.fail(name, refusal);
      this.reportIssues(
        s.volume(volume),
        [
          ...(known?.unwritten ?? []).filter(
            (issue) => !issue.startsWith(`${name}: `),
          ),
          refused,
        ],
        known?.unreadable,
        space,
      );
    }
    s.db.prepare("INSERT OR REPLACE INTO proposals(id,response) VALUES(?,?)").run(
      op,
      JSON.stringify({
        volume,
        revision: revision(),
        result,
      }),
    );
    s.db.exec(
      "DELETE FROM proposals WHERE rowid NOT IN (SELECT rowid FROM proposals ORDER BY rowid DESC LIMIT 10000)",
    );
    return result;
  }
  renameTarget(volume, name, old, base, item) {
    const s = this.store;
    if (!old || old.directory) return null;
    const before = s.db
      .prepare("SELECT path,hash FROM revisions WHERE volume=? AND rev=?")
      .get(volume, base);
    if (!before?.hash || before.path.toLowerCase() !== name.toLowerCase())
      return null;
    if (!old.deleted && old.path !== name) {
      if (old.path.toLowerCase() !== name.toLowerCase()) return null;
      if (old.hash === before.hash)
        return { path: old.path, item, expected: old.hash, renameFrom: null };
      if (item.hash === before.hash)
        return {
          path: name,
          item: { hash: old.hash, size: old.size },
          expected: old.hash,
          renameFrom: old.path,
        };
      return null;
    }
    if (!old.deleted || old.path !== name) return null;
    const author = s.db
      .prepare("SELECT author FROM revisions WHERE rev=?")
      .get(old.rev)?.author;
    const heads = s.db
      .prepare(
        "SELECT path,rev FROM revisions WHERE volume=? AND rev BETWEEN ? AND ? AND deleted=0 AND directory=0 AND hash=? AND author=? AND path<>?",
      )
      .all(volume, old.rev - 2, old.rev + 2, before.hash, author, name)
      .filter((candidate) => {
        const head = s.current(volume, candidate.path);
        return head && !head.deleted && head.rev === candidate.rev;
      });
    if (heads.length !== 1 || s.excluded(volume, heads[0].path, false))
      return null;
    return {
      path: heads[0].path,
      item,
      expected: before.hash,
      renameFrom: null,
    };
  }
  historyWentBack(v) {
    this.store.forgetIndex(v.id);
    this.localSeen.delete(v.id);
    this.staleHeads.delete(v.id);
    this.work.mark(v.id);
    fail(HISTORY_BACK, 409);
  }
  // Until a first sync completes, the hub is the source of truth for files the local index does not know.
  async setAsideStale(v, disk, known) {
    const unknown = [...disk].filter(
      ([name, item]) => !item.directory && !known.has(name),
    );
    if (!unknown.length) return;
    const saved = this.staleHeads.get(v.id);
    const heads =
      saved && Date.now() - saved.at < 10 * 60 * 1000 ? saved.heads : new Map();
    if (heads !== saved?.heads)
      for (let after = 0; ; ) {
        const page = await this.metadata(
          `/v1/changes?${new URLSearchParams({ volume: v.id, after })}`,
        );
        for (const row of page.files) heads.set(row.path, row);
        if (page.next == null) break;
        after = page.next;
      }
    const stale = unknown.filter(([name, item]) => {
      const head = heads.get(name);
      return (
        head &&
        !head.directory &&
        (head.deleted || entryKey(head) !== entryKey(item))
      );
    });
    const edited = [];
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(STALE_HISTORY_REQUESTS, stale.length) }, async () => {
        while (next < stale.length) {
          const [name, item] = stale[next++];
          const { versions } = await this.metadata(
            `/v1/history?${new URLSearchParams({ volume: v.id, path: name })}`,
          );
          if (!versions.some((version) => version.hash === item.hash))
            edited.push([name, item]);
        }
      }),
    );
    for (const [name, item] of edited) {
      const file = this.store.filePath(v, name);
      const kept = `${name}.conflict-local-${crypto.randomUUID().slice(0, 8)}`;
      fs.renameSync(file, this.store.filePath(v, kept));
      syncDirectory(path.dirname(file));
      disk.delete(name);
      disk.set(kept, item);
      stale.splice(stale.findIndex(([other]) => other === name), 1);
    }
    if (!stale.length) return;
    try {
      await this.moveToTrash(
        stale.map(([name]) => this.store.filePath(v, name)),
      );
    } catch (error) {
      this.staleHeads.set(v.id, { at: Date.now(), heads });
      fail(
        `Could not move ${stale.length} outdated local ${stale.length === 1 ? "file" : "files"} to the Trash: ${error.message}. Move or delete ${stale.length === 1 ? "it" : "them"} yourself (${stale
          .slice(0, 3)
          .map(([name]) => name)
          .join(", ")}${stale.length > 3 ? ", …" : ""}), then sync again.`,
        409,
      );
    }
    this.staleHeads.delete(v.id);
    for (const [name] of stale) disk.delete(name);
  }
  unmanagedDirectory(v, name, disk) {
    const prefix = name.toLowerCase() + "/";
    for (const other of disk.keys())
      if (other.toLowerCase().startsWith(prefix)) return false;
    try {
      return fs.readdirSync(this.store.filePath(v, name)).length > 0;
    } catch {
      return false;
    }
  }
  countProgress(size) {
    const p = this.progress;
    p.filesDone++;
    p.sizeDone += size || 0;
    if (Number.isFinite(p.filesTotal))
      p.filesTotal = Math.max(p.filesTotal, p.filesDone);
    if (p.sizeTotal) p.sizeTotal = Math.max(p.sizeTotal, p.sizeDone);
  }
  // An interrupted cycle must not propose again what the hub already accepted.
  recordAccepted(result, volume, name, key) {
    const row = result?.row;
    if (result?.conflict || row?.path !== name || entryKey(row) !== key) return;
    this.store.setFile({ ...row, volume });
  }
  // A proposal whose lost reply the device never saw must not conflict with that device's own edits.
  ownProposalAtBase(volume, name, old, base, device) {
    return (
      device.role === "replica" &&
      old?.path === name &&
      !old.directory &&
      base < old.rev &&
      !(this.store.caseAlias(volume, name)?.rev > base) &&
      this.store.db
        .prepare(
          "SELECT 1 FROM accepted_proposals WHERE revision=? AND volume=? AND device=? AND base=? LIMIT 1",
        )
        .get(old.rev, volume, device.id, base)
    );
  }
  noteLocal(volume, name = "") {
    const names = this.localDirty.get(volume) || new Set();
    this.localDirty.set(volume, names);
    if (names.has("")) return;
    if (name && names.size < 2048) names.add(name);
    else {
      names.clear();
      names.add("");
    }
  }
  reconcileLocal(volume = null, paths = undefined) {
    if (this.config.role !== "replica" || !this.config.hub) return Promise.resolve();
    const run = async () => {
      let folders = [];
      try {
        folders = this.store.volumes().filter((v) => v.selected && (!volume || v.id === volume));
      } catch {
        return;
      }
      for (const v of folders) {
        let scope = paths;
        if (scope === undefined) {
          const noted = this.localDirty.get(v.id);
          scope = !this.localSeen.has(v.id) || noted?.has("") ? null : [...(noted || [])];
          this.localDirty.delete(v.id);
        }
        if (scope?.length === 0) continue;
        try {
          const disk = await this.scanner.scan(v, scope, true);
          this.store.replaceLocal(v, scope, disk);
          if (scope === null) this.localSeen.add(v.id);
          for (const name of disk.unreadable?.keys() ?? []) this.noteLocal(v.id, name);
        } catch {
          if (paths === undefined) for (const name of scope ?? [""]) this.noteLocal(v.id, name);
        }
      }
    };
    this.localReconcile = (this.localReconcile || Promise.resolve()).then(run, run);
    return this.localReconcile;
  }
  cycle(options = {}) {
    return this.requestContext.run(new AbortController(), () =>
      this.runCycle(options),
    );
  }
  async runCycle({ incremental = false } = {}) {
    if (
      this.destroying ||
      this.config.destroyPending ||
      this.config.needsSetup ||
      this.config.onboarding
    )
      return;
    if (this.paused && this.pauseUntil && Date.now() >= this.pauseUntil) {
      this.setPaused(false);
    }
    if (this.paused) {
      await this.reconcileLocal();
      if (!this.hubUnavailable) await this.reportMachine();
      else
        void this.requestContext
          .exit(() => this.reportMachine(true, AbortSignal.timeout(3000)))
          .then(() => this.videoDownloads?.wake());
      void this.flushPositions();
      void this.videoDownloads?.wake();
      return;
    }
    if (this.config.role === "hub" && !this.store.volumes().length) {
      this.phase = "needs-folder";
      return;
    }
    if (this.config.role !== "hub" && !this.config.hub) {
      this.phase = "unlinked";
      return;
    }
    this.phase =
      this.config.role === "hub" ||
      this.hubVerified === hubIdentity(this.config.hub)
        ? "syncing"
        : "checking";
    const abort = this.requestContext.getStore();
    this.syncAbort = abort;
    this.cycleAborts.add(abort);
    if (!this.hubUnavailable) this.error = null;
    try {
      if (!this.lastCleanup || Date.now() - this.lastCleanup > 3600000)
        await this.locked(() => {
          cleanupTransfers(this.store);
          if (this.config.role === "hub") applyFolderRetention(this.store);
          this.lastCleanup = Date.now();
        });
      const s = this.store;
      const folderErrors = [];
      let deviceWide = false;
      if (this.config.role === "replica")
        for (const v of s.volumes().filter((v) => v.selected))
          try {
            s.recover(v.id);
          } catch {
            /* The folder pass below reports recovery failures. */
          }
      if (this.config.role === "hub") {
        await this.locked(() => {
          for (const v of s.volumes())
            try {
              const policy = this.policyKey(v);
              if (this.work.state(v.id).policy !== policy) {
                s.forgetExcluded(v.id);
                this.work.policy(v.id, policy);
              }
            } catch {
              /* The folder scan reports an unreadable or invalid policy. */
            }
        });
        await this.scanHub(undefined, { incremental });
      } else if (this.config.hub) {
        const catalog = await this.metadata("/v1/catalog");
        if (!this.config.hub) {
          this.error = ACCESS_LOST;
          fail(ACCESS_LOST, 401);
        }
        this.hubListsRetained = catalog.retainedRevisions === true;
        this.hubDates = datesFeed(catalog);
        this.hubUnavailable = false;
        this.hubVerified = hubIdentity(this.config.hub);
        this.phase = "syncing";
        this.error = null;
        if (
          !catalog.directories ||
          !catalog.changes ||
          !catalog.pathTransitions
        )
          fail(
            "Hub does not support the current synchronization protocol",
            412,
          );
        if (catalog.id !== this.config.hub.id)
          fail("Hub identity changed; reconnect explicitly", 409);
        const hubHistory =
          this.config.role === "replica" &&
          typeof catalog.history?.epoch === "string" &&
          Number.isSafeInteger(catalog.history.head)
            ? catalog.history
            : null;
        this.config.hub.name = catalog.name;
        this.config.hub.deviceId =
          typeof catalog.device === "string" ? catalog.device : null;
        this.config.hubDevices = Array.isArray(catalog.devices)
          ? catalog.devices
              .filter(
                (d) => typeof d?.id === "string" && typeof d.name === "string",
              )
              .slice(0, 200)
              .map(({ id, name }) => ({ id, name: name.slice(0, 100) }))
          : [];
        if (this.config.role === "replica")
          for (const v of catalog.volumes) {
            const local = s.volumes().find((row) => row.id === v.id && row.path);
            // Until the hub has every fingerprint its index mixes both kinds of hash, so the folder keeps its old kind and waits.
            if (local && v.fingerprinting) v.video = s.videoFolder(v.id);
            else if (local && !!v.video !== s.videoFolder(v.id)) {
              const prefix = `${local.path}${path.sep}`.replace(/[!%_]/g, (c) => `!${c}`);
              s.db.prepare("DELETE FROM scan_cache WHERE path LIKE ? ESCAPE '!'").run(`${prefix}%`);
              this.work.mark(v.id);
            }
          }
        this.config.catalog = catalog.volumes.map((v) =>
          this.catalogEntry(v),
        );
        this.store.saveConfig();
        if (this.config.role === "replica")
          this.videoDownloads?.pruneCatalog(catalog.volumes);
        if (this.config.role === "backup")
          for (const v of catalog.volumes) this.registerBackupVolume(v);
        for (const remote of catalog.volumes)
          s.db
            .prepare("UPDATE volumes SET name=? WHERE id=?")
            .run(remote.name, remote.id);
        const activeIds = new Set(catalog.volumes.map((v) => v.id));
        if (this.config.role === "replica") {
          for (const local of s.volumes()) {
            if (!activeIds.has(local.id)) {
              s.forgetVolume(local.id);
              this.folderStates.delete(local.id);
            }
          }
        }
        // A backup engine never scans or proposes, whatever an older layout left selected.
        const turns = s
          .volumes()
          .filter(
            (v) =>
              this.config.role !== "backup" &&
              v.selected &&
              activeIds.has(v.id),
          );
        this.fingerprinting = new Set(catalog.volumes.filter((v) => v.fingerprinting).map((v) => v.id));
        const outages = new Map();
        for (let turn = 0; turn < turns.length; turn++) {
          const v = turns[turn];
          const waiting = incremental && this.folderBackoff.waiting(v.id);
          if (waiting) {
            folderErrors.push(`${v.name}: ${waiting.message}`);
            continue;
          }
          if (this.fingerprinting.has(v.id)) {
            const { error } = catalog.volumes.find((row) => row.id === v.id).fingerprinting;
            this.folderStates.set(v.id, { state: error ? "error" : "pending", ...(error && { error }), lastCompleted: v.last_sync });
            if (error) folderErrors.push(`${v.name}: ${error}`);
            continue;
          }
          const outage = outages.get(v.id);
          const before = this.folderStates.get(v.id);
          if (outage) {
            await new Promise((resolve) => setTimeout(resolve, Math.max(0, outage.until - Date.now())));
            if (abort.signal.aborted) throw abort.signal.reason;
            if (!s.volume(v.id)?.selected) continue;
          }
          try {
            this.folderStates.set(v.id, {
              state: "syncing",
              lastCompleted: v.last_sync,
            });
            this.progress = { volume: v.id, path: null };
            const issues = [];
            const space = new SpaceShortfall();
            const blocked = new Map();
            const isolate = (name, error) => {
              if (
                error.syncInterrupted ||
                error.hubUnavailable ||
                abort.signal.aborted
              )
                throw error;
              issues.push(`${name}: ${error.message}`);
              space.fail(name, error);
            };
            const remote = (name, error) => {
              if (
                name === IGNORE_FILE ||
                !error.status ||
                [401, 403, 412].includes(error.status)
              )
                throw error;
              isolate(name, error);
              blocked.set(name.toLowerCase(), name);
            };
            const awaited = new Map();
            // Indexing a row the hub has not published would make its older published row look like a hub that went back.
            const acknowledge = (result, name, key) => {
              if (result?.unpublished)
                awaited.set(name.toLowerCase(), { name, rev: result.row.rev });
              else this.recordAccepted(result, v.id, name, key);
            };
            const recovered = new Map();
            try {
              s.recover(v.id);
            } catch (error) {
              if (!error.failures) throw error;
              for (const failure of error.failures) {
                recovered.set(failure.path, failure.rev);
                isolate(failure.path, failure.error);
              }
            }
            if (catalog.volumes.find((row) => row.id === v.id)?.policyError)
              fail(
                catalog.volumes.find((row) => row.id === v.id)?.policyError,
                409,
              );
            if (hubHistory) {
              const seen = this.work.state(v.id);
              if (
                (seen.epoch && seen.epoch !== hubHistory.epoch) ||
                seen.cursor > hubHistory.head
              )
                this.historyWentBack(v);
            }
            await this.syncIgnore(v);
            const policy = this.policyKey(v);
            if (this.work.state(v.id).policy !== policy) {
              s.forgetExcluded(v.id);
              this.work.mark(v.id);
              this.work.cursor(v.id, 0);
            }
            const datesSent = this.hubDates || 0;
            const backfillDates = this.work.state(v.id).dates < datesSent;
            // A marked folder reads the feed from the start; its saved cursor stays, so a file that is skipped never repeats the walk.
            if (backfillDates) this.work.mark(v.id);
            const plan = this.work.plan(v, incremental);
            const disk =
              plan.paths?.length === 0
                ? new Map()
                : await this.scanner.scan(v, plan.paths, true);
            const unreadable = new Map(disk.unreadable);
            await this.repairDamaged(v, disk, unreadable);
            const unread = () => [...unreadable.keys()];
            let unreadablePath = within(unreadable.keys());
            const known = new Map(
              s.rowsInScope(v.id, plan.paths).map((r) => [r.path, r]),
            );
            if (!v.last_sync) await this.setAsideStale(v, disk, known);
            const diskNames = new Set(
              [...disk.keys()].map((name) => name.toLowerCase()),
            );
            await this.adoptFingerprints(v, disk, known);
            const changed = [...disk]
              .sort(([a], [b]) =>
                a === IGNORE_FILE ? -1 : b === IGNORE_FILE ? 1 : 0,
              )
              .filter(([name, item]) => {
                const old = known.get(name);
                if (
                  item.directory &&
                  old?.deleted &&
                  old.directory &&
                  this.unmanagedDirectory(v, name, disk)
                )
                  return false;
                return !old || old.deleted || entryKey(old) !== entryKey(item);
              });
            const changedFiles = changed.filter(([, item]) => !item.directory);
            let proposed = false;
            Object.assign(this.progress, {
              stage: "upload",
              filesDone: 0,
              filesTotal: changedFiles.length,
              sizeDone: 0,
              sizeTotal: changedFiles.reduce(
                (sum, [, item]) => sum + (item.size || 0),
                0,
              ),
            });
            const missing = [...known.values()].filter(
              (row) =>
                !row.deleted &&
                covers(plan.paths, row.path) &&
                !s.excluded(v.id, row.path, row.directory) &&
                !disk.has(row.path) &&
                !diskNames.has(row.path.toLowerCase()) &&
                !unreadablePath(row.path) &&
                s.goneFromScope(v, plan.paths, row.path),
            );
            const held = this.holdDeletions(
              v,
              missing,
              disk,
              (name) => disk.has(name) || diskNames.has(name.toLowerCase()),
              plan.paths,
              (name, directory) => s.excluded(v.id, name, directory),
            );
            for (const row of missing.sort((a, b) =>
              b.path.localeCompare(a.path),
            ))
              if (!held(row.path)) {
                try {
                  acknowledge(
                    await this.json("/v1/propose", {
                      volume: v.id,
                      path: row.path,
                      base: row.rev,
                      hash: null,
                      checked: true,
                    }),
                    row.path,
                    null,
                  );
                } catch (error) {
                  remote(row.path, error);
                }
                proposed = true;
              }
            for (let cursor = 0; cursor < changed.length;) {
              this.checkSyncInterrupted();
              // Keep policy, directories and empty files ordered. Only stage file bytes concurrently.
              const batch = [changed[cursor++]];
              const parallel = ([name, item]) =>
                name !== IGNORE_FILE && item.hash && item.size > 0;
              if (parallel(batch[0]))
                while (
                  batch.length < 3 &&
                  cursor < changed.length &&
                  parallel(changed[cursor])
                )
                  batch.push(changed[cursor++]);
              const pending = batch.filter(([name, item]) => {
                if (s.excluded(v.id, name, item.directory)) return false;
                const old = s.pathHead(v.id, name);
                return (
                  !old ||
                  old.path !== name ||
                  old.deleted ||
                  entryKey(old) !== entryKey(item)
                );
              });
              const uploads = new Map();
              for (const [name, item] of pending)
                if (item.hash && !uploads.has(item.hash))
                  uploads.set(item.hash, { name, size: item.size, done: 0, staged: false });
              const update = () => {
                Object.assign(this.progress, {
                  direction: "upload",
                  path: pending.length === 1 ? pending[0][0] : null,
                  bytesDone: [...uploads.values()].reduce(
                    (sum, item) => sum + item.done,
                    0,
                  ),
                  bytesTotal: [...uploads.values()].reduce(
                    (sum, item) => sum + item.size,
                    0,
                  ),
                });
              };
              update();
              const later = new Set();
              try {
                const results = await Promise.allSettled(
                  [...uploads].map(([hash, item]) =>
                    this.upload(
                      hash,
                      item.size,
                      () => (item.staged = s.stage(v, item.name, hash)),
                      (done) => {
                        item.done = done;
                        update();
                      },
                    ),
                  ),
                );
                const failedHashes = new Set();
                const freed = [...uploads.values()].some((item) => item.staged);
                [...uploads].forEach(([hash, item], index) => {
                  if (results[index].status !== "rejected") return;
                  // Staged objects are released after this batch, so a file that found no room beside them gets another turn.
                  if (freed && results[index].reason?.status === 507 && !item.staged) {
                    later.add(hash);
                    return;
                  }
                  remote(item.name, results[index].reason);
                  failedHashes.add(hash);
                });
                for (const [name, item] of pending) {
                  this.checkSyncInterrupted();
                  if (later.has(item.hash)) continue;
                  if (failedHashes.has(item.hash)) {
                    blocked.set(name.toLowerCase(), name);
                    continue;
                  }
                  const old = s.pathHead(v.id, name);
                  const modified =
                    item.hash && mediaKind(name)
                      ? fileDate(s.filePath(v, name))
                      : null;
                  if (modified) s.rememberFileDate(item.hash, modified);
                  try {
                    acknowledge(
                      await this.json("/v1/propose", {
                        volume: v.id,
                        path: name,
                        base: old?.rev ?? 0,
                        ...item,
                        ...(modified && { modified }),
                      }),
                      name,
                      entryKey(item),
                    );
                  } catch (error) {
                    remote(name, error);
                  }
                  proposed = true;
                }
              } finally {
                for (const [hash, item] of uploads)
                  if (item.staged) s.releaseObject(hash);
              }
              changed.splice(cursor, 0, ...batch.filter(([, item]) => later.has(item.hash)));
              for (const [, item] of batch)
                if (!item.directory && !later.has(item.hash)) this.countProgress(item.size);
            }
            Object.assign(this.progress, {
              stage: "receive",
              filesDone: 0,
              filesTotal: null,
              sizeDone: 0,
              sizeTotal: 0,
              path: null,
              bytesDone: 0,
              bytesTotal: 0,
            });
            this.checkSyncInterrupted();
            const useChanges = incremental;
            const listed =
              !useChanges &&
              (proposed
                ? (await this.json("/v1/catalog")).volumes
                : this.config.catalog
              )?.find((row) => row.id === v.id);
            if (Number.isSafeInteger(listed?.files))
              Object.assign(this.progress, {
                filesTotal: listed.files,
                sizeTotal: listed.bytes || 0,
              });
            let cursor = plan.full ? 0 : this.work.state(v.id).cursor;
            let through, snapshotThrough;
            if (!useChanges)
              try {
                snapshotThrough = (
                  await this.metadata(
                    `/v1/changes?volume=${encodeURIComponent(v.id)}&after=${this.work.state(v.id).cursor}`,
                  )
                ).through;
              } catch (e) {
                if (e.status !== 409) throw e;
                this.work.cursor(v.id, 0);
              }
            let skipped = false;
            const apply = (row, expected) => {
              s.queue(row, expected);
              try {
                s.materialize(row, expected);
              } catch (error) {
                isolate(row.path, error);
              }
            };
            const directoryDeletes = [];
            const deferredFiles = [];
            const written = new Set();
            let page,
              session,
              after = "";
            try {
              do {
                try {
                  page = useChanges
                    ? await this.metadata(
                        `/v1/changes?volume=${encodeURIComponent(v.id)}&after=${cursor}${through === undefined ? "" : `&through=${through}`}`,
                      )
                    : await this.json(
                        `/v1/snapshot?volume=${encodeURIComponent(v.id)}&limit=500${session ? `&session=${encodeURIComponent(session)}&after=${encodeURIComponent(after)}` : ""}`,
                      );
                } catch (e) {
                  if (useChanges && /409/.test(e.message)) {
                    this.work.cursor(v.id, 0);
                    this.work.mark(v.id);
                  }
                  throw e;
                }
                session = page.session;
                if (useChanges) {
                  through = page.through;
                  cursor = page.next ?? through;
                }
                if (page.files.length) this.activity++;
                // A missed local event must never let a remote change overwrite an unsubmitted edit.
                if (plan.paths !== null) {
                  const paths = page.files
                    .filter(
                      (r) =>
                        !s.excluded(v.id, r.path) &&
                        !coversExactly(plan.paths, r.path) &&
                        !diskNames.has(r.path.toLowerCase()),
                    )
                    .map((r) => r.path);
                  const incomingDisk = paths.length
                    ? await this.scanner.scan(v, paths, true)
                    : new Map();
                  for (const [name, reason] of incomingDisk.unreadable ?? [])
                    unreadable.set(name, reason);
                  unreadablePath = within(unreadable.keys());
                  for (const name of paths) {
                    if (unreadablePath(name) || held(name)) continue;
                    const local = incomingDisk.get(name),
                      known = s.current(v.id, name);
                    if (entryKey(local) !== entryKey(known)) {
                      this.work.mark(v.id, name);
                      throw Object.assign(
                        new Error("Local edits need synchronization"),
                        { syncInterrupted: true },
                      );
                    }
                    if (local) disk.set(name, local);
                  }
                }
                after = page.next;
                // Do not merge with the apply loop: a contradiction must stop the page before any row lands.
                if (this.config.role === "replica")
                  for (const row of page.files) {
                    // syncIgnore indexes the hub's latest policy revision, which may be ahead of this row while the hub's own write is pending.
                    if (row.path === IGNORE_FILE) continue;
                    const indexed = s.current(v.id, row.path);
                    if (indexed && contradicts(indexed, row)) this.historyWentBack(v);
                  }
                for (const row of page.files) {
                  this.checkSyncInterrupted();
                  if (row.rev < awaited.get(row.path.toLowerCase())?.rev)
                    continue;
                  if (
                    useChanges &&
                    row.path === IGNORE_FILE &&
                    !row.deleted &&
                    row.hash !== digest(readIgnore(v.path))
                  ) {
                    this.work.mark(v.id);
                    throw Object.assign(
                      new Error("Exclusions changed during synchronization"),
                      { syncInterrupted: true },
                    );
                  }
                  if (s.excluded(v.id, row.path, row.directory)) continue;
                  if (
                    blocked.has(row.path.toLowerCase()) ||
                    unreadablePath(row.path) ||
                    held(row.path)
                  ) {
                    skipped = true;
                    continue;
                  }
                  this.progress.path = row.path;
                  Object.assign(this.progress, {
                    direction: "download",
                    bytesDone: 0,
                    bytesTotal: 0,
                  });
                  if (recovered.has(row.path) && recovered.get(row.path) !== row.rev) space.forget(row.path);
                  const local = disk.get(row.path);
                  if (row.modified && !row.deleted)
                    s.rememberFileDate(row.hash, row.modified);
                  if (row.added && !row.deleted)
                    s.rememberAddedDate(v.id, row.path, row.hash, row.added);
                  const current =
                    (row.deleted && !local) ||
                    (!row.deleted && entryKey(local) === entryKey(row));
                  if (row.hash && !row.deleted && !current)
                    try {
                      await this.download(row.hash, row.size);
                    } catch (error) {
                      if (error.status === 507 && typeof error.location === "string")
                        space.add(row.path, [
                          [error.location, error.bytes],
                          [path.dirname(path.join(v.path, row.path)), row.size],
                        ]);
                      isolate(row.path, error);
                      skipped = true;
                      continue;
                    }
                  if (row.directory && row.deleted) {
                    directoryDeletes.push(row);
                    continue;
                  }
                  const target = path.join(v.path, row.path);
                  if (
                    !row.deleted &&
                    !row.directory &&
                    fs.existsSync(target) &&
                    fs.lstatSync(target).isDirectory()
                  ) {
                    deferredFiles.push(row);
                    continue;
                  }
                  this.checkSyncInterrupted();
                  if (current) {
                    const indexed = s.current(v.id, row.path);
                    if (
                      !indexed ||
                      indexed.rev !== row.rev ||
                      indexed.hash !== row.hash ||
                      indexed.deleted !== row.deleted ||
                      indexed.size !== row.size ||
                      indexed.directory !== row.directory ||
                      (row.created && indexed.created !== row.created)
                    )
                      s.setFile(row);
                  } else {
                    apply(
                      row,
                      local?.hash ??
                        (row.deleted
                          ? undefined
                          : disk.get(s.caseAlias(v.id, row.path)?.path ?? "")
                              ?.hash),
                    );
                    if (row.hash && !row.deleted) written.add(row.hash);
                  }
                  if (!row.directory && !row.deleted)
                    this.countProgress(row.size);
                }
                // Identical files in one page share a single download.
                for (const hash of written)
                  if (!deferredFiles.some((row) => row.hash === hash))
                    s.releaseObject(hash);
                written.clear();
              } while (after);
              for (const row of directoryDeletes.sort((a, b) =>
                b.path.localeCompare(a.path),
              ))
                apply(row);
              for (const row of deferredFiles) {
                apply(row);
                this.countProgress(row.size);
              }
            } finally {
              if (session) await this.releaseSnapshot(session);
            }
            if (!skipped && (useChanges ? through : snapshotThrough) !== undefined)
              this.work.cursor(v.id, useChanges ? through : snapshotThrough);
            if (backfillDates) this.work.dates(v.id, datesSent);
            this.work.complete(v, plan);
            if (hubHistory) this.work.epoch(v.id, hubHistory.epoch);
            if (plan.acknowledge) s.clearLocal(v.id, plan.paths);
            if (awaited.size)
              await this.reconcileLocal(
                v.id,
                [...awaited.values()].map((held) => held.name),
              );
            for (const name of blocked.values()) this.work.retry(v.id, name);
            for (const name of unread()) this.work.retry(v.id, name);
            this.work.policy(v.id, policy);
            const troubled = issues.length || unreadable.size;
            if (!troubled)
              s.db
                .prepare("UPDATE volumes SET last_sync=? WHERE id=?")
                .run(new Date().toISOString(), v.id);
            this.folderStates.set(
              v.id,
              troubled
                ? {
                    state: "error",
                    error: [unreadIssue(unreadable), issues.length && `Could not sync ${fileCount(issues.length)}: ${issues.slice(0, 3).join("; ")}`]
                      .filter(Boolean)
                      .join("; "),
                    lastCompleted: v.last_sync,
                    ...space.needed(),
                  }
                : {
                    state: "synced",
                    lastCompleted: new Date().toISOString(),
                  },
            );
            if (troubled)
              folderErrors.push(`${v.name}: ${this.folderStates.get(v.id).error}`);
            this.folderBackoff.succeeded(v.id);
            const marker = this.config.catalog?.find(
              (folder) => folder.id === v.id,
            );
            if (marker?.gallery) this.gallery?.prepare(v.id);
            if (marker?.music) this.music?.prepare(v.id);
          } catch (failure) {
            if (abort.signal.aborted)
              throw abort.signal.reason;
            if (failure.syncInterrupted || !this.config.hub) throw failure;
            if (failure.hubUnavailable && !(await this.hubStillAnswers())) throw failure;
            if (abort.signal.aborted) throw abort.signal.reason;
            const tries = (outage?.tries || 0) + 1;
            if (failure.hubUnavailable && tries < FOLDER_OUTAGE_TRIES) {
              outages.set(v.id, {
                tries,
                issue: outage ? outage.issue : before?.state === "error" ? before.error : null,
                until: Date.now() + (this.outageWaitMs ?? FOLDER_OUTAGE_WAIT_MS) * 2 ** (tries - 1),
              });
              this.folderStates.set(v.id, { state: "pending", lastCompleted: v.last_sync });
              turns.push(v);
              continue;
            }
            const e = failure.hubUnavailable
              ? new Error((outage ? outage.issue : before?.state === "error" && before.error) || FOLDER_OUTAGE)
              : failure;
            this.folderStates.set(v.id, {
              state: "error",
              error: e.message,
              lastCompleted: v.last_sync,
              ...neededSpace(e),
            });
            if (!this.folderBackoff.failed(v.id, e)) deviceWide = true;
            folderErrors.push(`${v.name}: ${e.message}`);
          }
        }
        if (this.config.role === "backup") {
          const failed = new Map();
          if (!this.backupAcknowledged) {
            await this.json("/v1/backup-ack", { enabled: true, revision: 0 });
            this.backupAcknowledged = true;
          }
          if (!this.scrubbedAt || Date.now() - this.scrubbedAt > 3600000) {
            this.scrubbedAt = Date.now();
            if ((await this.scrubBackup()).length)
              await this.json("/v1/backup-ack", {
                enabled: true,
                revision: 0,
                hold: this.heldRevision(new Set(s.volumes().map((v) => v.id))),
              });
            for (const damaged of s.db.prepare("SELECT row FROM backup_damaged ORDER BY rev").all())
              await this.copyBackupRow(JSON.parse(damaged.row), failed);
          }
          let after = s.db
              .prepare(
                "SELECT MAX(COALESCE((SELECT MAX(rev) FROM backup_history),0),COALESCE((SELECT MAX(rev) FROM backup_damaged),0)) AS n",
              )
              .get().n,
            through,
            page;
          do {
            page = await this.json(
              `/v1/archive?limit=500&after=${after}${through !== undefined ? `&through=${through}` : ""}`,
            );
            through = page.through;
            for (const v of page.volumes || []) this.registerBackupVolume(v);
            for (const row of page.revisions) {
              this.progress = {
                stage: "history",
                filesDone:
                  (this.progress?.stage === "history"
                    ? this.progress.filesDone
                    : 0) + 1,
              };
              await this.copyBackupRow(row, failed);
            }
            after = page.next;
          } while (after);
          const listed = new Set((page.volumes || []).map((v) => v.id));
          const damaged = this.heldRevision(listed);
          if (through !== undefined)
            await this.json("/v1/backup-ack", {
              enabled: true,
              revision: damaged === null ? through : Math.min(through, damaged - 1),
              hold: damaged,
            });
          await this.pruneBackup(listed, through);
          this.damage = this.damagedMessage();
        }
      }
      if (this.config.role === "replica" && this.config.backup?.enabled) {
        let backup;
        try {
          backup = this.openBackup();
          this.backupRunning = true;
          await backup.cycle();
          this.config.backup.lastSync = backup.lastSync;
          this.config.backup.revisions = backup.store.backupRevisions();
          this.config.backup.folders = backup.store.volumes().length;
          this.config.backup.contentBytes = Number(
            backup.store.db
              .prepare(
                `
            SELECT COALESCE(SUM(size), 0) AS bytes FROM (
              SELECT json_extract(row, '$.hash') AS hash,
                     MAX(json_extract(row, '$.size')) AS size
              FROM backup_history
              WHERE json_extract(row, '$.hash') IS NOT NULL
              GROUP BY json_extract(row, '$.hash')
            )
          `,
              )
              .get().bytes,
          );
          this.store.saveConfig();
          this.backupError = null;
          this.backupWaiting = false;
        } catch (e) {
          if (abort.signal.aborted) throw abort.signal.reason;
          const offline = Boolean(e.hubUnavailable || backup?.hubUnavailable);
          this.backupWaiting = offline;
          this.backupError = offline ? null : e.message;
        } finally {
          this.backupRunning = false;
        }
      }
      if (folderErrors.length) {
        this.progress = null;
        throw Object.assign(new Error(folderErrors.join("; ")), {
          status: 409,
          folderOnly: !deviceWide,
        });
      }
      await warmHistory(this);
      this.warmViews?.();
      if (
        !s
          .volumes()
          .some(
            (v) => v.selected && this.folderStates.get(v.id)?.state === "error",
          )
      )
        this.lastSync = new Date().toISOString();
      this.phase = "idle";
      this.progress = null;
    } catch (e) {
      if (abort.signal.aborted) e = abort.signal.reason;
      if (this.config.role === "replica" && !this.config.hub) return;
      if (e.syncInterrupted) {
        if (this.progress?.volume)
          this.folderStates.set(this.progress.volume, { state: "pending", lastCompleted: this.store.volume(this.progress.volume)?.last_sync });
        this.progress = null;
        this.phase = "idle";
        if (!this.hubUnavailable) this.error = null;
        return;
      }
      await this.reconcileLocal();
      if (this.progress?.volume && !e.hubUnavailable)
        this.folderStates.set(this.progress.volume, {
          state: "error",
          error: e.message,
          ...neededSpace(e),
        });
      if (e.hubUnavailable && this.progress?.volume)
        this.folderStates.set(this.progress.volume, {
          state: "pending",
          lastCompleted: this.store.volume(this.progress.volume).last_sync,
        });
      this.progress = null;
      this.phase = "error";
      this.error = e.hubUnavailable ? HUB_UNAVAILABLE : e.message;
      throw e;
    } finally {
      for (const [id, state] of this.folderStates) {
        if (["syncing", "scanning"].includes(state.state))
          this.folderStates.set(id, {
            state: "pending",
            lastCompleted: state.lastCompleted,
          });
      }
      try {
        await releaseReplicaObjects(this.store);
      } catch {
        /* A locked or vanished object is retried after the next cycle. */
      }
      if (!abort.signal.aborted && !this.hubUnavailable)
        await this.reportMachine();
      void this.flushPositions();
      void this.videoDownloads?.wake();
      this.cycleAborts.delete(abort);
      if (this.syncAbort === abort) this.syncAbort = null;
    }
  }
  registerBackupVolume(v) {
    this.store.db
      .prepare(
        "INSERT OR IGNORE INTO volumes(id,name,path,selected) VALUES(?,?,?,0)",
      )
      .run(v.id, v.name, path.join(this.config.root, v.id));
  }
  async copyBackupRow(row, failed) {
    const s = this.store;
    const setAside = (missing) =>
      s.db
        .prepare(
          "INSERT INTO backup_damaged(rev,row,hash,missing,attempts) VALUES(?,?,?,?,1) ON CONFLICT(rev) DO UPDATE SET row=excluded.row,hash=excluded.hash,missing=excluded.missing,attempts=attempts+1",
        )
        .run(row.rev, JSON.stringify(row), row.hash, missing ? 1 : 0);
    if (row.hash && failed.has(row.hash)) return setAside(failed.get(row.hash));
    try {
      if (row.hash) await this.download(row.hash, row.size);
    } catch (error) {
      if (error.message !== INTEGRITY_FAILED && error.status !== 404) throw error;
      failed.set(row.hash, error.status === 404);
      return setAside(error.status === 404);
    }
    s.db.prepare("INSERT OR REPLACE INTO backup_history(rev,row) VALUES(?,?)").run(row.rev, JSON.stringify(row));
    s.db.prepare("DELETE FROM backup_damaged WHERE rev=?").run(row.rev);
  }
  heldRevision(listed) {
    return (
      this.store.db
        .prepare("SELECT rev,row FROM backup_damaged WHERE missing=0 AND attempts<? ORDER BY rev")
        .all(HOLD_ATTEMPTS)
        .find((r) => listed.has(JSON.parse(r.row).volume))?.rev ?? null
    );
  }
  async scrubBackup(limit = 256, bytes = 1024 ** 3) {
    const s = this.store;
    const rows = s.db
      .prepare(
        "SELECT rev,row FROM backup_history WHERE rev>? AND json_extract(row,'$.hash') IS NOT NULL ORDER BY rev LIMIT ?",
      )
      .all(this.scrubAfter || 0, limit);
    const checked = new Set(),
      found = [];
    let read = 0,
      last = 0,
      stopped = false;
    for (const { rev, row } of rows) {
      if (this.syncAbort?.signal.aborted || read >= bytes) {
        stopped = true;
        break;
      }
      last = rev;
      const { hash, size } = JSON.parse(row);
      if (checked.has(hash)) continue;
      checked.add(hash);
      const file = s.blob(hash);
      read += size || 0;
      if (fs.existsSync(file) && (await fingerprintMatches(file, hash).catch(() => false))) continue;
      found.push(hash);
      const held = s.db
        .prepare("SELECT rev,row FROM backup_history WHERE json_extract(row,'$.hash')=?")
        .all(hash);
      s.db.exec("BEGIN IMMEDIATE");
      try {
        for (const entry of held) {
          s.db
            .prepare("INSERT OR REPLACE INTO backup_damaged(rev,row,hash,missing) VALUES(?,?,?,0)")
            .run(entry.rev, entry.row, hash);
          s.db.prepare("DELETE FROM backup_history WHERE rev=?").run(entry.rev);
        }
        s.db.exec("COMMIT");
      } catch (error) {
        s.db.exec("ROLLBACK");
        throw error;
      }
    }
    this.scrubAfter = stopped || rows.length === limit ? last || this.scrubAfter || 0 : 0;
    this.damage = this.damagedMessage();
    return found;
  }
  damagedMessage() {
    const rows = this.store.db
      .prepare(
        "SELECT hash,MAX(missing) AS missing FROM backup_damaged WHERE hash IS NOT NULL GROUP BY hash ORDER BY hash",
      )
      .all();
    const named = (list) =>
      `${list.slice(0, 3).map((row) => row.hash.slice(0, 12)).join(", ")}${list.length > 3 ? ", …" : ""}`;
    const count = (n) => (n === 1 ? "1 backed-up object" : `${n} backed-up objects`);
    const damaged = rows.filter((row) => !row.missing),
      missing = rows.filter((row) => row.missing);
    const parts = [];
    if (damaged.length)
      parts.push(`${count(damaged.length)} failed verification (${named(damaged)}); Arca downloads ${damaged.length === 1 ? "it" : "them"} again from the hub every hour.`);
    if (missing.length)
      parts.push(`${count(missing.length)} ${missing.length === 1 ? "is" : "are"} no longer on the hub (${named(missing)}).`);
    return parts.join(" ") || null;
  }
  // Mirrors the hub's retention: drop what the hub pruned, but keep deleted shares and never empty a folder.
  async pruneBackup(listed, through) {
    if (
      !this.hubListsRetained ||
      !Number.isSafeInteger(through) ||
      Date.now() - (this.prunedAt || 0) < 6 * 3600000
    )
      return;
    this.prunedAt = Date.now();
    const s = this.store;
    const retained = new Set();
    let after = 0, ahead = false;
    while (true) {
      const page = await this.json(`/v1/archive?retained=1&after=${after}`);
      if (!Array.isArray(page.revs)) return;
      for (const rev of page.revs) {
        if (rev > through) ahead = true;
        retained.add(rev);
      }
      if (!page.next) break;
      after = page.next;
    }
    const damaged = s.db.prepare("SELECT rev,row,missing FROM backup_damaged").all();
    if (after || damaged.length) {
      // A share can leave the archive between pages or before a damage marker is cleared.
      const { volumes } = await this.json("/v1/catalog");
      listed = new Set(volumes.filter((v) => !v.video && listed.has(v.id)).map((v) => v.id));
    }
    const key = (row) => JSON.stringify([row.volume, row.path]);
    const waiting = new Set(damaged.filter((r) => retained.has(r.rev)).map((r) => key(JSON.parse(r.row))));
    const protectedPaths = new Set();
    const covered = new Set();
    const candidates = [];
    for (const { rev, row } of s.db.prepare("SELECT rev,row FROM backup_history ORDER BY rev DESC").iterate()) {
      const entry = JSON.parse(row);
      if (!listed.has(entry.volume)) continue;
      if (retained.has(rev)) covered.add(entry.volume);
      // Retained IDs beyond the archive could replace any path. Keep its newest verified row, even a deletion.
      if (ahead || waiting.size) {
        const id = key(entry);
        if ((ahead || waiting.has(id)) && !protectedPaths.has(id)) {
          protectedPaths.add(id);
          continue;
        }
      }
      if (!retained.has(rev)) candidates.push({ rev, volume: entry.volume });
    }
    const remove = candidates.filter((r) => covered.has(r.volume));
    if (remove.length) {
      s.db.exec("BEGIN IMMEDIATE");
      try {
        const drop = s.db.prepare("DELETE FROM backup_history WHERE rev=?");
        for (const r of remove) drop.run(r.rev);
        s.db.exec("COMMIT");
      } catch (e) {
        s.db.exec("ROLLBACK");
        throw e;
      }
    }
    for (const r of damaged) {
      const listedVolume = listed.has(JSON.parse(r.row).volume);
      if ((listedVolume && !ahead && !retained.has(r.rev)) || (!listedVolume && r.missing))
        s.db.prepare("DELETE FROM backup_damaged WHERE rev=?").run(r.rev);
    }
    const keep = new Set(
      s.db.prepare("SELECT hash FROM backup_damaged WHERE hash IS NOT NULL").all().map((r) => r.hash),
    );
    for (const r of s.db.prepare("SELECT row FROM backup_history").all()) {
      const hash = JSON.parse(r.row).hash;
      if (hash) keep.add(hash);
    }
    for (const name of await fs.promises.readdir(s.objects))
      if (/^[a-f0-9]{64}$/.test(name) && !keep.has(name))
        await fs.promises
          .rm(path.join(s.objects, name), { force: true })
          .catch(() => {});
  }
  backupProgress() {
    const progress = this.backupRunning && this.backupEngine?.progress;
    return progress?.stage === "history"
      ? { revisions: progress.filesDone ?? 0 }
      : null;
  }
  releaseSnapshot(session) {
    // Leave the interrupted cycle's context so the release is not cancelled with it.
    return this.requestContext.exit(() =>
      this.request("/v1/snapshot-release", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session }),
        signal: AbortSignal.timeout(3000),
        trackConnection: false,
      })
        .then((response) => response.body?.cancel())
        .catch(() => {}),
    );
  }
  queuedPositions() {
    return this.store.db
      .prepare("SELECT body FROM audio_outbox")
      .all()
      .map(({ body }) => {
        const row = JSON.parse(body);
        return {
          volume: row.volume,
          path: row.path,
          hash: row.hash,
          position: row.clear ? 0 : row.position,
          duration: row.clear ? 0 : row.duration,
          device: this.config.hub?.deviceId || this.config.id,
          name: this.config.name,
          updated: row.at,
        };
      })
      .filter((row) => row.duration >= RESUME_MIN_SECONDS || row.position === 0);
  }
  async audioPosition(body) {
    const row = {
      volume: body.volume,
      path: body.path,
      hash: body.hash,
      position: Number(body.position),
      duration: Number(body.duration),
      at: Date.now(),
    };
    if (!(row.duration >= RESUME_MIN_SECONDS)) return { kept: false };
    this.store.db
      .prepare("INSERT OR REPLACE INTO audio_outbox(volume,path,body) VALUES(?,?,?)")
      .run(row.volume, row.path, JSON.stringify(row));
    await this.flushPositions();
    return { kept: true };
  }
  async clearAudioPosition(body) {
    if (typeof body.volume !== "string" || typeof body.path !== "string" || typeof body.hash !== "string" || !body.hash)
      fail("Invalid audio position");
    const row = { clear: true, volume: body.volume, path: body.path, hash: body.hash, at: Date.now() };
    this.store.db
      .prepare("INSERT OR REPLACE INTO audio_outbox(volume,path,body) VALUES(?,?,?)")
      .run(row.volume, row.path, JSON.stringify(row));
    await this.flushPositions();
    return { cleared: true };
  }
  async flushPositions() {
    if (this.config.role === "hub" || !this.config.hub || this.hubUnavailable) return;
    const rows = this.store.db.prepare("SELECT volume,path,body FROM audio_outbox").all();
    for (const { volume, path, body } of rows) {
      try {
        const entry = JSON.parse(body);
        await this.json(entry.clear ? "/v1/audio-position/clear" : "/v1/audio-position", entry, {
          signal: AbortSignal.timeout(5000),
          trackConnection: false,
        });
        this.store.db
          .prepare("DELETE FROM audio_outbox WHERE volume=? AND path=? AND body=?")
          .run(volume, path, body);
      } catch (error) {
        if (!(error.status >= 400 && error.status < 500) || [401, 408, 429].includes(error.status)) return;
        this.store.db
          .prepare("DELETE FROM audio_outbox WHERE volume=? AND path=? AND body=?")
          .run(volume, path, body);
      }
    }
  }
  async reportMachine(force = false, signal = AbortSignal.timeout(10000)) {
    if (this.config.role === "hub" || !this.config.hub) return;
    if (!force && this.lastReport && Date.now() - this.lastReport < 15000)
      return;
    try {
      await this.json("/v1/machine-report", machineReport(this), { signal });
      this.lastReport = Date.now();
    } catch {
      // A failed presence report must not prevent durable file synchronization.
    }
  }
  promotionPlan() {
    if (this.config.role !== "replica")
      fail("Only a device connected to a hub can become a replacement hub", 409);
    const catalog = (this.config.catalog || []).filter((v) => !v.video);
    const localVolumes = this.store.volumes();
    const folders = catalog.map((v) => {
      const local = localVolumes.find((item) => item.id === v.id);
      const state = this.folderStates.get(v.id);
      const pending = this.store.db
        .prepare("SELECT 1 FROM pending WHERE volume=? LIMIT 1")
        .get(v.id);
      let reason = null;
      if (!local?.selected) reason = "Select a complete local copy first.";
      else if (!local.last_sync) reason = "No completed synchronization yet.";
      else if (pending) reason = "Finish pending file transfers first.";
      else if (state && state.state !== "synced")
        reason =
          state.state === "error"
            ? "Resolve this folder’s synchronization error first."
            : "Wait for this folder’s synchronization to finish.";
      else {
        try {
          if (!fs.statSync(local.path).isDirectory())
            reason = "Local folder is unavailable.";
        } catch {
          reason = "Local folder is unavailable.";
        }
      }
      return {
        ...v,
        selected: Boolean(local?.selected),
        lastSync: local?.last_sync || null,
        reason,
      };
    });
    const missing = folders.filter((v) => v.reason);
    const backupEnabled = Boolean(this.config.backup?.enabled);
    return {
      ready:
        Boolean(this.config.hub) &&
        catalog.length > 0 &&
        !missing.length &&
        !backupEnabled,
      backupEnabled,
      missing,
      catalog: folders,
      lastSync: this.lastSync,
      warning:
        "The old hub must remain stopped. This device becomes a new hub identity; other devices must reconnect. Only current local files are retained here; old hub history is not reconstructed.",
    };
  }
  async promote(confirmed) {
    const plan = this.promotionPlan();
    if (plan.backupEnabled) fail("Disable hub backup before promotion.", 409);
    if (!confirmed || !plan.ready)
      fail(
        "Confirm recovery and obtain complete copies of every known folder first",
        409,
      );
    let reachable = false;
    try {
      const r = await fetch(`${this.config.hub.url}/.well-known/arca`, {
        signal: AbortSignal.timeout(3000),
      });
      reachable = true;
      await r.body?.cancel();
    } catch {}
    if (reachable)
      fail(
        "The old hub is reachable. Stop it before promoting this device.",
        409,
      );
    this.store.recover();
    // A hub serves content from its object store, which a replica only fills for transfers.
    this.store.db.exec("DELETE FROM scan_cache");
    for (const v of this.store.volumes().filter((v) => this.store.videoFolder(v.id)))
      this.store.forgetVolume(v.id);
    const scans = [];
    for (const v of this.store.volumes().filter((v) => v.selected))
      scans.push([v, await this.scanner.scan(v, null, false, true)]);
    this.closeBackup();
    const next = {
      ...this.config,
      role: "hub",
      hub: null,
      backup: { ...this.config.backup, enabled: false },
    };
    const id = crypto.randomUUID(),
      journal = path.join(this.store.home, "promotion.json");
    const checkpoint = path.join(
      this.store.home,
      `before-promotion-${id}.sqlite`,
    );
    this.store.db.exec(`VACUUM INTO '${checkpoint.replaceAll("'", "''")}'`);
    fs.chmodSync(checkpoint, 0o600);
    atomic(journal, JSON.stringify({ id, config: next }));
    const db = this.store.db;
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(
        "DELETE FROM files; DELETE FROM local_files; DELETE FROM revisions; DELETE FROM added_dates; DELETE FROM forgotten; DELETE FROM pending; DELETE FROM proposals; DELETE FROM accepted_proposals; DELETE FROM gallery_assets; DELETE FROM gallery_members; DELETE FROM gallery_deletions; DELETE FROM devices; DELETE FROM machine_reports; DELETE FROM backup_ack; DELETE FROM pairing; DELETE FROM snapshot_files; DELETE FROM snapshot_sessions;",
      );
      const add = db.prepare(
        "INSERT INTO revisions(volume,path,hash,size,deleted,author,created,directory) VALUES(?,?,?,?,0,?,?,?)",
      );
      for (const [v, disk] of scans)
        for (const [name, item] of disk) {
          const result = add.run(
            v.id,
            name,
            item.hash,
            item.size,
            this.config.id,
            new Date().toISOString(),
            item.directory ? 1 : 0,
          );
          this.store.setFile({
            volume: v.id,
            path: name,
            ...item,
            deleted: 0,
            rev: Number(result.lastInsertRowid),
          });
        }
      db.prepare("INSERT INTO transitions(id) VALUES(?)").run(id);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    Object.assign(this.config, next);
    this.store.saveConfig();
    fs.unlinkSync(journal);
    this.error = null;
    this.phase = "idle";
    this.lastSync = new Date().toISOString();
    return {
      promoted: true,
      id: this.config.id,
      checkpoint,
      folders: scans.length,
    };
  }
  async configureBackup(enabled, location) {
    if (this.config.role !== "replica" || !this.config.hub)
      fail("Connect this device to a hub before enabling backup", 409);
    if (typeof enabled !== "boolean") fail("Choose whether backup is enabled");
    if (!enabled) {
      this.closeBackup();
      this.config.backup = { ...this.config.backup, enabled: false };
      this.store.saveConfig();
      try {
        await this.hubAction("/v1/backup-ack", { enabled: false, revision: 0 });
        this.backupError = null;
      } catch (e) {
        this.backupError =
          "Backup stopped locally; hub acknowledgement pending: " + e.message;
      }
      return this.backupState();
    }
    const destination = this.store.resolveLocation(
      location || this.config.backup?.path || "",
    );
    if (this.config.backup?.path && this.config.backup.path !== destination)
      fail(
        "Changing an existing backup location requires a separate migration",
        409,
      );
    for (const forbidden of [
      this.store.home,
      this.config.root,
      ...this.store.volumes().map((v) => v.path),
    ].filter(Boolean))
      if (overlapPath(destination, forbidden))
        fail(
          "Backup location must be outside synchronized folders and daemon state",
          409,
        );
    requirePersistentBackup(destination);
    const state = path.join(destination, "state");
    const configured = Boolean(this.config.backup?.path);
    if (!configured || !fs.existsSync(path.join(state, "config.json"))) {
      if (fs.existsSync(destination)) {
        if (
          !fs.statSync(destination).isDirectory() ||
          fs.readdirSync(destination).length
        )
          fail(
            configured
              ? `Backup data is missing from ${destination}, and the folder is not empty.`
              : "Choose a new dedicated backup directory",
            409,
          );
      } else if (configured)
        fail(
          `Backup location ${destination} is unavailable. Reconnect it and retry.`,
          409,
        );
      this.requireBackupDisk(destination);
      init(state, {
        role: "backup",
        name: `${this.config.name} backup`,
        root: path.join(state, "files"),
        port: 0,
      });
      const child = new Store(state);
      child.config.hub = { ...this.config.hub, deviceId: null };
      child.saveConfig();
      child.close();
    }
    this.config.backup = {
      ...this.config.backup,
      path: destination,
      enabled: true,
      device: String(fs.statSync(destination).dev),
    };
    this.store.saveConfig();
    try {
      await this.hubAction("/v1/backup-ack", { enabled: true, revision: 0 });
      this.backupError = null;
    } catch (e) {
      if (!e.hubUnavailable && e.status !== 503) throw e;
      this.backupError = "Backup enabled; waiting for the hub to acknowledge";
    }
    return this.backupState();
  }
  // An unmounted Linux disk leaves an empty mount point on the system disk; never start a backup there.
  requireBackupDisk(location) {
    const device = this.config.backup?.device;
    if (
      device &&
      fs.existsSync(location) &&
      String(fs.statSync(location).dev) !== device
    )
      fail(
        `The backup disk for ${location} is not mounted. Mount it and retry.`,
        409,
      );
  }
  openBackup() {
    if (this.backupEngine) return this.backupEngine;
    requirePersistentBackup(this.config.backup.path);
    this.requireBackupDisk(this.config.backup.path);
    const home = path.join(this.config.backup.path, "state");
    if (!fs.existsSync(path.join(home, "config.json")))
      fail(
        `Backup data is missing from ${this.config.backup.path}. Disable and enable backup to start a new one there.`,
        409,
      );
    if (!this.config.backup.device) {
      this.config.backup.device = String(
        fs.statSync(this.config.backup.path).dev,
      );
      this.store.saveConfig();
    }
    const lock = path.join(home, "daemon.lock");
    if (fs.existsSync(lock)) {
      const pid = Number(fs.readFileSync(lock, "utf8"));
      try {
        process.kill(pid, 0);
        fail("Backup directory is in use", 409);
      } catch (e) {
        if (e.code !== "ESRCH") throw e;
      }
      fs.unlinkSync(lock);
    }
    fs.writeFileSync(lock, String(process.pid), { flag: "wx", mode: 0o600 });
    try {
      const child = new Engine(home);
      if (
        child.config.role !== "backup" ||
        child.config.hub?.id !== this.config.hub.id
      ) {
        child.close();
        fail("Backup belongs to another hub", 409);
      }
      child.config.hub = { ...this.config.hub, deviceId: null };
      child.store.saveConfig();
      this.backupEngine = child;
      this.backupLock = lock;
      return child;
    } catch (e) {
      fs.unlinkSync(lock);
      throw e;
    }
  }
  closeBackup() {
    this.backupEngine?.close();
    this.backupEngine = null;
    const lock = this.backupLock;
    this.backupLock = null;
    if (lock) fs.rmSync(lock, { force: true });
  }
  async scanHub(volume, { incremental = false, paths } = {}) {
    const s = this.store;
    const errors = [];
    const checkpoint = () => {
      // Release the current cycle for queued destructive controls, even when
      // they target a different folder. Never commit a partial scan as deletions.
      this.checkSyncInterrupted();
    };
    let deviceWide = false;
    for (let v of s
      .volumes()
      .filter((v) => v.selected && (!volume || v.id === volume))) {
      checkpoint();
      const waiting = !volume && incremental && this.folderBackoff.waiting(v.id);
      if (waiting) {
        errors.push(`${v.name}: ${waiting.message}`);
        continue;
      }
      const scanFolder = async (attempt = 0) => {
        checkpoint();
        const selected = s.volumes().find((row) => row.id === v.id && row.selected);
        if (!selected) {
          if (attempt) this.folderStates.delete(v.id);
          return;
        }
        v = selected;
        const plan = this.work.plan(v, incremental, paths);
        if (plan.paths?.length === 0) {
          if (attempt && !plan.dropped && !this.folderIssues.has(v.id))
            this.folderStates.set(v.id, { state: "synced", lastCompleted: v.last_sync });
          if (!paths && !this.folderBackoff.waiting(v.id)) this.folderBackoff.succeeded(v.id);
          if (plan.dropped) {
            this.work.complete(v, plan);
            if (!this.folderIssues.has(v.id))
              this.folderStates.set(v.id, { state: "synced", lastCompleted: new Date().toISOString() });
          }
          return;
        }
        this.folderStates.set(v.id, {
          state: "scanning",
          lastCompleted: v.last_sync,
        });
        try {
          const issues = [];
          const space = new SpaceShortfall();
          try {
            s.recover(v.id);
          } catch (error) {
            if (!error.failures) throw error;
            for (const failure of error.failures) {
              issues.push(`${failure.path}: ${failure.error.message}`);
              space.fail(failure.path, failure.error);
            }
          }
          const disk = await this.scanner.scan(v, plan.paths, true);
          checkpoint();
          const unreadable = new Map(
            plan.paths === null
              ? []
              : [...(this.folderIssues.get(v.id)?.unreadable ?? [])].filter(
                  ([name]) => !covers(plan.paths, name),
                ),
          );
          for (const [name, reason] of disk.unreadable ?? []) unreadable.set(name, reason);
          await this.repairDamaged(v, disk, unreadable);
          const unread = [...unreadable.keys()];
          const unreadablePath = within(unread);
          const known = s.rowsInScope(v.id, plan.paths);
          const excluded = s.ignoreRules(v);
          const diskNames = new Set(
            [...disk.keys()].map((name) => name.toLowerCase()),
          );
          const missing = known.filter(
            (row) =>
              !row.deleted &&
              covers(plan.paths, row.path) &&
              !disk.has(row.path) &&
              !diskNames.has(row.path.toLowerCase()) &&
              !unreadablePath(row.path) &&
              !excluded(row.path, !!row.directory) &&
              s.unwritten(v.id, row.path)?.deleted !== 0 &&
              s.goneFromScope(v, plan.paths, row.path),
          );
          const held = this.holdDeletions(
            v,
            missing,
            disk,
            (name) => disk.has(name) || diskNames.has(name.toLowerCase()),
            plan.paths,
            (name, directory) => excluded(name, directory),
          );
          for (const row of missing.sort((a, b) => b.path.localeCompare(a.path))) {
            await new Promise((resolve) => setImmediate(resolve));
            checkpoint();
            if (!held(row.path) && s.unwritten(v.id, row.path)?.deleted !== 0)
              s.commit(v.id, row.path, null, this.config.id);
          }
          for (const [name, item] of disk) {
            // Let status and control requests run between durable file commits.
            await new Promise((resolve) => setImmediate(resolve));
            checkpoint();
            const old = s.current(v.id, name);
            if (
              item.directory &&
              old?.deleted &&
              old.directory &&
              this.unmanagedDirectory(v, name, disk)
            )
              continue;
            if (!old || old.deleted || entryKey(old) !== entryKey(item)) {
              s.commit(
                v.id,
                name,
                item,
                this.config.id,
                false,
                null,
                null,
                s.caseAlias(v.id, name)?.path,
              );
              this.activity++;
            }
          }
          this.work.complete(v, plan);
          if (plan.full && plan.acknowledge) s.fingerprinted(v.id);
          for (const name of unread) this.work.retry(v.id, name);
          const time = new Date().toISOString();
          if (!issues.length && !unread.length)
            s.db
              .prepare("UPDATE volumes SET last_sync=? WHERE id=?")
              .run(time, v.id);
          if (issues.length || unread.length) this.reportIssues(v, issues, unreadable, space);
          else {
            this.folderIssues.delete(v.id);
            this.folderStates.set(v.id, { state: "synced", lastCompleted: time });
          }
          if (!paths) this.folderBackoff.succeeded(v.id);
        } catch (e) {
          if (e.syncInterrupted) {
            this.folderStates.set(v.id, {
              state: "pending",
              lastCompleted: v.last_sync,
            });
            throw e;
          }
          if (indexBusy(e) && attempt < INDEX_BUSY_RETRIES) {
            this.folderStates.set(v.id, { state: "pending", lastCompleted: v.last_sync });
            await new Promise((resolve) => setTimeout(resolve, INDEX_BUSY_WAIT_MS * (attempt + 1)));
            return scanFolder(attempt + 1);
          }
          this.folderStates.set(v.id, {
            state: "error",
            error: e.message,
            lastCompleted: v.last_sync,
            ...neededSpace(e),
          });
          if (!this.folderBackoff.failed(v.id, e)) deviceWide = true;
          errors.push(`${v.name}: ${e.message}`);
        }
      };
      await this.folderWork(v.id, () => scanFolder());
    }
    if (errors.length)
      throw Object.assign(new Error(errors.join("; ")), {
        status: 409,
        folderOnly: !deviceWide,
      });
  }
  holdDeletions(v, missing, disk, present, scope, excluded) {
    const s = this.store;
    const dropped = [],
      waiting = new Map(),
      confirmed = new Set();
    for (const hold of s.db
      .prepare("SELECT path,rev,confirmed,device FROM deletion_holds WHERE volume=?")
      .all(v.id)) {
      const row = s.current(v.id, hold.path);
      if (
        !row ||
        row.deleted ||
        row.rev !== hold.rev ||
        excluded(row.path, !!row.directory) ||
        (!hold.device && covers(scope, row.path) && present(row.path))
      )
        dropped.push(hold.path);
      else if (hold.confirmed) confirmed.add(hold.path);
      else waiting.set(hold.path, row);
    }
    const fresh = missing.filter(
      (row) => !waiting.has(row.path) && !confirmed.has(row.path),
    );
    const wanted = new Set(fresh.filter((row) => !row.directory && row.size > 0).map((row) => row.hash));
    const arrived = new Map();
    if (wanted.size)
      for (const [name, item] of disk)
        if (item.size > 0 && wanted.has(item.hash)) {
          const old = s.current(v.id, name);
          if (!old || old.deleted || old.hash !== item.hash)
            arrived.set(item.hash, (arrived.get(item.hash) || 0) + 1);
        }
    const gone = fresh.filter((row) => {
      if (row.directory || !arrived.get(row.hash)) return true;
      arrived.set(row.hash, arrived.get(row.hash) - 1);
      return false;
    });
    const files = gone.filter((row) => !row.directory);
    const now = Date.now();
    s.db.prepare("DELETE FROM deletion_log WHERE at<?").run(now - DELETION_WINDOW_MS);
    const logged = files.length
      ? s.db
          .prepare("SELECT COALESCE(SUM(files),0) AS n FROM deletion_log WHERE volume=? AND at>=?")
          .get(v.id, now - DELETION_WINDOW_MS).n
      : 0;
    const counted = logged + files.length;
    const root = files.length ? s.deviceOf(v.path) : null,
      devices = new Map();
    const heldFiles = new Set(
      (waiting.size ||
      (counted >= MASS_DELETE_FILES &&
        counted * 4 >
          s.db
            .prepare("SELECT COUNT(*) AS n FROM files WHERE volume=? AND deleted=0 AND directory=0")
            .get(v.id).n +
            logged)
        ? files
        : files.filter((row) => s.leftDevice(v, row.path, root, devices))
      ).map((row) => row.path),
    );
    const added = gone.filter((row) => heldFiles.has(row.path));
    for (const [name, row] of waiting) if (!row.directory) heldFiles.add(name);
    const above = new Set(
      [...heldFiles].flatMap((name) =>
        name
          .split("/")
          .slice(0, -1)
          .map((_, index, parts) => parts.slice(0, index + 1).join("/")),
      ),
    );
    const held = new Set(heldFiles);
    for (const [name, row] of waiting)
      if (row.directory) {
        if (above.has(name)) held.add(name);
        else dropped.push(name);
      }
    for (const row of gone)
      if (row.directory && above.has(row.path) && !held.has(row.path)) {
        added.push(row);
        held.add(row.path);
      }
    for (const name of confirmed) if (above.has(name)) held.add(name);
    const propagated = files.filter((row) => !held.has(row.path)).length;
    if (dropped.length || added.length || propagated) {
      s.db.exec("BEGIN IMMEDIATE");
      try {
        const drop = s.db.prepare("DELETE FROM deletion_holds WHERE volume=? AND path=?");
        for (const name of dropped) drop.run(v.id, name);
        const hold = s.db.prepare(
          "INSERT OR REPLACE INTO deletion_holds(volume,path,rev,confirmed) VALUES(?,?,?,0)",
        );
        for (const row of added) hold.run(v.id, row.path, row.rev);
        if (propagated)
          s.db
            .prepare("INSERT INTO deletion_log(volume,at,files) VALUES(?,?,?)")
            .run(v.id, now, propagated);
        s.db.exec("COMMIT");
      } catch (error) {
        s.db.exec("ROLLBACK");
        throw error;
      }
    }
    return (name) => held.has(name);
  }
  reviewDeletions(id, confirm, token) {
    const s = this.store,
      v = s.volume(id);
    if (!v.selected) fail("This folder is not synchronized on this device", 409);
    const release = s.db.prepare("DELETE FROM deletion_holds WHERE volume=? AND path=? AND device IS NOT NULL");
    if (confirm) {
      const rows = s.heldRows(id);
      if (!rows.length || s.heldDeletions(v, rows)?.token !== token)
        fail("The missing files changed. Review them again.", 409);
      const mark = s.db.prepare(
        "UPDATE deletion_holds SET confirmed=1 WHERE volume=? AND path=? AND rev=? AND confirmed=0",
      );
      s.db.exec("BEGIN IMMEDIATE");
      try {
        for (const row of rows) if (!row.device) mark.run(id, row.path, row.rev);
        s.db.exec("COMMIT");
      } catch (error) {
        s.db.exec("ROLLBACK");
        throw error;
      }
      for (const row of rows.filter((row) => row.device)) {
        const current = s.current(id, row.path);
        try {
          s.commit(id, row.path, null, row.device, true, current.hash);
        } catch (error) {
          if (!error.accepted) throw error;
        }
        release.run(id, row.path);
      }
    } else for (const row of s.heldRows(id)) if (row.device) release.run(id, row.path);
    this.work.mark(id);
  }
  heldFrom(volume) {
    const s = this.store;
    const rows = s.heldRows(volume);
    if (!rows.length || rows.some((row) => !row.device)) return {};
    const name = s.db.prepare("SELECT name FROM devices WHERE id=?");
    return { from: [...new Set(rows.map((row) => name.get(row.device)?.name ?? "another device"))].sort() };
  }
  holdProposedDeletion(volume, row, device) {
    const s = this.store;
    const now = Date.now();
    s.db.prepare("DELETE FROM deletion_log WHERE at<?").run(now - DELETION_WINDOW_MS);
    const waiting = s.db.prepare("SELECT 1 FROM deletion_holds WHERE volume=? AND confirmed=0 LIMIT 1").get(volume);
    const logged = s.db
      .prepare("SELECT COALESCE(SUM(files),0) AS n FROM deletion_log WHERE volume=? AND at>=?")
      .get(volume, now - DELETION_WINDOW_MS).n;
    const live = s.db
      .prepare("SELECT COUNT(*) AS n FROM files WHERE volume=? AND deleted=0 AND directory=0")
      .get(volume).n;
    if (
      s.db
        .prepare("SELECT 1 FROM deletion_holds WHERE volume=? AND path=? AND rev=? AND device IS NOT NULL")
        .get(volume, row.path, row.rev)
    )
      return true;
    if (waiting || (logged + 1 >= MASS_DELETE_FILES && (logged + 1) * 4 > live + logged)) {
      // The device already applied row.rev; only a newer revision of the same content makes it restore the file.
      const kept = s.commit(volume, row.path, { hash: row.hash, size: row.size }, this.config.id);
      s.db
        .prepare("INSERT OR REPLACE INTO deletion_holds(volume,path,rev,confirmed,device) VALUES(?,?,?,0,?)")
        .run(volume, row.path, kept.rev, device.id);
      return true;
    }
    s.db.prepare("INSERT INTO deletion_log(volume,at,files) VALUES(?,?,1)").run(volume, now);
    return false;
  }
  reportIssues(v, unwritten, unreadable = new Map(), space = new SpaceShortfall()) {
    this.folderIssues.set(v.id, { unwritten, unreadable, space });
    this.folderStates.set(v.id, {
      state: "error",
      error: [unreadIssue(unreadable), unwritten.length && `Could not write ${fileCount(unwritten.length)} to this folder: ${unwritten.slice(0, 3).join("; ")}`]
        .filter(Boolean)
        .join("; "),
      lastCompleted: v.last_sync,
      ...space.needed(),
    });
  }
  renameShare(id, name) {
    validPath(name);
    if (name.includes("/")) fail("Folder name must be a single segment");
    this.store.volume(id);
    if (
      this.store
        .volumes()
        .some((v) => v.id !== id && v.name.toLowerCase() === name.toLowerCase())
    )
      fail("Folder name already exists", 409);
    this.store.db.prepare("UPDATE volumes SET name=? WHERE id=?").run(name, id);
    return this.store.volume(id);
  }
  ignorePolicy(id) {
    const s = this.store,
      v = s.volume(id);
    // Edit only an active working copy so the existing policy safety rules apply.
    if (!v.selected)
      fail("Enable the hub’s local copy before editing exclusions", 409);
    s.assertVolume(v);
    const text = readIgnore(v.path);
    const exists = fs.existsSync(path.join(v.path, IGNORE_FILE));
    return { text, version: digest(JSON.stringify([exists, text])) };
  }
  saveIgnorePolicy(id, text, version) {
    if (typeof text !== "string" || Buffer.byteLength(text) > MAX_IGNORE_BYTES)
      fail(".arcaignore must be text of at most 64 KiB");
    try {
      validateIgnore(text);
    } catch (error) {
      fail(error.message);
    }
    const current = this.ignorePolicy(id);
    if (version !== current.version)
      fail(
        "The exclusions changed. Reopen the editor before saving again.",
        409,
      );
    const s = this.store,
      v = s.volume(id),
      hash = digest(text);
    const file = path.join(v.path, IGNORE_FILE);
    const expected = fs.existsSync(file) ? digest(current.text) : null;
    if (expected === hash) return { saved: true };
    requireSpace(s.objects, Buffer.byteLength(text));
    atomic(s.blob(hash), text);
    s.commit(
      id,
      IGNORE_FILE,
      { hash, size: Buffer.byteLength(text) },
      this.config.id,
      true,
      expected,
    );
    this.work.mark(id);
    return { saved: true };
  }
  async publish(name, location) {
    if (this.config.role !== "hub")
      fail(
        "Only the hub can create shared folders. Choose a shared folder and its location on this device.",
        403,
      );
    const volume = this.store.addVolume(name, location);
    ensureIgnore(volume.path);
    return volume;
  }
  policyKey(v) {
    const s = this.store;
    let text = "";
    if (v.selected) text = readIgnore(v.path);
    else {
      const row = s.current(v.id, IGNORE_FILE);
      if (row && !row.deleted) text = fs.readFileSync(s.blob(row.hash), "utf8");
    }
    return digest(`${FIXED_POLICY}\n${text}`);
  }
  async syncIgnore(v) {
    const s = this.store;
    s.ignoreRules(v); // Validate the local policy before touching ordinary files.
    const { versions } = await this.metadata(
      `/v1/history?volume=${encodeURIComponent(v.id)}&path=${IGNORE_FILE}&limit=1`,
    );
    const remote = versions[0];
    if (!remote) return;
    const indexed = s.current(v.id, IGNORE_FILE);
    if (this.config.role === "replica" && indexed && contradicts(indexed, remote))
      this.historyWentBack(v);
    if (remote.deleted) {
      const known = s.current(v.id, IGNORE_FILE);
      const file = path.join(v.path, IGNORE_FILE);
      if (known && !known.deleted) {
        if (fs.existsSync(file) && digest(readIgnore(v.path)) !== known.hash)
          fail(
            "Sync paused: .arcaignore was edited locally while deleted on the hub. Resolve the policy before retrying.",
            409,
          );
        s.queue(remote, known.hash);
        s.materialize(remote, known.hash);
        this.work.mark(v.id);
        this.work.cursor(v.id, 0);
      }
      return;
    }
    if (remote.size > MAX_IGNORE_BYTES)
      fail("Remote .arcaignore exceeds 64 KiB", 409);
    const localText = readIgnore(v.path);
    const localHash = digest(localText);
    const known = s.current(v.id, IGNORE_FILE);
    const present = fs.existsSync(path.join(v.path, IGNORE_FILE));
    if (known?.hash === remote.hash || (present && localHash === remote.hash)) {
      if (localHash === remote.hash) s.setFile(remote);
      return;
    }
    // Policy conflicts must stop before scanning or transferring ordinary files.
    if (
      known && !known.deleted
        ? localHash !== known.hash
        : localText !== DEFAULT_IGNORE && localText !== ""
    )
      fail(
        "Sync paused: .arcaignore differs between this device and the hub. Use the same rules on both before retrying.",
        409,
      );
    await this.download(remote.hash, remote.size);
    s.queue(remote, localHash);
    s.materialize(remote, localHash);
  }
  destroyReplica() {
    return this.destroyInstallation("replica");
  }
  destroyHub() {
    return this.destroyInstallation("hub");
  }
  async destroyInstallation(role) {
    if (this.config.role !== role) fail(`Only ${role === "hub" ? "a hub" : "a device"} can be erased here`, 409);
    if (this.destroying) fail("Erasing is already in progress", 409);
    this.destroying = true;
    this.interruptCycle();
    try {
      // Validate every target before removing the registration from the hub.
      if (!this.config.destroyPending) resetTargets(this.store);
      return await this.exclusive(async () => {
        if (
          role === "replica" &&
          !this.config.destroyPending &&
          this.config.hub
        ) {
          try {
            await this.request("/v1/leave", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: "{}",
              signal: AbortSignal.timeout(1000),
            });
          } catch {
            // Remote registration cleanup must not prevent confirmed local deletion.
          }
        }
        await Promise.all(Object.values(this.scanner.workers).map((worker) => worker?.terminate()));
        this.scanner = new Scanner(this.store.home);
        await this.videoDownloads?.halt();
        await this.videoSessions?.halt();
        if (!this.config.destroyPending)
          beginInstallationReset(this.store, resetTargets(this.store));
        this.gallery?.close();
        this.gallery = null;
        this.music?.close();
        this.music = null;
        this.video?.close();
        this.video = null;
        const kept = finishInstallationReset(this.store);
        this.folderStates.clear();
        this.paused = false;
        this.pauseUntil = null;
        this.error = this.progress = this.lastSync = null;
        this.phase = "unlinked";
        return { destroyed: true, needsSetup: true, kept };
      });
    } finally {
      this.destroying = false;
    }
  }
  async relocateHub(checked, url, name, cursors = new Map()) {
    this.interruptCycle();
    return this.exclusive(() => {
      if (this.destroying || this.config.destroyPending || this.config.needsSetup)
        fail("Erasing this device is pending; retry Erase this device", 409);
      if (this.config.hub !== checked && (this.config.hub?.id !== checked.id || this.config.hub?.token !== checked.token))
        fail("The hub connection changed meanwhile. Try again.", 409);
      for (const [volume, cursor] of cursors)
        if (this.work.state(volume).cursor !== cursor) fail("This device synced meanwhile. Try again.", 409);
      this.closeBackup();
      const hub = { ...this.config.hub, url, name };
      const backupConfigPath = this.config.backup?.path
        ? path.join(this.config.backup.path, "state", "config.json")
        : null;
      if (backupConfigPath && fs.existsSync(backupConfigPath)) {
        const backupConfig = JSON.parse(fs.readFileSync(backupConfigPath, "utf8"));
        backupConfig.hub = { ...backupConfig.hub, id: hub.id, url };
        atomic(backupConfigPath, JSON.stringify(backupConfig, null, 2));
      }
      atomic(this.store.configPath, JSON.stringify({ ...this.config, hub }, null, 2));
      this.config.hub = hub;
      this.connectionVersion = (this.connectionVersion || 0) + 1;
      this.hubUnavailable = false;
      this.error = null;
      for (const v of this.store.volumes().filter((v) => v.selected)) this.work.mark(v.id);
      return { relocated: true, url, name };
    });
  }
  async disconnect({ force = false } = {}) {
    if (this.config.role !== "replica")
      fail("Only a device connected to a hub can disconnect from it", 409);
    if (!this.config.hub) return { disconnected: true };
    const wasPaused = this.paused;
    const backup = this.backupEngine;
    const backupWasPaused = backup?.paused;
    this.paused = true;
    this.interruptCycle();
    if (this.backupEngine) {
      this.backupEngine.paused = true;
      this.backupEngine.scanner.interrupt();
    }
    try {
      return await this.exclusive(async () => {
        if (!this.config.hub) {
          this.error = null;
          return { disconnected: true };
        }
        try {
          await this.request("/v1/leave", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: "{}",
            signal: AbortSignal.timeout(5000),
          });
        } catch (error) {
          if (error.status !== 401 && !force)
            fail(
              "Could not disconnect from the hub. Check the connection and retry to complete disconnection.",
              503,
            );
        }
        if (!this.config.hub) this.error = null;
        return this.config.hub
          ? this.clearHubConnection()
          : { disconnected: true, filesRetained: true };
      });
    } finally {
      this.paused = wasPaused;
      if (backup && this.backupEngine === backup)
        backup.paused = backupWasPaused;
    }
  }
  clearHubConnection() {
    this.closeBackup();
    this.store.db.exec("DELETE FROM local_files");
    const { id, url } = this.config.hub;
    const backupConfigPath = this.config.backup?.path
      ? path.join(this.config.backup.path, "state", "config.json")
      : null;
    if (backupConfigPath && fs.existsSync(backupConfigPath)) {
      const backupConfig = JSON.parse(
        fs.readFileSync(backupConfigPath, "utf8"),
      );
      backupConfig.hub = { id, url };
      atomic(backupConfigPath, JSON.stringify(backupConfig, null, 2));
    }
    const next = {
      ...this.config,
      hub: null,
      disconnectedHub: { id, url },
      catalog: [],
      hubDevices: [],
      backup: { ...this.config.backup, enabled: false },
    };
    // Persist the removed credential before presenting a disconnected state.
    atomic(this.store.configPath, JSON.stringify(next, null, 2));
    Object.assign(this.config, next);
    this.phase = "unlinked";
    this.error = null;
    this.progress = null;
    this.lastSync = null;
    this.folderStates.clear();
    return { disconnected: true, filesRetained: true };
  }
  catalogEntry(v) {
    return {
      id: v.id,
      name: v.name,
      gallery: !!v.gallery,
      music: !!v.music,
      video: !!v.video,
      rules: v.rules === true ? true : undefined,
      historyRetention:
        v.historyRetention ??
        this.config.catalog?.find((saved) => saved.id === v.id)
          ?.historyRetention ??
        "1m",
      conflictRevision: v.conflictRevision,
      conflicts: Number.isSafeInteger(v.conflicts) ? v.conflicts : undefined,
      files: Number.isSafeInteger(v.files) ? v.files : undefined,
      bytes: Number.isSafeInteger(v.bytes) ? v.bytes : undefined,
    };
  }
  rememberCatalogVolume(v) {
    if (
      this.config.role === "hub" ||
      this.config.catalog?.some((row) => row.id === v.id)
    )
      return;
    this.config.catalog = [
      ...(this.config.catalog || []),
      this.catalogEntry(v),
    ];
    this.store.saveConfig();
  }
  async select(id, location, volumes = null, mode = undefined) {
    const s = this.store;
    volumes ??=
      this.config.role === "hub"
        ? s.volumes()
        : (await this.hubAction("/v1/catalog")).volumes;
    const v = volumes.find((v) => v.id === id);
    if (!v) fail("Unknown remote volume", 404);
    if (mode !== undefined && !MEDIA_MODES.includes(mode)) fail("Choose Stream or Keep", 400);
    if (this.config.role === "hub") {
      if (mode !== undefined) fail("The hub holds every library; it never streams or keeps one", 403);
    } else if (v.music || v.video) {
      mode ??= v.video ? "stream" : "keep";
      const saved = s.mediaMode(id);
      const chosen = saved || (s.volumes().find((row) => row.id === id)?.selected ? "keep" : null);
      if ((chosen && chosen !== mode) || saved === "keep") fail(MEDIA_SWITCH, 409);
      if (mode === "stream") {
        this.rememberCatalogVolume(v);
        s.db.prepare("INSERT OR IGNORE INTO media_modes(volume,mode) VALUES(?,?)").run(id, mode);
        await this.reportMachine(true);
        this.lastReport = null;
        return { id, name: v.name, mode };
      }
    } else if (mode === "stream") fail("Only Audio and Movies & TV libraries stream", 400);
    const existing = s.volumes().find((v) => v.id === id);
    if (
      existing?.path &&
      location &&
      s.resolveLocation(location) !== existing.path
    )
      fail(
        "This folder already has a location on this device. Moving an existing device requires a separate migration.",
        409,
      );
    this.rememberCatalogVolume(v);
    if (existing?.selected) return existing;
    const local = this.linkVolume(v.name, existing?.path || location, v.id);
    await this.reportMachine(true);
    this.lastReport = null;
    return local;
  }
  linkVolume(name, location, id) {
    const s = this.store;
    const reselected =
      this.config.role === "hub" &&
      !s.volumes().find((row) => row.id === id)?.selected;
    let local;
    s.db.exec("BEGIN IMMEDIATE");
    try {
      local = s.addVolume(name, location, id);
      if (reselected)
        for (const row of s.rows(id))
          s.queue({ ...s.syncRow(row), reselected: true }, null);
      s.db.exec("COMMIT");
    } catch (e) {
      s.db.exec("ROLLBACK");
      throw e;
    }
    if (reselected)
      try {
        s.recover(id);
      } catch (error) {
        if (!error.failures) throw error;
      }
    this.work.mark(id);
    return local;
  }
  async renameFile(volume, name, newName, rev, { rewrites = false } = {}) {
    name = validPath(name);
    let destination;
    try {
      destination = renamedPath(name, newName);
    } catch (error) {
      fail(error.message);
    }
    validPath(destination);
    const s = this.store,
      v = s.volume(volume);
    if (this.config.role !== "hub" && !v.selected)
      fail("Select this folder first", 403);
    if (this.config.role === "hub")
      await this.scanHub(volume, { paths: [name, destination, IGNORE_FILE] });
    const excluded = s.visibleRules(volume);
    if (excluded(name, false) || excluded(destination, false))
      fail("Excluded files cannot be renamed here", 409);
    await this.reconcileLocal(volume, [name, destination]);
    const current = s.viewCurrent(volume, name);
    if (!current || current.deleted) fail("File not found", 404);
    if (current.directory) fail("Only files can be renamed here", 409);
    if (current.rev !== Number(rev))
      fail("File changed. Reload before renaming.", 409);
    if (destination === name) return { path: name };
    const collision = [
      s.viewCurrent(volume, destination),
      s.caseAlias(volume, destination),
    ].find((row) => row && !row.deleted && row.path !== name);
    if (collision) fail("A file or folder with that name already exists", 409);
    if (v.selected) {
      const file = s.filePath(v, name);
      const target = s.filePath(v, destination);
      if (!fs.lstatSync(file, { throwIfNoEntry: false }))
        fail(MISSING_LOCAL, 409);
      const siblings = fs.readdirSync(path.dirname(file));
      if (
        siblings.some(
          (entry) =>
            entry.toLowerCase() === newName.toLowerCase() &&
            entry !== path.basename(name),
        )
      )
        fail("A file or folder with that name already exists", 409);
      if (!fs.lstatSync(file).isFile() || (!rewrites && this.store.contentHash(volume, file) !== current.hash))
        fail("Local file changed. Sync before renaming.", 409);
      if (this.config.role !== "hub") {
        if (name.toLowerCase() === destination.toLowerCase())
          fs.renameSync(file, target);
        else {
          // Creating a hard link fails if another file appears at the destination.
          let linked = false;
          try {
            fs.linkSync(file, target);
            linked = true;
            fs.unlinkSync(file);
          } catch (error) {
            if (linked) {
              fs.rmSync(target, { force: true });
              throw error;
            }
            if (!["EPERM", "ENOTSUP", "EXDEV", "EOPNOTSUPP"].includes(error.code) || fs.lstatSync(target, { throwIfNoEntry: false }))
              throw error;
            fs.renameSync(file, target);
          }
        }
        syncDirectory(path.dirname(file));
        this.work.mark(volume, name);
        this.work.mark(volume, destination);
        const rewritten = await this.rewritePlaylists(volume, name, destination);
        await this.reconcileLocal(volume, [name, destination, ...rewritten]);
        return { path: destination };
      }
    }
    const renamed = s.renameFile(current, destination, this.config.id);
    await this.rewritePlaylists(volume, name, destination);
    return renamed;
  }
  async rewritePlaylists(volume, from, to) {
    const s = this.store;
    const v = s.volume(volume);
    if (!v.selected || !this.music?.isMusic(volume)) return [];
    const visible = s.visibleRules(volume);
    const directory = path.dirname(s.filePath(v, `${PLAYLIST_DIRECTORY}/x`));
    let names = [];
    try {
      names = fs.readdirSync(directory);
    } catch {
      return [];
    }
    const paths = [];
    for (const entry of names) {
      const name = `${PLAYLIST_DIRECTORY}/${entry.normalize("NFC")}`;
      if (!isEditablePlaylist(name) || name === to || visible(name, false)) continue;
      try {
        const file = path.join(directory, entry);
        const stat = fs.lstatSync(file, { throwIfNoEntry: false });
        if (!stat?.isFile() || stat.size > PLAYLIST_BYTES) continue;
        const next = moveTrack(editableText(fs.readFileSync(file, "utf8")), name, from, to);
        if (next === null) continue;
        atomic(file, next, 0o644);
        paths.push(name);
      } catch {
        continue;
      }
    }
    if (!paths.length) return paths;
    if (this.config.role === "hub") await this.scanHub(volume, { paths });
    else for (const name of paths) this.work.mark(volume, name);
    return paths;
  }
  playlistTrack(volume, track) {
    const row = typeof track === "string" ? this.store.viewCurrent(volume, track) : null;
    if (
      !row ||
      row.deleted ||
      row.directory ||
      !audioType(row.path) ||
      this.store.visibleRules(volume)(row.path, false)
    )
      fail("This track is no longer in the library", 404);
    return row.path;
  }
  async writePlaylist(volume, name, file, text) {
    const bytes = Buffer.from(text, "utf8");
    atomic(file, bytes, 0o644);
    if (this.config.role === "hub") await this.scanHub(volume, { paths: [name] });
    else {
      this.work.mark(volume, name);
      await this.reconcileLocal(volume, [name]);
    }
    return { path: name, hash: digest(bytes) };
  }
  async editPlaylist({ volume, action, path: name, name: title, track, position, hash }) {
    const s = this.store;
    const v = s.volume(volume);
    if (!this.music?.isMusic(volume)) fail("This folder is not an audio library", 404);
    if (!v.selected) fail("This device has no local copy of this audio library", 409);
    if (!["create", "add", "remove", "rename", "delete"].includes(action))
      fail("Unknown playlist action", 400);
    let target;
    try {
      target = action === "create" ? playlistPath(title) : name;
    } catch (error) {
      fail(error.message);
    }
    if (!isEditablePlaylist(target))
      fail("Only .m3u8 playlists in Playlists can be edited here", 400);
    if (s.visibleRules(volume)(target, false))
      fail("Excluded files cannot be edited here", 409);
    const file = s.filePath(v, target);
    if (action === "create") {
      const taken = [s.viewCurrent(volume, target), s.caseAlias(volume, target)].some(
        (row) => row && !row.deleted,
      );
      const siblings = fs.existsSync(path.dirname(file)) ? fs.readdirSync(path.dirname(file)) : [];
      if (
        taken ||
        siblings.some(
          (entry) => entry.normalize("NFC").toLowerCase() === path.basename(target).toLowerCase(),
        )
      )
        fail("A playlist with that name already exists", 409);
    }
    if (this.config.role === "hub") await this.scanHub(volume, { paths: [target, IGNORE_FILE] });
    await this.reconcileLocal(volume, [target]);
    const current = s.viewCurrent(volume, target);
    if (action === "create") {
      if ((current && !current.deleted) || fs.lstatSync(file, { throwIfNoEntry: false }))
        fail("A playlist with that name already exists", 409);
      const tracks = track ? [this.playlistTrack(volume, track)] : [];
      return this.writePlaylist(volume, target, file, createPlaylist(title, target, tracks));
    }
    const local = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!local?.isFile()) fail(MISSING_LOCAL, 409);
    if (local.size > PLAYLIST_BYTES) fail("This playlist is too large to change here", 409);
    const bytes = fs.readFileSync(file);
    if (digest(bytes) !== hash) fail("This playlist changed. Try again.", 409);
    if (action === "delete") {
      if (!current || current.deleted) fail(MISSING_LOCAL, 409);
      await this.deleteFile(volume, target, current.rev);
      return { path: target, deleted: true };
    }
    let text;
    try {
      text = editableText(bytes.toString("utf8"));
    } catch (error) {
      fail(error.message, 409);
    }
    if (action === "rename") {
      let destination;
      try {
        destination = playlistPath(title);
      } catch (error) {
        fail(error.message);
      }
      if (destination !== target) {
        if (!current || current.deleted) fail(MISSING_LOCAL, 409);
        await this.renameFile(volume, target, destination.slice(PLAYLIST_DIRECTORY.length + 1), current.rev, { rewrites: true });
      }
      return this.writePlaylist(volume, destination, s.filePath(v, destination), renamePlaylist(text, title));
    }
    if (action === "add") {
      const added = this.playlistTrack(volume, track);
      let appended;
      try {
        appended = appendEntry(text, target, added);
      } catch (error) {
        fail(error.message, 409);
      }
      return this.writePlaylist(volume, target, file, appended);
    }
    const next = removeEntry(text, target, Number(position), track);
    if (next === null) fail("This playlist changed. Try again.", 409);
    return this.writePlaylist(volume, target, file, next);
  }
  async unchangedCopy(volume, name) {
    if (this.store.pathState(this.store.volume(volume), name).link) return false;
    await this.reconcileLocal(volume, [name]);
    const view = this.store.viewCurrent(volume, name);
    const synced = this.store.current(volume, name);
    return !!view && !!synced && !view.deleted && view.hash === synced.hash;
  }
  async deleteFile(volume, name, rev, author = this.config.id) {
    validPath(name);
    const v = this.store.volume(volume);
    if (this.config.role !== "hub" && !v.selected)
      fail("Select this folder first", 403);
    if (this.store.excluded(volume, name))
      fail("Excluded files cannot be deleted here", 409);
    if (this.config.role === "hub")
      await this.scanHub(volume, { paths: [name, IGNORE_FILE] });
    await this.reconcileLocal(volume, [name]);
    const current = this.store.viewCurrent(volume, name);
    if (!current || current.deleted) fail("File not found", 404);
    if (current.directory) fail("Use file deletion only for files", 409);
    if (current.rev !== Number(rev))
      fail("File changed. Reload before deleting.", 409);
    const file = this.store.filePath(v, name);
    if (this.config.role === "hub") {
      if ((this.platform ?? process.platform) === "win32" && fileHeld(file)) {
        this.video?.releaseFile(current.hash);
        await this.videoSessions?.release(file);
        for (let wait = 0; wait < 20 && fileHeld(file); wait++)
          await new Promise((resolve) => setTimeout(resolve, 100));
        if (fileHeld(file)) fail("This file is in use. Close it and try again.", 409);
      }
      this.store.assertVersionBeside(volume, name);
      return this.store.commit(
        volume,
        name,
        null,
        author,
        true,
        current.hash,
      );
    }
    const local = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!local) fail(MISSING_LOCAL, 409);
    const before = fileSignature(file);
    if (!local.isFile() || !(await this.store.holds(volume, file, current.hash)))
      fail("Local file changed. Sync before deleting.", 409);
    if (fileSignature(file) !== before)
      fail("Local file changed. Sync before deleting.", 409);
    const held = this.store.db
      .prepare("SELECT 1 FROM files WHERE volume=? AND hash=? AND deleted=0 LIMIT 1")
      .get(volume, current.hash);
    if (!held) {
      try {
        await this.moveToTrash([file]);
      } catch (error) {
        fail(
          `This file has changes that never reached the hub, and it could not be moved to the Trash: ${error.message}. Sync it first, or move it yourself.`,
          409,
        );
      }
    } else
      try {
        fs.unlinkSync(file);
      } catch (error) {
        if (["EBUSY", "EPERM", "EACCES"].includes(error.code))
          fail("This file is in use. Close it and try again.", 409);
        throw error;
      }
    this.work.mark(volume, name);
    await this.reconcileLocal(volume, [name]);
    return { deleted: true };
  }
  async chooseConflict(choice) {
    if (this.hubUnavailable) fail(HUB_UNAVAILABLE, 503);
    const signal = AbortSignal.timeout(25000);
    // The hub accepts a choice only for folders listed in this machine's latest report.
    await this.reportMachine(true, signal);
    return this.json("/v1/conflict-choice", choice, { signal });
  }
  async restore(volume, name, rev) {
    if (this.config.role !== "hub")
      return this.hubAction("/v1/restore", { volume, path: name, rev }, 25000);
    await this.scanHub(volume, { paths: [name, IGNORE_FILE] });
    const version = this.store
      .history(volume, name)
      .find((r) => r.rev === Number(rev));
    if (!version || version.deleted) fail("Restorable version not found", 404);
    if (!version.directory) {
      const source = this.store.contentFile(version.hash);
      if (!fs.existsSync(source) || !(await fingerprintMatches(source, version.hash)))
        fail("This version is no longer kept", 409);
      if (source === this.store.versionFile(volume, version.hash)) this.store.verifiedVersions.add(source);
    }
    const old = this.store.current(volume, name);
    if (old && !old.deleted) this.store.assertVersionBeside(volume, name);
    return this.store.commit(
      volume,
      name,
      version,
      this.config.id,
      true,
      old?.hash,
    );
  }
  close() {
    if (this.config.role === "hub")
      try {
        this.store.historyEpoch({ flush: true });
      } catch {}
    this.gallery?.close();
    this.music?.close();
    this.video?.close();
    this.closeBackup();
    this.scanner.close();
    this.store.close();
  }
}
