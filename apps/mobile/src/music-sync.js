import { isHubUnreachable } from "../../desktop/src/notice-contract.js";
import { builtinExcluded } from "../../../packages/core/builtin-exclusions.js";
import {
  isPlaylistPath,
  PLAYLIST_BYTES,
  PLAYLIST_DIRECTORY,
} from "../../../packages/core/playlist.js";
import {
  buildLibrary,
  coverKeys,
  encodeHistory,
  musicMediaRoute,
  nativeLibrary,
  parseHistory,
  recordHistory,
} from "./music-library.js";
import { folderIgnored } from "./hub-gallery.js";
import { episodeHashes, progressSignature, syncedPositions } from "./audio-positions.js";

export const COVERS_PER_CYCLE = 120;
export const PARTIAL_REFRESH_MS = 60000;
export const COVERS_PER_PARTIAL = 12;
const SIZES = ["small", "large"];

const stopped = (error) =>
  error?.code === "SYNC_INTERRUPTED" ||
  error?.code === "REQUEST_CANCELLED" ||
  isHubUnreachable(error);

export function isMusicFolder(catalog, id) {
  return (
    !!catalog?.music && !!catalog.volumes?.some((v) => v.id === id && v.music)
  );
}

export async function musicFolders(replica) {
  if (!replica.scope) return [];
  const catalog = replica.client.state().catalog;
  const folders = [];
  for (const folder of await replica.store.folders(replica.scope))
    if (
      folder.selected &&
      isMusicFolder(catalog, folder.id) &&
      !(await replica.store.get(`removing:${replica.scope}:${folder.id}`, false))
    )
      folders.push(folder);
  return folders;
}

export const streamedKey = (scope) => `streamed:${scope}`;

export async function streamedIds(replica) {
  if (!replica.scope) return [];
  const ids = await replica.store.get(streamedKey(replica.scope), []);
  return Array.isArray(ids) ? ids : [];
}

export async function streamedMusic(replica) {
  const catalog = replica.client.state().catalog;
  return (await streamedIds(replica))
    .filter((id) => !catalog?.volumes || isMusicFolder(catalog, id))
    .map((id) => ({ id, name: catalog?.volumes?.find((v) => v.id === id)?.name || "" }));
}

async function dropMissing(replica) {
  const catalog = replica.client.state().catalog;
  if (!catalog?.music || !Array.isArray(catalog.volumes) || !catalog.volumes.length) return;
  const ids = await streamedIds(replica);
  const gone = [];
  for (const id of ids)
    if (!isMusicFolder(catalog, id) && !(await replica.store.folder(replica.scope, id))?.selected) gone.push(id);
  if (!gone.length) return;
  for (const id of gone) await replica.store.forgetStreamedLibrary(replica.scope, id);
  await replica.store.set(streamedKey(replica.scope), ids.filter((id) => !gone.includes(id)));
}

export async function folderExclusion(replica, volume) {
  const file = replica.files.work(replica.scope, volume, ".arcaignore");
  const ignored = folderIgnored(
    (await replica.files.exists(file)) ? await replica.files.text(file) : "",
  );
  return (path) =>
    builtinExcluded(path) || (path !== ".arcaignore" && !!ignored?.(path));
}

async function localPlaylists(replica, id) {
  const texts = new Map();
  let names, excluded;
  try {
    excluded = await folderExclusion(replica, id);
    const directory = replica.files.work(replica.scope, id, PLAYLIST_DIRECTORY);
    names = (await replica.files.exists(directory))
      ? await replica.files.listNames(directory)
      : [];
  } catch {
    return null;
  }
  for (const name of names) {
    const path = `${PLAYLIST_DIRECTORY}/${name.normalize("NFC")}`;
    if (isPlaylistPath(path) && !excluded(path))
      try {
        const uri = replica.files.work(replica.scope, id, path);
        if ((await replica.files.stat(uri))?.size > PLAYLIST_BYTES) continue;
        texts.set(path, await replica.files.text(uri));
      } catch {
        continue;
      }
  }
  return texts;
}

function replay(library, present, journal) {
  let tracks = Array.isArray(library.tracks) ? library.tracks : [];
  let playlists = Array.isArray(library.playlists) ? library.playlists : undefined;
  for (const op of journal) {
    const from = op.kind === "remove" ? op.path : op.from;
    tracks =
      op.kind === "remove"
        ? tracks.filter((track) => track.path !== from)
        : tracks.map((track) => (track.path === from ? { ...track, path: op.to } : track));
    playlists = playlists?.filter((list) => list.path !== from);
    if (op.kind === "rename" && present.has(from)) present.set(op.to, present.get(from));
    present.delete(from);
  }
  return { ...library, tracks, ...(playlists && { playlists }) };
}

async function source(replica, id, saved) {
  const present = new Map();
  for (const row of await replica.store.rows(replica.scope, id))
    if (!row.deleted && !row.directory && row.hash) present.set(row.path, row.hash);
  const journal = await replica.store.get(`journal:${replica.scope}:${id}`, []);
  return {
    id,
    library: Array.isArray(journal) && journal.length ? replay(saved.value, present, journal) : saved.value,
    present,
    playlists: await localPlaylists(replica, id),
    uri: (path) => replica.files.work(replica.scope, id, path),
  };
}

async function downloaded(replica, id) {
  const done = new Map();
  for (const row of await replica.store.audioDownloads(replica.scope))
    if (row.volume === id && row.state === "done") {
      const uri = replica.files.audioDownload(replica.scope, id, `${row.hash}.${row.ext}`);
      if (!replica.files.present || replica.files.present(uri)) done.set(row.path, { hash: row.hash, uri });
    }
  return done;
}

async function streamSource(replica, id, saved, online) {
  const done = await downloaded(replica, id);
  const hub = replica.client.state().connection?.url || null;
  const here = (path, hash) => done.get(path)?.hash === hash;
  const present = new Map();
  for (const item of Array.isArray(saved.value.tracks) ? saved.value.tracks : [])
    if (typeof item?.path === "string" && (online || here(item.path, item.hash))) present.set(item.path, item.hash);
  return {
    id,
    library: saved.value,
    present,
    playlists: null,
    readOnly: true,
    uri: (path, hash) => (here(path, hash) ? done.get(path).uri : hub ? hub + musicMediaRoute(id, { path, hash }) : null),
    stream: (path, hash) => !here(path, hash),
  };
}

export async function localLibrary(replica, folders, streamed = []) {
  const sources = [];
  for (const folder of folders) {
    const saved = await replica.store.musicLibrary(replica.scope, folder.id);
    if (saved) sources.push(await source(replica, folder.id, saved));
  }
  for (const folder of streamed) {
    const saved = await replica.store.musicLibrary(replica.scope, folder.id);
    if (saved) sources.push(await streamSource(replica, folder.id, saved, true));
  }
  return buildLibrary(sources);
}

export async function folderLibrary(replica, id, online = !replica.hubUnavailable) {
  const saved = await replica.store.musicLibrary(replica.scope, id);
  if ((await streamedIds(replica)).includes(id))
    return {
      saved: !!saved,
      error: saved ? "" : replica.musicErrors?.get(id) || "",
      indexing: !!saved?.indexing,
      streamed: true,
      library: buildLibrary(saved ? [await streamSource(replica, id, saved, online)] : []),
    };
  return {
    saved: !!saved,
    error: saved ? "" : replica.musicErrors?.get(id) || "",
    indexing: !!saved?.indexing,
    library: buildLibrary(saved ? [await source(replica, id, saved)] : []),
  };
}

export async function hubFolderLibrary(replica, id) {
  const saved = await replica.store.musicLibrary(replica.scope, id);
  if (!saved) return { saved: false, indexing: false, pending: 0, library: buildLibrary([]) };
  const folder = await source(replica, id, saved);
  const tracks = Array.isArray(folder.library.tracks) ? folder.library.tracks : [];
  const pending = tracks.filter((item) => folder.present.get(item?.path) !== item?.hash).length;
  const present = new Map(tracks.map((item) => [item?.path, item?.hash]));
  return { saved: true, indexing: !!saved.indexing, pending, library: buildLibrary([{ ...folder, present }]) };
}

async function fetchLibraries(replica, folders) {
  let changed = false;
  const fresh = [];
  const errors = (replica.musicErrors ||= new Map());
  for (const folder of folders) {
    replica.check();
    const saved = await replica.store.musicVersion(replica.scope, folder.id);
    const query = new URLSearchParams({ volume: folder.id });
    if (saved) query.set("version", saved.version);
    try {
      const value = await replica.client.api(`/v1/music/library?${query}`);
      if (value.unchanged) {
        if (saved && !!saved.indexing !== !!value.indexing) {
          await replica.store.setMusicIndexing(replica.scope, folder.id, value.indexing);
          changed = true;
        }
        fresh.push(folder.id);
      } else if (Array.isArray(value.tracks) && value.version) {
        await replica.store.saveMusicLibrary(replica.scope, folder.id, value);
        changed = true;
        fresh.push(folder.id);
      }
      if (folder.streamed && (value.unchanged || value.version))
        await replica.audioDownloads?.prune(folder.id, value.unchanged ? { ...(await replica.store.musicLibrary(replica.scope, folder.id))?.value, indexing: value.indexing } : value);
      if (errors.delete(folder.id)) changed = true;
    } catch (error) {
      if (stopped(error)) throw error;
      const reason = error?.message || "The hub did not answer with this library.";
      if (errors.get(folder.id) !== reason) changed = true;
      errors.set(folder.id, reason);
    }
  }
  return { changed, fresh };
}

export async function refreshStreamed(replica, id) {
  const value = await replica.client.api(`/v1/music/library?${new URLSearchParams({ volume: id })}`);
  if (!Array.isArray(value?.tracks) || !value.version) return;
  await replica.store.saveMusicLibrary(replica.scope, id, value);
  await replica.audioDownloads?.prune(id, value);
  replica.musicTick = (replica.musicTick || 0) + 1;
  await publishMusic(replica);
}

async function fetchCovers(replica, library, limit = COVERS_PER_CYCLE) {
  replica.coverMisses ||= new Set();
  const owners = new Map();
  for (const track of library.tracks.values())
    if (track.cover && !owners.has(track.cover)) owners.set(track.cover, track.folder);
  let requested = 0;
  let fetched = 0;
  let complete = true;
  for (const [key, volume] of owners)
    for (const size of SIZES) {
      const target = replica.files.musicCover(replica.scope, key, size);
      if (replica.coverMisses.has(`${key}-${size}`) || (await replica.files.exists(target)))
        continue;
      if (requested >= limit) return { complete: false, fetched };
      replica.check();
      requested++;
      let value;
      try {
        value = await replica.client.api(
          `/v1/music/cover?${new URLSearchParams({ volume, key, size })}`,
        );
      } catch (error) {
        if (stopped(error)) throw error;
        if (error?.status === 404) replica.coverMisses.add(`${key}-${size}`);
        else complete = false;
        continue;
      }
      if (value?.retry) {
        complete = false;
        continue;
      }
      if (typeof value?.data !== "string") {
        replica.coverMisses.add(`${key}-${size}`);
        continue;
      }
      await replica.files.mkdir(replica.files.parent(target));
      const staged = `${target}.part`;
      await replica.files.remove(staged);
      await replica.files.writeBase64(staged, value.data.slice(value.data.indexOf(",") + 1));
      await replica.files.replace(staged, target);
      fetched++;
    }
  return { complete, fetched };
}

async function pruneCovers(replica, library) {
  const directory = replica.files.musicCovers(replica.scope);
  if (!(await replica.files.exists(directory))) return;
  const keys = coverKeys(library);
  for (const name of await replica.files.listNames(directory)) {
    const match = /^([a-f0-9]{64})-(small|large)\.jpg(\.part)?$/.exec(name);
    if (match && (!keys.has(match[1]) || match[3]))
      await replica.files.remove(
        replica.files.musicCover(replica.scope, match[1], match[2]) + (match[3] || ""),
      );
  }
}

export function publishMusic(replica, library = null) {
  const run = (replica.musicPublishing || Promise.resolve())
    .catch(() => {})
    .then(() => writeLibrary(replica, library));
  replica.musicPublishing = run;
  return run;
}

async function writeLibrary(replica, library) {
  if (!replica.player || !replica.files.musicLibrary || !replica.scope) return;
  library ||= await localLibrary(replica, await musicFolders(replica), await streamedMusic(replica));
  replica.musicEpisodes = episodeHashes(library);
  await writeSynced(replica).catch(() => {});
  const text = JSON.stringify(nativeLibrary(library, replica.scope));
  if (text === replica.publishedMusic) return;
  replica.publishedMusic = null;
  const target = replica.files.musicLibrary();
  const staged = `${target}.part`;
  await replica.files.mkdir(replica.files.parent(target));
  await replica.files.remove(staged);
  await replica.files.write(staged, new TextEncoder().encode(text));
  await replica.files.replace(staged, target);
  await replica.player.reload?.(target);
  replica.publishedMusic = text;
}

export function publishSynced(replica, positions, device = null) {
  replica.audioPositions = positions;
  replica.audioDevice = device;
  const run = (replica.musicPublishing || Promise.resolve()).catch(() => {}).then(() => writeSynced(replica, true));
  replica.musicPublishing = run;
  return run;
}

async function writeSynced(replica, notify = false) {
  if (!replica.player || !replica.files.musicSynced || !replica.scope || !replica.musicEpisodes || !replica.audioPositions) return;
  const synced = syncedPositions(replica.audioPositions, replica.musicEpisodes, replica.scope, replica.audioDevice);
  const text = JSON.stringify(synced);
  if (text === replica.publishedSynced) return;
  replica.publishedSynced = null;
  const target = replica.files.musicSynced();
  const staged = `${target}.part`;
  await replica.files.mkdir(replica.files.parent(target));
  await replica.files.remove(staged);
  await replica.files.write(staged, new TextEncoder().encode(text));
  await replica.files.replace(staged, target);
  replica.publishedSynced = text;
  const signature = progressSignature(synced);
  const changed = signature !== replica.publishedProgress;
  replica.publishedProgress = signature;
  if (notify && changed && replica.files.musicLibrary) await replica.player.reload?.(replica.files.musicLibrary());
}

async function playlistMarks(replica, id) {
  const directory = replica.files.work(replica.scope, id, PLAYLIST_DIRECTORY);
  if (!(await replica.files.exists(directory))) return "";
  const marks = [];
  for (const name of (await replica.files.listNames(directory)).sort()) {
    const stat = await replica.files.stat(replica.files.child(directory, name));
    marks.push(`${name}:${stat?.size}:${stat?.mtime}`);
  }
  return marks.join("/");
}
async function localSignature(replica, folders, streamed) {
  const rows = await replica.store.folderMarks(replica.scope);
  const parts = [replica.scope];
  for (const folder of folders) {
    const journal = await replica.store.get(`journal:${replica.scope}:${folder.id}`, []);
    parts.push(
      folder.id,
      rows.get(folder.id) || "",
      Array.isArray(journal) ? `${journal.length}:${journal.at(-1)?.seq ?? ""}` : "",
      await playlistMarks(replica, folder.id).catch(() => "?"),
    );
  }
  if (streamed.length)
    parts.push(
      streamed.map((folder) => folder.id).join(),
      (await replica.store.audioDownloads(replica.scope))
        .filter((row) => row.state === "done")
        .map((row) => `${row.volume}:${row.path}:${row.hash}`)
        .sort()
        .join("/"),
    );
  return parts.join("|");
}
export async function refreshMusic(replica, { covers = true } = {}) {
  if (!replica.files.musicLibrary) return;
  if (!covers && Date.now() - (replica.musicRefreshed || 0) < PARTIAL_REFRESH_MS) return;
  replica.musicRefreshed = Date.now();
  await dropMissing(replica).catch(() => {});
  const folders = await musicFolders(replica);
  const streamed = await streamedMusic(replica);
  let changed = false;
  try {
    const all = [...folders, ...streamed.map((folder) => ({ ...folder, streamed: true }))];
    const fetched = all.length ? await fetchLibraries(replica, all) : { changed: false, fresh: [] };
    changed = fetched.changed;
    const signature = all.length
      ? await localSignature(replica, folders, streamed).catch(() => null)
      : null;
    if (
      covers &&
      signature !== null &&
      !fetched.changed &&
      signature === replica.musicSignature &&
      !fetched.fresh.some((id) => replica.journalCut?.has(id))
    )
      return;
    replica.musicSignature = null;
    for (const id of fetched.fresh)
      if (replica.journalCut?.has(id)) {
        await replica.forgetLocal(id, replica.journalCut.get(id));
        replica.journalCut.delete(id);
      }
    const library = await localLibrary(replica, folders, streamed);
    const ready = [...library.tracks.keys()].join("\u0000");
    if (replica.musicReady !== undefined && ready !== replica.musicReady) changed = true;
    replica.musicReady = ready;
    await publishMusic(replica, library);
    const result = all.length
      ? await fetchCovers(replica, library, covers ? COVERS_PER_CYCLE : COVERS_PER_PARTIAL)
      : { complete: true, fetched: 0 };
    if (result.fetched) changed = true;
    if (covers && result.complete) {
      await pruneCovers(replica, library);
      replica.musicSignature = signature;
    }
  } catch (error) {
    if (isHubUnreachable(error)) throw error;
  } finally {
    if (changed) replica.musicTick = (replica.musicTick || 0) + 1;
  }
}

export async function readMusicHistory(replica) {
  if (!replica.files.musicHistory || !replica.scope) return [];
  const target = replica.files.musicHistory();
  try {
    if (!(await replica.files.exists(target))) return [];
    return parseHistory(await replica.files.text(target), replica.scope);
  } catch {
    return [];
  }
}

function changeMusicHistory(replica, change) {
  const run = (replica.musicHistoryWriting || Promise.resolve())
    .catch(() => {})
    .then(async () => {
      if (!replica.files.musicHistory || !replica.scope) return;
      const scope = replica.scope;
      const next = change(await readMusicHistory(replica));
      const target = replica.files.musicHistory();
      const staged = `${target}.part`;
      await replica.files.mkdir(replica.files.parent(target));
      await replica.files.remove(staged);
      await replica.files.write(
        staged,
        new TextEncoder().encode(encodeHistory(scope, next)),
      );
      await replica.files.replace(staged, target);
    });
  replica.musicHistoryWriting = run;
  return run;
}

export const recordMusicPlay = (replica, context) =>
  changeMusicHistory(replica, (history) => recordHistory(history, context));

export const renameMusicPlay = (replica, from, to) =>
  replica.player
    ? replica.player.renameHistory(from, to)
    : changeMusicHistory(replica, (history) =>
        history.includes(from)
          ? [...new Set(history.map((id) => (id === from ? to : id)))]
          : history,
      );
