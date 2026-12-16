import { mediaKind } from "../../../packages/core/gallery-date.js";
export const THUMB_WIDTH = 360;
export const PREVIEW_VARIANTS = {
  thumb: { width: THUMB_WIDTH, quality: 0.75, budget: 512 * 1024 ** 2 },
  medium: { width: 720, quality: 0.75, budget: 128 * 1024 ** 2 },
  large: { width: 2048, quality: 0.85, budget: 256 * 1024 ** 2 },
};
export function previewSize(devicePixels) {
  if (devicePixels > PREVIEW_VARIANTS.medium.width) return "large";
  return devicePixels > THUMB_WIDTH ? "medium" : "thumb";
}
export const cacheName = (variant, key) =>
  `${variant === "large" || variant === "medium" ? `${variant}-` : ""}${key}.jpg`;
const cacheVariant = (name) =>
  name.startsWith("large-") ? "large" : name.startsWith("medium-") ? "medium" : "thumb";
export function cacheEvictions(files, keep) {
  const evicted = [];
  for (const [variant, { budget }] of Object.entries(PREVIEW_VARIANTS)) {
    const group = files.filter((file) => cacheVariant(file.name) === variant);
    let size = group.reduce((sum, file) => sum + file.size, 0);
    for (const file of group) {
      if (size <= budget) break;
      if (file.uri === keep) continue;
      size -= file.size;
      evicted.push(file);
    }
  }
  return evicted;
}
// Cancellable preparation with bounded parallelism. A failed derivative never replaces an original.
export async function prepareThumbnails(
  entries,
  previous,
  io,
  active = () => true,
  changed = () => {},
  keep = entries,
  concurrency = 1,
  failed = () => {},
  delta = false,
) {
  const paths = new Set(keep.map((entry) => entry.path));
  const next = Object.fromEntries(
    Object.entries(previous).filter(([path]) => paths.has(path)),
  );
  const queue = entries.filter(
    (entry) => !entry.directory && mediaKind(entry.path),
  );
  let stopped = false;
  const work = async () => {
    while (queue.length && !stopped) {
      if (!active()) {
        stopped = true;
        return;
      }
      const entry = queue.shift();
      const signature = entry.signature || `${entry.size}:${entry.mtime}`;
      const old = previous[entry.path];
      let uri =
        old?.signature === signature && (await io.exists(old.uri))
          ? old.uri
          : null;
      if (!uri) {
        try {
          uri = await io.render(entry);
        } catch (error) {
          failed(entry, error);
        }
      }
      if (!active()) {
        stopped = true;
        return;
      }
      if (uri) next[entry.path] = { signature, uri };
      else delete next[entry.path];
      if (uri !== old?.uri || signature !== old?.signature) {
        changed(delta ? { [entry.path]: next[entry.path] ?? null } : { ...next });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, work));
  if (stopped) return null;
  if (!delta && JSON.stringify(next) !== JSON.stringify(previous))
    changed(next);
  return next;
}

export function localPreviewIo(thumbnails) {
  return {
    exists: thumbnails.exists,
    render: (item) =>
      item.kind === "video"
        ? thumbnails.poster(item, true)
        : thumbnails.render(item, "thumb", true),
  };
}

export function createPreviewQueue({
  io,
  saved,
  changed = () => {},
  failed = () => {},
  idle = () => {},
  concurrency = 3,
}) {
  const settled = new Map();
  const failures = new Set();
  let queue = [];
  let latest = [];
  let running = 0;
  let started = false;
  let stopped = false;
  let busy = null;
  const signatureOf = (entry) => entry.signature || `${entry.size}:${entry.mtime}`;
  const report = () => {
    const next = running > 0 || queue.length > 0;
    if (next === busy) return;
    busy = next;
    idle(!busy);
  };
  const prepare = async (entry, signature) => {
    const old = saved()[entry.path];
    let uri =
      old?.signature === signature && (await io.exists(old.uri)) ? old.uri : null;
    if (!uri)
      try {
        uri = await io.render(entry);
      } catch (error) {
        if (!stopped && settled.get(entry.path) === signature) {
          failures.add(entry.path);
          failed(entry, error);
        }
      }
    if (stopped || settled.get(entry.path) !== signature) return;
    if (uri !== old?.uri || signature !== old?.signature)
      changed({ [entry.path]: uri ? { signature, uri } : null });
  };
  const pump = () => {
    while (!stopped && running < Math.max(1, concurrency) && queue.length) {
      const entry = queue.shift();
      running++;
      prepare(entry, signatureOf(entry)).finally(() => {
        running--;
        pump();
        report();
      });
    }
    report();
  };
  const enqueue = () => {
    const present = new Set();
    for (const entry of latest) {
      if (entry.directory || !mediaKind(entry.path)) continue;
      present.add(entry.path);
      const signature = signatureOf(entry);
      if (settled.get(entry.path) === signature) continue;
      settled.set(entry.path, signature);
      failures.delete(entry.path);
      queue = queue.filter((queued) => queued.path !== entry.path);
      queue.push(entry);
    }
    for (const path of [...settled.keys()])
      if (!present.has(path)) {
        settled.delete(path);
        failures.delete(path);
      }
    queue = queue.filter((entry) => present.has(entry.path));
    pump();
  };
  return {
    update(entries) {
      latest = entries;
      if (started && !stopped) enqueue();
    },
    start() {
      if (started || stopped) return;
      started = true;
      enqueue();
    },
    retry() {
      for (const path of failures) settled.delete(path);
      failures.clear();
      if (started && !stopped) enqueue();
    },
    stop() {
      stopped = true;
      queue = [];
    },
    get pending() {
      return queue.length + running;
    },
  };
}

export function savedThumbnail(saved, item) {
  const found = saved[item.path];
  return found && found.signature === item.signature ? found.uri : null;
}

export function isFlatCacheFile(uri, directory) {
  const prefix = directory.endsWith("/") ? directory : `${directory}/`;
  return (
    !!uri && uri.startsWith(prefix) && !uri.slice(prefix.length).includes("/")
  );
}

export async function nativeFirst(native, fallback) {
  if (native)
    try {
      await native();
      return null;
    } catch {
      /* Older binaries and unsupported sources use the portable renderer. */
    }
  return fallback();
}

export const isHeic = (uri) => /\.(heic|heif)$/i.test(String(uri ?? "").split(/[?#]/)[0]);

const NON_DECODE =
  /outside (arca|(the )?app)|invalid thumbnail|could not (create|encode|save)|filenotfoundexception|no such file|enoent|eacces|permission denied/i;

export function isDecodeFailure(error) {
  const text = [error?.message, error?.code, error?.cause?.message, typeof error === "string" ? error : ""]
    .filter((part) => typeof part === "string")
    .join(" ");
  return !NON_DECODE.test(text);
}

export function createUndecodable(limit = 4096) {
  const keys = new Set();
  return {
    has: (key) => keys.has(key),
    add(key) {
      keys.add(key);
      if (keys.size > limit) keys.delete(keys.values().next().value);
    },
  };
}

export async function renderLocal({ native, heic, key, undecodable, fallback }) {
  if (!heic) return nativeFirst(native, fallback);
  if (undecodable.has(key)) throw new Error("Thumbnail unavailable");
  if (native)
    try {
      await native();
      return null;
    } catch (error) {
      if (isDecodeFailure(error)) {
        undecodable.add(key);
        throw error;
      }
    }
  return fallback();
}

export function createLimiter(limit, timeout = 0) {
  let running = 0;
  const urgent = [];
  const idle = [];
  const drain = () => {
    while (running < limit && (urgent.length || idle.length)) {
      running++;
      (urgent.length ? urgent : idle).shift()();
    }
  };
  return {
    run(task, priority = true) {
      return new Promise((resolve, reject) => {
        (priority ? urgent : idle).push(() => {
          let timer;
          const work = Promise.resolve().then(task);
          const guarded = timeout
            ? Promise.race([
                work,
                new Promise((_, stop) => {
                  timer = setTimeout(
                    () => stop(new Error("Render timed out")),
                    timeout,
                  );
                }),
              ])
            : work;
          guarded.then(resolve, reject);
          const release = () => {
            clearTimeout(timer);
            running--;
            drain();
          };
          work.then(release, release);
        });
        drain();
      });
    },
  };
}

export function previewProgress(candidates, saved, failed) {
  let done = 0;
  let failures = 0;
  for (const item of candidates) {
    if (savedThumbnail(saved, item)) done++;
    else if (failed.has(item.path)) failures++;
  }
  return {
    total: candidates.length,
    done,
    failed: failures,
    waiting: candidates.length - done - failures,
  };
}

// A cached hub row the phone's own index already holds as deleted at a newer revision
// (deleted, renamed or moved since the month was read) will never download.
const superseded = (item, known) => {
  const row = known?.get(item.path);
  return !!row?.deleted && Number(row.rev) > Number(item.rev);
};

export function pendingDownloads(items, excluded = () => false, known = null) {
  return items.filter(
    (item) =>
      item.hash &&
      !item.uri &&
      !item.upload &&
      !excluded(item.path) &&
      !superseded(item, known),
  );
}

export function stillDownloading(items, excluded = () => false, known = null) {
  return pendingDownloads(items, excluded, known).length;
}

export function pruneSaved(saved, keep) {
  return Object.fromEntries(
    Object.entries(saved).filter(([path]) => keep.has(path)),
  );
}

export function createFlusher(
  flush,
  schedule = setTimeout,
  cancel = clearTimeout,
  now = Date.now,
) {
  let timer = null;
  let due = 0;
  return {
    queue(delay) {
      const at = now() + delay;
      if (timer !== null && due <= at) return;
      cancel(timer);
      due = at;
      timer = schedule(() => {
        timer = null;
        flush();
      }, delay);
    },
    now() {
      cancel(timer);
      timer = null;
      flush();
    },
    cancel() {
      cancel(timer);
      timer = null;
    },
    get pending() {
      return timer !== null;
    },
  };
}
