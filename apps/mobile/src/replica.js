import { GalleryDeletions } from "./gallery-deletions.js";
import { fileCount } from "./format.js";
import {
  DISCOVERY_MS,
  FULL_SCAN_MS,
  INVENTORY_MS,
  NO_PROGRESS_MS,
} from "./sync-cadence.js";
import { remoteView, warmViews } from "./remote-views.js";
import { abortRequest, abortable } from "./request-control.js";
import { renamedPath } from "../../../packages/core/file-rename.js";
import { DAMAGED_GALLERY, validPath, validRow } from "./validation.js";
import { Gallery, galleryConfig } from "./gallery.js";
import {
  folderExclusion,
  isMusicFolder,
  publishMusic,
  refreshMusic,
  streamedIds,
  streamedKey,
} from "./music-sync.js";
import * as playlists from "../../../packages/core/playlist.js";
import {
  conditionNotices,
  isHubUnreachable,
} from "../../desktop/src/notice-contract.js";
import { entryKey, directoryItem } from "../../../packages/core/entries.js";
import {
  builtinExcluded,
  disposableMetadata,
  FIXED_POLICY,
} from "../../../packages/core/builtin-exclusions.js";
import ignore from "../../../packages/vendor/ignore/index.cjs";
import { validateIgnore } from "../../../packages/core/ignore-limits.js";
import { REPORTABLE_VERSION } from "./device-line.js";
import { isVideoFolder, videoModes, videoModesKey } from "./video-sync.js";
import { quickHash, subtitleFile } from "./video-downloads.js";
import { HEADROOM, neededBytes } from "./space.js";
import { SyncTrace } from "./sync-trace.js";
import { setTimeout, clearTimeout, setInterval, clearInterval } from "./timers.js";
export const CHUNK = 1024 * 1024;
export { HEADROOM };
export { validPath, validRow } from "./validation.js";
export const VERIFY_MS = 3000;
export const OFFLINE_HOLD_MS = 5 * 60000;
export const PROGRESS_MS = 1000;
const IGNORE_HEAD_MS = 5000;
export const TURN_MS = 10000;
export const ROUND_MS = 60000;
const FOLDER_OUTAGE_RETRIES = 3;
const FOLDER_OUTAGE_REST_MS = 5 * 60 * 1000;
const QUIET_MS = 15000;
export const SYNC_FINISHING = "Arca is still finishing the current sync. Try again in a moment.";
const WEEK = 7 * 86400000;
const missingRoot = () =>
  Object.assign(
    new Error("Local folder is unavailable. Stop syncing this folder and start it again to download it."),
    { code: "MISSING_ROOT" },
  );
export const reverifyAfter = (hash) =>
  WEEK + ((parseInt(String(hash).slice(0, 8), 16) || 0) % WEEK);
const blockTimeout = (length) => 15000 + Math.ceil(length / 32768) * 1000;
// The hub verifies and copies a file before it answers its proposal: a second for every 8 MiB, five minutes at most.
const proposeTimeout = (size) => Math.min(300000, 15000 + Math.ceil((size || 0) / (8 * 1024 * 1024)) * 1000);
const rememberAlias = (aliases, path) => {
  const key = path.toLowerCase();
  const paths = aliases.get(key) || [];
  if (!paths.some((entry) => entry.path === path)) paths.push({ path });
  paths.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  aliases.set(key, paths);
};
const transientSnapshot = (error) =>
  ["SNAPSHOT_BUSY", "SNAPSHOT_EXPIRED"].includes(error?.code);

export class Replica {
  constructor({
    store,
    files,
    client,
    notify = async () => {},
    changed = () => {},
    platform = "mobile",
    version = null,
    media = null,
    player = null,
    cleanupDevice = async () => {},
    transfer = { begin: async () => false, end: async () => {} },
    print = null,
  }) {
    Object.assign(this, {
      store, files, platform, version, transfer, player, cleanupDevice,
    });
    this.changed = changed;
    this.trace = new SyncTrace({ store, print });
    this.lastChangeAt = Date.now();
    this.discoveryMs = DISCOVERY_MS;
    this.inventoryDue = new Map();
    this.interactiveClient = client;
    // Only replica work inherits this cancellation scope; UI uses the original client.
    this.client = {
      ...client,
      state: () => client.state(),
      raw: (route, options = {}) =>
        client.raw(route, { ...options, signal: this.syncAbort?.signal }),
      api: (route, body, options = {}) =>
        client.api(route, body, { ...options, signal: this.syncAbort?.signal }),
      refresh: () => client.refresh({ signal: this.syncAbort?.signal }),
    };
    // OS notification delivery must never prevent durable sync acknowledgement.
    this.notify = async (...args) => {
      try {
        await notify(...args);
      } catch {
        /* The in-app error remains visible. */
      }
    };
    this.gallery = new Gallery(this, media);
    this.galleryDeletions = new GalleryDeletions(this);
    this.busy = false;
    this.folderChanges = new Map();
    this.stopped = false;
    this.progress = null;
    this.scope = null;
    this.error = null;
    this.connectionChecked = false;
    this.connectionEpoch = 0;
    this.active = null;
    this.forceNext = false;
    this.hashCache = new Map();
    this.journalCut = new Map();
    this.verified = new Set();
    this.lastInventory = new Map();
    this.lastFullScan = 0;
    this.offlineHoldMs = OFFLINE_HOLD_MS;
    this.retryDelay = (attempt) => Math.min(30000, 2000 * 2 ** attempt);
    this.progressAt = 0;
    this.rowIssues = new Map();
    this.folderOutages = new Map();
    this.outageAt = new Map();
    this.outageRestMs = FOLDER_OUTAGE_REST_MS;
    this.quietMs = QUIET_MS;
    this.syncTurn = null;
    this.turnMs = TURN_MS;
    this.roundMs = ROUND_MS;
    this.roundAt = 0;
    this.roundAsked = false;
    this.sharedUntil = 0;
    this.turnShare = false;
    this.focusFloor = TURN_MS;
    this.blocks = 0;
    this.relievedAt = 0;
    this.focus = null;
    this.waiting = new Set();
    this.unsent = new Set();
    this.aliasIndexes = new Map();
    this.swept = new Set();
    this.uploaded = new Map();
  }
  inventoryKey(folderId) {
    return `inventory:${this.scope}:${folderId}`;
  }
  // Recreating the root of a folder that holds indexed files would let the next scan propose them all as deleted.
  async requireRoot(volume) {
    const root = this.files.folder(this.scope, volume);
    if (await this.files.exists(root)) return;
    if (await this.store.holdsFiles(this.scope, volume)) throw missingRoot();
    await this.files.mkdir(root);
  }
  // Recursive mkdir would recreate a vanished root: check it in the same step as every creation below it.
  async mkdirInside(volume, directory) {
    if (!(await this.files.exists(this.files.folder(this.scope, volume)))) throw missingRoot();
    await this.files.mkdir(directory);
  }
  // Call before the local write: a process killed between the two must still scan on its next cycle.
  async inventoryNow(volume) {
    this.lastInventory.delete(volume);
    await this.store.set(this.inventoryKey(volume), 0);
  }
  get checking() {
    return !!this.active && this.busy && !this.connectionChecked && !this.paused;
  }
  get activity() {
    return this.busy && !this.checking;
  }
  reportProgress(progress) {
    this.progress = progress;
    this.lastChangeAt = Date.now();
    const wait = this.progressAt + PROGRESS_MS - Date.now();
    if (wait > 0) {
      this.progressLater ||= setTimeout(() => {
        this.progressLater = null;
        this.progressAt = Date.now();
        this.changed();
      }, Math.min(wait, PROGRESS_MS));
      this.progressLater.unref?.();
      return;
    }
    clearTimeout(this.progressLater);
    this.progressLater = null;
    this.progressAt = Date.now();
    this.changed();
  }
  remoteView(route, options) {
    return remoteView(this, route, options);
  }
  async load() {
    await this.store.init();
    if (await this.store.get("destroyPending", false)) {
      try {
        await this.finishDestroy();
      } catch (error) {
        this.error = `Erasing this device is incomplete. Retry Erase this device. ${error.message}`;
      }
    }
    this.scope = await this.store.get("scope");
    await this.store.clearInterrupted(this.scope);
    if (this.scope) this.syncTurn = await this.store.get(`syncTurn:${this.scope}`, null);
    await this.loadFocus();
    if (this.scope)
      for (const folder of await this.store.folders(this.scope)) {
        const at = await this.store.get(this.inventoryKey(folder.id), 0);
        if (at) this.lastInventory.set(folder.id, at);
      }
    if (this.files.clearGalleryStage && this.scope)
      for (const folder of await this.store.folders(this.scope))
        if (galleryConfig(folder)) {
          await this.gallery.clearStaleStage(folder.id, galleryConfig(folder));
          const source = galleryConfig(folder);
          if (source.mode === "damaged") continue;
          if (/^(Request cancelled|Sync paused)$/.test(source.issue || ""))
            source.issue = null;
          source.summary = await this.store.gallerySummary(
            this.scope,
            folder.id,
          );
          await this.store.setGallery(this.scope, folder.id, source);
        }
    this.paused = await this.store.get("paused", false);
    this.lastFullScan = await this.store.get(`fullScan:${this.scope}`, 0);
  }
  async relocate(address) {
    this.relocating = true;
    try {
      if (this.active) await this.active.catch(() => {});
      // A restored hub can accept a stale feed bound and skip revisions; a lease it does not hold answers 409 and restarts.
      if (this.scope)
        for (const folder of await this.store.folders(this.scope))
          if ((await this.store.snapshotCursor(this.scope, folder.id))?.feed)
            await this.store.saveSnapshotCursor(this.scope, folder.id, null);
      return await this.interactiveClient.relocate(address, await this.relocationChecks());
    } finally {
      this.relocating = false;
    }
  }
  async relocationChecks() {
    if (!this.scope) return [];
    const checks = [];
    for (const folder of await this.store.folders(this.scope)) {
      if (!folder.selected) continue;
      const cursor = Number(folder.cursor) || 0;
      const last = cursor ? await this.store.newestRow(this.scope, folder.id, cursor) : null;
      checks.push({
        volume: folder.id,
        name: folder.name,
        cursor,
        last: last && { path: last.path, hash: last.hash ?? null, deleted: !!last.deleted, rev: last.rev },
      });
    }
    return checks;
  }
  async requireActiveReplica() {
    if (await this.store.get("destroyPending", false))
      throw new Error(
        "Erasing this device is pending. Retry Erase this device before continuing.",
      );
  }
  async finishDestroy() {
    // Stop new publications and drain writers before removing their directory.
    this.scope = null;
    await this.videoDownloads?.stop().catch(() => {});
    await this.audioDownloads?.stop().catch(() => {});
    await Promise.allSettled([...(this.videoWrites || [])]);
    await this.musicPublishing?.catch(() => {});
    await this.musicHistoryWriting?.catch(() => {});
    await this.files.destroy();
    await this.client.destroy();
    this.publishedMusic = null;
    this.publishedSynced =
      this.publishedProgress =
      this.musicEpisodes =
      this.audioPositions =
        null;
    this.journalCut = new Map();
    try {
      await this.player?.reload?.();
    } finally {
      // Reload may flush final player positions, even when the bridge fails.
      // Keep the journal until the player and local cleanup both acknowledge.
      await this.files.destroy();
    }
    await this.cleanupDevice();
    await this.trace.writing;
    try {
      await this.store.reset();
    } catch (error) {
      await this.store.set("destroyPending", true);
      throw error;
    }
    this.paused = false;
    this.error = this.progress = null;
    this.hashCache.clear();
    this.verified.clear();
    this.lastFullScan = 0;
    this.lastInventory.clear();
    this.inventoryDue.clear();
    this.focus = this.savedFocus = null;
    this.waiting = new Set();
    this.unsent = new Set();
    this.uploaded = new Map();
    this.aliasIndexes = new Map();
    this.musicErrors = new Map();
  }
  async destroy(confirmed = false) {
    if (!confirmed)
      throw new Error("Confirm erasing this device first");
    if (this.removing || this.importing || this.renaming)
      throw new Error("Wait for the current operation to finish.");
    this.removing = true;
    this.stop();
    try {
      if (this.active) await this.active;
      await this.store.set("destroyPending", true);
      await this.finishDestroy();
    } finally {
      this.removing = false;
      this.changed();
    }
  }
  check() {
    this.lastChangeAt = Date.now();
    if (this.stopped || this.paused) {
      const error = new Error("Sync paused");
      error.code = "SYNC_INTERRUPTED";
      throw error;
    }
  }
  async pause(value) {
    await this.requireActiveReplica();
    this.paused = value;
    if (value) this.stop("paused");
    else this.stopped = false;
    await this.store.set("paused", value);
    if (value) await this.dropFocus();
    this.changed();
  }
  // The run's signal stays aborted when a cycle that was already starting clears `stopped`.
  get cut() {
    return !!(this.stopped || this.paused || this.syncAbort?.signal.aborted);
  }
  get cutCause() {
    return this.paused ? "paused" : (this.stopCause ?? "stopped");
  }
  stop(cause = "stopped") {
    if (!this.cut) this.stopCause = cause;
    this.stopped = true;
    if (this.syncAbort)
      abortRequest(
        this.syncAbort,
        Object.assign(new Error("Sync paused"), { code: "SYNC_INTERRUPTED" }),
      );
  }
  waitToRetry(ms) {
    const signal = this.syncAbort?.signal;
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", done);
        this.retryNow = null;
        resolve();
      };
      const timer = setTimeout(done, ms);
      signal?.addEventListener("abort", done);
      this.retryNow = done;
    });
  }
  suspend(cause = "suspended") {
    this.markTurn();
    this.stop(cause);
    this.interactiveClient.cancelRefresh("sync");
  }
  async settle() {
    this.stop();
    if (this.active) await this.active;
  }
  async quiet(ms = this.quietMs) {
    this.stop();
    if (!this.active) return;
    let timer;
    const late = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(SYNC_FINISHING)), ms);
    });
    try {
      await Promise.race([this.active, late]);
    } finally {
      clearTimeout(timer);
    }
  }
  releaseSnapshot(session) {
    void this.interactiveClient
      .api("/v1/snapshot-release", { session }, { timeout: 3000 })
      .catch(() => {});
  }
  startTurn(share = false) {
    this.turnDeadline = Date.now() + this.turnMs;
    this.turnShare = share;
    this.turnTransferred = false;
  }
  // Album uploads, and any uploads behind another folder's focus, share a minute of the cycle counted from their first block.
  get shareEnds() {
    return this.turnShare ? this.sharedUntil : 0;
  }
  markTurn(id = this.syncingVolume) {
    if (!this.rotating || !id || this.syncTurn === id) return;
    this.syncTurn = id;
    this.turnMarked = this.store.set(`syncTurn:${this.scope}`, id).catch(() => {});
  }
  checkTransferTurn() {
    this.check();
    const first = !this.turnTransferred;
    this.turnTransferred = true;
    this.blocks++;
    if (first) this.markTurn();
    if (!this.turnDeadline) return;
    if (this.turnShare) this.sharedUntil ||= Date.now() + this.roundMs;
    // Slow local preparation must not consume the next network transfer's turn.
    if (first) {
      this.turnDeadline = Date.now() + this.turnMs;
      this.focusSince = Date.now();
      return;
    }
    if (this.focusTurn && !this.turnShare) {
      if (Date.now() < this.focusSince + this.focusFloor) return;
      if (!this.roundAsked && Date.now() < this.roundAt + this.roundMs) return;
    } else if (Date.now() < Math.max(this.turnDeadline, this.shareEnds)) return;
    else if (this.downTurn && !this.focus && !this.waiting.size) {
      this.focus = this.syncingVolume;
      this.focusTurn = true;
      this.focusSince = Date.now();
      return;
    }
    throw Object.assign(new Error("Continuing next turn"), {
      code: "SYNC_YIELD",
    });
  }
  async saveFocus() {
    if (!this.scope) return;
    const value = this.focus || this.waiting.size ? { focus: this.focus, waiting: [...this.waiting] } : null;
    const text = JSON.stringify(value);
    if (text === this.savedFocus) return;
    await this.store.set(`syncFocus:${this.scope}`, value).catch(() => {});
    this.savedFocus = text;
  }
  async loadFocus() {
    const saved = this.scope ? await this.store.get(`syncFocus:${this.scope}`, null) : null;
    this.focus = saved?.focus || null;
    this.waiting = new Set(saved?.waiting || []);
    this.savedFocus = JSON.stringify(saved || null);
  }
  async dropFocus(id = null) {
    if (id === null || this.focus === id) this.focus = null;
    if (id === null) this.waiting.clear();
    else this.waiting.delete(id);
    await this.saveFocus();
  }
  async space(bytes) {
    if ((await this.files.free()) < bytes + HEADROOM)
      throw new Error("Not enough storage. Free space to continue.");
  }
  async select(volume) {
    const previous = this.selecting;
    let release;
    const selection = this.selecting = new Promise((resolve) => { release = resolve; });
    await previous;
    try {
      await this.requireActiveReplica();
      if (!this.scope) throw new Error("Connect to a hub first");
      if (this.removing) throw new Error("Wait for the current operation to finish.");
      if (await this.store.get(`removing:${this.scope}:${volume.id}`, false))
        throw new Error(
          "Remove the remaining local copy before selecting this folder again.",
        );
      if ((await videoModes(this))[volume.id] === "keep")
        throw new Error("This library is kept on this device. Stop syncing it to remove its titles.");
      const folders = await this.store.selectionBytes(this.scope);
      const required = neededBytes(volume, folders, this.client.state().catalog?.volumes || []);
      await this.space(required);
      await this.requireRoot(volume.id);
      await this.store.select(this.scope, volume);
      const modes = await videoModes(this);
      if (modes[volume.id]) {
        delete modes[volume.id];
        await this.store.set(videoModesKey(this.scope), modes);
        await this.dropVideoDownloads(volume.id);
      }
      if ((await streamedIds(this)).includes(volume.id)) {
        await this.dropAudioDownloads(volume.id);
        await this.store.set(
          streamedKey(this.scope),
          (await streamedIds(this)).filter((value) => value !== volume.id),
        );
      }
      this.changed();
    } finally {
      release();
      if (this.selecting === selection) this.selecting = null;
    }
  }
  async streamMusic(volume) {
    await this.requireActiveReplica();
    if (!this.scope) throw new Error("Connect to a hub first");
    if (!isMusicFolder(this.client.state().catalog, volume.id))
      throw new Error("Only Audio libraries stream from the hub.");
    if ((await this.store.folder(this.scope, volume.id))?.selected)
      throw new Error("This library is already kept on this phone.");
    const ids = await streamedIds(this);
    if (!ids.includes(volume.id))
      await this.store.set(streamedKey(this.scope), [...ids, volume.id]);
    this.changed();
  }
  async streamVideo(volume) {
    await this.requireActiveReplica();
    if (!this.scope) throw new Error("Connect to a hub first");
    if (this.removing) throw new Error("Wait for the current operation to finish.");
    if (!isVideoFolder(this.client.state().catalog, volume.id))
      throw new Error("Only Movies & TV libraries stream from the hub.");
    if ((await this.store.folder(this.scope, volume.id))?.selected)
      throw new Error("This library is already kept on this phone.");
    await this.store.set(videoModesKey(this.scope), { ...(await videoModes(this)), [volume.id]: "stream" });
    this.changed();
    await this.report().catch(() => {});
  }
  async stopVideo(id) {
    await this.requireActiveReplica();
    if (this.removing || this.importing)
      throw new Error("Wait for the current operation to finish.");
    const scope = this.scope;
    if ((await this.store.folder(scope, id))?.selected)
      throw new Error("This library is kept on this phone. Use Stop syncing to remove its copy.");
    this.removing = true;
    try {
      const modes = await videoModes(this);
      delete modes[id];
      await this.store.set(videoModesKey(scope), modes);
      await this.dropVideoDownloads(id);
    } finally {
      this.removing = false;
      this.changed();
    }
  }
  async dropVideoDownloads(id) {
    const scope = this.scope;
    if (this.videoDownloads) return this.videoDownloads.removeVolume(id);
    for (const row of (await this.store.videoDownloads(scope)).filter((item) => item.volume === id)) {
      const media = this.files.videoDownload(scope, id, `${row.hash}.${row.ext}`);
      await this.files.remove(`${media}.part`);
      await this.files.remove(media);
      for (const key of row.subtitles || [])
        await this.files.remove(this.files.videoDownload(scope, id, subtitleFile(row, key)));
      await this.store.forgetVideoDownload(scope, id, row.path);
    }
  }
  async stopStreaming(id) {
    await this.requireActiveReplica();
    if (this.removing || this.importing)
      throw new Error("Wait for the current operation to finish.");
    const scope = this.scope;
    if ((await this.store.folder(scope, id))?.selected)
      throw new Error("This library is kept on this phone. Use Stop syncing to remove its copy.");
    this.removing = true;
    try {
      await this.forgetStreamed(id);
    } finally {
      this.removing = false;
      this.changed();
    }
  }
  async forgetStreamed(id) {
    const scope = this.scope;
    if (!scope) return;
    this.stop();
    if (this.active) await this.active.catch(() => {});
    if ((await this.store.folder(scope, id))?.selected)
      throw new Error("This library is kept on this phone. Use Stop syncing to remove its copy.");
    await this.dropAudioDownloads(id);
    await this.store.forgetStreamedLibrary(scope, id);
    await publishMusic(this).catch(() => {});
    this.musicTick = (this.musicTick || 0) + 1;
    await this.store.set(
      streamedKey(scope),
      (await streamedIds(this)).filter((value) => value !== id),
    );
  }
  async dropAudioDownloads(id) {
    const scope = this.scope;
    const rows = (await this.store.audioDownloads(scope)).filter(
      (row) => row.volume === id,
    );
    if (this.audioDownloads)
      await this.audioDownloads.removeMany(id, rows.map((row) => row.path));
    else
      for (const row of rows) {
        const file = this.files.audioDownload(scope, id, `${row.hash}.${row.ext}`);
        await this.files.remove(`${file}.part`);
        await this.files.remove(file);
        await this.store.forgetAudioDownload(scope, id, row.path);
      }
    await this.files.removeAudioDownloads(scope, id);
  }
  async unselect(id) {
    await this.requireActiveReplica();
    if (this.removing || this.importing)
      throw new Error("Wait for the current operation to finish.");
    this.removing = true;
    try {
      this.stop();
      if (this.active) await this.active;
      this.busy = true;
      const scope = this.scope;
      const folder = await this.store.folder(scope, id);
      if (!folder) return;
      const removalKey = `removing:${scope}:${id}`;
      // The UI confirms permanent local removal, including unsynced changes.
      // Persist before deletion so interruption can be retried safely.
      await this.store.set(removalKey, true);
      this.lastInventory.delete(id);
      this.inventoryDue.delete(id);
      await this.store.set(this.inventoryKey(id), 0);
      await this.dropFocus(id);
      this.unsent.delete(id);
      this.aliasIndexes.clear();
      if (this.files.clearGalleryStage)
        await this.files.clearGalleryStage(scope, id);
      await this.store.set(this.gallery.stageKey(id, scope), null);
      await this.files.removeFolder(scope, id);
      await this.store.forgetFolder(scope, id);
      await this.store.set(`journal:${scope}:${id}`, []);
      await this.store.set(removalKey, false);
      this.hashCache.clear();
      await this.cleanTransferObjects(scope);
      await publishMusic(this).catch(() => {});
    } catch (error) {
      if (await this.store.get(`removing:${this.scope}:${id}`, false))
        await this.store.issue(
          this.scope,
          id,
          "Local removal incomplete. Retry removing this folder.",
        );
      throw error;
    } finally {
      this.busy = false;
      this.removing = false;
      this.changed();
    }
  }
  // The pull places an original this phone just uploaded instead of downloading it back.
  async keepUploaded(volume, resource, uri) {
    const object = this.files.object(this.scope, resource.hash);
    try {
      if (await this.files.exists(object)) return;
      await this.files.mkdir(this.files.parent(object));
      await this.files.move(uri, object);
      this.uploaded.set(resource.hash, { volume, rev: resource.rev });
    } catch {
      /* The pull downloads it like any other file. */
    }
  }
  // Working copies hold every file once; objects exist only while a transfer still needs them.
  async cleanTransferObjects(scope) {
    const cursors = new Map((await this.store.folders(scope)).map((folder) => [folder.id, Number(folder.cursor) || 0]));
    // An uploaded original waits for the pull that places it; once the folder's cursor is past its revision, none will.
    for (const [hash, { volume, rev }] of this.uploaded) if (!(cursors.get(volume) < rev)) this.uploaded.delete(hash);
    const retained = {
      object: new Set([...(await this.store.transferHashes(scope)), ...this.uploaded.keys()]),
      partial: new Set(await this.store.applyingHashes(scope)),
    };
    for (const location of ["object", "partial"]) {
      const root = this.files.parent(
        this.files[location](scope, "0".repeat(64)),
      );
      if (!(await this.files.exists(root))) continue;
      for await (const entry of this.files.walk(root)) {
        if (
          /^[a-f0-9]{64}$/.test(entry.path) &&
          !retained[location].has(entry.path)
        ) {
          this.verified.delete(entry.uri);
          await this.files.remove(entry.uri);
        }
      }
    }
  }
  propose(op) {
    return this.client.api("/v1/propose", op, { timeout: proposeTimeout(op.size) });
  }
  async beginTransfer() {
    try {
      await this.transfer.begin();
    } catch (error) {
      throw Object.assign(new Error(error.message), { code: "TRANSFER_REFUSED" });
    }
    this.check();
  }
  async fingerprint(uri, volume) {
    if (!volume || !isVideoFolder(this.client.state().catalog, volume)) return this.files.hash(uri);
    const { size } = await this.files.stat(uri);
    return quickHash((at, length) => this.files.read(uri, at, length), size);
  }
  async matchFingerprint(volume) {
    const key = `fingerprint:${this.scope}:${volume}`;
    const kind = isVideoFolder(this.client.state().catalog, volume) ? "video" : "sha256";
    if ((await this.store.get(key, "sha256")) === kind) return;
    for (const [uri, record] of this.hashCache) if (record.volume === volume) this.hashCache.delete(uri);
    await this.store.forgetVolumeHashes(this.scope, volume);
    await this.store.set(key, kind);
  }
  async download(hash, size, volume = null) {
    if (!this.client.state().catalog?.blobRanges)
      throw new Error(
        "Update your hub to a release with mobile transfer support before downloading files.",
      );
    const object = this.files.object(this.scope, hash);
    if (await this.files.exists(object)) {
      if ((await this.fingerprint(object, volume)) === hash) return object;
      this.verified.delete(object);
      await this.files.remove(object);
    }
    const tmp = this.files.partial(this.scope, hash);
    await this.files.mkdir(this.files.parent(tmp));
    let offset = (await this.files.stat(tmp))?.size || 0;
    if (offset > size) {
      await this.files.remove(tmp);
      offset = 0;
    }
    await this.space(size - offset);
    await this.beginTransfer();
    if (!(await this.files.exists(tmp)))
      await this.files.write(tmp, new Uint8Array());
    while (offset < size) {
      this.checkTransferTurn();
      const end = Math.min(offset + CHUNK, size) - 1;
      const response = await this.client.raw(`/v1/blobs/${hash}`, {
        timeout: blockTimeout(end - offset + 1),
        headers: { Range: `bytes=${offset}-${end}` },
        ...(this.client.fileTransfers
          ? {
              transfer: {
                destination: tmp,
                offset: String(offset),
                length: String(end - offset + 1),
                range: `bytes ${offset}-${end}/${size}`,
              },
            }
          : {}),
      });
      if (
        response.status !== 206 ||
        response.headers.get("content-range") !==
          `bytes ${offset}-${end}/${size}`
      )
        throw new Error("The hub did not return the requested file block");
      const data = this.client.fileTransfers
        ? null
        : new Uint8Array(await response.arrayBuffer());
      if ((data?.length ?? response.bytesWritten) !== end - offset + 1)
        throw new Error("Incomplete download block");
      if (data) await this.files.write(tmp, data, offset);
      offset = end + 1;
      this.reportProgress({
        direction: "download",
        bytesDone: offset,
        bytesTotal: size,
      });
    }
    if ((await this.fingerprint(tmp, volume)) !== hash) {
      await this.files.remove(tmp);
      throw new Error("File verification failed. Retry to download it again.");
    }
    await this.files.mkdir(this.files.parent(object));
    await this.files.move(tmp, object);
    return object;
  }
  async snapshotLocal(volume, path, file, base) {
    const hash = await this.fingerprint(file, volume),
      size = (await this.files.stat(file)).size;
    this.check();
    const object = this.files.object(this.scope, hash);
    await this.space(size);
    if (!(await this.files.exists(object))) {
      await this.files.mkdir(this.files.parent(object));
      await this.files.copy(file, object);
      this.check();
    }
    if ((await this.fingerprint(object, volume)) !== hash)
      throw new Error("File changed while reading. Retry synchronization.");
    this.verified.add(object);
    this.pulling?.retained.add(hash);
    await this.store.queue(this.scope, { volume, path, base, hash, size });
  }
  ignoreHead(volume) {
    return this.client.api(`/v1/history?volume=${volume}&path=.arcaignore&limit=1`);
  }
  async syncIgnore(folder, prefetched = null) {
    const early = prefetched && (await prefetched);
    const { versions } = early && !early.error ? early : await this.ignoreHead(folder.id);
    const remote = versions[0],
      file = this.files.work(this.scope, folder.id, ".arcaignore");
    const present = await this.files.exists(file),
      local = present ? await this.fingerprint(file, folder.id) : null;
    if (present && (await this.files.stat(file)).size > 65536)
      throw new Error(".arcaignore exceeds 64 KiB");
    const known = await this.store.current(
      this.scope,
      folder.id,
      ".arcaignore",
    );
    if (remote?.deleted && known && !known.deleted) {
      if (present && local !== known.hash)
        throw new Error(
          ".arcaignore was edited locally while deleted on the hub. Resolve the policy before retrying.",
        );
      await this.apply(validRow(remote, folder.id));
    }
    if (
      remote &&
      !remote.deleted &&
      remote.hash !== local &&
      remote.hash !== known?.hash
    ) {
      if (remote.size > 65536)
        throw new Error("Remote .arcaignore exceeds 64 KiB");
      if (
        present &&
        (known && !known.deleted
          ? local !== known.hash
          : (await this.files.stat(file)).size > 0)
      )
        throw new Error(
          ".arcaignore differs from the hub. Use the same rules before syncing.",
        );
      await this.apply(validRow(remote, folder.id));
    }
    const exists = await this.files.exists(file);
    const text = exists ? await this.files.text(file) : "";
    validateIgnore(text);
    this.policy = ignore({ ignorecase: true }).add(text);
    const policy = `${FIXED_POLICY}\n${exists ? await this.files.hash(file) : ""}`;
    const key = `policy:${this.scope}:${folder.id}`;
    if ((await this.store.get(key)) !== policy) {
      // Persist reconciliation before accepting the policy, including across crashes.
      await this.store.forgetExcluded(
        this.scope,
        folder.id,
        (name, directory) =>
          builtinExcluded(name) ||
          (name !== ".arcaignore" &&
            this.policy.ignores(name + (directory ? "/" : ""))),
      );
      await this.store.resetCursor(this.scope, folder.id);
      folder.initialized = 0;
      folder.cursor = 0;
      await this.store.set(key, policy);
    }
  }
  hashKey(uri, volume, path) {
    return volume && path ? this.files.work(this.scope, volume, path) : uri;
  }
  async cachedRecord(key) {
    return this.hashCache.get(key) || (await this.store.cachedHash(key));
  }
  async rememberHash(key, uri, stat, hash, volume = null, path = null, due) {
    const record = {
      size: stat.size,
      mtime: stat.mtime,
      hash,
      due: due ?? Date.now() + reverifyAfter(hash),
      ...(volume && path ? { scope: this.scope, volume, path, uri } : {}),
    };
    this.hashCache.set(key, record);
    await this.store.cacheHash(key, record);
  }
  async forgetHash(key) {
    this.hashCache.delete(key);
    await this.store.forgetHash(key);
  }
  async localHash(uri, volume = null, path = null, listed = null, known = null) {
    const stat = Number.isFinite(listed?.mtime)
      ? { size: listed.size, mtime: listed.mtime }
      : await this.files.stat(uri);
    const key = this.hashKey(uri, volume, path);
    const fresh = (record) =>
      stat?.mtime != null &&
      record?.size === stat.size &&
      record.mtime === stat.mtime;
    const cached = this.hashCache.get(key) || known?.get(key) || (await this.cachedRecord(key));
    if (fresh(cached)) {
      if (volume && path && (!cached.due || cached.uri !== uri))
        await this.rememberHash(key, uri, stat, cached.hash, volume, path, cached.due);
      return cached.hash;
    }
    if (stat?.directory) return "directory";
    const hash = await this.fingerprint(uri, volume);
    const after = await this.files.stat(uri);
    if (!after || after.size !== stat.size || after.mtime !== stat.mtime)
      throw new Error("File changed while being checked. Sync will retry.");
    await this.rememberHash(key, uri, stat, hash, volume, path);
    return hash;
  }
  async verifyHashes(folders, deadline) {
    let changed = false;
    for (const folder of folders)
      try {
        while (Date.now() < deadline) {
          const due = await this.store.dueHashes(
            this.scope,
            folder.id,
            Date.now(),
            32,
          );
          if (!due.length) break;
          for (const { key, record } of due) {
            this.check();
            if (Date.now() >= deadline) return changed;
            if (!(await this.verifyHash(key, record))) {
              this.lastInventory.delete(folder.id);
              changed = true;
            }
          }
        }
      } catch (error) {
        if (error.code === "SYNC_INTERRUPTED") throw error;
        await this.store
          .issue(this.scope, folder.id, `Could not check local files: ${error.message}`)
          .catch(() => {});
      }
    return changed;
  }
  async verifyHash(key, record) {
    const uri = record.uri || key;
    if (record.volume && record.path && key !== this.hashKey(uri, record.volume, record.path)) {
      await this.forgetHash(key);
      return true;
    }
    const stat = await this.files.stat(uri);
    if (
      !stat ||
      stat.directory ||
      stat.size !== record.size ||
      stat.mtime !== record.mtime
    ) {
      await this.forgetHash(key);
      return false;
    }
    let hash;
    try {
      hash = await this.fingerprint(uri, record.volume);
    } catch {
      await this.forgetHash(key);
      return false;
    }
    const after = await this.files.stat(uri);
    if (!after || after.size !== stat.size || after.mtime !== stat.mtime) {
      await this.forgetHash(key);
      return false;
    }
    await this.rememberHash(key, uri, stat, hash, record.volume, record.path);
    return hash === record.hash;
  }
  async scan(folder) {
    const root = this.files.folder(this.scope, folder.id);
    const rows = await this.store.rows(this.scope, folder.id);
    const names = new Set();
    const foldedNames = new Set();
    const heads = new Map();
    for (const row of [...rows].sort(
      (a, b) => b.deleted - a.deleted || a.rev - b.rev,
    ))
      heads.set(row.path.toLowerCase(), row);
    const queued = new Set();
    const waiting = new Map(
      (await this.store.pending(this.scope, folder.id)).map((op) => [
        op.path,
        op,
      ]),
    );
    const policyPath = this.files.work(this.scope, folder.id, ".arcaignore");
    const policy = ignore().add(
      (await this.files.exists(policyPath))
        ? await this.files.text(policyPath)
        : "",
    );
    const excluded = (name) =>
      builtinExcluded(name) || (name !== ".arcaignore" && policy.ignores(name));
    // A missing root is not a deletion of every file.
    if (!(await this.files.exists(root))) throw missingRoot();
    const sweep = this.force || !this.swept.has(folder.id);
    const known = new Map(await this.store.cachedHashes(this.scope, folder.id));
    const included = [];
    const tombstoned = [];
    for await (const entry of this.files.walk(root, "", sweep)) {
      this.check();
      const leaf = entry.path.split("/").at(-1);
      if (entry.path.split("/").some((part) => part.startsWith(".arca-"))) {
        if (!entry.directory && /^\.arca-(transfer|copy)-/.test(leaf))
          await this.files.remove(entry.uri);
        continue;
      }
      try {
        entry.path = validPath(entry.path);
      } catch {
        throw new Error(
          `Rename "${entry.path}" without reserved characters or trailing spaces/dots, then retry.`,
        );
      }
      if (names.has(entry.path))
        throw new Error(
          `Multiple Unicode spellings exist for "${entry.path}". Rename one before retrying.`,
        );
      names.add(entry.path);
      foldedNames.add(entry.path.toLowerCase());
      if (excluded(entry.path + (entry.directory ? "/" : ""))) continue;
      included.push(entry.path);
      const previous = heads.get(entry.path.toLowerCase());
      if (previous?.unapplied) continue;
      const hash = entry.directory
        ? "directory"
        : await this.localHash(entry.uri, folder.id, entry.path, entry, known);
      if (entry.directory) {
        if (
          previous?.path === entry.path &&
          previous.deleted &&
          previous.directory
        )
          tombstoned.push(previous);
        else if (
          previous?.path !== entry.path ||
          entryKey(previous) !== "directory"
        ) {
          queued.add(entry.path);
          await this.store.queue(this.scope, {
            volume: folder.id,
            path: entry.path,
            base: previous?.rev || 0,
            ...directoryItem(),
          });
        }
      } else if (
        !previous ||
        previous.path !== entry.path ||
        previous.deleted ||
        previous.hash !== hash
      ) {
        queued.add(entry.path);
        const op = waiting.get(entry.path);
        if (
          op?.hash === hash &&
          op.base === (previous?.rev || 0) &&
          (await this.files.exists(this.files.object(this.scope, hash)))
        )
          continue;
        await this.snapshotLocal(
          folder.id,
          entry.path,
          entry.uri,
          previous?.rev || 0,
        );
      }
    }
    this.swept.add(folder.id);
    for (const previous of tombstoned) {
      const prefix = previous.path + "/";
      if (
        !included.some((name) => name.startsWith(prefix)) &&
        [...names].some((name) => name.startsWith(prefix))
      )
        continue;
      queued.add(previous.path);
      await this.store.queue(this.scope, {
        volume: folder.id,
        path: previous.path,
        base: previous.rev,
        ...directoryItem(),
      });
    }
    for (const row of rows.sort((a, b) => b.path.localeCompare(a.path)))
      if (
        !row.deleted &&
        !row.unapplied &&
        !excluded(row.path + (row.directory ? "/" : "")) &&
        !names.has(row.path) &&
        !foldedNames.has(row.path.toLowerCase())
      ) {
        queued.add(row.path);
        await this.store.queue(this.scope, {
          volume: folder.id,
          path: row.path,
          base: row.rev,
          hash: null,
          size: 0,
        });
      }
    // Only discard superseded operations after a complete successful inventory.
    for (const op of await this.store.pending(this.scope, folder.id))
      if (!queued.has(op.path))
        await this.store.dequeue(this.scope, folder.id, op.path);
  }
  async upload(op, source = null, verifiedOriginal = false) {
    const object = source || this.files.object(this.scope, op.hash);
    if (!(verifiedOriginal && source) && !this.verified.has(object)) {
      if ((await this.fingerprint(object, op.volume)) !== op.hash)
        throw new Error("Queued upload failed verification");
      if (!source) this.verified.add(object);
    }
    await this.beginTransfer();
    let { offset, complete } = await this.client.api(`/v1/uploads/${op.hash}`);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > op.size)
      throw new Error("Invalid upload offset");
    while (!complete) {
      this.checkTransferTurn();
      const data = this.client.fileTransfers
        ? null
        : await this.files.read(
            object,
            offset,
            Math.min(CHUNK, op.size - offset),
          );
      const response = await this.client.raw(
        `/v1/uploads/${op.hash}?offset=${offset}&size=${op.size}`,
        {
          method: "PUT",
          timeout: blockTimeout(Math.min(CHUNK, op.size - offset)),
          ...(this.client.fileTransfers
            ? {
                transfer: {
                  source: object,
                  offset: String(offset),
                  length: String(Math.min(CHUNK, op.size - offset)),
                },
              }
            : { body: data }),
        },
      );
      const next = await response.json();
      if (!next.complete && (next.offset <= offset || next.offset > op.size))
        throw new Error("Invalid upload progress");
      offset = next.offset;
      complete = next.complete;
      this.reportProgress({
        direction: "upload",
        bytesDone: offset,
        bytesTotal: op.size,
      });
    }
  }
  async push(folder) {
    for (const op of (await this.store.pending(this.scope, folder.id)).sort(
      (a, b) => {
        const da = !a.hash && !a.directory,
          db = !b.hash && !b.directory;
        return da !== db
          ? Number(db) - Number(da)
          : da
            ? b.path.localeCompare(a.path)
            : a.path.localeCompare(b.path);
      },
    )) {
      this.check();
      if (
        builtinExcluded(op.path) ||
        (op.path !== ".arcaignore" && this.policy?.ignores(op.path))
      ) {
        await this.store.dequeue(this.scope, folder.id, op.path);
        continue;
      }
      if (op.hash)
        await this.upload(op).catch((error) => {
          if (
            !isHubUnreachable(error) &&
            !["SYNC_INTERRUPTED", "SYNC_YIELD", "TRANSFER_REFUSED"].includes(
              error.code,
            )
          )
            this.verified.delete(this.files.object(this.scope, op.hash));
          throw error;
        });
      const result = await this.propose(op);
      // Indexing a row the hub has not written would let a hub-side save replace this edit without a conflict copy; the next scan proposes it again.
      if (result.unpublished) {
        await this.store.dequeue(this.scope, folder.id, op.path);
        continue;
      }
      // The acknowledged source hash is the baseline for safe materialization.
      if (result.row)
        await this.store.put(this.scope, {
          ...result.row,
          localHash: op.hash,
          ...(result.conflict && !result.row.directory && { unapplied: true }),
        });
      if (result.row && !result.conflict && result.row.path !== op.path) {
        const own = await this.store.current(this.scope, folder.id, op.path);
        if (own) await this.store.put(this.scope, { ...own, localHash: op.hash });
      }
      await this.store.dequeue(this.scope, folder.id, op.path);
    }
  }
  async apply(row, recovering = false, aliases = null) {
    if (builtinExcluded(row.path)) return;
    if (
      !recovering &&
      row.path !== ".arcaignore" &&
      this.policy?.ignores(row.path + (row.directory ? "/" : ""))
    )
      return;
    if (!(await this.files.exists(this.files.folder(this.scope, row.volume)))) throw missingRoot();
    const current = await this.store.current(this.scope, row.volume, row.path);
    // Resumed snapshots predate rows pushed since; the change feed after `through` delivers them.
    if (current && row.rev < current.rev) {
      if (recovering) await this.store.discard(this.scope, row);
      return;
    }
    const target = this.files.work(this.scope, row.volume, row.path);
    if (row.deleted && row.replacementPath) {
      await this.store.applied(this.scope, row);
      return;
    }
    if (!row.deleted) {
      const alias = (
        aliases || (await this.store.rows(this.scope, row.volume))
      ).find(
        (r) =>
          r.path !== row.path &&
          r.path.toLowerCase() === row.path.toLowerCase(),
      );
      if (alias) {
        const source = this.files.work(this.scope, row.volume, alias.path);
        if (await this.files.exists(source)) {
          const root = this.files.folder(this.scope, row.volume);
          let oldExact = false,
            newExact = false;
          for await (const entry of this.files.walk(root)) {
            oldExact ||= entry.path === alias.path;
            newExact ||= entry.path === row.path;
          }
          if (oldExact && newExact)
            throw new Error(
              `Both spellings exist: ${alias.path} and ${row.path}. Rename one before retrying.`,
            );
          if (oldExact) {
            await this.mkdirInside(row.volume, this.files.parent(target));
            await this.files.move(source, target);
            this.touch(row.volume);
          }
        }
      }
    }
    let exists = await this.files.exists(target);
    let info = exists ? await this.files.stat(target) : null;
    if (!row.deleted && exists && !!row.directory !== !!info?.directory) {
      if (
        !current ||
        current.deleted ||
        !!current.directory === !!row.directory
      )
        throw new Error(`Path type conflicts with local content: ${row.path}`);
      if (info.directory) await this.files.removeDirectory(target);
      else {
        const actual = await this.fingerprint(target, row.volume);
        if (actual !== (current.localHash ?? current.hash)) {
          const conflict = `${row.path}.conflict-mobile-${actual.slice(0, 12)}`;
          const kept = this.files.work(this.scope, row.volume, conflict);
          await this.files.copy(target, kept);
          await this.snapshotLocal(row.volume, conflict, kept, 0);
        }
        await this.files.remove(target);
      }
      exists = false;
      info = null;
    }
    if (row.directory) {
      if (exists && !info?.directory)
        throw new Error(
          "Directory conflicts with a local file; reconcile it first.",
        );
      await this.store.journal(this.scope, row);
      if (row.deleted) {
        if (exists && (await this.removeDirectory(target))) this.touch(row.volume);
      } else {
        await this.mkdirInside(row.volume, target);
        if (!exists) this.touch(row.volume);
      }
      await this.store.applied(this.scope, row);
      return;
    }
    if (info?.directory)
      throw new Error(
        "File conflicts with a local directory; reconcile it first.",
      );
    let actual = exists
      ? await this.localHash(target, row.volume, row.path)
      : null;
    // Recovery must rewrite its journal even when revision and bytes already match.
    if (
      !recovering &&
      !row.deleted &&
      current?.rev === row.rev &&
      current.hash === row.hash &&
      actual === row.hash
    ) {
      if (current.unapplied) await this.store.put(this.scope, row);
      return;
    }
    const baseline = current?.localHash ?? current?.hash;
    const temp = this.files.parent(target) + "/.arca-transfer-" + row.hash;
    const staged = !row.deleted && actual !== row.hash;
    await this.store.journal(this.scope, row);
    try {
      if (staged) {
        const pulling = this.pulling;
        await this.mkdirInside(row.volume, this.files.parent(target));
        await this.files.remove(temp);
        const placed = pulling?.placed.get(row.hash);
        const source =
          placed &&
          placed !== target &&
          (await this.files.exists(placed)) &&
          (await this.fingerprint(placed, row.volume)) === row.hash
            ? placed
            : null;
        const object = source ?? (await this.download(row.hash, row.size, row.volume));
        if (pulling && !source && !pulling.retained.has(row.hash)) {
          this.verified.delete(object);
          await this.files.move(object, temp);
          pulling.placed.set(row.hash, target);
        } else {
          await this.space(row.size);
          await this.files.copy(object, temp);
        }
      }
      let seen = await this.files.stat(target);
      if (seen?.directory)
        throw new Error(
          "File conflicts with a local directory; reconcile it first.",
        );
      actual = seen ? await this.localHash(target, row.volume, row.path) : null;
      // A size/mtime cache hit cannot prove a file is unedited before it is replaced or removed.
      if (seen && actual !== row.hash && actual === baseline)
        actual = await this.fingerprint(target, row.volume);
      const known = (hash) => !hash || hash === row.hash || hash === baseline;
      const preserve = async (hash) => {
        if (!staged || known(hash)) return;
        // An edit made after scanning remains a separate local file, including after crashes.
        const conflict = `${row.path}.conflict-mobile-${hash.slice(0, 12)}`;
        const kept = this.files.work(this.scope, row.volume, conflict);
        if (!(await this.files.exists(kept))) await this.files.copy(target, kept);
        await this.snapshotLocal(row.volume, conflict, kept, 0);
      };
      await preserve(actual);
      const latest = await this.files.stat(target);
      if (
        latest &&
        (!seen ||
          latest.mtime == null ||
          latest.size !== seen.size ||
          latest.mtime !== seen.mtime)
      ) {
        const now = await this.fingerprint(target, row.volume);
        if (now !== actual) await preserve(now);
        actual = now;
      }
      seen = latest;
      if (row.deleted) {
        if (seen && !known(actual)) this.lastInventory.delete(row.volume);
        else if (seen) {
          await this.files.remove(target);
          this.touch(row.volume);
        }
      } else if (staged) {
        await this.files.replace(temp, target);
        this.touch(row.volume);
        const landed = await this.files.stat(target);
        if (landed?.mtime != null)
          await this.rememberHash(target, target, landed, row.hash, row.volume, row.path);
      } else if (actual !== row.hash) this.lastInventory.delete(row.volume);
    } finally {
      if (staged) await this.files.remove(temp).catch(() => {});
    }
    await this.store.applied(this.scope, row);
  }
  async removeDirectory(target) {
    const names = await this.files.listNames(target);
    if (
      names.every(
        (name) =>
          disposableMetadata(name) ||
          /^\.arca-(transfer|copy)-/.test(name),
      )
    )
      for (const name of names) await this.files.remove(this.files.child(target, name));
    try {
      await this.files.removeDirectory(target);
      return true;
    } catch (error) {
      if ((await this.files.exists(target)) && (await this.files.listNames(target)).length)
        return false;
      throw error;
    }
  }
  async recoverApplying(volume, initialized) {
    const journaled = (await this.store.applying(this.scope, volume)).sort(
      (a, b) => b.path.localeCompare(a.path),
    );
    if (!journaled.length) return false;
    const index = await this.aliasIndex(volume);
    let awaiting = false;
    try {
      for (const row of journaled) {
        const current = await this.store.current(this.scope, volume, row.path);
        const aliases = index.aliases.get(row.path.toLowerCase()) || [];
        if (!(await this.awaitsDownload(row, aliases, current))) {
          rememberAlias(index.aliases, row.path);
          await this.isolated(row, () =>
            current?.unapplied ? this.applyWaiting(row) : this.apply(row, true, aliases),
          );
        } else if (initialized && (await this.supersededOnHub(row)))
          await this.store.discard(this.scope, row);
        else awaiting = true;
      }
    } finally {
      await this.resignAliases(volume, index);
    }
    return awaiting;
  }
  async publishedHead(row) {
    const { versions } = await this.client.api(
      `/v1/history?${new URLSearchParams({ volume: row.volume, path: row.path, limit: "1" })}`,
    );
    const head = versions[0];
    if (!(head?.rev > row.rev)) return null;
    const { files } = await this.client.api(
      `/v1/changes?${new URLSearchParams({ volume: row.volume, after: String(head.rev - 1), through: String(head.rev) })}`,
    );
    const published = files.find((other) => other.path === row.path && other.rev === head.rev);
    return published ? validRow(published, row.volume) : null;
  }
  async supersededOnHub(row) {
    try {
      if (!(await this.files.exists(this.files.partial(this.scope, row.hash))))
        return false;
      const published = await this.publishedHead(row);
      return !!published && !(published.deleted && published.replacementPath);
    } catch (error) {
      if (isHubUnreachable(error) || this.syncAbort?.signal.aborted) throw error;
      return false;
    }
  }
  cutsCycle(error) {
    return (
      ["SYNC_INTERRUPTED", "SYNC_YIELD", "TRANSFER_REFUSED", "MISSING_ROOT"].includes(error?.code) ||
      isHubUnreachable(error) ||
      !!this.syncAbort?.signal.aborted
    );
  }
  async applyWaiting(row) {
    try {
      await this.apply(row, true);
    } catch (error) {
      if (this.cutsCycle(error)) throw error;
      let head = null;
      try {
        head = await this.publishedHead(row);
      } catch (lookup) {
        if (this.cutsCycle(lookup)) throw lookup;
      }
      if (!head) throw error;
      await this.apply(head, true);
    }
  }
  async repairMissing(row) {
    this.check();
    const policy = row.path === ".arcaignore";
    let waiting = row;
    let failure;
    try {
      await this.apply(row, true);
      return;
    } catch (error) {
      if (this.cutsCycle(error)) throw error;
      failure = error;
    }
    try {
      const head = await this.publishedHead(row);
      if (head && !(policy && head.size > 65536)) {
        waiting = head;
        await this.apply(head, true);
        return;
      }
    } catch (error) {
      if (this.cutsCycle(error)) throw error;
    }
    if (policy) throw failure;
    await this.store.put(this.scope, { ...waiting, unapplied: true });
    await this.store.journal(this.scope, waiting);
  }
  // Defer only when the working file still holds its acknowledged baseline, or is absent with no live row, so scan cannot propose an edit or deletion.
  async awaitsDownload(row, aliases, current) {
    if (row.deleted || row.directory || builtinExcluded(row.path)) return false;
    if (aliases.some((other) => other.path !== row.path)) return false;
    const target = this.files.work(this.scope, row.volume, row.path);
    const info = await this.files.stat(target);
    if (!info) return !current || !!current.deleted;
    if (info.directory || !current || current.deleted || current.directory)
      return false;
    const actual = await this.localHash(target, row.volume, row.path);
    return (
      actual !== row.hash && actual === (current.localHash ?? current.hash)
    );
  }
  async isolated(row, work) {
    try {
      await work();
    } catch (error) {
      if (this.cutsCycle(error)) throw error;
      await this.store.journal(this.scope, row);
      this.rowIssues.set(row.volume, [
        ...(this.rowIssues.get(row.volume) || []),
        `${row.path}: ${error.message}`,
      ]);
    }
  }
  touch(volume) {
    this.folderChanges.set(volume, (this.folderChanges.get(volume) || 0) + 1);
  }
  // An insert always moves the highest rowid unless a delete freed it, and every delete moves the store's delete count.
  async aliasIndex(volume) {
    const key = `${this.scope}:${volume}`;
    const signature = await this.store.pathSignature(this.scope, volume);
    const cached = this.aliasIndexes.get(key);
    if (cached?.signature === signature) return cached;
    const index = { signature, aliases: new Map() };
    for (const path of await this.store.paths(this.scope, volume)) rememberAlias(index.aliases, path);
    this.aliasIndexes.set(key, index);
    return index;
  }
  // Call after the writes: every path written since the index was signed must already be remembered.
  async resignAliases(volume, index) {
    index.signature = await this.store.pathSignature(this.scope, volume).catch(() => null);
  }
  async pull(folder) {
    const pulling = (this.pulling = {
      retained: new Set(await this.store.transferHashes(this.scope)),
      placed: new Map(),
      index: null,
      inflight: null,
    });
    try {
      await this.pullFolder(folder);
    } catch (error) {
      if (pulling.index) {
        if (pulling.inflight) rememberAlias(pulling.index.aliases, pulling.inflight.path);
        await this.resignAliases(folder.id, pulling.index);
      }
      throw error;
    } finally {
      this.pulling = null;
    }
    this.aliasIndexes.delete(`${this.scope}:${folder.id}`);
  }
  async pullFolder(folder) {
    let through;
    let directoryDeletes = [];
    let deferredFiles = [];
    // Tombstones stay in the alias index; apply() has always matched case aliases against them.
    const pulling = this.pulling;
    const materialize = async (row) => {
      pulling.index ||= await this.aliasIndex(folder.id);
      const { aliases } = pulling.index;
      pulling.inflight = row;
      await this.isolated(row, () =>
        this.apply(row, false, aliases.get(row.path.toLowerCase()) || []),
      );
      pulling.inflight = null;
      rememberAlias(aliases, row.path);
    };
    const defer = (list, row) => {
      const index = list.findIndex((entry) => entry.path === row.path);
      if (index < 0) list.push(row);
      else list[index] = row;
    };
    const apply = async (row) => {
      validRow(row, folder.id);
      if (row.directory && row.deleted) defer(directoryDeletes, row);
      else if (
        !row.deleted &&
        !row.directory &&
        (
          await this.files.stat(
            this.files.work(this.scope, row.volume, row.path),
          )
        )?.directory
      )
        defer(deferredFiles, row);
      else await materialize(row);
    };
    if (!folder.initialized) {
      const saved = await this.store.snapshotCursor(this.scope, folder.id);
      for (let restarted = false; ; restarted = true) {
        const resume = !restarted && saved?.session ? saved : null;
        let session = resume?.session || null,
          after = resume?.after || "",
          paused = false;
        if (resume) {
          through = resume.through;
          directoryDeletes = resume.directoryDeletes || [];
          deferredFiles = resume.deferredFiles || [];
        } else {
          through = (
            await this.client.api(`/v1/changes?volume=${folder.id}&after=0`)
          ).through;
          directoryDeletes = [];
          deferredFiles = [];
        }
        try {
          do {
            this.check();
            const q = new URLSearchParams({
              volume: folder.id,
              limit: "250",
              ...(session ? { session, after } : {}),
            });
            const page = await this.client.api(`/v1/snapshot?${q}`);
            session = page.session;
            for (const row of page.files) {
              this.check();
              await apply(row);
            }
            after = page.next;
          } while (after);
          await this.store.saveSnapshotCursor(this.scope, folder.id, null);
          break;
        } catch (error) {
          if (
            session &&
            (["SYNC_YIELD", "SYNC_INTERRUPTED"].includes(error?.code) ||
              isHubUnreachable(error))
          ) {
            await this.store.saveSnapshotCursor(this.scope, folder.id, {
              session,
              after,
              through,
              directoryDeletes,
              deferredFiles,
            });
            paused = true;
            throw error;
          }
          if (restarted || error?.status !== 409 || !transientSnapshot(error)) {
            await this.store.saveSnapshotCursor(this.scope, folder.id, null);
            throw error;
          }
          session = null;
        } finally {
          if (session && !paused) this.releaseSnapshot(session);
        }
      }
    } else {
      const saved = await this.store.snapshotCursor(this.scope, folder.id);
      for (let restarted = false; ; restarted = true) {
        const resume = !restarted && saved?.feed && saved.cursor === folder.cursor ? saved : null;
        let after = resume ? resume.after : folder.cursor;
        through = resume?.through;
        directoryDeletes = resume?.directoryDeletes || [];
        deferredFiles = resume?.deferredFiles || [];
        let widen = false;
        let extend = !!resume;
        try {
          do {
            this.check();
            const q = new URLSearchParams({
              volume: folder.id,
              after: String(after),
              ...(through === undefined || widen ? {} : { through: String(through) }),
            });
            const page = await this.client.api(`/v1/changes?${q}`);
            through = page.through;
            widen = false;
            for (const row of page.files) {
              this.check();
              await apply(row);
            }
            after = page.next;
            // A resumed bound is older than the hub's head: read on to it so this pull ends as current as a fresh one.
            if (after === null && extend) {
              extend = false;
              widen = true;
              after = through;
            }
          } while (after !== null);
          break;
        } catch (error) {
          const resumable =
            through !== undefined &&
            (["SYNC_YIELD", "SYNC_INTERRUPTED"].includes(error?.code) || isHubUnreachable(error));
          await this.store.saveSnapshotCursor(
            this.scope,
            folder.id,
            resumable
              ? { feed: true, cursor: folder.cursor, after, through, directoryDeletes, deferredFiles }
              : null,
          );
          if (resumable || !resume || error?.status !== 409) throw error;
        }
      }
    }
    try {
      for (const row of directoryDeletes.sort((a, b) =>
        b.path.localeCompare(a.path),
      ))
        await materialize(row);
      for (const row of deferredFiles) await materialize(row);
      if (!Number.isSafeInteger(through) || through < 0)
        throw new Error("Invalid synchronization cursor");
      if ((await this.store.pending(this.scope, folder.id)).length)
        throw new Error(
          "Local changes are waiting to upload. Sync again to finish.",
        );
    } catch (error) {
      if (!["SYNC_YIELD", "SYNC_INTERRUPTED"].includes(error?.code) && !isHubUnreachable(error))
        await this.store.saveSnapshotCursor(this.scope, folder.id, null);
      throw error;
    }
    await this.store.complete(this.scope, folder.id, through);
  }
  async rename(name) {
    await this.requireActiveReplica();
    name = typeof name === "string" ? name.trim() : "";
    if (!name || name.length > 100 || /[\x00-\x1f\x7f]/.test(name))
      throw new Error("Enter a device name between 1 and 100 characters.");
    this.nameReportError = null;
    await this.store.set("name", name);
    this.changed();
    try {
      const connection = this.client.state().connection;
      if (!connection || connection.leaving || this.hubUnavailable) return false;
      await this.report(this.interactiveClient, { timeout: 5000 });
      this.nameReportError = null;
      return true;
    } catch (error) {
      this.nameReportError = error;
      // The saved name is sent again with the next machine report.
      return false;
    }
  }
  async report(client = this.client, options, { unlessSame = false } = {}) {
    const selected = (await this.store.folders(this.scope)).filter(
      (f) => f.selected,
    );
    const folders = selected;
    const albumFolderIds = selected
      .filter((f) => galleryConfig(f))
      .map((f) => f.id);

    const name = await this.store.get(
      "name",
      this.platform === "ios" ? "iPhone" : "Android",
    );
    const body = {
      machineId: this.client.state().connection.id,
      name,
      platform: this.platform,
      ...(REPORTABLE_VERSION.test(this.version || "") ? { version: this.version } : {}),
      arch: "",
      kernelRelease: "",
      uptimeSeconds: 0,
      phase: this.paused ? "paused" : this.error ? "error" : "idle",
      lastSync: await this.store.get(`lastSync:${this.scope}`),
      selectedFolders: folders.length,
      folderIds: folders.map((f) => f.id),
      albumFolderIds,
      streamedFolderIds: [
        ...new Set([
          ...Object.entries(await videoModes(this))
            .filter(([, mode]) => mode === "stream")
            .map(([id]) => id),
          ...(await streamedIds(this)),
        ]),
      ],
      indexedFiles: folders.reduce((n, f) => n + f.files, 0),
      indexedBytes: folders.reduce((n, f) => n + f.bytes, 0),
    };
    const identity = JSON.stringify({ ...body, indexedFiles: 0, indexedBytes: 0 });
    if (unlessSame && identity === this.reportedIdentity) return;
    await client.api("/v1/machine-report", body, options);
    this.reportedIdentity = identity;
  }
  sync(force = false, { scheduled = false, hubEvent = false } = {}) {
    if (this.picking || this.importing || this.removing || this.renaming || this.relocating)
      return Promise.resolve();
    if (this.active) {
      if (force || !scheduled || hubEvent) this.roundAsked = true;
      if (this.cut && !this.paused)
        return this.active.then(() => this.sync(force, { scheduled, hubEvent }));
      if (force) this.forceNext = true;
      else if (!scheduled) this.runAgain = true;
      if (force || !scheduled) this.retryNow?.();
      return this.active;
    }
    this.lastScheduledAt = Date.now();
    this.scheduled = scheduled;
    this.continuing = false;
    this.force =
      force || this.forceNext || Date.now() - this.lastFullScan > FULL_SCAN_MS;
    this.forceNext = false;
    this.runAgain = false;
    this.syncAbort = new AbortController();
    this.lastChangeAt = Date.now();
    const watchdog = setInterval(() => {
      if (Date.now() - this.lastChangeAt <= NO_PROGRESS_MS) return;
      if (this.focusTurn) {
        this.focus = null;
        void this.saveFocus();
      }
      this.suspend("watchdog");
    }, 30000);
    this.folderOutages.clear();
    this.active = (async () => {
      let offlineSince = 0;
      let attempt = 0;
      let outageAttempt = 0;
      try {
        for (;;) {
          this.holdingOffline = !!offlineSince;
          await this.cycle();
          this.continuing = true;
          this.force = this.forceNext;
          this.forceNext = false;
          const again = this.runAgain;
          this.runAgain = false;
          if (this.cut) break;
          if (
            this.hubUnavailable &&
            this.transfer.active &&
            (this.cycleAnswered || offlineSince)
          ) {
            offlineSince ||= Date.now();
            if (Date.now() - offlineSince >= this.offlineHoldMs) {
              this.trace.add("run", { ended: "hub unreachable for too long" });
              break;
            }
            await this.waitToRetry(this.retryDelay(attempt++));
            if (this.cut) {
              this.trace.add("run", { ended: this.cutCause });
              break;
            }
            continue;
          }
          offlineSince = 0;
          attempt = 0;
          if (this.outageRetry) await this.waitToRetry(this.retryDelay(outageAttempt++));
          else outageAttempt = 0;
          if (this.cut) {
            this.trace.add("run", { ended: this.cutCause });
            break;
          }
          if (
            !this.force &&
            !again &&
            !(this.transfer.active && this.moreGalleryWork && !this.error) &&
            !this.moreFolderWork
          )
            break;
        }
      } finally {
        clearInterval(watchdog);
        await this.transfer.end();
      }
    })().finally(() => {
      this.active = null;
      this.syncAbort = null;
    });
    return this.active;
  }
  hubAnswered() {
    this.connectionEpoch++;
    this.hubUnavailable = false;
    this.error = null;
    this.connectionChecked = true;
  }
  hubFailed(error) {
    if (["SYNC_INTERRUPTED", "CLIENT_BUSY", "REQUEST_CANCELLED"].includes(error.code))
      return;
    this.connectionChecked = true;
    this.hubUnavailable = isHubUnreachable(error);
    this.error = error.message;
  }
  async hubStillAnswers() {
    try {
      await this.refreshCatalog();
      this.check();
      return true;
    } catch {
      return false;
    }
  }
  async refreshCatalog() {
    const pending = this.interactiveClient.refresh({ owner: "sync" });
    const signal = this.syncAbort?.signal;
    try {
      return await (signal ? abortable(() => pending, signal) : pending);
    } catch (error) {
      // A cycle stopped by a local action still learns what the hub answered.
      if (signal?.aborted)
        pending.then(
          () => this.hubAnswered(),
          (failure) => this.hubFailed(failure),
        ).finally(() => this.changed());
      throw error;
    }
  }
  async cycle() {
    if (
      (await this.store.get("destroyPending", false)) ||
      (await this.store.get("onboarding"))
    ) {
      this.trace.add("cycle", { ended: "not set up" });
      return;
    }
    const startedAt = Date.now();
    const blocksBefore = this.blocks;
    let ended = "error";
    let failed = null;
    let yielded = false;
    this.busy = true;
    this.stopped = false;
    this.moreGalleryWork = false;
    this.moreFolderWork = false;
    this.outageRetry = false;
    this.cycleAnswered = false;
    if (!this.hubUnavailable) this.error = null;
    this.changed();
    try {
      try {
        await this.refreshCatalog();
      } catch (error) {
        if (!this.holdingOffline) await this.transfer.end().catch(() => {});
        throw error;
      }
      this.hubAnswered();
      this.cycleAnswered = true;
      const connection = this.client.state().connection;
      if (!connection?.linked) {
        await this.dropFocus();
        ended = "not linked";
        return;
      }
      if (this.scope !== connection.hubId) {
        await this.dropFocus();
        this.unsent.clear();
        this.uploaded.clear();
        this.scope = connection.hubId;
        await this.store.set("scope", this.scope);
        await this.loadFocus();
      }
      if (this.hashesPruned !== this.scope) {
        this.hashCache.clear();
        await this.store.pruneHashes(
          this.scope,
          (await this.store.folders(this.scope)).map((folder) =>
            this.files.folder(this.scope, folder.id),
          ),
        );
        this.hashesPruned = this.scope;
      }
      // Publish identity before potentially long file/photo transfers; a continuation cycle sends totals only at completion.
      await this.report(undefined, undefined, { unlessSame: this.continuing });
      if (this.paused) {
        ended = "paused";
        return;
      }
      const catalog = this.client.state().catalog;
      if (!catalog.directories || !catalog.pathTransitions)
        throw new Error(
          "Update the hub to synchronize directories and path changes safely.",
        );
      const errors = [];
      const settled = new Set();
      let deferred = false;
      const remoteBytes = new Map(catalog.volumes.map((v) => [v.id, Number(v.bytes) || 0]));
      const left = (f) => Math.max(0, (remoteBytes.get(f.id) || 0) - (Number(f.bytes) || 0));
      const ordered = (await this.store.folders(this.scope))
        .filter((f) => f.selected)
        .sort((a, b) => Number(!!b.initialized) - Number(!!a.initialized) || left(a) - left(b));
      const folders = [...ordered];
      const turnKey = `syncTurn:${this.scope}`;
      const cutAt = folders.findIndex((f) => f.id === this.syncTurn);
      if (cutAt >= 0) folders.push(...folders.splice(0, cutAt + 1));
      if (this.force) {
        this.lastFullScan = Date.now();
        await this.store.set(`fullScan:${this.scope}`, this.lastFullScan);
      }
      if (this.focus && !ordered.some((f) => f.id === this.focus)) this.focus = null;
      for (const id of this.waiting) if (!ordered.some((f) => f.id === id)) this.waiting.delete(id);
      if (!this.focus) {
        const next = ordered.find((f) => this.waiting.has(f.id));
        if (next) {
          this.focus = next.id;
          this.waiting.delete(next.id);
        }
      }
      const round =
        !this.focus || !this.continuing || this.force || this.roundAsked ||
        Date.now() >= this.roundAt + this.roundMs;
      if (round) {
        this.roundAsked = false;
        this.roundAt = Date.now();
      }
      this.sharedUntil = 0;
      const focused = folders.find((f) => f.id === this.focus);
      const visits = round ? [...folders.filter((f) => f !== focused), ...(focused ? [focused] : [])] : [focused];
      // Once a minute the synced folder that has waited longest downloads for a turn; a first download waits for the focus.
      const relieved =
        round && Date.now() >= this.relievedAt + this.roundMs
          ? ([...this.waiting].find((id) => folders.find((f) => f.id === id)?.initialized) ?? null)
          : null;
      if (relieved) {
        this.relievedAt = Date.now();
        // It goes behind the others whether or not its turn reaches the download.
        this.waiting.delete(relieved);
        this.waiting.add(relieved);
      }
      await this.saveFocus();
      const headsAt = Date.now();
      const heads = new Map(
        visits.map((folder) => [
          folder.id,
          this.ignoreHead(folder.id).catch((error) => ({ error })),
        ]),
      );
      const outageIssue = "The hub did not complete this folder's requests. Arca retries it shortly.";
      const ready = new Map();
      const settle = (folder) => {
        settled.add(folder.id);
        this.waiting.delete(folder.id);
        this.unsent.delete(folder.id);
        if (this.focus === folder.id) this.focus = null;
      };
      this.rotating = folders.length > 1;
      let owed = false;
      const turn = async (folder, down) => {
        this.focusTurn = folder.id === this.focus;
        this.focusSince = Date.now();
        // After uploads that outlasted their time the focus has a minute of its own, whatever rounds those uploads raised.
        this.focusFloor = owed ? this.roundMs : this.turnMs;
        this.downTurn = down;
        this.syncingVolume = folder.id;
        if (!down) this.rowIssues.delete(folder.id);
        this.changed();
        let galleryError = null;
        let pushing = false;
        let phase = down ? "download" : "prepare";
        try {
          if (!down) {
            this.startTurn();
            this.unsent.delete(folder.id);
            const remote = catalog.volumes.find((v) => v.id === folder.id);
            if (remote.policyError) throw new Error(remote.policyError);
            const album = galleryConfig(folder);
            if (album?.mode === "damaged") throw new Error(album.issue);
            if (album?.mode !== "converting") await this.requireRoot(folder.id);
            else {
              await this.files.mkdir(this.files.folder(this.scope, folder.id));
              // Restore missing working files before scanning, or the scan proposes them as shared deletions.
              for (const row of await this.store.rows(this.scope, folder.id))
                if (
                  !row.deleted &&
                  !(await this.files.exists(
                    this.files.work(this.scope, folder.id, row.path),
                  ))
                )
                  await this.repairMissing(row);
              await this.store.setGallery(this.scope, folder.id, {
                ...album,
                mode: "source",
              });
            }
            this.policy = null;
            const awaiting = await this.recoverApplying(
              folder.id,
              !!folder.initialized,
            );
            await this.syncIgnore(
              folder,
              Date.now() - headsAt < IGNORE_HEAD_MS ? heads.get(folder.id) : null,
            );
            const journal = (await this.store.get(this.journalKey(folder.id), [])) || [];
            let scanned = false;
            const inventoryDue =
              (!this.scheduled && !this.continuing) ||
              this.force ||
              Date.now() - (this.lastInventory.get(folder.id) || 0) >= INVENTORY_MS ||
              (await this.store.pending(this.scope, folder.id)).length > 0;
            this.inventoryDue.set(folder.id, inventoryDue);
            if (inventoryDue) {
              await this.scan(folder);
              scanned = true;
              this.lastInventory.set(folder.id, Date.now());
              await this.store.set(this.inventoryKey(folder.id), Date.now());
            }
            // A turn is too short to send files behind another folder's focus: there uploads last up to a minute.
            this.turnDeadline = Date.now() + this.turnMs;
            this.turnShare = !!this.focus && this.focus !== folder.id;
            pushing = true;
            phase = "upload";
            await this.push(folder);
            pushing = false;
            // Album uploads run before any download so a large download cannot starve them, and photos take the minute too.
            if (galleryConfig(folder)) {
              this.startTurn(true);
              phase = "photos";
              const before = this.blocks;
              try {
                await this.gallery.cycle(folder);
              } catch (error) {
                if (error.code === "SYNC_YIELD") {
                  yielded = true;
                  this.trace.add("folder", { folder: folder.id, during: "photos", ended: "yielded" });
                  this.moreFolderWork = true;
                  if (!this.focus && !this.waiting.size) this.focus = folder.id;
                  else if (this.focus !== folder.id) this.unsent.add(folder.id);
                } else if (
                  error.code === "SYNC_INTERRUPTED" ||
                  isHubUnreachable(error)
                )
                  throw error;
                else {
                  galleryError = error;
                  this.trace.add("folder", { folder: folder.id, during: "photos", ended: "failed", error });
                }
              }
              // Cut inside a photo or ended between two, a pass that sent and has photos still due is owed.
              owed ||= this.blocks > before && !!(await this.store.galleryWork(this.scope, folder.id, Date.now(), 1)).length;
            }
            if (this.waiting.has(folder.id) && folder.id !== relieved) {
              this.moreFolderWork = true;
              if (galleryError) await this.store.issue(this.scope, folder.id, galleryError.message);
              return;
            }
            ready.set(folder.id, { awaiting, scanned, journal, galleryError, policy: this.policy });
            return;
          }
          const prepared = ready.get(folder.id);
          galleryError = prepared.galleryError;
          this.policy = prepared.policy;
          this.startTurn();
          if (prepared.awaiting) {
            const index = await this.aliasIndex(folder.id);
            try {
              for (const row of (
                await this.store.applying(this.scope, folder.id)
              ).sort((a, b) => b.path.localeCompare(a.path))) {
                const aliases = index.aliases.get(row.path.toLowerCase()) || [];
                rememberAlias(index.aliases, row.path);
                await this.isolated(row, () => this.apply(row, true, aliases));
              }
            } finally {
              await this.resignAliases(folder.id, index);
            }
            this.startTurn();
          }
          await this.pull(await this.store.folder(this.scope, folder.id));
          if (prepared.scanned && prepared.journal.length)
            if (isMusicFolder(catalog, folder.id))
              this.journalCut.set(folder.id, prepared.journal.at(-1).seq);
            else await this.forgetLocal(folder.id, prepared.journal.at(-1).seq);
          if (this.focus === folder.id) this.focus = null;
          this.waiting.delete(folder.id);
          const failed = this.rowIssues.get(folder.id);
          if (failed?.length)
            throw new Error(
              `Could not sync ${fileCount(failed.length)}: ${failed.slice(0, 3).join("; ")}`,
            );
          if (galleryError) throw galleryError;
          this.folderOutages.delete(folder.id);
        } catch (e) {
          if (e.code === "SYNC_YIELD") yielded = true;
          if (e !== galleryError)
            this.trace.add("folder", {
              folder: folder.id,
              during: phase,
              ...(e.code === "SYNC_YIELD"
                ? { ended: "yielded" }
                : this.cut || e.code === "SYNC_INTERRUPTED"
                  ? { ended: this.cutCause, error: e.code === "SYNC_INTERRUPTED" ? null : e }
                  : { ended: "failed", error: e }),
            });
          if (e.code === "SYNC_YIELD") {
            if (pushing) owed = true;
            this.moreFolderWork = true;
            this.folderOutages.delete(folder.id);
            if (galleryError)
              await this.store.issue(this.scope, folder.id, galleryError.message);
            if (!this.focus && !this.waiting.size) this.focus = folder.id;
            else if (down && this.focus !== folder.id) this.waiting.add(folder.id);
            else if (this.focus !== folder.id) this.unsent.add(folder.id);
            return this.focus === folder.id && down;
          }
          if (this.syncAbort?.signal.aborted) this.check();
          if (e.code === "SYNC_INTERRUPTED") throw e;
          let message = e.message;
          if (isHubUnreachable(e)) {
            if (!(await this.hubStillAnswers())) {
              this.roundAsked = true;
              this.check();
              throw e;
            }
            const outages = (this.folderOutages.get(folder.id) || 0) + 1;
            this.folderOutages.set(folder.id, outages);
            this.outageAt.set(folder.id, Date.now());
            if (this.focus === folder.id) {
              this.focus = null;
              this.roundAsked = true;
            }
            if (outages < FOLDER_OUTAGE_RETRIES) {
              this.moreFolderWork = true;
              this.outageRetry = true;
              return;
            }
            message =
              galleryError?.message ||
              (await this.store.folder(this.scope, folder.id))?.issue ||
              outageIssue;
          } else if (transientSnapshot(e)) {
            deferred = true;
            if (this.focus === folder.id) this.focus = null;
            return;
          }
          await this.store.issue(this.scope, folder.id, message);
          settle(folder);
          errors.push(`${folder.name}: ${message}`);
        } finally {
          this.turnDeadline = null;
          this.focusTurn = this.downTurn = this.turnShare = false;
          this.syncingVolume = null;
          this.changed();
        }
      };
      try {
        for (const folder of visits) {
          this.check();
          if (await this.store.get(`removing:${this.scope}:${folder.id}`, false)) {
            settle(folder);
            continue;
          }
          await this.matchFingerprint(folder.id);
          if (!catalog.volumes.some((v) => v.id === folder.id)) {
            settle(folder);
            this.trace.add("folder", { folder: folder.id, during: "prepare", ended: "no longer shared" });
            await this.store.issue(
              this.scope,
              folder.id,
              "This folder is no longer shared by the hub. Export local changes before removing it.",
            );
            continue;
          }
          if (this.folderOutages.get(folder.id) >= FOLDER_OUTAGE_RETRIES) {
            // A sync lasts as long as another folder's transfer, so the folder rests and is tried again in it.
            if (Date.now() - this.outageAt.get(folder.id) < this.outageRestMs) {
              settle(folder);
              this.trace.add("folder", { folder: folder.id, during: "prepare", ended: "resting after failures" });
              errors.push(`${folder.name}: ${folder.issue || outageIssue}`);
              continue;
            }
            this.folderOutages.delete(folder.id);
          }
          await turn(folder, false);
        }
        const downs = visits.filter((folder) => ready.has(folder.id));
        while (downs.length) {
          this.check();
          if (await turn(downs.shift(), true)) break;
        }
        for (const folder of downs) {
          const { galleryError } = ready.get(folder.id);
          if (galleryError) await this.store.issue(this.scope, folder.id, galleryError.message);
        }
      } finally {
        if (this.paused) {
          this.focus = null;
          this.waiting.clear();
        }
        await this.saveFocus();
      }
      if (errors.length || deferred || this.outageRetry) this.roundAsked = true;
      if (this.waiting.size || this.unsent.size) this.moreFolderWork = true;
      // A folder whose uploads yielded behind the focus must not wait for the round timer once the focus is done.
      if (this.unsent.size && !this.focus) this.roundAsked = true;
      if (this.syncTurn) {
        this.syncTurn = null;
        await this.turnMarked;
        await this.store.set(turnKey, null).catch(() => {});
      }
      await this.cleanTransferObjects(this.scope).catch(() => {});
      const complete = !errors.length && !this.moreFolderWork && !deferred;
      await refreshMusic(this, { covers: complete });
      if (errors.length) {
        this.error = errors.join("; ");
        await this.report();
        throw new Error(this.error);
      }
      if (!complete) {
        ended = yielded ? "yielded" : "more work";
        return;
      }
      await warmViews(this, folders);
      await this.store.set(`lastSync:${this.scope}`, new Date().toISOString());
      await this.report();
      try {
        if (
          await this.verifyHashes(
            folders.filter((folder) => !settled.has(folder.id)),
            Date.now() + VERIFY_MS,
          )
        )
          this.moreFolderWork = true;
      } catch (error) {
        if (error.code !== "SYNC_INTERRUPTED") throw error;
        ended = this.cutCause;
        return;
      }
      ended = this.moreFolderWork || this.moreGalleryWork ? "more work" : "complete";
    } catch (e) {
      failed = e;
      ended = this.cut || e.code === "SYNC_INTERRUPTED" ? this.cutCause : isHubUnreachable(e) ? "hub unreachable" : "error";
      this.hubFailed(e);
    } finally {
      this.trace.add("cycle", {
        ended,
        ms: Date.now() - startedAt,
        blocks: this.blocks - blocksBefore,
        error: failed,
      });
      this.syncingVolume = null;
      this.busy = false;
      this.progress = null;
      this.changed();
      if (!this.stopped && !this.paused) {
        const conditions = conditionNotices({
          error: this.error,
          hubName: this.client.state().catalog?.name,
          catalog: this.client.state().catalog,
          volumes: await Promise.resolve()
            .then(() => this.store.folders(this.scope))
            .catch(() => []),
        });
        await this.notify(null, null, { conditions });
      }
    }
  }
  async withImportPicker(work) {
    if (this.picking) throw new Error("A file selection is already open.");
    // Returning from the native picker emits AppState.active. Reserve the
    // complete selection/import batch so foreground and background sync wait.
    this.picking = true;
    this.changed();
    try {
      if (this.active) this.stop();
      return await work();
    } finally {
      this.picking = false;
      this.changed();
    }
  }
  async importFile(volume, name, source, { owned = false } = {}) {
    await this.requireActiveReplica();
    validPath(name);
    if (builtinExcluded(name))
      throw new Error("This kind of file is always excluded from sync.");
    // Callers hold picking/importing, so no cycle restarts before the copy lands.
    await this.quiet();
    const folder = await this.store.folder(this.scope, volume);
    if (!folder?.selected) throw new Error("Start syncing this folder first");
    await this.requireRoot(volume);
    const size = (await this.files.stat(source)).size;
    await this.space(owned ? 0 : size * 2);
    const incoming = await this.fingerprint(source, volume);
    const conflict = `${name}.conflict-import-${incoming.slice(0, 12)}`;
    const candidates = [
      name,
      conflict,
      ...Array.from({ length: 98 }, (_, n) => `${conflict}-${n + 2}`),
    ];
    let destination = null;
    for (const candidate of candidates) {
      const target = this.files.work(this.scope, volume, candidate);
      const present = await this.files.stat(target);
      if (!present) {
        destination = target;
        break;
      }
      if (
        !present.directory &&
        present.size === size &&
        (await this.fingerprint(target, volume)) === incoming
      )
        return;
    }
    if (!destination)
      throw new Error("Too many conflicting copies of this file already exist.");
    await this.inventoryNow(volume);
    await this.files.clearStaged(this.files.parent(destination));
    await this.mkdirInside(volume, this.files.parent(destination));
    if (owned) await this.files.adopt(source, destination);
    else await this.files.copy(source, destination);
    this.changed();
  }
  async renameFile(volume, name, newName, rev) {
    if (this.renaming || this.removing || this.importing || this.picking)
      throw new Error("Wait for the current operation to finish.");
    this.renaming = true;
    let result;
    try {
      if (this.active) {
        this.stop();
        await this.active;
      }
      await this.requireActiveReplica();
      result = await this.moveFile(volume, name, newName, { rev });
    } finally {
      this.renaming = false;
    }
    await publishMusic(this).catch(() => {});
    this.musicTick = (this.musicTick || 0) + 1;
    this.changed();
    return result;
  }
  async moveFile(volume, name, newName, { rev } = {}) {
    validPath(name);
    const destination = validPath(renamedPath(name, newName));
    const folder = await this.store.folder(this.scope, volume);
    if (!folder?.selected) throw new Error("Start syncing this folder first");
    if (galleryConfig(folder)?.mode === "damaged")
      throw new Error(DAMAGED_GALLERY);
    const row = await this.store.current(this.scope, volume, name);
    const file = this.files.work(this.scope, volume, name);
    const info = await this.files.stat(file);
    if (!info || info.directory || row?.directory)
      throw new Error("Only synced files can be renamed here.");
    if (row && !row.deleted && (row.unapplied || (rev != null && row.rev !== Number(rev))))
      throw new Error("File changed. Reload before renaming.");
    if ([name, destination].some(await folderExclusion(this, volume)))
      throw new Error("Excluded files cannot be renamed here.");
    if (destination === name) return { path: name };
    const rows = await this.store.rows(this.scope, volume);
    if (
      rows.some(
        (other) =>
          !other.deleted &&
          other.path !== name &&
          other.path.toLowerCase() === destination.toLowerCase(),
      )
    )
      throw new Error("A file or folder with that name already exists.");
    const parent = this.files.parent(file);
    // Include unsynced and excluded siblings in collision checks.
    const siblings = await this.files.listNames(parent);
    if (
      siblings.some(
        (entry) =>
          entry !== name.split("/").at(-1) &&
          entry.toLowerCase() === newName.toLowerCase(),
      )
    )
      throw new Error("A file or folder with that name already exists.");
    await this.inventoryNow(volume);
    await this.files.move(
      file,
      this.files.work(this.scope, volume, destination),
    );
    this.hashCache.delete(file);
    await this.noteLocal(volume, { kind: "rename", from: name, to: destination }).catch(() => {});
    await this.retargetPlaylists(volume, name, destination);
    this.changed();
    return { path: destination };
  }
  async retargetPlaylists(volume, from, to) {
    if (!isMusicFolder(this.client.state().catalog, volume)) return;
    const directory = this.files.work(this.scope, volume, playlists.PLAYLIST_DIRECTORY);
    if (!(await this.files.exists(directory))) return;
    const excluded = await folderExclusion(this, volume);
    for (const name of await this.files.listNames(directory)) {
      const path = `${playlists.PLAYLIST_DIRECTORY}/${name.normalize("NFC")}`;
      if (!playlists.isEditablePlaylist(path) || excluded(path)) continue;
      let text;
      try {
        text = await this.readPlaylist(this.files.work(this.scope, volume, path));
      } catch {
        continue;
      }
      const next = playlists.moveTrack(text, path, from, to);
      if (next !== null) await this.writePlaylist(volume, path, next);
    }
  }
  async readPlaylist(uri) {
    const info = await this.files.stat(uri);
    if (info?.size > playlists.PLAYLIST_BYTES)
      throw new Error("This playlist is too large to change here.");
    return playlists.editableText(await this.files.text(uri));
  }
  async writePlaylist(volume, path, text) {
    const target = this.files.work(this.scope, volume, path);
    const staged = this.files.staged(target);
    await this.inventoryNow(volume);
    await this.mkdirInside(volume, this.files.parent(target));
    try {
      await this.files.write(staged, new TextEncoder().encode(text));
      await this.files.replace(staged, target);
    } catch (error) {
      await this.files.remove(staged).catch(() => {});
      throw error;
    }
    // A same-size edit within one mtime tick would otherwise reuse the stale cached hash and never sync.
    const stat = await this.files.stat(target);
    await this.rememberHash(target, target, stat, await this.fingerprint(target, volume), volume, path);
  }
  async playlistEdit(volume, path, work) {
    if (this.renaming || this.removing || this.importing || this.picking)
      throw new Error("Wait for the current operation to finish.");
    this.renaming = true;
    try {
      if (this.active) {
        this.stop();
        await this.active;
      }
      await this.requireActiveReplica();
      const folder = await this.store.folder(this.scope, volume);
      if (!folder?.selected) throw new Error("Start syncing this folder first");
      if (!isMusicFolder(this.client.state().catalog, volume))
        throw new Error("Playlists belong to music folders.");
      await this.requireRoot(volume);
      if ((await folderExclusion(this, volume))(path))
        throw new Error("Excluded files cannot be edited here.");
      const result = await work();
      this.changed();
      return result;
    } finally {
      this.renaming = false;
    }
  }
  async editPlaylist(volume, path, edit) {
    if (!playlists.isEditablePlaylist(path))
      throw new Error("Only .m3u8 playlists in Playlists/ can be changed here.");
    return this.playlistEdit(volume, path, async () => {
      const next = edit(await this.localPlaylist(volume, path));
      if (next === null)
        throw new Error("This playlist changed. Try again.");
      await this.writePlaylist(volume, path, next);
      return { path };
    });
  }
  async localPlaylist(volume, path) {
    const file = this.files.work(this.scope, volume, path);
    if (!(await this.files.exists(file)))
      throw new Error("This playlist is not on this phone yet. Sync and try again.");
    return this.readPlaylist(file);
  }
  async addToPlaylist(volume, path, track) {
    validPath(track);
    return this.editPlaylist(volume, path, (text) =>
      playlists.appendEntry(text, path, track),
    );
  }
  async removeFromPlaylist(volume, path, position, track) {
    return this.editPlaylist(volume, path, (text) =>
      playlists.removeEntry(text, path, position, track),
    );
  }
  async createPlaylist(volume, name, track) {
    validPath(track);
    const path = validPath(playlists.playlistPath(name));
    return this.playlistEdit(volume, path, async () => {
      const file = this.files.work(this.scope, volume, path);
      const directory = this.files.parent(file);
      const taken = [
        ...(await this.store.rows(this.scope, volume))
          .filter((row) => !row.deleted)
          .map((row) => row.path),
        ...((await this.files.exists(directory))
          ? (await this.files.listNames(directory)).map(
              (entry) => `${playlists.PLAYLIST_DIRECTORY}/${entry}`,
            )
          : []),
      ];
      if (taken.some((entry) => entry.normalize("NFC").toLowerCase() === path.toLowerCase()))
        throw new Error("A playlist with that name already exists.");
      await this.writePlaylist(
        volume,
        path,
        playlists.createPlaylist(name, path, [track]),
      );
      return { path };
    });
  }
  async renamePlaylist(volume, path, name) {
    if (!playlists.isEditablePlaylist(path))
      throw new Error("Only .m3u8 playlists in Playlists/ can be changed here.");
    const target = validPath(playlists.playlistPath(name));
    return this.playlistEdit(volume, path, async () => {
      const next = playlists.renamePlaylist(await this.localPlaylist(volume, path), name);
      const renamed =
        target === path
          ? path
          : (await this.moveFile(volume, path, target.split("/").at(-1))).path;
      await this.writePlaylist(volume, renamed, next);
      return { path: renamed };
    });
  }
  async removeFile(volume, name) {
    validPath(name);
    if (this.renaming || this.removing || this.importing || this.picking)
      throw new Error("Wait for the current operation to finish.");
    this.removing = true;
    try {
      if (this.active) {
        this.stop();
        await this.active;
      }
      await this.requireActiveReplica();
      const folder = await this.store.folder(this.scope, volume);
      if (!folder?.selected) throw new Error("Start syncing this folder first");
      if (galleryConfig(folder)?.mode === "damaged")
        throw new Error(DAMAGED_GALLERY);
      const row = await this.store.current(this.scope, volume, name);
      const file = this.files.work(this.scope, volume, name);
      const info = await this.files.stat(file);
      if (!info || info.directory || row?.directory)
        throw new Error("This file is not on this phone.");
      await this.inventoryNow(volume);
      await this.files.remove(file);
      await this.noteLocal(volume, { kind: "remove", path: name });
      this.changed();
    } finally {
      this.removing = false;
    }
    await publishMusic(this).catch(() => {});
    this.musicTick = (this.musicTick || 0) + 1;
    this.changed();
  }
  async hasUnsyncedContent(volume, name) {
    validPath(name);
    const file = this.files.work(this.scope, volume, name);
    const info = await this.files.stat(file);
    if (!info || info.directory) return false;
    const hash = await this.localHash(file, volume, name);
    return !(await this.store.rows(this.scope, volume)).some(
      (row) => !row.deleted && !row.directory && row.hash === hash,
    );
  }
  journalKey(volume) {
    return `journal:${this.scope}:${volume}`;
  }
  async noteLocal(volume, op) {
    const key = this.journalKey(volume);
    const entries = (await this.store.get(key, [])) || [];
    await this.store.set(key, [
      ...entries,
      { ...op, seq: Math.max(Date.now(), (entries.at(-1)?.seq || 0) + 1) },
    ]);
  }
  async forgetLocal(volume, seq) {
    const key = this.journalKey(volume);
    const entries = (await this.store.get(key, [])) || [];
    if (entries.some((entry) => entry.seq <= seq))
      await this.store.set(key, entries.filter((entry) => entry.seq > seq));
  }
}
