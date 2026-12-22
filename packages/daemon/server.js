import {
  registerGalleryAsset,
  deleteGalleryAsset,
  galleryRemovalEvents,
} from "./gallery-actions.js";
import { cachedActivity, cachedFileHistory } from "./history-cache.js";
import { ChangeFeed } from "./change-feed.js";
import { ImageMaintenance } from "./image-maintenance.js";
import {
  STREAM_CHUNK,
  byteRange,
  galleryMedia,
  streamGalleryMedia,
} from "./gallery-media.js";
import { Gallery, mediaKind } from "./gallery.js";
import { IGNORE_FILE } from "./exclusions.js";
import { Music, audioType } from "./music.js";
import { Video } from "./video.js";
import {
  PLAYER_ORIGINS,
  VIDEO_TICKET_ROUTES,
  hlsSession,
  loopbackAllowed,
  serveHls,
  serveVideoTicket,
  videoRoute,
} from "./video-routes.js";
import { VideoSessions } from "./video-sessions.js";
import { VideoDownloads } from "./video-downloads.js";
import { conditionNotices } from "../../apps/desktop/src/notice-contract.js";
import { inspectSetupRoot } from "./setup.js";
import { scopedActivity, historyFolderIds } from "../core/scoped-activity.js";
import {
  ACTIVE_POLL_MS,
  IDLE_POLL_MS,
  normalDelay,
} from "./sync-work.js";
import { watchFolder } from "./folder-watch.js";
import { folderPreview } from "./folder-preview.js";
import { filePreview } from "./file-preview.js";
import { searchLocal } from "./search.js";
import { remoteLibraries } from "./search-remote.js";
import { acceptReport, assertReportedFolder, machines, playerRoute, refusePhoneBackup } from "./machines.js";
import { clearPosition, listPositions, mergePositions, savePosition } from "./audio-positions.js";
import { listFavorites, saveFavorites } from "./favorites.js";
import { shortCode, normalizeCode, Attempts } from "./codes.js";
import { listPage, browsePage } from "./pages.js";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import zlib from "node:zlib";
import { pipeline } from "node:stream/promises";
import { scanFile, zipStream } from "./zip.js";
import {
  moveFolder,
  retentionPlan,
  applyRetention,
  folderRetentionOptions,
  releaseReplicaObjects,
} from "./maintenance.js";
import { snapshotCapacity, snapshotPage } from "./snapshots.js";
import { Web, hostName, REFERENCE_MISMATCH } from "./web.js";
import { tailAddress } from "./tailscale.js";
import { Engine, HUB_UNAVAILABLE, STREAM_ONLY_EDIT, STREAMED_EDIT } from "./engine.js";
import { fromHub, streamedCover, streamedLibrary, streamedMedia, streamedTrack, trackOf } from "./music-routes.js";
import {
  Network,
  verifiedTailnetURL,
  verifiedLanURL,
  lanAddress,
  tuneServer,
} from "./network.js";
import {
  runtimeInstallation,
  digest,
  token,
  fail,
  hashFileAsync,
  fingerprintMatches,
  atomic,
  requireSpace,
  deleteSyncedCopy,
  fileSignature,
  syncDirectory,
  validPath,
  withinPath,
  insidePath,
  stateOverlap,
} from "./storage.js";

const attachment = (name) =>
  `attachment; filename*=UTF-8''${encodeURIComponent(name).replace(/'/g, "%27")}`;
const archiveName = (name) =>
  name.replace(/[\\/<>:"|?*\x00-\x1f]/g, "_").replace(/[. ]+$/, "") || "Photos";

async function body(req, limit = 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) fail("Request too large", 413);
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}
const LAST_SEEN_REFRESH_MS = 30000;
// JSON past this size goes gzipped to a remote client that accepts it: a Movies & TV library is megabytes of repeated keys over a tailnet link.
const GZIP_MIN_BYTES = 1024;
const acceptsGzip = (value) => /\bgzip\b(?!\s*;\s*q=0(?:\.0+)?(?![.\d]))/i.test(value || "");
const sameOrigin = (a, b) => {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
};

const previewSize = (value) =>
  value === "medium" || value === "large" ? value : "thumb";
function equal(a, b) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
const ARCHIVE_ITEMS = 10000;
const MUSIC_DOWNLOAD_ROUTES = [
  "/v1/music/downloads",
  "/v1/music/download",
  "/v1/music/download/cancel",
  "/v1/music/download/remove",
];
export const CONNECTION_GRACE_MS = 2000;
export const SHUTDOWN_MS = 8000;
const heldLocks = new Set();
function releaseLock(lock) {
  heldLocks.delete(lock);
  fs.unlinkSync(lock);
}
export async function start(home, options = {}) {
  const lock = path.join(path.resolve(home), "daemon.lock");
  try {
    fs.writeFileSync(lock, String(process.pid), { flag: "wx", mode: 0o600 });
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
    const pid = Number(fs.readFileSync(lock, "utf8"));
    try {
      if (pid === process.pid && !heldLocks.has(lock)) throw Object.assign(new Error("stale"), { code: "ESRCH" });
      process.kill(pid, 0);
      fail("A daemon already owns this state directory", 409);
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
      releaseLock(lock);
      fs.writeFileSync(lock, String(process.pid), { flag: "wx", mode: 0o600 });
    }
  }
  heldLocks.add(lock);
  let engine;
  try {
    engine = new Engine(home);
    if (!["hub", "replica"].includes(engine.config.role)) {
      engine.close();
      fail("Only hub and replica daemons are supported");
    }
    if (engine.config.role === "hub")
      try {
        engine.store.historyEpoch();
      } catch (e) {
        engine.close();
        throw e;
      }
  } catch (e) {
    releaseLock(lock);
    throw e;
  }
  if (options.metadataTimeoutMs)
    engine.metadataTimeoutMs = options.metadataTimeoutMs;
  const s = engine.store;
  const config = engine.config;
  if (options.transferIdleMs) engine.transferIdleMs = options.transferIdleMs;
  if (runtimeInstallation === "desktop" && config.installation !== "desktop") {
    config.installation = "desktop";
    s.saveConfig();
  }
  const webEnabled = config.installation !== "desktop";
  const network = new Network(engine, options.network);
  const unreachable = (origin) =>
    fail(`Could not reach a hub at ${origin}. Check the address and that the hub is running.`, 503);
  const reach = async (address, work) => {
    try {
      return await work();
    } catch (error) {
      if (error.status) throw error;
      let origin = address;
      try {
        origin = new URL(address).origin;
      } catch {}
      console.error(`Hub at ${origin} not reached: ${error.cause?.code || error.name}`);
      unreachable(origin);
    }
  };
  const hubAddress = async (b) => {
    let remote;
    try {
      remote = new URL(b.url);
    } catch {
      fail("Invalid hub URL");
    }
    if (
      !["http:", "https:"].includes(remote.protocol) ||
      remote.username ||
      remote.password ||
      remote.search ||
      remote.hash
    )
      fail("Invalid hub URL");
    if (
      remote.protocol === "http:" &&
      !["localhost", "127.0.0.1", "[::1]"].includes(remote.hostname) &&
      !b.privateNetwork
    )
      remote = lanAddress(remote.hostname)
        ? await verifiedLanURL(remote)
        : await verifiedTailnetURL(remote, await network.detector.read(true));
    return remote;
  };
  const hubCatalog = async (origin, token) => {
    const response = await fetch(`${origin}/v1/catalog`, {
      redirect: "error",
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10000),
    });
    if (response.status === 401) fail("The hub refused this device's credential. Pair it again with a new code.", 409, "HUB_REFUSED");
    if (!response.ok) {
      const reason = await response.json().then((body) => (typeof body?.error === "string" ? body.error.slice(0, 300) : ""), () => "");
      if (response.status >= 500) fail(reason || `The hub at ${origin} did not answer (${response.status}). Try again when it is running.`, 503);
      fail(reason || `The hub at ${origin} refused the request (${response.status}).`, response.status === 403 || response.status === 412 ? response.status : 502);
    }
    const chunks = [];
    let received = 0;
    for await (const chunk of response.body) {
      received += chunk.length;
      if (received > 16 * 1024 * 1024) fail("The hub's catalog is too large", 502);
      chunks.push(chunk);
    }
    let catalog;
    try {
      catalog = JSON.parse(Buffer.concat(chunks).toString());
    } catch {
      fail("Invalid hub catalog", 502);
    }
    if (catalog?.protocol !== 1) fail("Unsupported hub protocol");
    const text = (value, limit) =>
      typeof value === "string" && value.length <= limit && !/[\x00-\x1f]/.test(value);
    if (
      !/^[\w-]{1,64}$/.test(catalog.id ?? "") ||
      !text(catalog.name, 100) ||
      !Array.isArray(catalog.volumes) ||
      catalog.volumes.length > 1000 ||
      catalog.volumes.some(
        (v) =>
          !/^[\w-]{1,64}$/.test(v?.id ?? "") ||
          !text(v.name, 255) ||
          (v.historyRetention !== undefined && !text(v.historyRetention, 16)),
      )
    )
      fail("Invalid hub catalog", 502);
    return catalog;
  };
  engine.gallery = new Gallery(s);
  engine.gallery.resume();
  const folderHasRules = (id) => {
    try {
      return s.visibleRules(id).hasRules;
    } catch {
      return false;
    }
  };
  const music = () => (engine.music ||= new Music(s));
  music().resume();
  const video = () => (engine.video ||= new Video(s, { tmdb: options.tmdb }));
  video().resume();
  const videoSessions = new VideoSessions(s.home, options.videoSessions);
  engine.videoSessions = videoSessions;
  engine.videoDownloads = new VideoDownloads(engine, options.videoDownloads);
  const images = new ImageMaintenance(engine);
  let web;
  try {
    if (webEnabled)
      web = new Web(
        home,
        options.webOrigin || process.env.ARCA_WEB_ORIGIN || config.webOrigin,
      );
  } catch (error) {
    engine.close();
    releaseLock(lock);
    throw error;
  }
  if (web)
    web.trustedHosts = () =>
      [
        network.detector.cached?.value?.self?.dnsName,
        ...(Array.isArray(config.network?.webHosts) ? config.network.webHosts : []),
        ...String(process.env.ARCA_WEB_HOSTS || "").split(","),
      ]
        .filter((name) => typeof name === "string" && name.trim())
        .map((name) => hostName(name.trim()));
  const eventWaiters = new Map();
  const verifiedObjects = new Map();
  const verifiedObject = async (file, hash) => {
    const signature = fileSignature(file);
    if (signature && verifiedObjects.get(hash) === signature) return true;
    const ok = await fingerprintMatches(file, hash);
    if (ok && signature && fileSignature(file) === signature) {
      if (verifiedObjects.size >= 4096) verifiedObjects.delete(verifiedObjects.keys().next().value);
      verifiedObjects.set(hash, signature);
    }
    return ok;
  };
  const playbackTickets = new Map();
  const archiveTickets = new Map();
  const previewTickets = new Map();
  const musicTickets = new Map();
  const videoTickets = new Map();
  const snapshotReads = new Map();
  const readSnapshot = (volume) => {
    const generation =
      s.db
        .prepare("SELECT generation FROM file_generations WHERE volume=?")
        .get(volume)?.generation || 0;
    const key = `${volume}:${generation}`;
    if (!snapshotReads.has(key)) {
      const read = engine.scanner
        .snapshot(volume)
        .finally(() => snapshotReads.delete(key));
      snapshotReads.set(key, read);
    }
    // Overlapping readers can share one immutable capture. Each request still
    // gets its own authenticated lease and durable content pins.
    return snapshotReads.get(key);
  };
  const pairingAttempts = new Attempts();
  // Read between syncs only: a long pull moves it with every file and would wake each waiting window twice a second.
  let indexed = 0;
  const fingerprinting = (id) =>
    config.fingerprinting?.includes(id) ? { error: engine.folderStates.get(id)?.error } : undefined;
  const feed = new ChangeFeed(() => {
    if (engine.phase !== "syncing")
      indexed = s.db.prepare("SELECT COALESCE(SUM(generation),0) AS files FROM file_generations").get().files;
    return digest(
      JSON.stringify([
        s.db
          .prepare("SELECT seq FROM sqlite_sequence WHERE name='revisions'")
          .get()?.seq || 0,
        indexed,
        s.volumes().map((v) => [v.id, v.name, v.selected]),
        config.folderRetention,
        config.name,
        s.db.prepare("SELECT COUNT(*) n FROM pending").get().n,
        s.db.prepare("SELECT * FROM gallery_folders ORDER BY volume").all(),
        s.db.prepare("SELECT * FROM music_folders ORDER BY volume").all(),
        engine.music?.indexed || 0,
        s.db.prepare("SELECT * FROM video_folders ORDER BY volume").all(),
        config.fingerprinting?.map(fingerprinting),
        engine.video?.indexed || 0,
        ...(config.role === "replica"
          ? [engine.hubUnavailable, engine.phase, engine.error, engine.paused]
          : []),
      ]),
    );
  });
  let approvalExpiries = [],
    approvalHub = null,
    approvalsStale = true,
    approvalReads = 0;
  const noteApprovals = (expiries) => {
    approvalReads++;
    approvalExpiries = expiries;
    approvalHub = config.hub?.id ?? null;
    approvalsStale = false;
  };
  const relayApprovals = async () => {
    const read = ++approvalReads;
    try {
      const response = await engine.request("/v1/web-approvals", {
        signal: AbortSignal.timeout(3000),
        trackConnection: false,
      });
      const { requests = [] } = await response.json().catch((error) => {
        throw engine.connectionLost(error);
      });
      if (read === approvalReads) noteApprovals(requests.map((r) => r.expires));
      return requests.filter((r) => !(r.expires <= Date.now()));
    } catch (error) {
      if (read === approvalReads) approvalsStale = true;
      throw error;
    }
  };
  const webApprovals = () =>
    config.role === "hub"
      ? web?.pending().length || 0
      : !config.hub || config.hub.id !== approvalHub || engine.paused || engine.hubUnavailable
        ? 0
        : approvalExpiries.filter((expires) => expires > Date.now()).length;
  // Remote-only views have a short deadline and retain their last successful data.
  s.db.exec(
    "CREATE TABLE IF NOT EXISTS remote_views(key TEXT PRIMARY KEY, value TEXT NOT NULL, used INTEGER NOT NULL)",
  );
  let viewSilentAt = 0,
    viewSilentHub = null;
  async function remoteView(route, fallback) {
    const normalized = new URL(route, "http://local");
    normalized.searchParams.sort();
    const key = `${config.hub?.id || ""}:${normalized.pathname}${normalized.search}`;
    const started = Date.now();
    try {
      if (
        engine.hubUnavailable ||
        (viewSilentHub === config.hub?.id && Date.now() - viewSilentAt < 12000)
      )
        throw Object.assign(new Error("Hub unavailable"), {
          hubUnavailable: true,
        });
      const response = await engine.request(route, {
        signal: AbortSignal.timeout(3000),
        trackConnection: false,
      });
      const value = await response.json().catch((error) => {
        throw engine.connectionLost(error);
      });
      s.db
        .prepare("INSERT OR REPLACE INTO remote_views(key,value,used) VALUES(?,?,?)")
        .run(key, JSON.stringify(value), Date.now());
      s.db.exec(
        "DELETE FROM remote_views WHERE key NOT IN (SELECT key FROM remote_views ORDER BY used DESC LIMIT 64)",
      );
      return value;
    } catch (error) {
      // Optional views never decide connectivity; a slow view only falls back to saved data.
      if (!error.hubUnavailable) throw error;
      if (Date.now() - started >= 2500) {
        viewSilentAt = Date.now();
        viewSilentHub = config.hub?.id;
      }
      const cached = s.db
        .prepare("SELECT value,used FROM remote_views WHERE key=?")
        .get(key);
      const prepared = fallback?.();
      if (cached && (!prepared?.savedAt || cached.used > prepared.savedAt))
        return { ...JSON.parse(cached.value), offline: true, savedAt: cached.used };
      if (prepared) return { ...prepared, offline: true };
      fail("Hub unavailable. This information is not saved on this device.", 503);
    }
  }
  // Optional hub previews never decide connectivity and never wait on the 60 s transfer deadline.
  async function retainedPreview(route) {
    if (engine.hubUnavailable) fail(HUB_UNAVAILABLE, 503);
    const thumb =
      previewSize(new URL(route, "http://hub").searchParams.get("size")) ===
      "thumb";
    try {
      return await engine.json(route, undefined, {
        signal: AbortSignal.timeout(
          thumb
            ? (engine.previewTimeoutMs ?? 3000)
            : (engine.largePreviewTimeoutMs ?? 15000),
        ),
        trackConnection: false,
        timeoutUnavailable: false,
      });
    } catch (error) {
      if (error.name === "TimeoutError")
        fail("The hub took too long to prepare this preview. Try again.", 504);
      if (error.hubUnavailable) fail(HUB_UNAVAILABLE, 503);
      throw error;
    }
  }
  const machinesWarmed = { hub: null, at: 0, running: false };
  engine.warmViews = () => {
    const hub = config.hub?.id;
    if (config.role !== "replica" || !hub || machinesWarmed.running) return;
    if (machinesWarmed.hub === hub && Date.now() - machinesWarmed.at < 60000)
      return;
    machinesWarmed.running = true;
    void engine.requestContext
      .exit(() => remoteView("/v1/machines"))
      .then((view) => {
        if (!view.offline) Object.assign(machinesWarmed, { hub, at: Date.now() });
      })
      .catch(() => {})
      .finally(() => {
        machinesWarmed.running = false;
      });
  };
  const server = http.createServer(async (req, res) => {
    const send = (status, data) => {
      const headers = {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      };
      const body = JSON.stringify(data);
      const peer = req.socket.remoteAddress?.replace(/^::ffff:/, "");
      if (req.method !== "HEAD" && body.length >= GZIP_MIN_BYTES && !["127.0.0.1", "::1"].includes(peer) && acceptsGzip(req.headers["accept-encoding"])) {
        res.writeHead(status, { ...headers, "Content-Encoding": "gzip", Vary: "Accept-Encoding" });
        return void res.end(zlib.gzipSync(body, { level: 1 }));
      }
      res.writeHead(status, headers);
      res.end(body);
    };
    try {
      const remote = req.socket.remoteAddress?.replace(/^::ffff:/, "");
      const pathname = new URL(req.url, "http://localhost").pathname;
      const lanHttp = !req.socket.encrypted && lanAddress(remote);
      const lanAllowed =
        config.role === "hub" && config.network?.allowLanHttp === true;
      const loopback = ["127.0.0.1", "::1"].includes(remote);
      let tailnetPeer = false;
      if (!req.socket.encrypted && !loopback && tailAddress(remote)) {
        const state = await network.detector.read();
        tailnetPeer = ["unavailable", "not-installed"].includes(state.state) ||
          (state.state === "connected" &&
            [state.self, ...(state.peers || [])].some((p) => p?.addresses?.includes(remote)));
      }
      const untrustedHttp = !req.socket.encrypted && !loopback && !tailnetPeer;
      const discovery =
        req.method === "GET" && pathname === "/.well-known/arca";
      const requireLanAccess = () => {
        if (untrustedHttp && !(config.role === "hub" && config.network?.allowLanHttp === true))
          fail(
            "Enable Allow HTTP on local network in the hub's Settings to connect from this address",
            412,
          );
      };
      if (
        config.network?.mode === "tailscale" &&
        !(lanHttp && (lanAllowed || discovery)) &&
        !["127.0.0.1", "::1"].includes(remote)
      ) {
        if (lanHttp) requireLanAccess();
        const state = await network.detector.read();
        if (state.state !== "connected")
          fail("Tailscale access unavailable", 503);
        if (
          ![state.self, ...state.peers].some((p) =>
            p.addresses.includes(remote),
          )
        )
          fail("Tailscale access unavailable", 403);
      }
      if (
        !webEnabled &&
        (pathname.startsWith("/auth/") ||
          pathname === "/v1/web-sessions/revoke" ||
          (!pathname.startsWith("/v1/") &&
            pathname !== "/pair" &&
            pathname !== "/.well-known/arca"))
      )
        return send(404, {
          error: "Web access is not available in the desktop installation",
        });
      // Media elements cannot send the bearer token, so a loopback ticket opens one current preview, video or track only.
      const playbackUrl = new URL(req.url, "http://localhost");
      const playerOrigins = PLAYER_ORIGINS;
      const loopbackSession = pathname.startsWith("/v1/video/hls/")
        ? videoSessions.sessions.get(hlsSession(pathname))
        : null;
      if (loopbackAllowed(loopbackSession, req.method, remote, req.headers.origin)) {
        if (req.headers.origin)
          res.setHeader("Access-Control-Allow-Origin", req.headers.origin);
        loopbackSession.touched = Date.now();
        return await serveHls(
          { engine, config, req, res, sessions: videoSessions },
          loopbackSession,
          pathname,
        );
      }
      if (
        VIDEO_TICKET_ROUTES.includes(pathname) &&
        playbackUrl.searchParams.has("ticket")
      ) {
        const ticket = videoTickets.get(playbackUrl.searchParams.get("ticket"));
        if (
          !["GET", "HEAD"].includes(req.method) ||
          !["127.0.0.1", "::1"].includes(remote) ||
          !ticket ||
          ticket.route !== pathname ||
          ticket.expires < Date.now() ||
          ticket.owner !== config.adminToken ||
          (req.headers.origin && !playerOrigins.includes(req.headers.origin))
        )
          fail("Playback access expired", 401);
        if (req.headers.origin)
          res.setHeader("Access-Control-Allow-Origin", req.headers.origin);
        return await serveVideoTicket(
          { video: video(), engine, s, config, req, res },
          pathname,
          ticket,
        );
      }
      if (
        [
          "/v1/gallery/media",
          "/v1/gallery/preview-image",
          "/v1/music/media",
        ].includes(pathname) &&
        playbackUrl.searchParams.has("ticket")
      ) {
        const ticket = (
          pathname === "/v1/music/media"
            ? musicTickets
            : pathname === "/v1/gallery/preview-image"
              ? previewTickets
              : playbackTickets
        ).get(playbackUrl.searchParams.get("ticket"));
        if (
          !["GET", "HEAD"].includes(req.method) ||
          !["127.0.0.1", "::1"].includes(remote) ||
          !ticket ||
          (ticket.preview
            ? "/v1/gallery/preview-image"
            : ticket.music
              ? "/v1/music/media"
              : "/v1/gallery/media") !== pathname ||
          ticket.expires < Date.now() ||
          ticket.owner !== config.adminToken ||
          (req.headers.origin && !playerOrigins.includes(req.headers.origin))
        )
          fail("Playback access expired", 401);
        if (ticket.preview)
          return await sendPreview(ticket.volume, ticket.name, ticket.hash);
        if (pathname === "/v1/music/media")
          return ticket.streamed
            ? await streamedMedia({ engine, req, res }, ticket.volume, ticket.name, ticket.hash)
            : streamGalleryMedia(
                req,
                res,
                music().media(ticket.volume, ticket.name, ticket.hash),
              );
        return streamGalleryMedia(
          req,
          res,
          galleryMedia(s, ticket.volume, ticket.name, ticket.hash),
        );
      }
      if (req.headers.origin && (!web || !web.sameOrigin(req)))
        fail("Invalid browser origin", 403);
      if (req.method === "POST" && req.url === "/pair") {
        if (config.role !== "hub") fail("Pair with a hub", 409);
        requireLanAccess();
        if (req.headers.origin) fail("Use the local app to pair", 403);
        pairingAttempts.check(remote);
        let b;
        try {
          b = JSON.parse((await body(req, 4096)).toString());
        } catch {
          fail("Invalid pairing request", 400);
        }
        if (!b || typeof b !== "object" || Array.isArray(b))
          fail("Invalid pairing request", 400);
        if (
          b.name !== undefined &&
          (typeof b.name !== "string" ||
            !b.name.trim() ||
            b.name.trim().length > 100 ||
            /[\x00-\x1f]/.test(b.name))
        )
          fail("Choose a device name of up to 100 characters");
        if (b.kind !== undefined && !["replica", "player"].includes(b.kind))
          fail("Invalid pairing request", 400);
        return send(
          201,
          await engine.exclusive(() => {
            const code = digest(normalizeCode(b.code, "P")),
              invitation = s.db
                .prepare(
                  "SELECT * FROM pairing WHERE code_hash=? AND expires>?",
                )
                .get(code, Date.now());
            if (!invitation) {
              s.db
                .prepare(
                  "INSERT INTO auth_failures(purpose,failures) VALUES('pair',1) ON CONFLICT(purpose) DO UPDATE SET failures=failures+1",
                )
                .run();
              if (
                s.db
                  .prepare(
                    "SELECT failures FROM auth_failures WHERE purpose='pair'",
                  )
                  .get().failures >= 5
              ) {
                s.db.prepare("DELETE FROM pairing").run();
                fail(
                  "Pairing code invalidated after five failed attempts. Generate a new code.",
                  429,
                );
              }
              fail("Pairing code invalid, expired or already used", 401);
            }
            const id = crypto.randomUUID(),
              secret = token();
            s.db.exec("BEGIN IMMEDIATE");
            try {
              s.db.prepare("DELETE FROM pairing WHERE code_hash=?").run(code);
              s.db
                .prepare(
                  "INSERT INTO devices(id,name,token_hash,role) VALUES(?,?,?,?)",
                )
                .run(
                  id,
                  b.name?.trim() || invitation.name,
                  digest(secret),
                  b.kind === "player" ? "player" : "replica",
                );
              s.db.exec("COMMIT");
            } catch (e) {
              s.db.exec("ROLLBACK");
              throw e;
            }
            return {
              id,
              token: secret,
              hubId: config.id,
              role: b.kind === "player" ? "player" : "replica",
            };
          }),
        );
      }
      if (web) {
        const allowed = (id) =>
          id === config.id ||
          (config.webApprovers?.includes(id) &&
            Boolean(
              s.db
                .prepare("SELECT id FROM devices WHERE id=? AND revoked=0 AND role='replica'")
                .get(id),
            ));
        web.hasApprovers = () => Boolean(config.webApprovers?.some(allowed));
        web.canRedeem = allowed;
      }
      if (web && (await web.handle(req, res, body))) return;
      if (req.method === "GET" && req.url === "/.well-known/arca")
        return send(200, {
          ...network.hello(),
          access: {
            daemonTransport: req.socket.encrypted ? "https" : "http",
            networkMode: config.network?.mode || "standalone",
            allowLanHttp: lanAllowed,
            setupRequired: Boolean(config.needsSetup || config.onboarding),
            machineApproval: Boolean(
              !config.needsSetup && !config.onboarding && web?.hasApprovers?.(),
            ),
            codeDigits: 6,
            codeExpiresInSeconds: 600,
          },
        });
      const browserSession = web?.session(req);
      if (browserSession && req.method !== "GET" && !web.sameOrigin(req))
        fail("Invalid browser origin", 403);
      if (req.headers.origin && !browserSession) fail("Unauthorized", 401);
      const credential = (req.headers.authorization || "").replace(
        /^Bearer /,
        "",
      );
      const admin =
        Boolean(browserSession) || (loopback && equal(credential, config.adminToken));
      const device = admin
        ? { id: config.id, role: "admin" }
        : s.db
            .prepare("SELECT * FROM devices WHERE token_hash=? AND revoked=0")
            .get(digest(credential));
      if (!device || (!admin && (config.role !== "hub" || !["replica", "player"].includes(device.role))))
        fail("Unauthorized", 401);
      if (!browserSession) requireLanAccess();
      const address = req.socket.remoteAddress?.replace(/^::ffff:/, "") || null;
      if (
        !admin &&
        (device.last_address !== address ||
          !(
            Math.abs(Date.now() - Date.parse(device.last_seen)) <
            LAST_SEEN_REFRESH_MS
          ))
      )
        s.db
          .prepare("UPDATE devices SET last_seen=?,last_address=? WHERE id=?")
          .run(new Date().toISOString(), address, device.id);
      const url = new URL(req.url, "http://localhost");
      const route = url.pathname;
      if (device?.role === "player" && !playerRoute(req.method, route))
        fail("A player can only stream from the hub", 403);
      if (
        (engine.destroying || config.destroyPending || config.needsSetup) &&
        ![
          "/v1/status",
          "/v1/destroy-replica",
          "/v1/destroy-hub",
          "/v1/setup",
          "/v1/setup-info",
        ].includes(route)
      )
        fail("Resetting this device requires setup or retrying the erase", 409);
      const jsonBody = async (limit) => {
        try {
          const value = JSON.parse((await body(req, limit)).toString());
          if (!value || typeof value !== "object" || Array.isArray(value))
            fail("Expected a JSON object", 400);
          return value;
        } catch (e) {
          if (e.status) throw e;
          fail("Invalid JSON");
        }
      };
      const checkCredential = () => {
        if (
          !admin &&
          !s.db
            .prepare(
              "SELECT id FROM devices WHERE id=? AND token_hash=? AND revoked=0",
            )
            .get(device.id, digest(credential))
        )
          fail("Unauthorized", 401);
      };
      const authorizedWork = (work) => {
        // Explicit edits should not wait for a complete background scan/transfer.
        if (
          req.method === "POST" &&
          [
            "/v1/delete-file",
            "/v1/video/delete",
            "/v1/rename-file",
            "/v1/restore",
            "/v1/conflict-choice",
            "/v1/move",
            "/v1/ignore-policy",
            "/v1/revoke",
            "/v1/leave",
            "/v1/gallery/link",
            "/v1/music/mark",
            "/v1/music/playlist",
            "/v1/locate-folder",
            "/v1/review-deletions",
            "/v1/move-folder",
            "/v1/folder-retention",
            "/v1/retention",
            "/v1/backup",
            "/v1/rename-share",
            "/v1/volumes",
            "/v1/select",
            "/v1/connect",
            "/v1/promote",
          ].includes(route)
        )
          engine.interruptCycle();
        return engine.exclusive(() => {
          usable();
          return work();
        });
      };
      const usable = () => {
        checkCredential();
        if (engine.destroying || config.destroyPending || config.needsSetup)
          fail("Erasing this device is pending; retry Erase this device", 409);
      };
      const folderWork = (volume, work) =>
        engine.folderWork(typeof volume === "string" ? volume : "", () => {
          usable();
          return work();
        });
      const uploadWork = (key, work) =>
        engine.folderWork(`upload:${key}`, () => {
          usable();
          return work();
        });
      const requireAdmin = () => {
        if (!admin) fail("Local administrator credential required", 403);
      };
      const streamedAudio = (id) =>
        config.role !== "hub" &&
        s.mediaMode(id) === "stream" &&
        !!config.catalog?.find((row) => row.id === id)?.music;
      const requireHub = () => {
        if (config.role !== "hub") fail("This device is not the hub", 409);
      };
      const canApprove = (id) =>
        id === config.id ||
        (config.webApprovers?.includes(id) &&
          Boolean(
            s.db
              .prepare("SELECT id FROM devices WHERE id=? AND revoked=0 AND role='replica'")
              .get(id),
          ));
      if (req.method === "GET" && route === "/v1/images") {
        requireAdmin();
        requireHub();
        return send(200, images.status());
      }
      if (req.method === "GET" && route === "/v1/web-approvals") {
        if (config.role !== "hub") {
          requireAdmin();
          // Never replay saved requests: a stale one would prompt again on every poll while offline.
          if (engine.hubUnavailable)
            return send(200, { requests: [], offline: true });
          try {
            return send(200, { requests: await relayApprovals() });
          } catch (error) {
            if (!error.hubUnavailable) throw error;
            return send(200, { requests: [], offline: true });
          }
        }
        if (!web) return send(200, { requests: [] });
        return send(200, {
          requests: admin || canApprove(device.id) ? web.pending() : [],
        });
      }
      if (req.method === "GET" && route === "/v1/setup-info") {
        requireAdmin();
        return send(
          200,
          inspectSetupRoot(url.searchParams.get("root"), s.home),
        );
      }
      if (req.method === "GET" && route === "/v1/ignore-policy") {
        requireAdmin();
        requireHub();
        return send(200, engine.ignorePolicy(url.searchParams.get("id")));
      }
      if (req.method === "GET" && route === "/v1/machines") {
        if (config.role !== "hub") {
          requireAdmin();
          return send(
            200,
            await remoteView("/v1/machines", () => ({ machines: [] })),
          );
        }
        return send(200, machines(engine));
      }
      if (req.method === "GET" && route === "/v1/audio-positions") {
        if (config.role === "hub") return send(200, listPositions(s));
        requireAdmin();
        return send(
          200,
          mergePositions(
            await remoteView("/v1/audio-positions", () => ({ positions: [] })),
            engine.queuedPositions(),
          ),
        );
      }
      if (req.method === "GET" && route === "/v1/favorites") {
        requireAdmin();
        return send(200, listFavorites(s, config));
      }
      if (req.method === "GET" && route === "/v1/network") {
        requireAdmin();
        return send(200, await network.status());
      }
      if (req.method === "GET" && route === "/v1/discovery") {
        requireAdmin();
        return send(200, await network.peers());
      }
      if (req.method === "GET" && route === "/v1/promotion-plan") {
        requireAdmin();
        return send(200, engine.promotionPlan());
      }
      if (req.method === "GET" && route === "/v1/status") {
        requireAdmin();
        const status = engine.status(await s.allVisibleTotals());
        return send(200, {
          ...status,
          webApprovers: config.webApprovers || [],
          webApprovals: webApprovals(),
          notices: conditionNotices(status),
        });
      }
      if (
        !admin &&
        ["/v1/snapshot", "/v1/changes", "/v1/archive", "/v1/propose"].includes(
          route,
        ) &&
        req.headers["x-arca-directories"] !== "1"
      )
        fail("Update this client to synchronize directories", 412);
      if (
        !admin &&
        ["/v1/snapshot", "/v1/changes", "/v1/archive", "/v1/propose"].includes(
          route,
        ) &&
        req.headers["x-arca-path-transitions"] !== "1"
      )
        fail(
          "Update this client to synchronize directories and path changes safely",
          412,
        );

      async function sendPreview(volume, name, hash) {
        engine.gallery ||= new Gallery(s);
        const result = await engine.gallery.derivative(
          volume,
          name,
          hash,
          "large",
        );
        if (!result.bytes) fail("Preview unavailable", 404);
        res.writeHead(200, {
          "Content-Type": "image/jpeg",
          "Content-Length": result.bytes.length,
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff",
        });
        res.end(req.method === "HEAD" ? undefined : result.bytes);
      }
      if (
        ["/v1/gallery/preview-url", "/v1/gallery/preview-image"].includes(route)
      ) {
        requireAdmin();
        if (!["GET", "HEAD"].includes(req.method))
          fail("Method not allowed", 405);
        const volume = url.searchParams.get("volume"),
          name = url.searchParams.get("path"),
          hash = url.searchParams.get("hash");
        const folder = s.volume(volume);
        if (config.role !== "hub" && !folder.selected)
          fail("Select this folder first", 403);
        const row = s.viewCurrent(volume, name);
        if (
          !row ||
          row.deleted ||
          row.directory ||
          row.hash !== hash ||
          s.visibleRules(volume)(name, false)
        )
          fail("This photo is no longer available", 404);
        if (route.endsWith("preview-image"))
          return await sendPreview(volume, name, hash);
        const query = new URLSearchParams({ volume, path: name, hash });
        if (browserSession)
          return send(200, { url: "/v1/gallery/preview-image?" + query });
        if (!["127.0.0.1", "::1"].includes(remote))
          fail("Use the local desktop application", 403);
        for (const [key, value] of previewTickets)
          if (value.expires < Date.now()) previewTickets.delete(key);
        let [ticket, issued] = [...previewTickets].find(
          ([, value]) =>
            value.volume === volume &&
            value.name === name &&
            value.hash === hash &&
            value.owner === config.adminToken &&
            value.expires > Date.now() + 3600000,
        ) || [token(), null];
        if (!issued) {
          while (previewTickets.size >= 64)
            previewTickets.delete(previewTickets.keys().next().value);
          issued = {
            volume,
            name,
            hash,
            preview: true,
            owner: config.adminToken,
            expires: Date.now() + 2 * 3600000,
          };
        }
        previewTickets.delete(ticket);
        previewTickets.set(ticket, issued);
        const { expires } = issued;
        return send(200, {
          url: `http://127.0.0.1:${server.address().port}/v1/gallery/preview-image?ticket=${ticket}`,
          expires,
        });
      }
      if (["/v1/gallery/playback", "/v1/gallery/media"].includes(route)) {
        requireAdmin();
        if (!["GET", "HEAD"].includes(req.method))
          fail("Method not allowed", 405);
        const volume = url.searchParams.get("volume"),
          name = url.searchParams.get("path"),
          hash = url.searchParams.get("hash");
        const media = galleryMedia(s, volume, name, hash);
        if (route === "/v1/gallery/media")
          return streamGalleryMedia(req, res, media);
        const query = new URLSearchParams({ volume, path: name, hash });
        if (browserSession)
          return send(200, { url: "/v1/gallery/media?" + query });
        if (!["127.0.0.1", "::1"].includes(remote))
          fail("Use the local desktop application", 403);
        for (const [key, ticket] of playbackTickets)
          if (ticket.expires < Date.now()) playbackTickets.delete(key);
        while (playbackTickets.size >= 32)
          playbackTickets.delete(playbackTickets.keys().next().value);
        const ticket = token();
        playbackTickets.set(ticket, {
          volume,
          name,
          hash,
          owner: config.adminToken,
          expires: Date.now() + 2 * 3600000,
        });
        return send(200, {
          url: `http://127.0.0.1:${server.address().port}/v1/gallery/media?ticket=${ticket}`,
        });
      }
      const galleryOriginal = (volume, name, hash) => {
        const v = s.volume(volume);
        if (config.role !== "hub" && !v.selected)
          fail("Select this folder first", 403);
        validPath(name);
        const row = s.viewCurrent(volume, name);
        if (
          !row ||
          row.deleted ||
          row.directory ||
          row.hash !== hash ||
          s.visibleRules(volume)(name, false)
        )
          fail("This file is no longer available", 404);
        const file =
          config.role === "hub"
            ? s.localContent(volume, name, hash) || s.blob(hash)
            : s.filePath(v, name);
        if (!fs.existsSync(file))
          fail("Local copy missing. Sync before downloading.", 409);
        return file;
      };
      const originalMatches = async (volume, file, hash, scanned) =>
        s.videoFolder(volume) && file !== s.blob(hash)
          ? await s.holds(volume, file, hash)
          : (scanned ?? (await hashFileAsync(file))) === hash;
      if (req.method === "GET" && route === "/v1/gallery/download") {
        requireAdmin();
        const volume = url.searchParams.get("volume");
        const name = url.searchParams.get("path");
        const hash = url.searchParams.get("hash");
        const file = galleryOriginal(volume, name, hash);
        if (!(await originalMatches(volume, file, hash)))
          fail("File changed. Sync before downloading.", 409);
        checkCredential();
        res.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Content-Length": fs.statSync(file).size,
          "Content-Disposition": attachment(path.basename(name)),
          "Cache-Control": "private, no-store",
        });
        fs.createReadStream(file)
          .on("error", () => res.destroy())
          .pipe(res);
        return;
      }
      if (route === "/v1/gallery/archive") {
        requireAdmin();
        const owner = browserSession || config.adminToken;
        const originals = (volume, items) =>
          items.map((item) => ({
            ...item,
            file: galleryOriginal(volume, item.path, item.hash),
          }));
        const entry = async (volume, item) => {
          const scanned = await scanFile(item.file);
          if (!(await originalMatches(volume, item.file, item.hash, scanned.hash)))
            fail("File changed. Sync before downloading.", 409);
          checkCredential();
          if (browserSession && !web.session(req)) fail("Unauthorized", 401);
          return {
            name: item.path,
            file: item.file,
            size: scanned.size,
            crc: scanned.crc,
            mtime: fs.statSync(item.file).mtime,
          };
        };
        const entries = async function* (volume, first, rest) {
          yield first;
          for (const item of rest) yield await entry(volume, item);
        };
        if (req.method === "POST") {
          let b;
          try {
            b = await jsonBody(4 * 1024 * 1024);
          } catch (error) {
            if (error.status === 413)
              fail("Too many photos to download at once. Select fewer and try again.", 413);
            throw error;
          }
          if (!Array.isArray(b.items) || !b.items.length)
            fail("Choose the photos to download");
          const requested = new Map();
          for (const item of b.items) {
            if (!item || typeof item !== "object" || typeof item.path !== "string")
              fail("Invalid photo");
            requested.set(item.path, { path: item.path, hash: item.hash });
          }
          const items = [...requested.values()];
          if (items.length > ARCHIVE_ITEMS)
            fail("Too many photos to download at once. Select fewer and try again.", 413);
          const volume = b.volume;
          originals(volume, items);
          const name = archiveName(s.volume(volume).name);
          for (const [key, ticket] of archiveTickets)
            if (ticket.expires < Date.now()) archiveTickets.delete(key);
          while (archiveTickets.size >= 16)
            archiveTickets.delete(archiveTickets.keys().next().value);
          const ticket = token();
          archiveTickets.set(ticket, {
            volume,
            items,
            name,
            owner,
            expires: Date.now() + 5 * 60000,
          });
          return send(200, {
            url: "/v1/gallery/archive?" + new URLSearchParams({ ticket }),
          });
        }
        if (req.method !== "GET") fail("Method not allowed", 405);
        const key = url.searchParams.get("ticket");
        const ticket = archiveTickets.get(key);
        if (!ticket || ticket.owner !== owner)
          fail("Download expired. Try again.", 410);
        archiveTickets.delete(key);
        if (ticket.expires < Date.now()) fail("Download expired. Try again.", 410);
        const files = originals(ticket.volume, ticket.items);
        const first = await entry(ticket.volume, files[0]);
        res.writeHead(200, {
          "Content-Type": "application/zip",
          "Content-Disposition": attachment(`${ticket.name}.zip`),
          "Cache-Control": "private, no-store",
        });
        pipeline(zipStream(entries(ticket.volume, first, files.slice(1))), res).catch(() =>
          res.destroy(),
        );
        return;
      }
      if (
        route === "/v1/gallery" ||
        route === "/v1/gallery/periods" ||
        route === "/v1/gallery/memories" ||
        route === "/v1/gallery/preview" ||
        route === "/v1/gallery/info"
      ) {
        if (req.method !== "GET") fail("Method not allowed", 405);
        const volume = url.searchParams.get("volume");
        s.volume(volume);
        if (device.role === "player") {
          if (!s.db.prepare("SELECT 1 FROM gallery_folders WHERE volume=?").get(volume))
            fail("Gallery not found", 404);
          if (route.endsWith("/preview") && url.searchParams.has("rev")) {
            const name = url.searchParams.get("path");
            const row = typeof name === "string" && s.viewCurrent(volume, name);
            if (!row || row.deleted || String(row.rev) !== url.searchParams.get("rev") || row.hash !== url.searchParams.get("hash"))
              fail("This photo is no longer available", 404);
          }
        }
        if (config.role !== "hub") {
          requireAdmin();
          if (!s.volume(volume).selected) fail("Select this folder first", 403);
          // Replicas show only their own files; the hub supplies previews of retained revisions alone.
          if (
            config.hub &&
            route.endsWith("/preview") &&
            url.searchParams.has("rev")
          ) {
            const current = s.current(volume, url.searchParams.get("path"));
            if (
              !current ||
              current.deleted ||
              String(current.rev) !== url.searchParams.get("rev") ||
              current.hash !== url.searchParams.get("hash")
            )
              return send(200, await retainedPreview(route + url.search));
            url.searchParams.delete("rev");
          }
        }
        if (req.method !== "GET") fail("Method not allowed", 405);
        engine.gallery ||= new Gallery(s);
        return send(
          200,
          route.endsWith("/info")
            ? await engine.gallery.info(
                volume,
                url.searchParams.get("path"),
                url.searchParams.get("hash"),
              )
            : route.endsWith("/periods")
              ? engine.gallery.periods(volume, url.searchParams)
              : route.endsWith("/memories")
                ? engine.gallery.memories(volume, url.searchParams)
                : route.endsWith("/preview")
              ? await engine.gallery.preview(
                  volume,
                  url.searchParams.get("path"),
                  url.searchParams.get("hash"),
                  previewSize(url.searchParams.get("size")),
                  url.searchParams.get("rev"),
                )
              : await engine.gallery.page(volume, url.searchParams),
        );
      }
      if (req.method === "GET" && route === "/v1/search") {
        requireAdmin();
        return send(200, searchLocal(s, url.searchParams, music(), video(), await remoteLibraries(engine, s)));
      }
      if (req.method === "GET" && route === "/v1/file-preview") {
        requireAdmin();
        return send(
          200,
          filePreview(
            s,
            url.searchParams.get("volume"),
            url.searchParams.get("path"),
            url.searchParams.get("hash"),
          ),
        );
      }
      if (MUSIC_DOWNLOAD_ROUTES.includes(route)) {
        requireAdmin();
        if (config.role === "hub") fail("Only the desktop app downloads tracks", 403);
        if (browserSession || !["127.0.0.1", "::1"].includes(remote))
          fail("Use the local desktop application", 403);
        const downloads = engine.videoDownloads;
        if (route === "/v1/music/downloads") {
          if (req.method !== "GET") fail("Method not allowed", 405);
          return send(200, downloads.list(url.searchParams.get("volume")));
        }
        if (req.method !== "POST") fail("Method not allowed", 405);
        const b = await jsonBody();
        checkCredential();
        if (route === "/v1/music/download") {
          if (!streamedAudio(b.volume))
            fail("Stream this library from the hub to download from it", 409);
          return send(200, await downloads.queue(b.volume, b.paths, "music"));
        }
        if (route === "/v1/music/download/cancel")
          return send(200, await downloads.cancel(b.volume, b.paths));
        return send(200, await downloads.remove(b.volume, b.paths));
      }
      if (
        req.method === "GET" &&
        ["/v1/music/library", "/v1/music/cover"].includes(route)
      ) {
        const volume = url.searchParams.get("volume");
        if (config.role !== "hub") {
          requireAdmin();
          if (s.mediaMode(volume) === "stream") {
            const context = { engine, s };
            if (route === "/v1/music/cover")
              return send(
                200,
                await streamedCover(
                  context,
                  volume,
                  url.searchParams.get("key"),
                  url.searchParams.get("size") === "large" ? "large" : "small",
                ),
              );
            return send(
              200,
              await streamedLibrary(context, volume, url.searchParams.get("version")),
            );
          }
          if (!s.volume(volume).selected) fail("Select this folder first", 403);
        }
        if (route === "/v1/music/cover") {
          const cover = await music().cover(
            volume,
            url.searchParams.get("key"),
            url.searchParams.get("size") === "large" ? "large" : "small",
          );
          checkCredential();
          return send(200, cover);
        }
        const library = music().library(
          volume,
          url.searchParams.get("version"),
        );
        checkCredential();
        return send(200, library);
      }
      if (["/v1/music/playback", "/v1/music/media"].includes(route)) {
        if (
          !(
            config.role === "hub" &&
            route === "/v1/music/media" &&
            device.role === "replica"
          )
        )
          requireAdmin();
        if (!["GET", "HEAD"].includes(req.method))
          fail("Method not allowed", 405);
        const volume = url.searchParams.get("volume"),
          name = url.searchParams.get("path"),
          hash = url.searchParams.get("hash");
        const streamed = config.role !== "hub" && s.mediaMode(volume) === "stream";
        if (streamed && route === "/v1/music/media")
          return await streamedMedia({ engine, req, res }, volume, name, hash);
        if (streamed) await streamedTrack({ engine, s }, volume, name, hash);
        const media = streamed ? null : music().media(volume, name, hash);
        if (route === "/v1/music/media")
          return streamGalleryMedia(req, res, media);
        const query = new URLSearchParams({ volume, path: name, hash });
        if (browserSession)
          return send(200, { url: "/v1/music/media?" + query });
        if (!["127.0.0.1", "::1"].includes(remote))
          fail("Use the local desktop application", 403);
        for (const [key, ticket] of musicTickets)
          if (ticket.expires < Date.now()) musicTickets.delete(key);
        while (musicTickets.size >= 32)
          musicTickets.delete(musicTickets.keys().next().value);
        const ticket = token();
        musicTickets.set(ticket, {
          volume,
          name,
          hash,
          music: true,
          streamed,
          owner: config.adminToken,
          expires: Date.now() + 2 * 3600000,
        });
        return send(200, {
          url: `http://127.0.0.1:${server.address().port}/v1/music/media?ticket=${ticket}`,
        });
      }
      if (route.startsWith("/v1/video/"))
        return await videoRoute({
          req,
          res,
          url,
          route,
          send,
          admin,
          device,
          browserSession,
          remote,
          engine,
          s,
          config,
          video: video(),
          tickets: videoTickets,
          sessions: videoSessions,
          credential,
          port: () => server.address().port,
          checkCredential,
          jsonBody,
          authorizedWork,
        });
      if (req.method === "GET" && route === "/v1/catalog") {
        requireHub();
        const totals = await s.allVisibleTotals();
        checkCredential();
        return send(200, {
          protocol: 1,
          gallery: true,
          galleryDeletion: true,
          music: true,
          video: true,
          changes: true,
          retainedRevisions: true,
          addedDates: true,
          changedDates: true,
          changeEvents: true,
          conflictResolution: true,
          blobRanges: true,
          directories: true,
          pathTransitions: true,
          history: s.historyEpoch(),
          id: config.id,
          name: config.name,
          device: device.id,
          devices: s.db
            .prepare("SELECT id,name FROM devices WHERE role IN ('replica','player')")
            .all(),
          ready: s.volumes().length > 0,
          volumes: s.volumes().map((v) => ({
            id: v.id,
            name: v.name,
            historyRetention: config.folderRetention?.[v.id] || "1m",
            gallery: !!s.db
              .prepare("SELECT 1 FROM gallery_folders WHERE volume=?")
              .get(v.id),
            music: music().isMusic(v.id),
            video: video().isVideo(v.id),
            fingerprinting: fingerprinting(v.id),
            rules: folderHasRules(v.id),
            conflicts: s.unresolvedConflicts(v.id),
            conflictRevision: s.conflictRevision(v.id),
            ...totals.get(v.id),
          })),
        });
      }
      if (req.method === "GET" && route === "/v1/remote") {
        requireAdmin();
        const totals =
          config.role === "hub" ? await s.allVisibleTotals() : null;
        return send(
          200,
          config.role === "hub"
            ? {
                name: config.name,
                volumes: s.volumes().map((v) => {
                  return {
                    id: v.id,
                    name: v.name,
                    gallery: !!s.db
                      .prepare("SELECT 1 FROM gallery_folders WHERE volume=?")
                      .get(v.id),
                    music: music().isMusic(v.id),
                    video: video().isVideo(v.id),
                    rules: folderHasRules(v.id),
                    ...totals.get(v.id),
                  };
                }),
              }
            : {
                name: config.hub?.name || "Hub",
                volumes: config.catalog || [],
              },
        );
      }
      if (req.method === "GET" && route === "/v1/events") {
        if (!admin) requireHub();
        if (feed.waiters.size >= 256) fail("Too many waiting clients", 503);
        const waiting = eventWaiters.get(device.id) || 0;
        if (waiting >= (admin ? 16 : 4))
          fail("Too many waiting requests from this device", 429);
        eventWaiters.set(device.id, waiting + 1);
        const controller = new AbortController();
        const disconnect = () => controller.abort();
        res.once("close", disconnect);
        try {
          const approvals = () => (web && canApprove(device.id) ? web.generation() : "");
          const seen = url.searchParams.get("approvals");
          const cursor = await feed.wait(
            url.searchParams.get("after"),
            controller.signal,
            10000,
            () => seen !== null && approvals() !== seen,
          );
          if (res.destroyed) return;
          if (browserSession && !web.session(req)) fail("Unauthorized", 401);
          if (
            !admin &&
            !s.db
              .prepare(
                "SELECT id FROM devices WHERE id=? AND token_hash=? AND revoked=0",
              )
              .get(device.id, digest(credential))
          )
            fail("Unauthorized", 401);
          if (!browserSession && untrustedHttp && !(config.role === "hub" && config.network?.allowLanHttp === true))
            fail("LAN access disabled", 412);
          const generation = approvals();
          return send(200, { cursor, ...(generation ? { approvals: generation } : {}) });
        } finally {
          res.off("close", disconnect);
          const left = (eventWaiters.get(device.id) || 1) - 1;
          if (left > 0) eventWaiters.set(device.id, left);
          else eventWaiters.delete(device.id);
        }
      }
      if (req.method === "GET" && route === "/v1/changes") {
        requireHub();
        const volume = s.volume(url.searchParams.get("volume")).id;
        const committed = Number(
          s.db
            .prepare("SELECT seq FROM sqlite_sequence WHERE name='revisions'")
            .get()?.seq || 0,
        );
        const pending = s.db
          .prepare(
            "SELECT MIN(COALESCE(json_extract(row, '$.pendingFrom'), json_extract(row, '$.rev'))) n FROM pending WHERE volume=? AND (failures<3 OR json_extract(row, '$.pendingFrom') IS NOT NULL)",
          )
          .get(volume).n;
        const latest =
          pending === null ? committed : Math.min(committed, pending - 1);
        const after = Number(url.searchParams.get("after") || 0);
        const through = Number(url.searchParams.get("through") ?? latest);
        if (
          ![after, through].every((n) => Number.isSafeInteger(n) && n >= 0) ||
          after > through ||
          through > latest
        )
          fail("Invalid change cursor; reconcile this folder", 409);
        const files = s.db
          .prepare(
            "SELECT * FROM files WHERE volume=? AND rev>? AND rev<=? ORDER BY rev LIMIT 500",
          )
          .all(volume, after, through);
        return send(200, {
          files: s.withFileDates(files.map((row) => s.syncRow(row))),
          through,
          next: files.length === 500 ? files.at(-1).rev : null,
        });
      }
      if (req.method === "GET" && route === "/v1/snapshot") {
        requireHub();
        const volume = s.volume(url.searchParams.get("volume")).id;
        const controller = new AbortController();
        const disconnect = () => controller.abort();
        res.once("close", disconnect);
        try {
          if (!url.searchParams.get("session")) {
            snapshotCapacity(s.db, device.id, volume, !admin);
            // Readers use committed revisions instead of waiting behind an active hub scan.
            if (engine.phase !== "syncing")
              await authorizedWork(() =>
                controller.signal.aborted ? null : engine.scanHub(volume),
              );
          }
          checkCredential();
          if (controller.signal.aborted) return;
          const page = await snapshotPage(s, device.id, volume, {
            session: url.searchParams.get("session"),
            after: url.searchParams.get("after") || "",
            limit: Number(url.searchParams.get("limit") ?? 500),
            readRows: () => readSnapshot(volume),
            signal: controller.signal,
            replace: !admin,
          });
          checkCredential();
          if (!res.destroyed)
            return send(200, { ...page, files: s.withFileDates(page.files) });
          return;
        } finally {
          res.off("close", disconnect);
        }
      }
      if (req.method === "GET" && route === "/v1/archive") {
        requireHub();
        if (!admin) refusePhoneBackup(s, device);
        if (url.searchParams.get("retained") === "1") {
          const after = Number(url.searchParams.get("after") || 0);
          if (!Number.isSafeInteger(after) || after < 0)
            fail("Invalid archive cursor", 409);
          const rows = s.db
            .prepare(
              "SELECT rev FROM revisions WHERE rev>? AND volume NOT IN (SELECT volume FROM video_folders) ORDER BY rev LIMIT ?",
            )
            .all(after, 10001);
          return send(200, {
            revs: rows.slice(0, 10000).map((row) => row.rev),
            next: rows.length > 10000 ? rows[9999].rev : null,
          });
        }
        if (url.searchParams.has("limit")) {
          const highest = s.db
            .prepare("SELECT COALESCE(MAX(rev),0) AS n FROM revisions")
            .get().n;
          const through = url.searchParams.has("through")
            ? Number(url.searchParams.get("through"))
            : highest;
          const after = Number(url.searchParams.get("after") || 0),
            limit = Number(url.searchParams.get("limit"));
          if (
            !Number.isSafeInteger(limit) ||
            limit < 1 ||
            limit > 1000 ||
            !Number.isSafeInteger(after) ||
            after < 0 ||
            !Number.isSafeInteger(through) ||
            through < after ||
            through > highest
          )
            fail("Invalid archive cursor", 409);
          const rows = s.db
            .prepare(
              "SELECT * FROM revisions WHERE rev>? AND rev<=? AND volume NOT IN (SELECT volume FROM video_folders) ORDER BY rev LIMIT ?",
            )
            .all(after, through, limit + 1);
          return send(200, {
            revisions: rows.slice(0, limit),
            through,
            next: rows.length > limit ? rows[limit - 1].rev : null,
            volumes: s.volumes().map((v) => ({ id: v.id, name: v.name })),
          });
        }
        return send(200, {
          revisions: s.db
            .prepare(
              "SELECT * FROM revisions WHERE volume NOT IN (SELECT volume FROM video_folders) ORDER BY rev",
            )
            .all(),
          through: s.db
            .prepare("SELECT COALESCE(MAX(rev),0) AS n FROM revisions")
            .get().n,
        });
      }
      if (req.method === "GET" && route === "/v1/activity") {
        if (config.role !== "hub") {
          requireAdmin();
          // The saved catalog can lag the hub; never fetch it here, a silent hub would stall History.
          const selectedIds = historyFolderIds(
            s.volumes(),
            config.catalog || [],
          );
          const requested = url.searchParams.get("volume");
          if (requested && !selectedIds.includes(requested))
            fail("Select a shared folder to view its history", 403);
          return send(
            200,
            await scopedActivity(
              (query) =>
                remoteView(`/v1/activity?${query}`, () =>
                  cachedActivity(s, config.hub?.id, query),
                ).catch((error) => {
                  // A share deleted on the hub 404s while the saved catalog still lists it.
                  if (error.status === 404 && /Unknown volume/.test(error.message))
                    return { versions: [], next: null };
                  throw error;
                }),
              selectedIds,
              url.searchParams,
            ),
          );
        }
        const limit = Number(url.searchParams.get("limit") || 50);
        const before = Number(
          url.searchParams.get("before") || Number.MAX_SAFE_INTEGER,
        );
        const volume = url.searchParams.get("volume");
        const filter = url.searchParams.get("filter") || "revisions";
        if (
          !Number.isSafeInteger(limit) ||
          limit < 1 ||
          limit > 100 ||
          !Number.isSafeInteger(before) ||
          before < 1 ||
          !["revisions", "conflicts", "deleted"].includes(filter)
        )
          fail("Invalid activity query");
        if (volume) s.volume(volume);
        const rows = s.db
          .prepare(
            `SELECT r.*, v.name AS folder FROM revisions r JOIN volumes v ON v.id=r.volume WHERE r.directory=0 AND r.rev<? ${volume ? "AND r.volume=?" : ""} ${filter === "deleted" ? "AND r.deleted=1" : filter === "conflicts" ? "AND instr(r.path,'.conflict-')>0 AND r.deleted=0 AND NOT EXISTS (SELECT 1 FROM conflict_resolutions c WHERE c.volume=r.volume AND c.path=r.path AND c.conflict_rev>=r.rev) AND EXISTS (SELECT 1 FROM files f WHERE f.volume=r.volume AND f.path=r.path AND f.deleted=0)" : "AND r.deleted=0 AND instr(r.path,'.conflict-')=0"} ORDER BY r.rev DESC LIMIT ?`,
          )
          .all(...[before, ...(volume ? [volume] : []), limit + 1]);
        return send(200, {
          versions: rows.slice(0, limit).map((row) => s.conflictStatus(row)),
          next: rows.length > limit ? rows[limit - 1].rev : null,
        });
      }
      if (req.method === "GET" && route === "/v1/history") {
        const volume = url.searchParams.get("volume");
        const name = url.searchParams.get("path");
        if (config.role !== "hub") {
          requireAdmin();
          if (!s.volumes().some((v) => v.id === volume && v.selected))
            fail("Select this folder to view its history", 403);
          const local = name ? s.viewCurrent(volume, name) : null;
          const view = await remoteView(`/v1/history${url.search}`, () => {
            const saved = name
              ? cachedFileHistory(
                  s,
                  config.hub?.id ?? "",
                  volume,
                  name,
                  Number(url.searchParams.get("before") || Number.MAX_SAFE_INTEGER),
                )
              : null;
            if (saved?.versions.length) return { ...saved, next: null };
            if (url.searchParams.has("before"))
              return { versions: [], next: null, truncated: true };
            return { versions: local ? [local] : [], localOnly: true, next: null };
          });
          const newest = view.versions?.[0];
          const unsent = local && !local.deleted && !local.directory && (!newest || (!!newest.deleted && local.rev >= newest.rev));
          if (
            local &&
            !url.searchParams.has("before") &&
            (unsent || (view.offline && !(newest?.rev >= local.rev)))
          )
            view.versions = [
              local,
              ...(view.versions || []).filter((row) => row.rev !== local.rev || !!row.deleted !== !!local.deleted),
            ];
          if (local && !local.deleted && !local.directory)
            view.local = { rev: local.rev, hash: local.hash, size: local.size };
          return send(200, view);
        }
        s.volume(volume);
        const answer = url.searchParams.has("limit")
          ? listPage(s, volume, url.searchParams, name)
          : {
              versions: s
                .history(volume, name)
                .map((row) => s.conflictStatus(row)),
            };
        if (s.streamOnly(volume) && answer.versions)
          answer.versions = answer.versions.map((row) =>
            row.deleted || row.directory || !row.hash ? row : { ...row, kept: fs.existsSync(s.contentFile(row.hash)) },
          );
        return send(200, answer);
      }
      if (req.method === "GET" && route === "/v1/browse") {
        requireAdmin();
        const volume = s.volume(url.searchParams.get("volume")).id;
        return send(200, browsePage(s, volume, url.searchParams));
      }
      if (req.method === "GET" && route === "/v1/files") {
        requireAdmin();
        const volume = s.volume(url.searchParams.get("volume")).id;
        return send(
          200,
          url.searchParams.has("limit")
            ? listPage(s, volume, url.searchParams)
            : { files: s.rows(volume) },
        );
      }
      if (route.startsWith("/v1/blobs/") && req.method === "GET") {
        requireHub();
        const hash = route.split("/").at(-1);
        const file = s.contentFile(hash);
        if (device.role === "player") {
          const candidates = s.db.prepare(`SELECT f.volume, f.path,
            EXISTS(SELECT 1 FROM gallery_folders g WHERE g.volume=f.volume) AS gallery,
            EXISTS(SELECT 1 FROM music_folders m WHERE m.volume=f.volume) AS music
            FROM files f WHERE f.hash=? AND f.deleted=0 AND f.directory=0`).all(hash);
          const playable = candidates.some((row) =>
            ((row.gallery && mediaKind(row.path)) || (row.music && audioType(row.path))) &&
            !s.visibleRules(row.volume)(row.path, false),
          );
          if (!playable) fail("Object not found", 404);
        }
        if (!fs.existsSync(file)) fail("Object not found", 404);
        const size = fs.statSync(file).size;
        const range = req.headers.range;
        const bounds = byteRange(range, size);
        if (!bounds) {
          res.writeHead(416, { "Content-Range": `bytes */${size}` });
          res.end();
          return;
        }
        const { start: offset, end } = bounds;
        res.writeHead(range ? 206 : 200, {
          "Content-Type": "application/octet-stream",
          "Content-Length": end - offset + 1,
          "Accept-Ranges": "bytes",
          ...(range ? { "Content-Range": `bytes ${offset}-${end}/${size}` } : {}),
        });
        if (!size) {
          res.end();
          return;
        }
        const stream = fs.createReadStream(file, {
          start: offset,
          end,
          highWaterMark: STREAM_CHUNK,
        });
        stream.on("error", () => res.destroy());
        res.on("close", () => stream.destroy());
        stream.pipe(res);
        return;
      }
      if (route.startsWith("/v1/uploads/")) {
        requireHub();
        const hash = route.split("/").at(-1);
        const file = s.blob(hash);
        const tmp = path.join(s.uploads, `${device.id}-${hash}.part`);
        if (req.method === "GET") {
          const complete =
            fs.existsSync(file) && (await verifiedObject(file, hash));
          checkCredential();
          return send(200, {
            complete,
            maxChunkBytes: 8 * 1024 * 1024,
            offset: fs.existsSync(tmp) ? fs.statSync(tmp).size : 0,
          });
        }
        if (req.method === "PUT") {
          const data = await body(req, 8 * 1024 * 1024);
          const offset = Number(url.searchParams.get("offset"));
          const size = Number(url.searchParams.get("size"));
          if (
            !Number.isSafeInteger(offset) ||
            offset < 0 ||
            !Number.isSafeInteger(size) ||
            size < 0 ||
            size > 100 * 1024 ** 3 ||
            offset + data.length > size
          )
            fail("Invalid upload bounds");
          return send(
            200,
            await uploadWork(`${device.id}-${hash}`, async () => {
              if (
                fs.existsSync(file) &&
                fs.statSync(file).size === size &&
                (await verifiedObject(file, hash))
              )
                return { complete: true, offset: size };
              const actual = fs.existsSync(tmp) ? fs.statSync(tmp).size : 0;
              if (offset !== actual)
                fail("Upload offset mismatch; query upload status", 409);
              requireSpace(s.uploads, data.length);
              fs.appendFileSync(tmp, data, { mode: 0o600 });
              const complete = offset + data.length === size;
              if (complete) {
                if (!(await fingerprintMatches(tmp, hash))) {
                  fs.unlinkSync(tmp);
                  fail("Upload hash mismatch", 409);
                }
                const fd = fs.openSync(tmp, "r+");
                try {
                  fs.fsyncSync(fd);
                } finally {
                  fs.closeSync(fd);
                }
                fs.renameSync(tmp, file);
                syncDirectory(s.objects);
              }
              return { complete, offset: offset + data.length };
            }),
          );
        }
      }
      if (req.method === "POST") {
        const b = await jsonBody();
        checkCredential();
        if (route === "/v1/images") {
          requireAdmin();
          requireHub();
          if (b.action === "cancel") {
            images.cancel();
            return send(200, { cancelled: true });
          }
          return send(202, images.start(b.action));
        }
        if (route === "/v1/web-approvers") {
          requireAdmin();
          requireHub();
          if (
            typeof b.enabled !== "boolean" ||
            !s.db
              .prepare(
                "SELECT id FROM devices WHERE id=? AND revoked=0 AND role='replica'",
              )
              .get(b.id)
          )
            fail("Invalid device", 400);
          config.webApprovers = [
            ...new Set([
              ...(config.webApprovers || []).filter((id) => id !== b.id),
              ...(b.enabled ? [b.id] : []),
            ]),
          ];
          s.saveConfig();
          if (!b.enabled) web?.endApprover(b.id);
          return send(200, { enabled: b.enabled });
        }
        if (route === "/v1/web-approvals") {
          if (config.role !== "hub") {
            requireAdmin();
            try {
              return send(200, await engine.hubAction(route, b));
            } catch (error) {
              if (error.status === 422) fail(REFERENCE_MISMATCH, 422);
              throw error;
            }
          }
          if (!web || (!admin && !canApprove(device.id)))
            fail("Web approval is not allowed on this device", 403);
          return send(200, web.decide(b.id, b.decision, device.id, b.reference));
        }
        if (route === "/v1/settings") {
          requireAdmin();
          if (
            typeof b.name !== "string" ||
            !b.name.trim() ||
            b.name.length > 100 ||
            /[\x00-\x1f]/.test(b.name)
          )
            fail("Device name must contain 1–100 printable characters");
          config.name = b.name.trim();
          s.saveConfig();
          engine.lastReport = null;
          void engine.reportMachine(true);
          return send(200, { name: config.name });
        }
        if (route === "/v1/web-sessions/revoke") {
          requireAdmin();
          web.sessions.clear();
          return send(200, { revoked: true });
        }
        if (route === "/v1/leave") {
          requireHub();
          if (admin) fail("Use a linked device credential to disconnect", 403);
          await authorizedWork(() => s.forgetDevice(device.id));
          web?.endApprover(device.id);
          return send(200, { disconnected: true });
        }
        if (route === "/v1/favorites") {
          requireAdmin();
          return send(200, saveFavorites(s, config, b));
        }
        if (route === "/v1/audio-position") {
          if (config.role === "hub")
            return send(
              200,
              savePosition(s, admin ? { id: config.id, name: config.name } : device, b),
            );
          requireAdmin();
          return send(200, await engine.audioPosition(b));
        }
        if (route === "/v1/audio-position/clear") {
          if (config.role === "hub")
            return send(
              200,
              clearPosition(s, admin ? { id: config.id, name: config.name } : device, b),
            );
          requireAdmin();
          return send(200, await engine.clearAudioPosition(b));
        }
        if (route === "/v1/machine-report") {
          requireHub();
          if (admin) fail("Use a linked device credential to report", 403);
          return send(200, acceptReport(s, device, b));
        }
        if (route === "/v1/snapshot-release") {
          requireHub();
          const active = s.db
            .prepare("SELECT id FROM snapshot_sessions WHERE id=? AND owner=?")
            .get(b.session, device.id);
          if (active) {
            s.db
              .prepare("DELETE FROM snapshot_files WHERE session=?")
              .run(b.session);
            s.db
              .prepare("DELETE FROM snapshot_sessions WHERE id=?")
              .run(b.session);
          }
          return send(200, { ok: true });
        }
        if (route === "/v1/backup-ack") {
          requireHub();
          if (admin) fail("Device credential required", 403);
          refusePhoneBackup(s, device);
          const highest = s.db
            .prepare("SELECT COALESCE(MAX(rev),0) AS n FROM revisions")
            .get().n;
          if (
            typeof b.enabled !== "boolean" ||
            (b.revision === undefined
              ? b.enabled
              : !Number.isSafeInteger(b.revision) ||
                b.revision < 0 ||
                b.revision > highest) ||
            (b.hold !== undefined &&
              b.hold !== null &&
              (!Number.isSafeInteger(b.hold) || b.hold < 1))
          )
            fail("Invalid backup acknowledgement");
          s.db
            .prepare(
              "INSERT INTO backup_ack(device,revision,enabled,updated) VALUES(?,?,?,?) ON CONFLICT(device) DO UPDATE SET revision=MAX(revision,excluded.revision),enabled=excluded.enabled,updated=excluded.updated",
            )
            .run(
              device.id,
              b.revision || 0,
              b.enabled ? 1 : 0,
              new Date().toISOString(),
            );
          if (b.hold !== undefined || !b.enabled)
            s.db
              .prepare("UPDATE backup_ack SET hold=? WHERE device=?")
              .run(b.enabled && b.hold <= highest ? b.hold : null, device.id);
          return send(200, { ok: true });
        }
        if (
          [
            "/v1/gallery/register",
            "/v1/gallery/delete",
            "/v1/gallery/removals",
          ].includes(route)
        ) {
          if (config.role !== "hub") {
            requireAdmin();
            if (!s.volume(b.volume).selected)
              fail("Select this folder first", 403);
            return send(200, await engine.hubAction(route, b));
          }
          requireHub();
          if (route.endsWith("/delete")) {
            assertReportedFolder(s, device, admin, b.volume);
            if (engine.folderStates.get(b.volume)?.state === "scanning") engine.interruptCycle();
          }
          return send(
            200,
            await folderWork(b.volume, () => {
              const source = device?.id || config.id;
              if (route.endsWith("/register"))
                return registerGalleryAsset(s, b, source);
              if (route.endsWith("/removals"))
                return galleryRemovalEvents(s, b.volume, source, b.after || 0);
              return deleteGalleryAsset(engine, b, source);
            }),
          );
        }
        if (route === "/v1/gallery/link") {
          requireHub();
          assertReportedFolder(s, device, admin, b.volume);
          await authorizedWork(() => {
            if (music().isMusic(b.volume))
              fail(
                "This folder is an audio library. A folder is a gallery or an audio library, not both.",
                409,
              );
            if (video().isVideo(b.volume))
              fail(
                "This folder is a video library. A folder is a gallery, an audio library or a video library, not more than one.",
                409,
              );
            engine.gallery ||= new Gallery(s);
            engine.gallery.mark(b.volume);
          });
          return send(200, { ok: true });
        }
        if (route === "/v1/music/mark") {
          requireAdmin();
          requireHub();
          await authorizedWork(() => music().mark(b.volume));
          return send(200, { ok: true });
        }
        if (route === "/v1/music/playlist") {
          requireAdmin();
          if (streamedAudio(b.volume)) fail(STREAMED_EDIT, 409);
          music();
          const result = await authorizedWork(() => engine.editPlaylist(b));
          if (!engine.paused) setImmediate(() => tick());
          return send(200, result);
        }
        if (route === "/v1/propose") {
          requireHub();
          return send(
            200,
            await folderWork(b.volume, async () => {
              if (
                b.captured !== undefined &&
                (typeof b.captured !== "string" ||
                  !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(
                    b.captured,
                  ) ||
                  !Number.isFinite(Date.parse(b.captured)))
              )
                fail("Invalid capture date");
              const result = await engine.propose(b, device, {
                unpublished: req.headers["x-arca-unpublished"] === "1",
              });
              if (b.hash && b.captured)
                s.db
                  .prepare(
                    "INSERT INTO gallery_metadata(hash,captured) VALUES(?,?) ON CONFLICT(hash) DO UPDATE SET captured=coalesce(gallery_metadata.captured,excluded.captured)",
                  )
                  .run(b.hash, b.captured);
              if (mediaKind(b.path)) s.rememberFileDate(b.hash, b.modified);
              if (b.hash) {
                engine.gallery ||= new Gallery(s);
                engine.gallery.schedule(
                  b.volume,
                  result.conflictPath || b.path,
                  b.hash,
                );
                music().schedule(b.volume, result.conflictPath || b.path);
                video().schedule(b.volume, result.conflictPath || b.path);
              }
              return result;
            }),
          );
        }
        if (route === "/v1/conflict-choice") {
          if (config.role !== "hub") {
            requireAdmin();
            if (!s.volume(b.volume).selected)
              fail(
                "Select this folder for synchronization before resolving conflicts.",
                409,
              );
            const chosen = await engine.chooseConflict(b);
            engine.interruptCycle();
            return send(200, chosen);
          }
          if (!admin) {
            const report = s.db
              .prepare("SELECT report FROM machine_reports WHERE device=?")
              .get(device.id);
            if (
              !report ||
              !JSON.parse(report.report).folderIds?.includes(b.volume)
            )
              fail(
                "Select this folder for synchronization before resolving conflicts.",
                409,
              );
          }
          const marker =
            typeof b.path === "string" ? b.path.lastIndexOf(".conflict-") : -1;
          if (marker < 1 || !["original", "conflict"].includes(b.choice))
            fail("Invalid conflict selection");
          return send(
            200,
            await authorizedWork(() => {
              const originalPath = b.path.slice(0, marker);
              const original = s.current(b.volume, originalPath),
                conflict = s.current(b.volume, b.path);
              if (
                !conflict ||
                conflict.deleted ||
                !original ||
                original.rev !== b.originalRev ||
                conflict.rev !== b.conflictRev
              )
                fail("Files changed. Review the conflict again.", 409);
              const chosen = b.choice === "original" ? original : conflict;
              if (chosen.deleted)
                fail("Choose a version with file content", 409);
              return s.commit(
                b.volume,
                originalPath,
                chosen,
                device?.id || config.id,
                true,
                original.hash,
                { path: b.path, rev: conflict.rev, choice: b.choice },
              );
            }),
          );
        }
        if (route === "/v1/rename-file") {
          requireAdmin();
          if (s.streamOnly(b.volume)) fail(STREAM_ONLY_EDIT, 409);
          if (streamedAudio(b.volume)) fail(STREAMED_EDIT, 409);
          return send(
            200,
            await authorizedWork(() =>
              engine.renameFile(b.volume, b.path, b.name, b.rev),
            ),
          );
        }
        if (route === "/v1/delete-file") {
          if (admin && streamedAudio(b.volume)) {
            const rev =
              b.rev ??
              trackOf(await streamedLibrary({ engine, s }, b.volume, null), b.path)?.rev;
            const deleted = await fromHub(engine, "/v1/delete-file", null, {
              volume: b.volume,
              path: b.path,
              rev,
            });
            engine.videoDownloads.forget(
              engine.videoDownloads.rows(b.volume).filter((row) => row.path === b.path),
            );
            return send(200, deleted);
          }
          const linked =
            device.role === "player" ||
            (device.role === "replica" &&
              (video().isVideo(b.volume) || music().isMusic(b.volume)));
          if (linked) {
            requireHub();
            validPath(b.path);
            if (b.path.toLowerCase() === IGNORE_FILE)
              fail("A linked device cannot change the folder's ignore rules", 403);
            if (s.db.prepare("SELECT 1 FROM gallery_folders WHERE volume=?").get(b.volume))
              fail("Delete gallery photos with /v1/gallery/delete", 409);
            s.volume(b.volume);
            if (!video().isVideo(b.volume) && !music().isMusic(b.volume))
              fail("A player can only delete in video and audio libraries", 403);
          } else if (!admin && device.role === "replica")
            fail("A linked device can only delete in video and audio libraries; other folders delete through its own copy", 403);
          else requireAdmin();
          return send(
            200,
            await authorizedWork(() =>
              engine.deleteFile(b.volume, b.path, b.rev, linked ? device.id : undefined),
            ),
          );
        }
        if (route === "/v1/restore") {
          if (config.role !== "hub") {
            const restored = await engine.restore(b.volume, b.path, b.rev);
            engine.interruptCycle();
            return send(200, restored);
          }
          assertReportedFolder(s, device, admin, b.volume);
          return send(
            200,
            await authorizedWork(() => engine.restore(b.volume, b.path, b.rev)),
          );
        }
        requireAdmin();
        if (route === "/v1/promote")
          return send(
            200,
            await authorizedWork(() => engine.promote(b.confirmed === true)),
          );
        if (route === "/v1/review-deletions") {
          if (typeof b.confirm !== "boolean")
            fail("Choose whether to delete the missing files");
          await authorizedWork(() => engine.reviewDeletions(b.id, b.confirm, b.token));
          setImmediate(tick);
          return send(202, { accepted: true });
        }
        if (route === "/v1/locate-folder") {
          const located = await authorizedWork(() => {
            const v = s.volume(b.id);
            let available = true;
            try {
              s.assertVolume(v);
            } catch {
              available = false;
            }
            if (available)
              fail(
                "The current folder is available. Use Change location to move it.",
                409,
              );
            const location = s.resolveLocation(b.path);
            const marker = path.join(location, ".arca-volume");
            if (
              !fs.existsSync(marker) ||
              fs.readFileSync(marker, "utf8") !== v.id
            )
              fail(
                "Choose the original folder with its matching Arca marker. Files are not created or replaced.",
                409,
              );
            return engine.linkVolume(v.name, location, v.id);
          });
          setImmediate(tick);
          return send(200, located);
        }
        if (route === "/v1/move-folder") {
          if (s.streamOnly(b.id)) fail(STREAM_ONLY_EDIT, 409);
          return send(
            200,
            await authorizedWork(() => moveFolder(engine, b.id, b.path)),
          );
        }
        if (route === "/v1/folder-retention") {
          requireAdmin();
          requireHub();
          return send(
            200,
            await authorizedWork(() => {
              const options = folderRetentionOptions(b.id, b.mode);
              const plan = retentionPlan(s, options);
              const confirmation = digest(
                JSON.stringify({ id: b.id, mode: b.mode, plan }),
              );
              if (!b.apply)
                return {
                  remove: plan.remove.length,
                  protected: plan.protected,
                  confirmation,
                };
              if (b.confirmation !== confirmation)
                fail("History changed. Review the setting again.", 409);
              const result = applyRetention(s, options, false, plan);
              config.folderRetention = {
                ...config.folderRetention,
                [b.id]: b.mode,
              };
              s.saveConfig();
              return result;
            }),
          );
        }
        if (route === "/v1/retention") {
          requireHub();
          return send(
            200,
            await authorizedWork(() => {
              const plan = retentionPlan(s, b),
                confirmation = digest(JSON.stringify(plan));
              if (!b.apply)
                return {
                  remove: plan.remove.length,
                  retained: plan.retained,
                  protected: plan.protected,
                  folders: plan.folders,
                  hasBackup: plan.hasBackup,
                  confirmation,
                };
              if (b.confirmation !== confirmation)
                fail(
                  "History changed. Count again before applying.",
                  409,
                );
              const result = applyRetention(s, b, false, plan);
              config.retention = { days: plan.days, versions: plan.versions };
              s.saveConfig();
              return result;
            }),
          );
        }
        if (route === "/v1/backup")
          return send(
            200,
            await authorizedWork(() =>
              engine.configureBackup(b.enabled, b.path),
            ),
          );
        if (route === "/v1/network/lan")
          return send(200, await network.setLanHttp(b.enabled));
        if (route === "/v1/network")
          return send(200, await network.setMode(b.mode));
        if (route === "/v1/client") {
          network.heartbeat(b.kind);
          return send(200, { ok: true });
        }
        if (route === "/v1/sync") {
          if (engine.paused) fail("Resume synchronization first", 409);
          if (b.background === true) {
            setImmediate(() => tick(true));
            return send(202, { accepted: true });
          }
          if (running) {
            for (let i = 0; i < 600 && running; i++)
              await new Promise((resolve) => setTimeout(resolve, 50));
            if (engine.hubUnavailable) fail(HUB_UNAVAILABLE, 503);
          }
          await authorizedWork(async () => {
            try {
              await engine.cycle();
            } catch (error) {
              if (error.hubUnavailable || engine.hubUnavailable) fail(HUB_UNAVAILABLE, 503);
              throw error;
            }
          });
          return send(200, engine.status(await s.allVisibleTotals()));
        }
        if (route === "/v1/pause") {
          if (
            b.seconds !== undefined &&
            (!Number.isSafeInteger(b.seconds) ||
              b.seconds < 1 ||
              b.seconds > 86400)
          )
            fail("Invalid pause duration");
          engine.setPaused(
            Boolean(b.paused),
            b.seconds ? Date.now() + b.seconds * 1000 : null,
          );
          return send(200, engine.status(await s.allVisibleTotals()));
        }
        if (route === "/v1/path-check") {
          const location = s.resolveLocation(b.path);
          if (stateOverlap(s.home, config.root, location))
            fail("State and volume paths overlap", 409);
          for (const v of s.volumes()) {
            if (v.id !== b.id && (insidePath(v.path, location) || insidePath(location, v.path)))
              fail(
                insidePath(v.path, location) && insidePath(location, v.path)
                  ? fs.existsSync(location)
                    ? `Already linked to "${v.name}". Choose another folder.`
                    : `The directory is missing, but "${v.name}" is still registered on the hub. Its catalog and history were retained. Deleting the directory does not remove the share.`
                  : `This folder overlaps "${v.name}" (${v.path}). Choose a folder outside that share; parent and child folders cannot be shared separately.`,
              );
          }
          let ancestor = location;
          while (!fs.existsSync(ancestor)) ancestor = path.dirname(ancestor);
          if (!fs.statSync(ancestor).isDirectory()) fail("Choose a directory");
          try {
            fs.accessSync(
              ancestor,
              fs.constants.R_OK | fs.constants.W_OK | fs.constants.X_OK,
            );
          } catch {
            fail(
              fs.existsSync("/.dockerenv")
                ? `This folder is not accessible inside Docker. Mount the host folder at ${location} and allow the Arca user to read and write it.`
                : `Cannot read or write ${location}. Check this folder’s permissions.`,
              403,
            );
          }
          const disk = fs.statfsSync(ancestor);
          return send(200, {
            path: location,
            exists: fs.existsSync(location),
            writable: true,
            freeBytes: disk.bavail * disk.bsize,
            ...(b.preview === true
              ? { preview: await folderPreview(location) }
              : {}),
          });
        }
        if (route === "/v1/rename-share" || route === "/v1/ignore-policy") {
          requireAdmin();
          requireHub();
          return send(
            200,
            await authorizedWork(() =>
              route === "/v1/rename-share"
                ? engine.renameShare(b.id, b.name)
                : engine.saveIgnorePolicy(b.id, b.text, b.version),
            ),
          );
        }
        if (route === "/v1/volumes") {
          return send(
            201,
            await authorizedWork(() => engine.publish(b.name, b.path)),
          );
        }
        if (route === "/v1/select") {
          const volumes =
            config.role === "hub"
              ? null
              : (await engine.hubAction("/v1/catalog")).volumes;
          return send(
            200,
            await authorizedWork(() => engine.select(b.id, b.path, volumes, b.mode)),
          );
        }
        if (route === "/v1/delete-share") {
          requireHub();
          const v = s.volume(b.id);
          if (b.confirmedName !== v.name)
            fail("Type the share name to confirm deletion", 400);
          engine.stopVolumes.add(b.id);
          engine.interruptCycle();
          try {
            return send(
              200,
              await authorizedWork(() => {
                if (s.streamOnly(b.id)) s.dropVideoVersions(b.id);
                const result = s.forgetVolume(b.id);
                engine.folderStates.delete(b.id);
                engine.music?.sweep(true);
                engine.video?.sweep(true);
                return result;
              }),
            );
          } finally {
            engine.stopVolumes.delete(b.id);
          }
        }
        if (route === "/v1/unselect") {
          if (b.deleteFiles !== undefined && typeof b.deleteFiles !== "boolean")
            fail("Choose whether to delete local files");
          if (config.role !== "hub" && s.mediaMode(b.id)) {
            const stopped = await authorizedWork(() => {
              const audio = streamedAudio(b.id);
              s.db.prepare("DELETE FROM media_modes WHERE volume=?").run(b.id);
              if (b.deleteFiles) return { ...engine.videoDownloads.forgetVolume(b.id), kept: 0 };
              if (audio) engine.videoDownloads.forgetVolume(b.id, "music");
              return { retained: true };
            });
            void engine.reportMachine(true);
            return send(200, stopped);
          }
          s.volume(b.id);
          if (s.streamOnly(b.id))
            fail(
              "A Movies & TV folder lives in this hub's folder; it can't stop syncing here.",
              409,
            );
          if (b.deleteFiles !== undefined && typeof b.deleteFiles !== "boolean")
            fail("Choose whether to delete local files");
          if (b.deleteFiles && config.role !== "replica")
            fail(
              "Only a replica can delete its local copy when unlinking",
              409,
            );
          engine.stopVolumes.add(b.id);
          engine.interruptCycle();
          try {
            return send(
              200,
              await authorizedWork(async () => {
                // Checked again inside the queue: a library set up while this request waited must not lose its working copy.
                if (s.streamOnly(b.id))
                  fail(
                    "A Movies & TV folder lives in this hub's folder; it can't stop syncing here.",
                    409,
                  );
                const plan = b.deleteFiles ? s.syncedCopyPlan(b.id) : null;
                if (config.role === "replica") {
                  s.forgetVolume(b.id);
                  engine.localSeen.delete(b.id);
                  engine.localDirty.delete(b.id);
                } else {
                  s.db
                    .prepare("UPDATE volumes SET selected=0 WHERE id=?")
                    .run(b.id);
                  s.db.prepare("DELETE FROM deletion_holds WHERE volume=?").run(b.id);
                  s.db.prepare("DELETE FROM deletion_log WHERE volume=?").run(b.id);
                }
                engine.folderStates.delete(b.id);
                void engine.reportMachine(true);
                await releaseReplicaObjects(s);
                return plan ? await deleteSyncedCopy(plan) : { retained: true };
              }),
            );
          } finally {
            engine.stopVolumes.delete(b.id);
          }
        }
        if (route === "/v1/pairing") {
          requireHub();
          if (typeof b.name !== "string" || !b.name.trim())
            fail("Device name is required");
          const previous = new Set(
            s.db
              .prepare("SELECT code_hash FROM pairing")
              .all()
              .map((r) => r.code_hash),
          );
          try {
            const webCode = JSON.parse(
              fs.readFileSync(path.join(s.home, "web-code.json"), "utf8"),
            );
            if (webCode.expires > Date.now()) previous.add(webCode.hash);
          } catch {}
          let code;
          do {
            code = shortCode();
          } while (previous.has(digest(code)));
          const expires = Date.now() + 600000;
          s.db.exec("BEGIN IMMEDIATE");
          try {
            s.db.prepare("DELETE FROM pairing").run();
            s.db
              .prepare("DELETE FROM auth_failures WHERE purpose='pair'")
              .run();
            s.db
              .prepare("INSERT INTO pairing(code_hash,name,expires) VALUES(?,?,?)")
              .run(
                digest(normalizeCode(code, "P")),
                b.name.trim().slice(0, 100),
                expires,
              );
            s.db.exec("COMMIT");
          } catch (e) {
            s.db.exec("ROLLBACK");
            throw e;
          }
          return send(201, { code, expires });
        }
        if (route === "/v1/devices") {
          requireHub();
          const role = b.role || "replica";
          if (
            role !== "replica" ||
            typeof b.name !== "string" ||
            !b.name.trim()
          )
            fail("Invalid device");
          const id = crypto.randomUUID();
          const secret = token();
          s.db
            .prepare(
              "INSERT INTO devices(id,name,token_hash,role) VALUES(?,?,?,?)",
            )
            .run(id, b.name.trim().slice(0, 100), digest(secret), role);
          return send(201, { id, name: b.name, role, token: secret });
        }
        if (route === "/v1/revoke") {
          requireHub();
          requireAdmin();
          if (typeof b.id !== "string" || !b.id)
            fail("Machine ID required", 400);
          await authorizedWork(() => s.forgetDevice(b.id));
          web?.endApprover(b.id);
          return send(200, { revoked: true, removed: true });
        }
        if (route === "/v1/destroy-replica" || route === "/v1/destroy-hub") {
          requireAdmin();
          if (typeof b.confirmedName !== "string" || b.confirmedName !== config.name)
            fail(`Type the ${route === "/v1/destroy-hub" ? "hub" : "device"} name to confirm erasing`, 400);
          images.cancel();
          await images.task;
          const result = await (route === "/v1/destroy-hub"
            ? engine.destroyHub()
            : engine.destroyReplica());
          web?.sessions.clear();
          return send(200, result);
        }
        if (route === "/v1/setup") {
          requireAdmin();
          if (
            (!config.needsSetup && !config.onboarding) ||
            config.destroyPending ||
            engine.destroying
          )
            fail("This device is not ready for first-run setup", 409);
          if (
            !["hub", "replica"].includes(b.role) ||
            typeof b.name !== "string" ||
            !b.name.trim()
          )
            fail("Choose a device name and role");
          if (s.volumes().length)
            fail("Setup cannot replace existing folders", 409);
          if (config.hub && b.role !== "replica")
            fail("A paired device cannot switch to being a hub", 409);
          const { root } =
            b.onboarding === true
              ? { root: s.resolveLocation(b.root) }
              : inspectSetupRoot(b.root, s.home);
          fs.mkdirSync(root, { recursive: true });
          const next = {
            ...config,
            name: b.name.trim().slice(0, 100),
            role: b.role,
            root: fs.realpathSync(root),
            needsSetup: false,
            onboarding: b.onboarding === true,
          };
          if (withinPath(s.home, next.root))
            fail("State must be outside synchronized folders");
          atomic(s.configPath, JSON.stringify(next, null, 2));
          Object.assign(config, next);
          return send(200, { initialized: true });
        }
        if (route === "/v1/disconnect") {
          requireAdmin();
          if (b.confirmed !== true) fail("Confirm disconnection first", 400);
          return send(200, await engine.disconnect({ force: b.force === true }));
        }
        if (route === "/v1/hub-url") {
          requireAdmin();
          if (config.role !== "replica" || !config.hub)
            fail("Only a device connected to a hub can change its address", 409);
          if (b.confirmed !== true) fail("Confirm the new hub address first", 400);
          engine.interruptCycle();
          const remote = await reach(b.url, () => hubAddress(b));
          const hub = config.hub;
          const older = (name) =>
            fail(`The hub at that address does not have this device's latest copy of “${name}”: it is an older or different copy, or it is still finishing a change (try again in a minute). Otherwise use replacement-hub recovery to switch existing folders.`, 409);
          const ask = async (route) => {
            const answer = await reach(remote.origin, () =>
              fetch(`${remote.origin}${route}`, {
                redirect: "error",
                headers: { Authorization: `Bearer ${hub.token}`, "X-Arca-Directories": "1", "X-Arca-Path-Transitions": "1" },
                signal: AbortSignal.timeout(10000),
              }),
            );
            const body = await answer.json().catch(() => null);
            return { status: answer.status, ok: answer.ok, body };
          };
          const identity = await reach(remote.origin, async () => {
            const answer = await fetch(`${remote.origin}/.well-known/arca`, { redirect: "error", signal: AbortSignal.timeout(10000) });
            return answer.ok ? answer.json().catch(() => null) : null;
          });
          if (identity?.service !== "arca") unreachable(remote.origin);
          if (identity.role !== "hub" || identity.id !== hub.id)
            fail("That address belongs to a different hub. Use replacement-hub recovery to switch existing folders.", 409);
          const catalog = await reach(remote.origin, () => hubCatalog(remote.origin, hub.token)).catch((error) => {
            if (error.code === "HUB_REFUSED")
              fail("The hub at that address does not accept this device: it was removed there. Pair this device again from that hub.", 409);
            throw error;
          });
          if (catalog.id !== hub.id)
            fail("That address belongs to a different hub. Use replacement-hub recovery to switch existing folders.", 409);
          const cursors = new Map();
          for (const v of s.volumes().filter((v) => v.selected)) {
            if (!catalog.volumes.some((remoteVolume) => remoteVolume.id === v.id))
              fail(`The hub at that address no longer has “${v.name}”. Use replacement-hub recovery to switch existing folders.`, 409);
            const cursor = engine.work.state(v.id).cursor;
            cursors.set(v.id, cursor);
            if (!cursor) continue;
            const reached = await ask(`/v1/changes?${new URLSearchParams({ volume: v.id, after: cursor, through: cursor })}`);
            if (reached.status === 409) older(v.name);
            if (!reached.ok) fail("The hub at that address did not answer as expected. Try again.", 502);
            const last = s.db
              .prepare("SELECT path,hash,deleted,rev FROM files WHERE volume=? AND rev<=? ORDER BY rev DESC LIMIT 1")
              .get(v.id, cursor);
            if (!last) continue;
            const history = await ask(`/v1/history?${new URLSearchParams({ volume: v.id, path: last.path })}`);
            if (!history.ok || !Array.isArray(history.body?.versions))
              fail("The hub at that address did not answer as expected. Try again.", 502);
            const versions = history.body.versions;
            const same = versions.find((row) => row.rev === last.rev);
            if (same ? (same.hash ?? null) !== (last.hash ?? null) || !!same.deleted !== !!last.deleted : !versions.length || versions.some((row) => row.rev < last.rev))
              older(v.name);
          }
          const result = await engine.relocateHub(hub, remote.origin, catalog.name, cursors);
          setImmediate(() => tick(true));
          return send(200, result);
        }
        if (route === "/v1/connect") {
          requireAdmin();
          if (config.role === "hub")
            fail("A hub cannot connect to another hub", 409);
          if (
            config.hub &&
            !sameOrigin(b.url, config.hub.url) &&
            (s.volumes().length || config.backup?.path) &&
            !b.reconcile
          )
            fail(
              "Use replacement-hub reconciliation to preserve existing folders",
              409,
            );
          const remote = await reach(b.url, () => hubAddress(b));
          const redeem = async () => {
            const paired = await reach(remote.origin, () =>
              fetch(`${remote.origin}/pair`, {
                redirect: "error",
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ code: b.code, name: config.name }),
                signal: AbortSignal.timeout(10000),
              }),
            );
            const answer = await paired.json().catch(() => null);
            // Every answer of a hub's /pair is JSON, and its refusals carry an error: anything else is another server.
            if (!answer || (!paired.ok && (typeof answer.error !== "string" || !answer.error)))
              unreachable(remote.origin);
            // A hub's 401 is about the pairing code, never this browser's session.
            if (!paired.ok) fail(answer.error, paired.status === 401 ? 409 : paired.status);
            const issued = answer;
            if (
              !/^[a-f0-9]{64}$/.test(issued.token || "") ||
              typeof issued.hubId !== "string"
            )
              fail("Invalid pairing response", 502);
            if (config.onboarding && !s.volumes().length) {
              const next = {
                ...config,
                hub: {
                  url: remote.origin,
                  token: issued.token,
                  id: issued.hubId,
                },
              };
              atomic(s.configPath, JSON.stringify(next, null, 2));
              Object.assign(config, next);
            } else {
              config.pendingPairing = { url: remote.origin, token: issued.token };
              s.saveConfig();
            }
            return issued.token;
          };
          const pending = !b.token && config.pendingPairing?.url === remote.origin ? config.pendingPairing : null;
          if (pending) b.token = pending.token;
          else if (b.code) b.token = await redeem();
          if (!/^[a-f0-9]{64}$/.test(b.token || ""))
            fail("Invalid device token");
          let catalog;
          try {
            catalog = await reach(remote.origin, () => hubCatalog(remote.origin, b.token));
          } catch (error) {
            if (!pending || error.code !== "HUB_REFUSED") throw error;
            if (config.pendingPairing === pending) {
              delete config.pendingPairing;
              s.saveConfig();
            }
            if (!b.code) throw error;
            b.token = await redeem();
            catalog = await reach(remote.origin, () => hubCatalog(remote.origin, b.token));
          }
          await authorizedWork(() => {
            const prior = config.hub || config.disconnectedHub;
            if (
              prior &&
              prior.id !== catalog.id &&
              !b.reconcile &&
              (s.volumes().length || config.backup?.path)
            )
              fail(
                "Reconnect to the original hub. Use replacement-hub recovery to switch existing folders safely.",
                409,
              );
            if (b.reconcile) {
              if (config.backup?.enabled)
                fail(
                  "Disable backup before reconnecting to a replacement hub",
                  409,
                );
              if (
                s
                  .volumes()
                  .some(
                    (v) =>
                      !catalog.volumes.some((remote) => remote.id === v.id),
                  )
              )
                fail("Replacement hub is missing known shared folders", 409);
              s.recover();
              const checkpoint = path.join(
                s.home,
                `before-reconnect-${crypto.randomUUID()}.sqlite`,
              );
              s.db.exec(`VACUUM INTO '${checkpoint.replaceAll("'", "''")}'`);
              fs.chmodSync(checkpoint, 0o600);
              const next = {
                ...config,
                hub: {
                  url: remote.origin,
                  token: b.token,
                  id: catalog.id,
                  name: catalog.name,
                },
                catalog: catalog.volumes.map((v) => ({
                  id: v.id,
                  name: v.name,
                  historyRetention: v.historyRetention ?? "1m",
                })),
              };
              delete next.disconnectedHub;
              delete next.pendingPairing;
              if (config.backup?.path)
                next.backup = {
                  enabled: false,
                  previousLocation: config.backup.path,
                };
              const id = crypto.randomUUID(),
                journal = path.join(s.home, "promotion.json");
              atomic(journal, JSON.stringify({ id, config: next }));
              s.db.exec("BEGIN IMMEDIATE");
              try {
                s.db.exec(
                  "DELETE FROM files; DELETE FROM local_files; DELETE FROM forgotten; DELETE FROM pending; DELETE FROM proposals; DELETE FROM accepted_proposals; DELETE FROM gallery_assets; DELETE FROM gallery_members; DELETE FROM gallery_deletions; DELETE FROM sync_state; DELETE FROM sync_dirty; DELETE FROM deletion_holds; DELETE FROM deletion_log;",
                );
                s.db.prepare("INSERT INTO transitions(id) VALUES(?)").run(id);
                s.db.exec("COMMIT");
              } catch (e) {
                s.db.exec("ROLLBACK");
                throw e;
              }
              delete config.disconnectedHub;
              Object.assign(config, next);
              s.saveConfig();
              fs.unlinkSync(journal);
              return;
            }
            if (config.hub?.token !== b.token) engine.closeBackup();
            config.hub = {
              url: remote.origin,
              token: b.token,
              id: catalog.id,
              name: catalog.name,
            };
            config.hubDevices = [];
            delete config.disconnectedHub;
            delete config.pendingPairing;
            config.catalog = catalog.volumes.map((v) => ({
              id: v.id,
              name: v.name,
              historyRetention: v.historyRetention ?? "1m",
            }));
            for (const v of s.volumes().filter((v) => v.selected))
              engine.work.mark(v.id);
            s.saveConfig();
            engine.videoDownloads?.pruneHubs();
          });
          return send(200, { connected: true, name: catalog.name });
        }
      }
      fail("Endpoint not found", 404);
    } catch (e) {
      if (!e.status && !e.syncInterrupted && e.name !== "AbortError" && !/cancelled$/.test(e.message))
        console.error(`${req.method} ${req.url?.split("?")[0]}: ${e.stack || e}`);
      // A hub's 401 is about this device's credential, never the browser's own session.
      if (!res.headersSent)
        send((e.fromHub && e.status === 401 ? 409 : e.status) || 500, {
          error: e.status ? e.message : "Internal error",
          ...(e.status && typeof e.code === "string" ? { code: e.code } : {}),
        });
      else res.destroy();
    }
  });
  network.apiHandler = server.listeners("request")[0];
  tuneServer(server);
  const host = options.host ?? config.host;
  if (
    !["127.0.0.1", "localhost", "::1"].includes(host) &&
    !options.privateNetwork
  ) {
    engine.close();
    releaseLock(lock);
    fail(
      "Non-loopback binding requires --private-network (Tailscale, TLS proxy, or explicitly enabled local network HTTP)",
    );
  }
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(options.port ?? config.port, host, resolve);
    });
  } catch (e) {
    engine.close();
    releaseLock(lock);
    throw e;
  }
  network.port = server.address().port;
  engine.listeningPort = network.port;
  network.mainHost = host;
  network.start().catch(() => {});
  const watchers = new Map();
  const watcherRetry = new Map();
  const events = new Map();
  const flushEvents = () => {
    if (!events.size) return;
    s.db.exec("BEGIN IMMEDIATE");
    try {
      for (const [volume, names] of events)
        for (const name of names) {
          engine.work.mark(volume, name);
          engine.noteLocal(volume, name);
        }
      s.db.exec("COMMIT");
      events.clear();
    } catch (e) {
      s.db.exec("ROLLBACK");
      throw e;
    }
  };
  let stopping = false,
    running = false,
    cycling = null,
    changedTimer,
    timer,
    lastActivity = Date.now(),
    failures = 0,
    eventsAnsweredAt = 0,
    offline = false,
    rerun = false,
    requestedFull = false,
    retryAt = 0;
  const schedule = (delay) => {
    if (stopping || options.timer === false) return;
    clearTimeout(timer);
    timer = setTimeout(tick, delay);
  };
  const watchFolders = () => {
    const selected = s.volumes().filter((v) => v.selected && v.path);
    const paths = new Set(selected.map((v) => v.path));
    for (const [folder, w] of watchers)
      if (!paths.has(folder)) {
        w.close();
        watchers.delete(folder);
        watcherRetry.delete(folder);
      }
    for (const folder of paths)
      if (
        !watchers.has(folder) &&
        Date.now() >= (watcherRetry.get(folder) || 0)
      ) {
        try {
          const volume = selected.find((v) => v.path === folder);
          // A failed watcher gets a bounded full-scan fallback, not a hot loop.
          watcherRetry.set(folder, Date.now() + IDLE_POLL_MS);
          engine.work.mark(volume.id);
          let ignored = s.ignoreRules(volume);
          const w = watchFolder(
            folder,
            (name, directory) => ignored(name, directory),
            (name) => {
              if (stopping) return;
              if (name.split("/").some((p) => p.startsWith(".arca-"))) return;
              if (!name || name === ".arcaignore") {
                try {
                  ignored = s.ignoreRules(volume);
                } catch {
                  ignored = () => false;
                }
                try {
                  w.refresh?.();
                } catch {
                  w.emit("error");
                }
              } else if (ignored(name)) return;
              let names = events.get(volume.id);
              if (!names) events.set(volume.id, (names = new Set()));
              if (!names.has("")) names.add(name);
              if (!name || name === ".arcaignore" || names.size > 2048) {
                names.clear();
                names.add("");
              }
              clearTimeout(changedTimer);
              changedTimer = setTimeout(tick, 1000);
            },
          );
          w.on("error", () => {
            engine.work.mark(volume.id);
            engine.noteLocal(volume.id);
            schedule(1000);
            w.close();
            watchers.delete(folder);
            watcherRetry.set(folder, Date.now() + IDLE_POLL_MS);
          });
          watchers.set(folder, w);
        } catch {
          /* Periodic scans remain the correctness fallback. */
        }
      }
  };
  const tick = async (forceFull = false) => {
    if (stopping) return;
    if (forceFull) {
      requestedFull = true;
      retryAt = 0;
    }
    if (Date.now() < retryAt) {
      if (config.role === "replica") {
        try {
          flushEvents();
        } catch {
          /* The next tick marks them again. */
        }
        void engine.exclusive(() => engine.reconcileLocal()).catch(() => {});
      }
      schedule(retryAt - Date.now());
      return;
    }
    if (running) {
      rerun = true;
      return;
    }
    running = true;
    const activity = engine.activity;
    const full = requestedFull;
    requestedFull = false;
    try {
      flushEvents();
      // A hub cycle takes each folder's lock itself, so uploads and proposals for other folders are not queued behind it.
      cycling = (
        config.role === "hub"
          ? engine.cycle({ incremental: !full })
          : engine.exclusive(() => engine.cycle({ incremental: !full }))
      );
      await cycling;
      failures = engine.error ? Math.min(failures + 1, 5) : 0;
      offline = !!engine.hubUnavailable;
      if (!offline && !engine.error) viewSilentAt = 0;
      if (engine.activity !== activity) lastActivity = Date.now();
    } catch (error) {
      engine.error = error.hubUnavailable ? HUB_UNAVAILABLE : error.message;
      failures = error.folderOnly ? 0 : Math.min(failures + 1, 5);
      offline = !!(error.hubUnavailable || engine.hubUnavailable);
    } finally {
      running = false;
      if (config.role === "replica" && !stopping && (failures || engine.hubUnavailable)) {
        try {
          flushEvents();
        } catch {
          /* The next tick marks them again. */
        }
        void engine.exclusive(() => engine.reconcileLocal()).catch(() => {});
      }
      if (!stopping && options.timer !== false) {
        watchFolders();
        const normal = normalDelay({
          role: config.role,
          now: Date.now(),
          eventsAnsweredAt,
          lastActivity,
          unwatched: s
            .volumes()
            .some((v) => v.selected && v.path && !watchers.has(v.path)),
        });
        const delay = Math.min(
          offline ? 60000 : 300000,
          ACTIVE_POLL_MS * 2 ** failures,
        );
        const backoff = offline
          ? Math.round(delay * (0.8 + Math.random() * 0.2))
          : delay;
        retryAt = failures ? Date.now() + backoff : 0;
        const pending =
          !engine.paused &&
          s.db
            .prepare(
              "SELECT DISTINCT d.volume FROM sync_dirty d JOIN volumes v ON v.id=d.volume WHERE v.selected=1",
            )
            .all()
            .some(({ volume }) => !engine.folderBackoff.waiting(volume) && !engine.fingerprinting.has(volume));
        const due = engine.folderBackoff.due(
          s.volumes().filter((v) => v.selected).map((v) => v.id),
        );
        schedule(
          failures
            ? backoff
            : rerun || pending
              ? 1000
              : due
                ? Math.min(normal, Math.max(1000, due - Date.now()))
                : normal,
        );
        rerun = false;
      }
    }
  };
  if (options.timer !== false) {
    watchFolders();
    tick();
    server.on("request", (req, res) => {
      if (
        req.method === "POST" &&
        [
          "/v1/volumes",
          "/v1/delete-file",
          "/v1/rename-file",
          "/v1/restore",
          "/v1/conflict-choice",
          "/v1/select",
          "/v1/unselect",
          "/v1/locate-folder",
          "/v1/review-deletions",
          "/v1/delete-share",
          "/v1/ignore-policy",
          "/v1/pause",
          "/v1/move",
          "/v1/connect",
        ].includes(req.url?.split("?")[0])
      )
        res.once("finish", () => {
          if (res.statusCode < 300 && !stopping) {
            retryAt = 0;
            engine.folderBackoff.clear();
            watchFolders();
            schedule(1000);
          }
        });
    });
  }
  const remoteEvents =
    options.timer !== false && config.role === "replica"
      ? new AbortController()
      : null;
  if (remoteEvents)
    void (async () => {
      let cursor = null,
        approvalsSeen = "";
      const pause = (ms) =>
        new Promise((resolve) => {
          const done = () => {
            clearTimeout(timer);
            remoteEvents.signal.removeEventListener("abort", done);
            resolve();
          };
          const timer = setTimeout(done, ms);
          remoteEvents.signal.addEventListener("abort", done, { once: true });
          if (remoteEvents.signal.aborted) done();
        });
      while (!remoteEvents.signal.aborted) {
        const probing = engine.hubUnavailable;
        try {
          if (!config.hub || engine.paused)
            throw new Error("Waiting for connection");
          const response = await engine.request(
            `/v1/events?${new URLSearchParams(cursor && !probing ? { after: cursor, approvals: approvalsSeen } : {})}`,
            {
              trackConnection: false,
              signal: AbortSignal.any([
                remoteEvents.signal,
                AbortSignal.timeout(
                  probing ? (options.eventProbeMs ?? 5000) : 15000,
                ),
              ]),
            },
          );
          const answer = await response.json();
          const next = answer.cursor;
          if (!probing) eventsAnsweredAt = Date.now();
          const approvals = answer.approvals || "";
          if (!approvals) {
            if (approvalsSeen) noteApprovals([]);
          } else if (approvals !== approvalsSeen || approvalsStale || approvalHub !== config.hub?.id)
            relayApprovals().catch(() => {});
          approvalsSeen = approvals;
          if (engine.hubUnavailable || (failures && offline)) {
            failures = 0;
            retryAt = 0;
            cursor = next;
            void tick();
          } else if (next !== cursor) {
            cursor = next;
            void tick();
          }
          // A probe is answered at once; pace it until a cycle clears the offline state.
          if (probing) await pause(options.eventRetryMs ?? 5000);
        } catch (error) {
          if (config.hub && !engine.paused) approvalsStale = true;
          // Events never decide connectivity; only a transport failure asks the cycle to check the hub now.
          if (
            config.hub &&
            !engine.paused &&
            !engine.hubUnavailable &&
            error.hubUnavailable &&
            !error.status
          )
            void tick();
          await pause(
            options.eventRetryMs ?? (engine.hubUnavailable ? 5000 : 15000),
          );
        }
      }
    })();
  return {
    engine,
    network,
    server,
    port: server.address().port,
    async close() {
      let deadline;
      const expired = new Promise((resolve) => {
        deadline = setTimeout(resolve, options.shutdownMs ?? SHUTDOWN_MS);
      });
      const bounded = (work) => Promise.race([work, expired]);
      try {
        await closeWithin(bounded);
      } finally {
        clearTimeout(deadline);
      }
    },
  };
  async function closeWithin(bounded) {
    stopping = true;
    engine.interruptCycle();
    remoteEvents?.abort();
    feed.close();
    clearTimeout(changedTimer);
    for (const w of watchers.values()) w.close();
    flushEvents();
    clearTimeout(timer);
    await bounded(network.close());
    const closed = new Promise((resolve) => server.close(resolve));
    server.closeIdleConnections();
    const grace = setTimeout(
      () => server.closeAllConnections(),
      options.connectionGraceMs ?? CONNECTION_GRACE_MS,
    );
    await bounded(closed);
    clearTimeout(grace);
    server.closeAllConnections();
    await bounded(images.close());
    await bounded(engine.videoDownloads.close());
    videoSessions.close();
    await bounded(cycling?.catch(() => {}));
    await bounded(engine.exclusive(() => {}));
    engine.close();
    releaseLock(lock);
  }
}
