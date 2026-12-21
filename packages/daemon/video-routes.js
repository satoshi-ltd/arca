import fs from "node:fs";
import { Readable } from "node:stream";
import { streamGalleryMedia } from "./gallery-media.js";
import { digest, fail, token } from "./storage.js";
import { assertReportedFolder } from "./machines.js";
import { PREPARING } from "./video.js";
import { videoType } from "../core/video-names.js";
import { CLIENT_AUDIO, STREAMABLE_VIDEO, keyframeBefore } from "./video-sessions.js";

export const VIDEO_OFFLINE = "Connect to your hub to watch";
export const VIDEO_TICKET_ROUTES = ["/v1/video/media"];
const LOOPBACK = ["127.0.0.1", "::1"];
const TICKET_MS = 2 * 3600000;
const PROXY_HEADERS = ["content-type", "content-length", "content-range", "accept-ranges"];
const EXTRACTION_WAIT_MS = 30 * 60000;
const LIBRARY_WAIT_MS = 10000;
const LIBRARY_READ_MS = 10 * 60000;
export const STILL_READING = Symbol("still reading");
const probes = new Map();
const HUB_ONLY = "Manage video settings and matches on the hub";
const DOWNLOADS_ONLY = "Only the desktop app downloads videos";
const DOWNLOAD_ROUTES = ["/v1/video/download", "/v1/video/download/cancel", "/v1/video/download/remove"];
const MANAGED = ["/v1/video/settings", "/v1/video/tmdb-search", "/v1/video/tmdb-image", "/v1/video/match", "/v1/video/kids", "/v1/video/refresh"];

function hubError(error) {
  if (error.hubUnavailable || error.name === "AbortError" || error.name === "TimeoutError") return Object.assign(new Error(VIDEO_OFFLINE), { status: 503 });
  const detail = /^Hub \d+: ([\s\S]*)$/.exec(error.message || "")?.[1];
  if (detail && error.status) {
    try {
      const parsed = JSON.parse(detail);
      if (typeof parsed?.error === "string") return Object.assign(new Error(parsed.error), { status: error.status, fromHub: error.fromHub });
    } catch {
      return error;
    }
  }
  return error;
}

export function issueVideoTicket(tickets, value) {
  for (const [key, ticket] of tickets) if (ticket.expires < Date.now()) tickets.delete(key);
  while (tickets.size >= 32) tickets.delete(tickets.keys().next().value);
  const ticket = token();
  tickets.set(ticket, { ...value, expires: Date.now() + TICKET_MS });
  return ticket;
}

export async function forward(engine, route, body, timeout = body === undefined ? 10000 : 15000, stop = null) {
  if (!engine.config.hub || engine.hubUnavailable) fail(VIDEO_OFFLINE, 503);
  try {
    return await engine.json(route, body, {
      signal: stop ? AbortSignal.any([stop, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout),
      trackConnection: false,
    });
  } catch (error) {
    throw hubError(error);
  }
}

// A large library over a slow link outlasts the caller's wait: the read keeps going, saves its copy, and later callers join it.
export async function sharedHubRead(engine, key, read, { wait = Infinity, stop = null, offline = VIDEO_OFFLINE } = {}) {
  // A hub known away answers at once; a read already under way keeps going so it can still save what it gets.
  if (!engine.config.hub || engine.hubUnavailable) fail(offline, 503);
  const reads = (engine.libraryReads ||= new Map());
  let job = reads.get(key);
  if (!job) {
    const closing = engine.videoDownloads?.stopping.signal;
    const ms = engine.libraryReadMs ?? LIBRARY_READ_MS;
    const signal = closing ? AbortSignal.any([closing, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms);
    // Outside the first caller's request context, so a cancelled sync cycle never cancels it for everyone.
    const started = engine.requestContext ? engine.requestContext.exit(() => read(signal, ms)) : read(signal, ms);
    job = started.finally(() => reads.delete(key));
    job.catch(() => {});
    reads.set(key, job);
  }
  if (wait === Infinity && !stop) return job;
  let timer;
  let stopped;
  const late = new Promise((resolve, reject) => {
    if (wait !== Infinity) timer = setTimeout(() => resolve(STILL_READING), wait);
    if (!stop) return;
    // A caller that stops waiting falls back to its saved copy, as when the hub itself stops answering.
    stopped = () => reject(Object.assign(new Error(offline), { status: 503 }));
    if (stop.aborted) stopped();
    else stop.addEventListener("abort", stopped, { once: true });
  });
  try {
    return await Promise.race([job, late]);
  } finally {
    clearTimeout(timer);
    if (stopped) stop.removeEventListener("abort", stopped);
  }
}

export const libraryWait = (engine) => engine.libraryWaitMs ?? LIBRARY_WAIT_MS;

export async function proxy(context, route, { text = false, timeout = null, offline = VIDEO_OFFLINE } = {}) {
  const { engine, req, res } = context;
  const hub = engine.config.hub;
  if (!hub || engine.hubUnavailable) fail(offline, 503);
  const controller = new AbortController();
  const close = () => controller.abort();
  res.once("close", close);
  let idle;
  const wait = (ms) => {
    clearTimeout(idle);
    idle = setTimeout(() => controller.abort(new DOMException("The hub stopped sending", "TimeoutError")), ms);
  };
  wait(timeout ?? engine.videoProxyTimeoutMs ?? 15000);
  let response;
  try {
    response = await fetch(`${hub.url}${route}`, {
      method: req.method === "HEAD" ? "HEAD" : "GET",
      redirect: "error",
      headers: { Authorization: `Bearer ${hub.token}`, ...(req.headers.range && !text ? { Range: req.headers.range } : {}) },
      signal: controller.signal,
    });
  } catch {
    clearTimeout(idle);
    res.off("close", close);
    fail(offline, 503);
  }
  if ([502, 503, 504].includes(response.status) && !(response.status === 502 && /json/.test(response.headers.get("content-type") || ""))) {
    clearTimeout(idle);
    res.off("close", close);
    fail(offline, 503);
  }
  const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
  for (const name of PROXY_HEADERS) {
    const value = response.headers.get(name);
    // fetch decodes a gzipped body but keeps its compressed length.
    if (value && !(name === "content-length" && response.headers.get("content-encoding"))) headers[name] = value;
  }
  res.writeHead(response.status, headers);
  if (!response.body || req.method === "HEAD") {
    clearTimeout(idle);
    res.end();
    return;
  }
  const idleMs = engine.videoIdleMs ?? 60000;
  wait(idleMs);
  Readable.fromWeb(response.body)
    .on("data", () => wait(idleMs))
    .on("pause", () => clearTimeout(idle))
    .on("resume", () => wait(idleMs))
    .on("end", () => clearTimeout(idle))
    .on("error", () => {
      clearTimeout(idle);
      res.destroy();
    })
    .pipe(res);
}

function sendText(res, req, value) {
  const data = Buffer.from(value, "utf8");
  res.writeHead(200, {
    "Content-Type": "text/vtt; charset=utf-8",
    "Content-Length": data.length,
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(req.method === "HEAD" ? undefined : data);
}

function keptMedia({ s, config }, volume, name, hash) {
  if (config.role === "hub" || !s.db.prepare("SELECT 1 FROM volumes WHERE id=? AND selected=1").get(volume)) return null;
  const file = s.localContent(volume, name, hash);
  return file ? { file, size: fs.statSync(file).size, type: videoType(name) || "video/mp4" } : null;
}

export async function streamVideo(context, volume, name, hash) {
  const { video, req, res, config } = context;
  if (config.role === "hub") {
    const media = video.media(volume, name, hash);
    if (!req.headers.range || /^bytes=0-/.test(req.headers.range)) video.warmSubtitles(volume, name, hash);
    return streamGalleryMedia(req, res, media);
  }
  const downloads = context.engine.videoDownloads;
  const local = downloads?.local(volume, name, hash) || keptMedia(context, volume, name, hash);
  if (local) return streamGalleryMedia(req, res, local);
  return proxy(context, `/v1/video/media?${new URLSearchParams({ volume, path: name, hash })}`);
}

export async function sendSubtitles(context, volume, name, json = false, embedded = null) {
  const { video, req, res, config, engine } = context;
  const answer = (text) => (text === PREPARING ? context.send(202, { preparing: true }) : json ? context.send(200, { text }) : sendText(res, req, text));
  const poll = !!embedded?.poll && json;
  const read = () =>
    embedded ? video.embeddedSubtitles(volume, name, embedded.hash, embedded.stream, { wait: !poll }) : video.subtitles(volume, name);
  const query = { volume, path: name, ...(embedded ? { hash: embedded.hash, stream: String(embedded.stream), ...(poll ? { poll: "1" } : {}) } : {}) };
  if (config.role === "hub") return answer(await read());
  const local = () => engine.videoDownloads?.subtitle(volume, name, embedded);
  if (embedded && typeof local() === "string") return answer(local());
  const wait = embedded && !poll ? EXTRACTION_WAIT_MS : undefined;
  try {
    if (json) {
      const value = await forward(engine, `/v1/video/subtitles?${new URLSearchParams({ ...query, format: "json" })}`, undefined, wait);
      return answer(value?.preparing ? PREPARING : value.text);
    }
    return await proxy(context, `/v1/video/subtitles?${new URLSearchParams(query)}`, { text: true, ...(wait ? { timeout: wait } : {}) });
  } catch (error) {
    const saved = error.status === 503 && !res.headersSent ? local() : null;
    if (typeof saved !== "string") throw error;
    return answer(saved);
  }
}

function embeddedQuery(query) {
  if (!query.has("stream")) return null;
  const stream = Number(query.get("stream"));
  if (!/^\d{1,2}$/.test(query.get("stream")) || !/^[a-f0-9]{64}$/.test(query.get("hash") || "")) fail("Invalid subtitles");
  return { hash: query.get("hash"), stream, poll: query.get("poll") === "1" };
}

const keptHere = (engine, volume) => engine.store.volumes().some((v) => v.id === volume && v.selected);

function withoutLocalDeletions(engine, volume, value) {
  if (!keptHere(engine, volume)) return value;
  const listed = new Set([
    ...(value.movies || []),
    ...(value.other || []),
    ...(value.shows || []).flatMap((show) => show.seasons.flatMap((season) => season.episodes)),
  ].map((item) => item.path));
  const gone = engine.store.db
    .prepare(`SELECT path FROM ${engine.store.fileSource()} WHERE volume=? AND deleted=1 ORDER BY path`)
    .all(volume)
    .map((row) => row.path)
    .filter((name) => listed.has(name));
  if (!gone.length) return value;
  const removed = new Set(gone);
  const keep = (item) => !removed.has(item.path);
  const shows = (value.shows || [])
    .map((show) => ({
      ...show,
      seasons: show.seasons
        .map((season) => ({ ...season, episodes: season.episodes.filter(keep) }))
        .filter((season) => season.episodes.length),
    }))
    .filter((show) => show.seasons.length);
  return {
    ...value,
    version: `${value.version}-${digest(gone.join("\0")).slice(0, 12)}`,
    movies: (value.movies || []).filter(keep),
    other: (value.other || []).filter(keep),
    shows,
  };
}

export async function replicaLibrary(context, volume, known, stop = null, fromSaved = false) {
  const { engine, s } = context;
  const key = `${engine.config.hub?.id || ""}:video-library:${volume}`;
  const saved = s.db.prepare("SELECT value FROM remote_views WHERE key=?").get(key);
  const cached = saved ? JSON.parse(saved.value) : null;
  if (saved) s.db.prepare("UPDATE remote_views SET used=? WHERE key=?").run(Date.now(), key);
  let value;
  if (fromSaved && cached) value = { ...cached, saved: true };
  else try {
    const read = async (signal, ms) => {
      const ask = (version) => forward(engine, `/v1/video/library?${new URLSearchParams({ volume, ...(version ? { version } : {}) })}`, undefined, ms, signal);
      const answer = await ask(cached?.version);
      const fresh = answer.unchanged && cached
        ? { ...cached, indexing: answer.indexing, matching: answer.matching, tmdb: answer.tmdb }
        : answer.unchanged
          ? await ask(null)
          : answer;
      engine.videoDownloads?.pruneLibrary(volume, fresh);
      if (!fresh.unchanged) {
        s.db.prepare("INSERT OR REPLACE INTO remote_views(key,value,used) VALUES(?,?,?)").run(key, JSON.stringify(fresh), Date.now());
        s.db.exec("DELETE FROM remote_views WHERE key NOT IN (SELECT key FROM remote_views ORDER BY used DESC LIMIT 64)");
      }
      return fresh;
    };
    const answer = await sharedHubRead(engine, key, read, { wait: libraryWait(engine), stop });
    if (stop?.aborted) throw stop.reason;
    // Slow is not away: the saved copy is answered as saved, never offline; with none the caller falls back as offline.
    if (answer === STILL_READING && !cached) fail(VIDEO_OFFLINE, 503);
    value = answer === STILL_READING ? { ...cached, saved: true } : answer;
  } catch (error) {
    const downloaded = error.status === 503 && !cached ? engine.videoDownloads?.offlineLibrary(volume) : null;
    if (error.status !== 503 || !(cached || downloaded)) throw error;
    value = downloaded || { ...cached, offline: true };
    if (engine.videoDownloads) value = engine.videoDownloads.queued(volume, value);
  }
  value = withoutLocalDeletions(engine, volume, value);
  if (known && known === value.version)
    return {
      version: value.version,
      indexing: value.indexing,
      matching: value.matching,
      tmdb: value.tmdb,
      unchanged: true,
      ...(value.offline ? { offline: true } : {}),
      ...(value.saved ? { saved: true } : {}),
    };
  return value;
}

export function fileOf(library, name) {
  for (const item of [...(library.movies || []), ...(library.other || [])]) if (item.path === name) return item;
  for (const show of library.shows || [])
    for (const season of show.seasons || []) for (const episode of season.episodes || []) if (episode.path === name) return episode;
  return null;
}

const HLS = /^\/v1\/video\/hls\/([a-f0-9]{32})\/([^/]+)$/;
export const hlsSession = (pathname) => HLS.exec(pathname)?.[1] || null;
export const PLAYER_ORIGINS = ["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost", "http://127.0.0.1:1425"];
export const loopbackAllowed = (session, method, remote, origin) =>
  !!session?.loopback && ["GET", "HEAD"].includes(method) && LOOPBACK.includes(remote) && (!origin || PLAYER_ORIGINS.includes(origin));
const ownerOf = (context) =>
  context.browserSession
    ? `browser:${context.browserSession}`
    : digest(context.credential || "");

export const playlistFromStart = (text) =>
  text.includes("#EXT-X-START") ? text : text.replace(/^#EXTM3U\r?\n/, "#EXTM3U\n#EXT-X-START:TIME-OFFSET=0,PRECISE=YES\n");

export async function serveHls(context, session, pathname) {
  if (session.remote) return proxy(context, pathname, { timeout: 45000 });
  const media = await context.sessions.file(session, HLS.exec(pathname)[2]);
  if (media.type === "application/vnd.apple.mpegurl") {
    const body = Buffer.from(playlistFromStart(fs.readFileSync(media.file, "utf8")));
    context.res.writeHead(200, {
      "Content-Type": media.type,
      "Content-Length": body.length,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    });
    return void context.res.end(context.req.method === "HEAD" ? undefined : body);
  }
  const size = fs.statSync(media.file).size;
  return streamGalleryMedia(context.req, context.res, { ...media, size });
}

async function compatible(context) {
  const { url, admin, browserSession, remote, config, video, sessions, engine } = context;
  const query = url.searchParams;
  const volume = query.get("volume");
  const name = query.get("path");
  const hash = query.get("hash");
  if (typeof volume !== "string" || typeof name !== "string" || !/^[a-f0-9]{64}$/.test(hash || "")) fail("Invalid video");
  if (query.has("start") && !/^\d{1,7}(\.\d{1,6})?$/.test(query.get("start"))) fail("Invalid start");
  const start = Number(query.get("start") || 0);
  const chosen = query.has("audio") ? Number(query.get("audio")) : null;
  if (chosen !== null && !(Number.isSafeInteger(chosen) && chosen >= 0 && chosen < 100)) fail("Invalid audio track");
  const owner = ownerOf(context);
  const sequence = sessions.next(owner);
  const latest = () => {
    if (!sessions.current(owner, sequence)) fail("A newer playback request replaced this one", 409);
  };
  const loopback = admin && !browserSession && LOOPBACK.includes(remote);
  const address = (id) => `${loopback ? `http://127.0.0.1:${context.port()}` : ""}/v1/video/hls/${id}/index.m3u8`;
  const launch = async (file, item) => {
    const tracks = item.audioTracks || [];
    if (chosen !== null && !tracks.some((track) => track.stream === chosen)) fail("Invalid audio track");
    const audio = tracks.length ? (chosen ?? tracks.find((track) => track.default)?.stream ?? tracks[0].stream) : null;
    if (item.videoCodec && !STREAMABLE_VIDEO.has(item.videoCodec)) fail("This video's format can't be streamed. Play it in an app that opens the file directly.", 415);
    probes.get(owner)?.abort();
    const controller = new AbortController();
    probes.set(owner, controller);
    let offset;
    try {
      offset = await keyframeBefore(sessions.binary, file, start, controller.signal, name);
    } finally {
      if (probes.get(owner) === controller) probes.delete(owner);
    }
    latest();
    const session = sessions.start({
      owner,
      loopback,
      source: file,
      name,
      start,
      audio: audio ?? 0,
      videoCodec: item.videoCodec,
      audioCodec: tracks.find((track) => track.stream === audio)?.codec ?? item.audioCodec,
      audioChannels: tracks.find((track) => track.stream === audio)?.channels ?? null,
      copy: (query.get("copy") || "").split(",").filter((codec) => CLIENT_AUDIO.has(codec)),
    });
    return { url: address(session.id), offset, audio, duration: item.duration ?? null };
  };
  if (config.role === "hub") {
    const media = video.media(volume, name, hash);
    const item = video.entry(volume, name);
    if (!item) fail("This video is no longer available", 404);
    video.warmSubtitles(volume, name, hash);
    return launch(media.file, item);
  }
  const local = engine.videoDownloads?.local(volume, name, hash);
  if (local?.item) return launch(local.file, local.item);
  const kept = keptMedia(context, volume, name, hash);
  if (kept) {
    const item = fileOf(await replicaLibrary(context, volume, null), name);
    if (item?.hash === hash) return launch(kept.file, item);
  }
  const answer = await forward(engine, `/v1/video/compatible?${query}`);
  latest();
  const id = HLS.exec(answer.url || "")?.[1];
  sessions.remote(id, { owner, loopback });
  return { ...answer, url: address(id) };
}

export async function videoRoute(context) {
  const { req, url, route, send, admin, device, browserSession, remote, engine, s, config, video } = context;
  const hub = config.role === "hub";
  const query = url.searchParams;
  const requireAdmin = () => {
    if (!admin) fail("Local administrator credential required", 403);
  };
  const requireDownloads = () => {
    requireAdmin();
    if (hub || !engine.videoDownloads) fail(DOWNLOADS_ONLY, 403);
    if (browserSession || !LOOPBACK.includes(remote)) fail("Use the local desktop application", 403);
  };
  if (MANAGED.includes(route)) {
    requireAdmin();
    if (!hub) fail(HUB_ONLY, 403);
  }
  if (req.method === "GET" || req.method === "HEAD") {
    if (route === "/v1/video/media") {
      if (!hub) requireAdmin();
      return streamVideo(context, query.get("volume"), query.get("path"), query.get("hash"));
    }
    if (route === "/v1/video/subtitles") {
      if (!hub) requireAdmin();
      if (query.get("format") === "json" && req.method === "HEAD") fail("Method not allowed", 405);
      return sendSubtitles(context, query.get("volume"), query.get("path"), query.get("format") === "json", embeddedQuery(query));
    }
    if (HLS.test(route)) {
      if (!hub) requireAdmin();
      const session = context.sessions.get(hlsSession(route));
      if (!session || session.owner !== ownerOf(context)) fail("Not found", 404);
      return serveHls(context, session, route);
    }
    if (req.method === "HEAD") fail("Method not allowed", 405);
    if (route === "/v1/video/compatible") {
      if (!hub) requireAdmin();
      return send(200, await compatible(context));
    }
    if (route === "/v1/video/library") {
      if (!hub) {
        requireAdmin();
        return send(200, await replicaLibrary(context, query.get("volume"), query.get("version"), null, query.get("saved") === "1"));
      }
      const library = video.library(query.get("volume"), query.get("version"));
      context.checkCredential();
      return send(200, library);
    }
    if (route === "/v1/video/art") {
      if (!hub) {
        requireAdmin();
        try {
          return send(200, await forward(engine, `${route}${url.search}`));
        } catch (error) {
          const data = error.status === 503 ? engine.videoDownloads?.artData(query.get("volume"), query.get("key"), query.get("size") === "large" ? "large" : "small") : null;
          if (!data) throw error;
          return send(200, { data });
        }
      }
      const art = await video.art(query.get("volume"), query.get("key"), query.get("size") === "large" ? "large" : "small");
      context.checkCredential();
      return send(200, art);
    }
    if (route === "/v1/video/playback") {
      requireAdmin();
      const volume = query.get("volume");
      const name = query.get("path");
      const hash = query.get("hash");
      if (typeof volume !== "string" || typeof name !== "string" || !/^[a-f0-9]{64}$/.test(hash || "")) fail("Invalid video");
      let item;
      if (hub) {
        video.media(volume, name, hash);
        item = video.entry(volume, name);
      } else {
        item = engine.videoDownloads?.local(volume, name, hash)?.item;
        if (!item) {
          const listed = await replicaLibrary(context, volume, null);
          item = fileOf(listed, name);
          if (listed.offline && item && !keptMedia(context, volume, name, hash)) fail(VIDEO_OFFLINE, 503);
        }
      }
      if (!item || item.hash !== hash) fail("This video is no longer available", 404);
      const mediaQuery = new URLSearchParams({ volume, path: name, hash });
      const subtitles = (item.subtitles || []).map((sub) => ({ path: sub.path, label: sub.label, language: sub.language }));
      if (browserSession)
        return send(200, {
          url: `/v1/video/media?${mediaQuery}`,
          subtitles: subtitles.map((sub) => ({ ...sub, url: `/v1/video/subtitles?${new URLSearchParams({ volume, path: sub.path })}` })),
        });
      if (!LOOPBACK.includes(remote)) fail("Use the local desktop application", 403);
      const media = issueVideoTicket(context.tickets, { route: "/v1/video/media", volume, name, hash, owner: config.adminToken });
      return send(200, { url: `http://127.0.0.1:${context.port()}/v1/video/media?ticket=${media}`, subtitles });
    }
    if (route === "/v1/video/downloads") {
      requireDownloads();
      return send(200, engine.videoDownloads.list(query.get("volume")));
    }
    if (route === "/v1/video/settings" || route === "/v1/video/tmdb-search" || route === "/v1/video/tmdb-image") {
      const value =
        route === "/v1/video/settings"
          ? video.settingsView()
          : route === "/v1/video/tmdb-search"
            ? await video.tmdbSearch(query.get("query"), query.get("type"), query.get("year"))
            : await video.tmdbImage(query.get("path"));
      context.checkCredential();
      return send(200, value);
    }
    fail("Endpoint not found", 404);
  }
  if (req.method !== "POST") fail("Method not allowed", 405);
  const body = await context.jsonBody();
  context.checkCredential();
  if (route === "/v1/video/delete") {
    requireAdmin();
    if (typeof body.volume !== "string" || typeof body.path !== "string") fail("Invalid video");
    let deleted;
    if (hub) {
      if (!video.isVideo(body.volume)) fail("This folder is not a video library", 404);
      deleted = await context.authorizedWork(() => engine.deleteFile(body.volume, body.path, body.rev));
    } else if (keptHere(engine, body.volume)) {
      if (!video.isVideo(body.volume)) fail("This folder is not a video library", 404);
      deleted = await context.authorizedWork(async () => {
        const synced = engine.store.current(body.volume, body.path);
        if (synced && !synced.deleted && synced.rev === Number(body.rev)) return engine.deleteFile(body.volume, body.path, body.rev);
        if (synced && !synced.deleted && !(await engine.unchangedCopy(body.volume, body.path)))
          fail("This copy has changes that have not reached the hub yet. Try again after it syncs.", 409);
        return forward(engine, "/v1/delete-file", { volume: body.volume, path: body.path, rev: body.rev });
      });
    } else deleted = await forward(engine, "/v1/delete-file", { volume: body.volume, path: body.path, rev: body.rev });
    const downloads = engine.videoDownloads;
    if (downloads) downloads.forget(downloads.rows(body.volume).filter((row) => row.path === body.path));
    return send(200, deleted);
  }
  if (route === "/v1/video/mark") {
    requireAdmin();
    if (!hub) fail("This device is not the hub", 409);
    await context.authorizedWork(() => video.mark(body.volume));
    return send(200, { ok: true });
  }
  if (route === "/v1/video/position" || route === "/v1/video/watched") {
    if (!hub) {
      requireAdmin();
      return send(200, engine.videoDownloads ? await engine.videoDownloads.send(route, body) : await forward(engine, route, body));
    }
    const owner = admin ? { id: config.id, name: config.name } : { id: device.id, name: device.name };
    if (route === "/v1/video/position") return send(200, video.savePosition(owner, body));
    return send(200, video.setWatched(owner, body));
  }
  if (route === "/v1/video/watch-next/remove" || route === "/v1/video/watch-next/restore") {
    if (!hub) {
      requireAdmin();
      return send(200, await forward(engine, route, body));
    }
    assertReportedFolder(s, device, admin, body.volume, true);
    return send(200, route.endsWith("/remove") ? video.hideWatchNext(body.volume, body.id) : video.restoreWatchNext(body.volume, body.id));
  }
  if (DOWNLOAD_ROUTES.includes(route)) {
    requireDownloads();
    if (route === "/v1/video/download") return send(200, await engine.videoDownloads.queue(body.volume, body.paths));
    if (s.mediaMode(body.volume) === "keep" && route === "/v1/video/download/cancel")
      fail("This library is kept on this device. Stop syncing it to stop its downloads.", 409);
    if (route === "/v1/video/download/cancel") return send(200, await engine.videoDownloads.cancel(body.volume, body.paths));
    if (s.mediaMode(body.volume) === "keep") fail("This library is kept on this device. Stop syncing it to remove its titles.", 409);
    return send(200, await engine.videoDownloads.remove(body.volume, body.paths));
  }
  if (MANAGED.includes(route)) {
    if (route === "/v1/video/match") return send(200, video.match(body));
    if (route === "/v1/video/kids") return send(200, video.setKids(body));
    if (route === "/v1/video/refresh") return send(200, video.refresh());
    return send(200, video.saveSettings(body));
  }
  fail("Endpoint not found", 404);
}

export async function serveVideoTicket(context, pathname, ticket) {
  if (ticket.route !== pathname) fail("Playback access expired", 401);
  return streamVideo(context, ticket.volume, ticket.name, ticket.hash);
}
