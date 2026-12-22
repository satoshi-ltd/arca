import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { JSDOM } from "jsdom";
import { sampleLibrary } from "./video-fixture.js";

const source = (name) => fs.readFileSync(new URL(`../apps/desktop/src/${name}`, import.meta.url), "utf8");
const html = source("index.html");
const script = [
  source("gallery-timeline-layout.js").replace(/export /g, ""),
  source("photo-zoom.js").replace(/export /g, ""),
  source("file-icons.js").replace(/export /g, ""),
  source("music-library.js").replace(/export /g, ""),
  source("video-library.js").replace(/export /g, ""),
  source("favorite-order.js").replace(/export /g, ""),
  source("clock-time.js").replace(/export /g, ""),
  source("notice-contract.js").replace(/export /g, ""),
  source("app.js")
    .replace(/\r?\n/g, "\r\n")
    .replace(/^import[\s\S]*?notice-contract\.js";\r?\n/, "")
    .replace(/import \{ fileIcon \} from "\.\/file-icons\.js";\r?\n/, ""),
].join("\n");

async function until(check) {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("UI did not reach expected state");
}

const counted = { files: 1284, bytes: 9.6 * 1024 ** 3, conflicts: 0 };
const catalog = [
  { id: "aud", name: "music", music: true, rules: true, ...counted },
  { id: "pod", name: "podcasts", music: true, ...counted },
  { id: "vid", name: "videos", video: true, rules: true, ...counted },
  { id: "kep", name: "films", video: true, ...counted },
  { id: "doc", name: "documents", ...counted },
];
const replicaStatus = (media = {}) => ({
  id: "mac",
  name: "macbook-pro",
  role: "replica",
  phase: "idle",
  hub: "http://casa",
  hubId: "hub",
  hubName: "Casa",
  devices: [],
  root: "/Users/javi/Arca",
  protocol: 1,
  platform: "darwin",
  port: 17831,
  volumes: [],
  media,
});
const tracks = [
  { path: "Miles Davis/Kind of Blue/01 So What.mp3", hash: "a".repeat(64), title: "So What", artist: "Miles Davis", album: "Kind of Blue", track: 1, duration: 545 },
  { path: "Miles Davis/Kind of Blue/02 Blue in Green.mp3", hash: "b".repeat(64), title: "Blue in Green", artist: "Miles Davis", album: "Kind of Blue", track: 2, duration: 337 },
];

async function boot(t, { status, route = "#/folders", web = false, downloads = [], pathCheck = null, freeSpace = null, musicDownloads = null, library = tracks, answers = null }) {
  const dom = new JSDOM(html, { runScripts: "outside-only", url: `http://tauri.localhost/${route}` });
  const w = dom.window;
  const pending = new Set();
  const ui = { posts: [], routes: [], timers: { 2000: [] }, intervals: [], shown: async () => true };
  t.after(async () => {
    do {
      await Promise.allSettled([...pending]);
      await new Promise((resolve) => setTimeout(resolve, 20));
    } while (pending.size);
    dom.window.close();
  });
  w.setInterval = (callback, ms) => `interval-${ui.intervals.push([callback, ms])}`;
  const setTimer = w.setTimeout.bind(w);
  const clearTimer = w.clearTimeout.bind(w);
  let held = 0;
  w.setTimeout = (callback, ms, ...rest) => {
    if (!ui.timers[ms]) return setTimer(callback, ms, ...rest);
    const id = `held-${++held}`;
    ui.timers[ms].push({ id, callback });
    return id;
  };
  w.clearTimeout = (id) => {
    if (typeof id !== "string" || !id.startsWith("held-")) return clearTimer(id);
    for (const list of Object.values(ui.timers)) {
      const index = list.findIndex((entry) => entry.id === id);
      if (index >= 0) list.splice(index, 1);
    }
  };
  ui.fire = (ms) => {
    for (const { callback } of ui.timers[ms].splice(0)) callback();
  };
  w.HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  w.HTMLDialogElement.prototype.close = function () {
    this.removeAttribute("open");
    this.dispatchEvent(new w.Event("close"));
  };
  w.IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  const answer = async (path, method, body) => {
    ui.routes.push(path);
    if (method === "POST") ui.posts.push([path, JSON.parse(JSON.stringify(body))]);
    const answered = answers?.(path, body);
    if (answered !== undefined) return answered;
    if (path === "/v1/status") return status;
    if (path === "/v1/remote") return { name: "Casa", volumes: status.role === "hub" ? status.volumes : catalog };
    if (path === "/v1/favorites") return { favorites: [] };
    if (path === "/v1/machines") return { machines: [] };
    if (musicDownloads && path.startsWith("/v1/music/downloads?")) return { downloads: musicDownloads.rows };
    if (musicDownloads && path === "/v1/music/download") {
      if (musicDownloads.fail?.(body)) throw new Error("The hub did not answer");
      musicDownloads.rows = [...musicDownloads.rows.filter((row) => !body.paths.includes(row.path)), ...body.paths.map((p) => ({ path: p, hash: library.find((item) => item.path === p).hash, size: 100, done: 0, state: "queued", kind: "music" }))];
      return { downloads: musicDownloads.rows };
    }
    if (musicDownloads && ["/v1/music/download/cancel", "/v1/music/download/remove"].includes(path)) {
      musicDownloads.rows = musicDownloads.rows.filter((row) => !body.paths.includes(row.path));
      return { downloads: musicDownloads.rows };
    }
    if (path.startsWith("/v1/video/downloads?")) return freeSpace ? freeSpace() : { downloads, freeBytes: 589 * 1024 ** 3 };
    if (path.startsWith("/v1/video/library?")) return sampleLibrary();
    if (path.startsWith("/v1/video/art?")) return { data: "data:image/jpeg;base64,AAAA" };
    if (path.startsWith("/v1/music/library?")) return { version: "v1", indexing: false, tracks: library, playlists: [] };
    if (path.startsWith("/v1/music/cover?")) return { unavailable: true };
    if (path === "/v1/audio-positions") return { positions: [], finished: [] };
    if (path === "/v1/path-check") return pathCheck ? pathCheck(body) : { path: body.path, exists: false, writable: true, freeBytes: 589 * 1024 ** 3 };
    if (path === "/v1/unselect") return { deleted: 0, deletedBytes: 0, kept: 0 };
    return { ok: true };
  };
  const track = (request) => {
    pending.add(request);
    request.then(
      () => pending.delete(request),
      () => pending.delete(request),
    );
    return request;
  };
  if (web)
    w.fetch = (path, init = {}) =>
      track(
        answer(path, init.method || "GET", init.body ? JSON.parse(init.body) : null).then((data) => new Response(JSON.stringify(data), { status: 200 })),
      );
  else
    w.__TAURI__ = {
      core: {
        invoke: (command, args) =>
          track(
            (async () => {
              if (command === "bootstrap") return { setup: false, status };
              if (command === "api") return answer(args.route, args.method, args.body);
              return {};
            })(),
          ),
      },
      event: { listen: async () => () => {}, emit: async () => {} },
      window: { getCurrentWindow: () => ({ isVisible: () => ui.shown() }) },
    };
  w.eval(`(async()=>{${script}\n})()`);
  const $ = (selector) => w.document.querySelector(selector);
  const $$ = (selector) => [...w.document.querySelectorAll(selector)];
  const idle = () => w.document.body.getAttribute("aria-busy") !== "true";
  const click = async (selector, ready = () => true) => {
    const target = typeof selector === "string" ? $(selector) : selector;
    assert.ok(target, String(selector));
    target.click();
    await until(() => ready() && idle());
  };
  const choose = async (value) => {
    const radio = $(`#dialog [name="mode"][value="${value}"]`);
    radio.checked = true;
    radio.dispatchEvent(new w.Event("change", { bubbles: true }));
  };
  return Object.assign(ui, { w, $, $$, idle, click, choose });
}

const row = (ui, name) => ui.$$("#content .folder-card").find((card) => card.querySelector("strong")?.textContent === name);
const section = (ui, name) => ui.$$("#content section").find((el) => el.querySelector(".section-label")?.textContent === name);
const shown = (el) => !!el && !el.closest("[hidden]");
const submit = (ui) => ui.$("#submit-dialog");

test("Folders on a hub never read Streaming, whatever the hub's own working copy is doing", async (t) => {
  const hub = { ...replicaStatus(), id: "helios", name: "helios", role: "hub", hub: null, hubId: null, hubName: null, volumes: [
    { id: "ph", name: "photos", gallery: true, selected: 0, sync: { state: "unselected" }, ...counted },
    { id: "doc", name: "documents", selected: 1, sync: { state: "synced" }, ...counted },
  ] };
  const ui = await boot(t, { status: hub });
  await until(() => row(ui, "photos") && row(ui, "documents"));
  for (const name of ["photos", "documents"]) {
    assert.equal(row(ui, name).querySelector(".tag"), null, `${name} carries no tag on a hub`);
    assert.doesNotMatch(row(ui, name).getAttribute("aria-label"), /Streaming/, `${name} is never announced as streaming`);
    assert.doesNotMatch(row(ui, name).textContent, /Streaming/);
  }
});

test("Folders on a replica list only started libraries in their kind, and a Movies & TV library not started waits under On hub · not selected like an Audio one", async (t) => {
  const ui = await boot(t, { status: replicaStatus({ pod: "stream", kep: "keep" }) });
  await until(() => row(ui, "films"));
  assert.ok(section(ui, "Audio").contains(row(ui, "podcasts")));
  assert.equal(row(ui, "podcasts").querySelector(".tag")?.textContent, "Streaming", "a streamed library carries the Streaming tag before its chevron");
  assert.equal(row(ui, "podcasts").querySelector(".tag").nextElementSibling?.dataset.icon, "chevron-right");
  assert.doesNotMatch(row(ui, "podcasts").querySelector(".meta").textContent, /Streams from hub/);
  assert.match(row(ui, "podcasts").getAttribute("aria-label"), /Streaming/);
  assert.match(row(ui, "films").textContent, /Kept on this device/);
  assert.equal(row(ui, "films").querySelector(".tag"), null, "a kept library carries no tag");
  assert.equal(row(ui, "podcasts").querySelector('[data-action="add"]'), null, "a streamed library is already chosen");
  assert.equal(row(ui, "films").querySelector('[data-action="add"]'), null, "a kept library is already chosen");
  assert.equal(section(ui, "Movies & TV").contains(row(ui, "videos")), false, "a Movies & TV library not started stays out of its kind");
  assert.ok(section(ui, "On hub · not selected").contains(row(ui, "videos")), "and waits with the folders not selected");
  assert.ok(row(ui, "videos").classList.contains("unselected"));
  assert.ok(row(ui, "videos").querySelector('[data-action="add"]'), "it offers Start syncing");
  assert.match(row(ui, "videos").textContent, /^videos1,284 files · 9\.6 GB/);
  assert.doesNotMatch(row(ui, "videos").textContent, /Streams from hub/);
  assert.ok(row(ui, "videos").querySelector('.row-main[data-action="folder-detail"]'), "while the row still opens the library");
  assert.ok(section(ui, "On hub · not selected").contains(row(ui, "music")));
  assert.ok(row(ui, "music").querySelector('[data-action="add"]'));
});

test("Start syncing an Audio library asks Stream or Keep: Keep shows today's destination, Stream hides it and starts streaming", async (t) => {
  const ui = await boot(t, { status: replicaStatus() });
  await until(() => row(ui, "music"));
  await ui.click(row(ui, "music").querySelector('[data-action="add"]'), () => ui.$("#dialog[open] .folder-selection"));
  assert.equal(ui.$("#dialog h2").textContent, "Sync “music” on this Mac");
  const cards = ui.$$("#dialog .role-card");
  assert.deepEqual(cards.map((card) => card.querySelector("strong").textContent), ["Stream from the hub", "Keep on this device"]);
  assert.deepEqual(cards.map((card) => card.querySelector("p").textContent), ["Download tracks or albums to listen offline.", "A full copy that syncs both ways."]);
  assert.equal(ui.$("#dialog .role-card [data-lucide], #dialog .role-card svg, #dialog .role-card .icon"), null, "the cards carry no icon");
  assert.equal(ui.$('#dialog [name="mode"]:checked').value, "keep", "Audio defaults to Keep");
  assert.ok(shown(ui.$("#selection-path")));
  assert.equal(ui.$("#dialog .message:not(#folder-path-status)").textContent, "Files excluded by .arcaignore stay local.");
  await until(() => shown(ui.$("#folder-path-status")) && /Needs 9\.6 GB/.test(ui.$("#folder-path-status").textContent));
  assert.match(submit(ui).textContent, /^Start syncing$/);
  await ui.choose("stream");
  assert.equal(shown(ui.$("#selection-path")), false, "Stream hides the destination");
  assert.equal(shown(ui.$("#folder-path-status")), false, "and the size line");
  assert.equal(shown(ui.$("#dialog .message:not(#folder-path-status)")), false, "and the .arcaignore callout");
  assert.equal(submit(ui).textContent, "Start streaming");
  assert.ok(submit(ui).querySelector('[data-lucide="play"], .lucide-play, [data-icon="play"]') || /play/.test(submit(ui).innerHTML));
  await ui.choose("keep");
  assert.ok(shown(ui.$("#selection-path")));
  assert.equal(submit(ui).textContent, "Start syncing");
  await ui.choose("stream");
  await ui.click("#submit-dialog", () => !ui.$("#dialog[open]"));
  assert.deepEqual(ui.posts.filter(([path]) => path === "/v1/select"), [["/v1/select", { id: "aud", mode: "stream" }]]);
  assert.equal(ui.posts.some(([path]) => path === "/v1/sync"), false, "nothing to sync when streaming");
});

test("Start syncing a Movies & TV library defaults to Stream, and Keep asks for a destination like an Audio library", async (t) => {
  const ui = await boot(t, { status: replicaStatus() });
  await until(() => row(ui, "videos"));
  await ui.click(row(ui, "videos").querySelector('[data-action="add"]'), () => ui.$("#dialog[open] .folder-selection"));
  assert.deepEqual(ui.$$("#dialog .role-card p").map((el) => el.textContent), ["Download titles to watch offline.", "A full copy that syncs both ways."]);
  assert.equal(ui.$('#dialog [name="mode"]:checked').value, "stream", "Movies & TV defaults to Stream");
  assert.equal(shown(ui.$("#selection-path")), false, "streaming needs no destination");
  assert.equal(submit(ui).textContent, "Start streaming");
  await ui.choose("keep");
  assert.ok(shown(ui.$("#selection-path")));
  assert.equal(ui.$("#selection-path").value, "/Users/javi/arca/videos");
  assert.ok(shown(ui.$("#dialog .message:not(#folder-path-status)")), "with the .arcaignore callout");
  await until(() => /New folder · Needs 9\.6 GB/.test(ui.$("#folder-path-status").textContent));
  assert.equal(submit(ui).textContent, "Start syncing");
  await ui.click("#submit-dialog", () => !ui.$("#dialog[open]"));
  assert.deepEqual(ui.posts.filter(([path]) => path === "/v1/select"), [["/v1/select", { id: "vid", mode: "keep", path: "/Users/javi/arca/videos" }]]);
  assert.ok(ui.posts.some(([path]) => path === "/v1/sync"), "a kept library starts syncing");
});

test("an ordinary folder's Start syncing shows no cards, and a web session keeps Movies & TV too", async (t) => {
  const ui = await boot(t, { status: replicaStatus() });
  await until(() => row(ui, "documents"));
  await ui.click(row(ui, "documents").querySelector('[data-action="add"]'), () => ui.$("#dialog[open] .folder-selection"));
  assert.equal(ui.$("#dialog .role-card"), null);
  assert.ok(shown(ui.$("#selection-path")));
  assert.equal(ui.$("#dialog .message:not(#folder-path-status)"), null, "a folder whose .arcaignore holds no rule shows no exclusion line");
  assert.equal(submit(ui).textContent, "Start syncing");
  assert.match(ui.$("#dialog .modal-title p").textContent, /Files sync both ways/);

  const web = await boot(t, { status: replicaStatus(), web: true });
  await until(() => row(web, "videos"));
  await web.click(row(web, "videos").querySelector('[data-action="add"]'), () => web.$("#dialog[open] .folder-selection"));
  assert.deepEqual(web.$$("#dialog .role-card strong").map((el) => el.textContent), ["Stream from the hub", "Keep on this device"], "a server can keep Movies & TV");
  assert.equal(submit(web).textContent, "Start streaming");
});

test("the hub never asks Stream or Keep", async (t) => {
  const status = { ...replicaStatus(), id: "hub", role: "hub", hub: "", volumes: [{ ...catalog[0], selected: 0, path: "/srv/music", sync: { state: "unselected" } }] };
  const ui = await boot(t, { status });
  await until(() => ui.$("#content .folder-card"));
  const add = ui.w.document.createElement("button");
  add.dataset.action = "add";
  add.dataset.id = "aud";
  ui.w.document.body.append(add);
  await ui.click(add, () => ui.$("#dialog[open] .folder-selection"));
  assert.ok(ui.$("#selection-path"), "the hub's own copy keeps its destination");
  assert.equal(ui.$("#dialog .role-card"), null);
});

test("a streamed Audio library opens on its library, deletes through the hub, edits no playlists and stops from its menu", async (t) => {
  const ui = await boot(t, { status: replicaStatus({ pod: "stream" }) });
  await until(() => row(ui, "podcasts"));
  await ui.click(row(ui, "podcasts"), () => ui.$('#content [data-action="music-tab"][data-id="albums"]'));
  await ui.click('#content [data-action="music-tab"][data-id="albums"]', () => ui.$("#content .music-card"));
  await ui.click("#content .music-card", () => ui.$("#content .music-track:not(.music-track-head)"));
  assert.equal(ui.$('#content [data-action="music-mode"]'), null, "there is no folder view to switch to");
  const menu = ui.$("#content .music-track:not(.music-track-head) .music-track-menu .menu-items");
  assert.ok(menu.querySelector('[data-action="music-delete"]'), "Delete… reaches the hub");
  assert.equal(menu.querySelector('[data-action="music-add"]'), null, "playlists stay read-only while streaming");
  await ui.click(menu.querySelector('[data-action="music-delete"]'), () => ui.$("#dialog[open]"));
  await ui.click("#submit-dialog", () => !ui.$("#dialog[open]"));
  assert.deepEqual(ui.posts.find(([path]) => path === "/v1/delete-file"), ["/v1/delete-file", { volume: "pod", path: tracks[0].path }]);
  assert.equal(ui.routes.some((path) => path.startsWith("/v1/history")), false);
  await ui.click('#content [data-action="music-crumb"][data-id="0"]', () => ui.$("#content .folder-actions-menu"));
  const stop = ui.$('#content .folder-actions-menu [data-action="unselect"]');
  assert.equal(stop.textContent, "Stop syncing…");
  await ui.click(stop, () => ui.$("#dialog[open]"));
  assert.equal(ui.$("#dialog h2").textContent, "Stop syncing “podcasts”?");
  await ui.click("#submit-dialog", () => !ui.$("#dialog[open]"));
  assert.deepEqual(ui.posts.find(([path]) => path === "/v1/unselect"), ["/v1/unselect", { id: "pod", deleteFiles: true }]);
});

test("a kept Movies & TV title offers no Remove from this device", async (t) => {
  const library = sampleLibrary();
  const movie = library.movies[0];
  const done = [{ id: movie.id, path: movie.path, hash: movie.hash, size: 10, done: 10, state: "done" }];
  const open = async (ui) => {
    await until(() => row(ui, "videos"));
    await ui.click(row(ui, "videos"), () => ui.$(".video-page .music-card"));
    await ui.click(`[data-action="video-title"][data-id="${movie.id}"]`, () => ui.$(".video-backdrop h2"));
    return ui.$$(".video-backdrop .video-menu .menu-items button").map((el) => el.textContent);
  };
  const kept = await boot(t, { status: replicaStatus({ vid: "keep" }), downloads: done });
  assert.equal((await open(kept)).includes("Remove from this device"), false);
  const streamed = await boot(t, { status: replicaStatus({ vid: "stream" }), downloads: done });
  assert.equal((await open(streamed)).includes("Remove from this device"), true, "a streamed library keeps per-title Remove");
});

test("Start syncing warns and stays off when the folder is larger than the free space, and a roomier destination clears it", async (t) => {
  const free = { value: 820 * 1024 ** 2 };
  const ui = await boot(t, { status: replicaStatus(), pathCheck: (body) => ({ path: body.path, exists: false, writable: true, freeBytes: free.value }) });
  await until(() => row(ui, "documents"));
  await ui.click(row(ui, "documents").querySelector('[data-action="add"]'), () => ui.$("#dialog[open] .folder-selection"));
  await until(() => ui.$("#folder-path-status.message-error"));
  assert.equal(ui.$("#folder-path-status").textContent, "Not enough space: 9.6 GB to download · 820.0 MB free");
  assert.equal(ui.$("#folder-path-status").getAttribute("role"), "alert");
  assert.equal(submit(ui).disabled, true);
  free.value = 589 * 1024 ** 3;
  const input = ui.$('#dialog [name="path"]');
  input.value = "/Volumes/Big/documents";
  input.dispatchEvent(new ui.w.Event("input", { bubbles: true }));
  await until(() => ui.$("#folder-path-status:not(.message-error)") && submit(ui).disabled === false);
  assert.match(ui.$("#folder-path-status").textContent, /Needs 9\.6 GB · 589\.0 GB free/);
});

test("Start syncing an existing folder subtracts what the destination already holds before warning", async (t) => {
  const held = { bytes: 9.5 * 1024 ** 3 };
  const pathCheck = (body) => ({
    path: body.path,
    exists: true,
    writable: true,
    freeBytes: 820 * 1024 ** 2,
    ...(body.preview ? { preview: { complete: true, files: 1200, bytes: held.bytes } } : {}),
  });
  const ui = await boot(t, { status: replicaStatus(), pathCheck });
  await until(() => row(ui, "documents"));
  await ui.click(row(ui, "documents").querySelector('[data-action="add"]'), () => ui.$("#dialog[open] .folder-selection"));
  await until(() => /local files to sync/.test(ui.$("#folder-path-status")?.textContent || ""));
  assert.equal(ui.$("#folder-path-status").classList.contains("message-error"), false);
  assert.equal(submit(ui).disabled, false);

  held.bytes = 0;
  const empty = await boot(t, { status: replicaStatus(), pathCheck });
  await until(() => row(empty, "documents"));
  await empty.click(row(empty, "documents").querySelector('[data-action="add"]'), () => empty.$("#dialog[open] .folder-selection"));
  await until(() => empty.$("#folder-path-status.message-error"));
  assert.match(empty.$("#folder-path-status").textContent, /^Not enough space: 9\.6 GB to download/);
  assert.equal(submit(empty).disabled, true);
});

test("switching back to Keep after a failed destination check keeps Start syncing disabled", async (t) => {
  const ui = await boot(t, { status: replicaStatus(), pathCheck: () => Promise.reject(Object.assign(new Error("Cannot read or write this folder"), { status: 403 })) });
  await until(() => row(ui, "music"));
  await ui.click(row(ui, "music").querySelector('[data-action="add"]'), () => ui.$("#dialog[open] .folder-selection"));
  await until(() => ui.$("#folder-path-status.message-error"));
  assert.equal(submit(ui).disabled, true);
  await ui.choose("stream");
  assert.equal(submit(ui).disabled, false, "streaming needs no destination");
  await ui.choose("keep");
  assert.equal(submit(ui).disabled, true, "the failed check still blocks Keep");
});

test("a kept title that is downloading offers no Cancel download", async (t) => {
  const library = sampleLibrary();
  const movie = library.movies[0];
  const active = [{ id: movie.id, path: movie.path, hash: movie.hash, size: 10, done: 4, state: "downloading" }];
  const open = async (ui) => {
    await until(() => row(ui, "videos"));
    await ui.click(row(ui, "videos"), () => ui.$(".video-page .music-card"));
    await ui.click(`[data-action="video-title"][data-id="${movie.id}"]`, () => ui.$(".video-backdrop h2"));
    return ui.$$(".video-backdrop .video-menu .menu-items button").map((el) => el.textContent);
  };
  const kept = await boot(t, { status: replicaStatus({ vid: "keep" }), downloads: active });
  assert.equal((await open(kept)).includes("Cancel download"), false, "the reconciler would only queue it again");
  const streamed = await boot(t, { status: replicaStatus({ vid: "stream" }), downloads: active });
  assert.equal((await open(streamed)).includes("Cancel download"), true);
});

const openAlbum = async (ui, name) => {
  await until(() => row(ui, name));
  await ui.click(row(ui, name), () => ui.$('#content [data-action="music-tab"][data-id="albums"]'));
  await ui.click('#content [data-action="music-tab"][data-id="albums"]', () => ui.$("#content .music-card"));
  await ui.click("#content .music-card", () => ui.$("#content .music-track:not(.music-track-head)"));
};
const trackRows = (ui) => ui.$$("#content .music-track:not(.music-track-head)");
const glyphs = (ui) => trackRows(ui).map((el) => el.querySelector(".download-state")?.getAttribute("aria-label") || "");
const itemsOf = (menu) => [...menu.querySelectorAll(".menu-items button")].map((el) => el.textContent.trim());
const headMenu = (ui, label) => ui.$(`#content .music-head .heading-actions .music-track-menu summary[aria-label="${label}"]`)?.closest("details");

test("a streamed album downloads from its ⋯, each row shows its download glyph, and a track's ⋯ holds the same action before Delete…", async (t) => {
  const musicDownloads = { rows: [] };
  const ui = await boot(t, { status: replicaStatus({ aud: "stream" }), musicDownloads });
  await openAlbum(ui, "music");
  await until(() => headMenu(ui, "Album actions"));
  assert.deepEqual(itemsOf(headMenu(ui, "Album actions")), ["Download"]);
  assert.deepEqual(glyphs(ui), ["", ""]);
  assert.ok(ui.$("#content .music-tracks").classList.contains("music-downloadable"));
  assert.equal(ui.$("#content .music-track-head").children.length, 3, "the head keeps a slot for the glyph column");
  assert.deepEqual(itemsOf(trackRows(ui)[0].querySelector(".music-track-menu")), ["Download", "Delete…"]);
  await ui.click(headMenu(ui, "Album actions").querySelector('[data-action="music-download-all"]'), () => glyphs(ui).every((label) => label === "Waiting"));
  assert.deepEqual(ui.posts.find(([path]) => path === "/v1/music/download"), ["/v1/music/download", { volume: "aud", paths: tracks.map((item) => item.path) }]);
  assert.deepEqual(itemsOf(headMenu(ui, "Album actions")), ["Cancel download"]);
  assert.equal(trackRows(ui)[0].querySelector(".download-state [data-icon], .download-state svg")?.dataset?.icon ?? "svg", "circle-dashed");
  assert.deepEqual(itemsOf(trackRows(ui)[1].querySelector(".music-track-menu")), ["Cancel download", "Delete…"]);
  await ui.click(trackRows(ui)[1].querySelector('[data-action="music-download-cancel"]'), () => glyphs(ui)[1] === "");
  assert.deepEqual(ui.posts.find(([path]) => path === "/v1/music/download/cancel"), ["/v1/music/download/cancel", { volume: "aud", paths: [tracks[1].path] }]);
});

test("a downloaded and a downloading track show the arrow and the ring, and Remove from this device asks first and covers only the downloaded ones", async (t) => {
  const musicDownloads = {
    rows: [
      { path: tracks[0].path, hash: tracks[0].hash, size: 100, done: 100, state: "done", kind: "music" },
      { path: tracks[1].path, hash: tracks[1].hash, size: 100, done: 42, state: "downloading", kind: "music" },
    ],
  };
  const ui = await boot(t, { status: replicaStatus({ aud: "stream" }), musicDownloads });
  await openAlbum(ui, "music");
  await until(() => glyphs(ui)[0] === "Downloaded");
  assert.deepEqual(glyphs(ui), ["Downloaded", "Downloading 42%"]);
  assert.equal(trackRows(ui)[1].querySelector(".download-ring-fill").getAttribute("stroke-dasharray"), "42 100");
  assert.equal(trackRows(ui)[1].querySelector(".download-state").dataset.tooltip, "Downloading 42%");
  assert.deepEqual(itemsOf(headMenu(ui, "Album actions")), ["Cancel download", "Remove from this device"]);
  assert.deepEqual(itemsOf(trackRows(ui)[0].querySelector(".music-track-menu")), ["Remove from this device", "Delete…"]);
  const remove = headMenu(ui, "Album actions").querySelector('[data-action="music-download-remove-all"]');
  assert.equal(remove.querySelector("[data-icon]").dataset.icon, "monitor");
  assert.equal(remove.classList.contains("danger"), false);
  await ui.click(remove, () => ui.$("#dialog[open]"));
  assert.equal(ui.$("#dialog h2").textContent, "Remove from this device?");
  assert.equal(ui.posts.some(([path]) => path === "/v1/music/download/remove"), false, "nothing is removed before the confirmation");
  await ui.click("#submit-dialog", () => !ui.$("#dialog[open]") && glyphs(ui)[0] === "");
  assert.deepEqual(ui.posts.find(([path]) => path === "/v1/music/download/remove"), ["/v1/music/download/remove", { volume: "aud", paths: [tracks[0].path] }]);
});

test("an artist's ⋯ downloads all of its albums", async (t) => {
  const musicDownloads = { rows: [] };
  const ui = await boot(t, { status: replicaStatus({ aud: "stream" }), musicDownloads });
  await until(() => row(ui, "music"));
  await ui.click(row(ui, "music"), () => ui.$('#content [data-action="music-artist"]'));
  await ui.click('#content [data-action="music-artist"]', () => headMenu(ui, "Artist actions"));
  assert.deepEqual(itemsOf(headMenu(ui, "Artist actions")), ["Download"]);
  await ui.click(headMenu(ui, "Artist actions").querySelector('[data-action="music-download-all"]'), () => ui.posts.some(([path]) => path === "/v1/music/download"));
  assert.deepEqual(ui.posts.find(([path]) => path === "/v1/music/download")[1], { volume: "aud", paths: tracks.map((item) => item.path) });
});

test("a library kept on the device shows today's pages: no download menu, glyph or column", async (t) => {
  const musicDownloads = { rows: [] };
  const status = replicaStatus({ aud: "keep" });
  status.volumes = [{ id: "aud", name: "music", music: true, selected: true, mode: "keep", path: "/Users/javi/Arca/music", ...counted, sync: { state: "synced" } }];
  const ui = await boot(t, { status, musicDownloads });
  await openAlbum(ui, "music");
  assert.equal(headMenu(ui, "Album actions"), undefined);
  assert.equal(ui.$("#content .music-downloadable"), null);
  assert.equal(ui.$("#content .music-track-head").children.length, 2);
  assert.equal(ui.$$('#content [data-action^="music-download"]').length, 0);
  assert.equal(ui.routes.some((path) => path.startsWith("/v1/music/downloads")), false);
});

test("a download that finishes while a menu is open redraws once the menu closes", async (t) => {
  const musicDownloads = { rows: [{ path: tracks[0].path, hash: tracks[0].hash, size: 100, done: 42, state: "downloading", kind: "music" }] };
  const ui = await boot(t, { status: replicaStatus({ aud: "stream" }), musicDownloads });
  await openAlbum(ui, "music");
  await until(() => glyphs(ui)[0] === "Downloading 42%");
  trackRows(ui)[1].querySelector(".music-track-menu").setAttribute("open", "");
  musicDownloads.rows = [{ ...musicDownloads.rows[0], done: 100, state: "done" }];
  ui.fire(2000);
  await until(() => ui.idle() && ui.timers[2000].length === 1);
  assert.equal(glyphs(ui)[0], "Downloading 42%", "nothing redraws under an open menu");
  trackRows(ui)[1].querySelector(".music-track-menu").removeAttribute("open");
  ui.fire(2000);
  await until(() => glyphs(ui)[0] === "Downloaded");
  assert.deepEqual(itemsOf(headMenu(ui, "Album actions")), ["Download", "Remove from this device"]);
});

test("Download on more than a thousand tracks sends them in batches the daemon accepts", async (t) => {
  const many = Array.from({ length: 1001 }, (_, index) => ({ path: `Various/Big Box/${String(index).padStart(4, "0")}.mp3`, hash: index.toString(16).padStart(64, "0"), title: `Track ${index}`, artist: "Various", album: "Big Box", track: index + 1, duration: 60 }));
  const musicDownloads = { rows: [] };
  const ui = await boot(t, { status: replicaStatus({ aud: "stream" }), musicDownloads, library: many });
  await openAlbum(ui, "music");
  await until(() => headMenu(ui, "Album actions"));
  await ui.click(headMenu(ui, "Album actions").querySelector('[data-action="music-download-all"]'), () => ui.posts.filter(([path]) => path === "/v1/music/download").length === 2);
  assert.deepEqual(ui.posts.filter(([path]) => path === "/v1/music/download").map(([, body]) => body.paths.length), [1000, 1]);
  assert.deepEqual(ui.posts.filter(([path]) => path === "/v1/music/download").flatMap(([, body]) => body.paths), many.map((item) => item.path));
});

test("Stop syncing forgets the library's downloads, so streaming it again reads them from the daemon", async (t) => {
  const musicDownloads = { rows: [{ path: tracks[0].path, hash: tracks[0].hash, size: 100, done: 100, state: "done", kind: "music" }] };
  const ui = await boot(t, { status: replicaStatus({ aud: "stream" }), musicDownloads });
  await openAlbum(ui, "music");
  await until(() => glyphs(ui)[0] === "Downloaded");
  const reads = () => ui.routes.filter((path) => path.startsWith("/v1/music/downloads")).length;
  const first = reads();
  await ui.click('#content [data-action="music-crumb"][data-id="0"]', () => ui.$("#content .folder-actions-menu"));
  await ui.click('#content .folder-actions-menu [data-action="unselect"]', () => ui.$("#dialog[open]"));
  musicDownloads.rows = [];
  await ui.click("#submit-dialog", () => !ui.$("#dialog[open]"));
  await openAlbum(ui, "music");
  await until(() => reads() > first && glyphs(ui)[0] === "");
  assert.deepEqual(glyphs(ui), ["", ""]);
});

test("reading the library again re-reads its downloads, and a download the daemon dropped loses its glyph", async (t) => {
  const musicDownloads = { rows: [{ path: tracks[0].path, hash: tracks[0].hash, size: 100, done: 100, state: "done", kind: "music" }] };
  const ui = await boot(t, { status: replicaStatus({ aud: "stream" }), musicDownloads });
  await openAlbum(ui, "music");
  await until(() => glyphs(ui)[0] === "Downloaded");
  musicDownloads.rows = [];
  const now = ui.w.Date.now();
  ui.w.Date.now = () => now + 60000;
  await ui.click('#content [data-action="back-folders"]', () => row(ui, "music"));
  await openAlbum(ui, "music");
  await until(() => glyphs(ui)[0] === "");
  assert.deepEqual(itemsOf(headMenu(ui, "Album actions")), ["Download"]);
});

test("when a later batch fails, the tracks already queued still show their glyph", async (t) => {
  const many = Array.from({ length: 1001 }, (_, index) => ({ path: `Various/Big Box/${String(index).padStart(4, "0")}.mp3`, hash: index.toString(16).padStart(64, "0"), title: `Track ${index}`, artist: "Various", album: "Big Box", track: index + 1, duration: 60 }));
  const musicDownloads = { rows: [], fail: (body) => body.paths.length === 1 };
  const ui = await boot(t, { status: replicaStatus({ aud: "stream" }), musicDownloads, library: many });
  await openAlbum(ui, "music");
  await until(() => headMenu(ui, "Album actions"));
  ui.$("#content .music-tracks").dataset.stale = "1";
  headMenu(ui, "Album actions").querySelector('[data-action="music-download-all"]').click();
  await until(() => ui.idle() && !ui.$("#content .music-tracks")?.dataset.stale && glyphs(ui)[0] === "Waiting");
  assert.equal(ui.posts.filter(([path]) => path === "/v1/music/download").length, 2);
  assert.deepEqual(itemsOf(headMenu(ui, "Album actions")), ["Download", "Cancel download"]);
});

test("a Movies & TV library kept as a folder lists in its kind, and View folder opens its files with Open in Finder", async (t) => {
  const status = replicaStatus();
  status.volumes = [{ id: "vid", name: "videos", video: true, selected: true, path: "/Users/javi/Arca/videos", ...counted, sync: { state: "synced" } }];
  const ui = await boot(t, { status });
  await until(() => row(ui, "videos"));
  assert.ok(section(ui, "Movies & TV").contains(row(ui, "videos")));
  assert.doesNotMatch(row(ui, "videos").textContent, /Streams from hub|Kept on this device/);
  await ui.click(row(ui, "videos"), () => ui.$('#content [data-action="video-mode"]'));
  assert.equal(ui.$('#content [data-action="video-mode"]').textContent, "View folder");
  await ui.click('#content [data-action="video-mode"]', () => /local/.test(ui.$("#content .detail-title p")?.textContent || ""));
  assert.equal(ui.$("#content .detail-title p").textContent, "1,284 files · 9.6 GB local", "View folder switches to its files as for Audio");
  assert.equal(ui.$('#content [data-action="open"]').textContent, "Open in Finder");
});

test("a Movies & TV library kept as a folder offers no per-title Download", async (t) => {
  const movie = sampleLibrary().movies[0];
  const status = replicaStatus();
  status.volumes = [{ id: "vid", name: "videos", video: true, selected: true, path: "/Users/javi/Arca/videos", ...counted, sync: { state: "synced" } }];
  const ui = await boot(t, { status });
  await until(() => row(ui, "videos"));
  await ui.click(row(ui, "videos"), () => ui.$(".video-page .music-card"));
  await ui.click(`[data-action="video-title"][data-id="${movie.id}"]`, () => ui.$(".video-backdrop h2"));
  const items = ui.$$(".video-backdrop .video-menu .menu-items button").map((el) => el.textContent);
  assert.ok(items.length, "the title still has its menu");
  assert.equal(items.some((text) => /Download|Remove from this device|Cancel download/.test(text)), false, "its files are already here");
});

test("with the hub away a streamed library's row reads Offline on the neutral tile and counts what still plays, and a kept one is unchanged", async (t) => {
  const status = { ...replicaStatus({ aud: "stream", vid: "stream", kep: "keep" }), hubUnavailable: true, downloaded: { vid: 2 } };
  const ui = await boot(t, { status });
  await until(() => row(ui, "videos"));
  assert.equal(row(ui, "videos").querySelector(".meta").textContent, "Offline · 2 downloads to watch");
  assert.equal(row(ui, "videos").querySelector(".tag").textContent, "Streaming", "offline keeps the tag");
  assert.ok(row(ui, "videos").querySelector(".tile").classList.contains("id"), "the neutral tile");
  assert.equal(row(ui, "music").querySelector(".meta").textContent, "Offline · Nothing downloaded");
  assert.match(row(ui, "videos").getAttribute("aria-label"), /Offline/);
  assert.doesNotMatch(row(ui, "films").textContent, /Offline/, "a kept library keeps its row");
  const online = await boot(t, { status: { ...status, hubUnavailable: false } });
  await until(() => row(online, "videos"));
  assert.equal(row(online, "videos").querySelector(".meta").textContent, "1,284 files · 9.6 GB");
  assert.equal(row(online, "videos").querySelector(".tile").classList.contains("id"), false);
});

test("with the hub away a kept library still deletes, as a local edit that syncs later, while a streamed one waits for the hub", async (t) => {
  const movie = sampleLibrary().movies[0];
  const kept = (volume) => ({ ...volume, selected: true, path: `/Users/javi/Arca/${volume.name}`, sync: { state: "synced" } });
  const away = (media, volumes) => ({ ...replicaStatus(media), hubUnavailable: true, volumes });
  const films = await boot(t, { status: away({}, [kept(catalog[2])]) });
  await until(() => row(films, "videos"));
  await films.click(row(films, "videos"), () => films.$(".video-page .music-card"));
  await films.click(`[data-action="video-title"][data-id="${movie.id}"]`, () => films.$(".video-backdrop h2"));
  const remove = films.$('.video-backdrop [data-action="video-delete"]');
  assert.equal(remove.getAttribute("aria-disabled"), null, "a kept title deletes offline");
  await films.click(remove, () => films.$("#dialog[open]"));
  await films.click("#submit-dialog", () => !films.$("#dialog[open]"));
  assert.ok(films.posts.some(([path, body]) => path === "/v1/video/delete" && body.path === movie.path));
  const songs = await boot(t, { status: away({}, [kept(catalog[0])]), answers: (path) => (path.startsWith("/v1/history?") ? { versions: [{ rev: 3 }] } : undefined) });
  await until(() => row(songs, "music"));
  await songs.click(row(songs, "music"), () => songs.$('#content [data-action="music-tab"][data-id="albums"]'));
  await songs.click('#content [data-action="music-tab"][data-id="albums"]', () => songs.$("#content .music-card"));
  await songs.click("#content .music-card", () => songs.$("#content .music-track:not(.music-track-head)"));
  const track = songs.$('#content .music-track:not(.music-track-head) [data-action="music-delete"]');
  assert.equal(track.getAttribute("aria-disabled"), null, "a kept track deletes offline");
  await songs.click(track, () => songs.$("#dialog[open]"));
  await songs.click("#submit-dialog", () => !songs.$("#dialog[open]"));
  assert.ok(songs.posts.some(([path, body]) => path === "/v1/delete-file" && body.volume === "aud" && body.rev === 3));
  const streamed = await boot(t, { status: away({ pod: "stream" }, []) });
  await until(() => row(streamed, "podcasts"));
  await streamed.click(row(streamed, "podcasts"), () => streamed.$('#content [data-action="music-tab"][data-id="albums"]'));
  await streamed.click('#content [data-action="music-tab"][data-id="albums"]', () => streamed.$("#content .music-card"));
  await streamed.click("#content .music-card", () => streamed.$("#content .music-track:not(.music-track-head)"));
  const hubTrack = streamed.$('#content .music-track:not(.music-track-head) [data-action="music-delete"]');
  assert.equal(hubTrack.getAttribute("aria-disabled"), "true", "a streamed track needs the hub");
  hubTrack.click();
  await until(() => streamed.idle());
  assert.equal(streamed.$("#dialog[open]"), null);
  assert.equal(streamed.posts.some(([path]) => path === "/v1/delete-file"), false);
});

test("with the hub away a streamed Audio library says what is downloaded and dims what is not, which still opens", async (t) => {
  const other = { path: "Art Blakey/Moanin/01 Moanin.mp3", hash: "c".repeat(64), title: "Moanin", artist: "Art Blakey", album: "Moanin", track: 1, duration: 570 };
  const musicDownloads = { rows: [{ path: tracks[0].path, hash: tracks[0].hash, size: 100, done: 100, state: "done", kind: "music" }] };
  const status = { ...replicaStatus({ aud: "stream" }), hubUnavailable: true, downloaded: { aud: 1 } };
  const ui = await boot(t, { status, musicDownloads, library: [...tracks, other] });
  await until(() => row(ui, "music"));
  await ui.click(row(ui, "music"), () => ui.$$("#content .music-artist-row").length === 2);
  assert.equal(ui.$(".detail-title p").textContent, "Offline · 1 track downloaded");
  assert.ok(ui.$(".detail-head .tile").classList.contains("id"));
  const away = (selector) => ui.$$(selector).map((el) => el.classList.contains("music-away"));
  await until(() => away("#content .music-artist-row").includes(true));
  assert.deepEqual(away("#content .music-artist-row"), [true, false], "Art Blakey has nothing here, Miles Davis has a track");
  assert.match(ui.$("#content .music-away").getAttribute("aria-label"), /^Art Blakey, 1 album · 1 track, not on this device$/);
  await ui.click('#content [data-action="music-tab"][data-id="albums"]', () => ui.$$("#content .music-card").length === 2);
  assert.deepEqual(ui.$$("#content .music-card").map((el) => [el.querySelector("strong").textContent, el.classList.contains("music-away")]), [["Kind of Blue", false], ["Moanin", true]]);
  await ui.click("#content .music-card:not(.music-away)", () => ui.$$("#content .music-track:not(.music-track-head)").length === 2);
  assert.deepEqual(away("#content .music-track:not(.music-track-head)"), [false, true]);
  await ui.click('#content [data-action="music-crumb"][data-id="0"]', () => ui.$('#content [data-action="music-tab"][data-id="albums"]'));
  await ui.click('#content [data-action="music-tab"][data-id="albums"]', () => ui.$("#content .music-card.music-away"));
  await ui.click("#content .music-card.music-away", () => /Moanin/.test(ui.$("#content .music-track:not(.music-track-head)")?.textContent || ""));
  const web = await boot(t, { status, web: true, library: [...tracks, other] });
  await until(() => row(web, "music"));
  await web.click(row(web, "music"), () => web.$$("#content .music-artist-row").length === 2);
  assert.equal(web.$(".detail-title p").textContent, "Offline · 1 track downloaded");
  assert.equal(web.$("#content .music-away"), null, "a browser cannot tell which tracks the computer holds, so it dims none");
  const copy = { ...catalog[0], selected: 1, path: "/Users/javi/Arca/music", sync: { state: "synced" } };
  for (const [name, value] of [
    ["kept, hub away", { ...replicaStatus({ aud: "keep" }), hubUnavailable: true, volumes: [copy] }],
    ["streamed, hub here", replicaStatus({ aud: "stream" })],
  ]) {
    const usual = await boot(t, { status: value, musicDownloads, library: [...tracks, other] });
    await until(() => row(usual, "music"));
    await usual.click(row(usual, "music"), () => usual.$$("#content .music-artist-row").length === 2);
    assert.match(usual.$(".detail-title p").textContent, /^3 tracks/, name);
    assert.equal(usual.$("#content .music-away"), null);
  }
});

test("with the hub away a streamed Movies & TV library shows only its finished downloads, and returns to the full library when the hub answers", async (t) => {
  const library = sampleLibrary();
  const movie = library.movies[0];
  const done = [{ id: movie.id, path: movie.path, hash: movie.hash, size: 10, done: 10, state: "done" }];
  const status = { ...replicaStatus({ vid: "stream" }), hubUnavailable: true, downloaded: { vid: 1 } };
  const ui = await boot(t, { status, downloads: done });
  await until(() => row(ui, "videos"));
  await ui.click(row(ui, "videos"), () => ui.$(".video-page .music-card"));
  assert.equal(ui.$(".detail-title p").textContent, "Offline · 1 download to watch");
  assert.equal(ui.$(".video-page .music-caption"), null, "nothing under the header can push the posters");
  assert.equal(ui.$("#library-status").textContent, "Offline · 1 download to watch");
  assert.deepEqual(ui.$$(".video-page .music-card strong").map((el) => el.textContent), [movie.title]);
  assert.equal(ui.$(".video-page .segmented"), null, "no tabs or sort");
  assert.ok(ui.$(".detail-head .tile").classList.contains("id"));
  ui.w.dispatchEvent(new ui.w.Event("online"));
  await until(() => ui.idle());
  assert.equal(ui.$(".detail-title p").textContent, "Offline · 1 download to watch", "a repaint keeps the offline line");
  const empty = await boot(t, { status: { ...status, downloaded: {} } });
  await until(() => row(empty, "videos"));
  await empty.click(row(empty, "videos"), () => empty.$(".video-page .empty"));
  assert.match(empty.$(".video-page .empty").textContent, /Nothing downloaded/);
  const kept = await boot(t, { status: { ...replicaStatus({ vid: "keep" }), hubUnavailable: true }, downloads: done });
  await until(() => row(kept, "videos"));
  await kept.click(row(kept, "videos"), () => kept.$(".video-page .music-card"));
  assert.doesNotMatch(kept.$(".detail-title p").textContent, /Offline/, "a kept library plays everything offline and keeps its usual line");
  assert.ok(kept.$$(".video-page .music-card").length > 1);
  const online = await boot(t, { status: { ...status, hubUnavailable: false }, downloads: done });
  await until(() => row(online, "videos"));
  await online.click(row(online, "videos"), () => online.$(".video-page .music-card"));
  assert.ok(online.$(".video-page .segmented"), "the tabs are back");
  assert.ok(online.$$(".video-page .music-card").length > 1, "the whole library is back");
});

const failure = (message, status) => Promise.reject(Object.assign(new Error(message), { status }));
const hubRow = (ui) => ui.$$("#content .device-row").find((el) => el.querySelector(".tag.hub"));

test("the hub row offers Change address…, which saves the new address through the daemon and reports its refusals", async (t) => {
  let refuse = true;
  const ui = await boot(t, {
    status: { ...replicaStatus(), hubUnavailable: true },
    route: "#/settings",
    answers: (path) =>
      path === "/v1/hub-url" ? (refuse ? failure("That address belongs to a different hub. Use replacement-hub recovery to switch existing folders.", 409) : { relocated: true, url: "http://helios:17831", name: "Casa" }) : undefined,
  });
  await until(() => hubRow(ui));
  const change = hubRow(ui).querySelector('[data-action="change-hub-address"]');
  assert.ok(change, "Change address… sits on the hub row");
  assert.equal(change.hasAttribute("aria-disabled"), false, "available while the hub is away");
  assert.equal(hubRow(ui).querySelector('[data-action="disconnect-hub"]').hasAttribute("aria-disabled"), false, "Disconnect… too");
  await ui.click(change, () => ui.$("#dialog").open);
  assert.equal(ui.$('#dialog [name="url"]').value, "http://casa");
  ui.$('#dialog [name="url"]').value = "http://helios:17831/";
  ui.$("#submit-dialog").click();
  await until(() => !ui.$("#dialog-error").hidden);
  assert.match(ui.$("#dialog-error").textContent, /different hub/);
  assert.ok(ui.$("#dialog").open, "a refusal keeps the dialog open");
  refuse = false;
  ui.$("#submit-dialog").click();
  await until(() => !ui.$("#dialog").open);
  assert.deepEqual(ui.posts.filter(([path]) => path === "/v1/hub-url").at(-1), ["/v1/hub-url", { url: "http://helios:17831", confirmed: true }]);
  await until(() => /Hub address changed\. Syncing with Casa\./.test(ui.$("#notice").textContent));
});

test("a hidden window does not poll for status, and showing it again asks once", async (t) => {
  const ui = await boot(t, { status: replicaStatus() });
  const status = () => ui.routes.filter((route) => route === "/v1/status").length;
  await until(() => status() >= 1 && ui.idle());
  await new Promise((resolve) => setTimeout(resolve, 60));
  const polls = ui.intervals.filter(([callback, ms]) => ms === 5000 && /windowShown/.test(String(callback)));
  assert.equal(polls.length, 1);
  const tick = polls[0][0];
  let state = "visible";
  Object.defineProperty(ui.w.document, "visibilityState", { configurable: true, get: () => state });
  let before = status();
  await tick();
  assert.equal(status(), before + 1, "a shown window polls every five seconds");

  ui.shown = async () => false;
  await tick();
  assert.equal(status(), before + 1, "a window hidden to the tray whose page still reads visible asks nothing");
  ui.shown = async () => {
    throw new Error("no window");
  };
  await tick();
  assert.equal(status(), before + 2, "an unknown visibility polls");
  ui.shown = async () => true;

  state = "hidden";
  before = status();
  ui.w.document.dispatchEvent(new ui.w.Event("visibilitychange"));
  await tick();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(status(), before, "a hidden page asks nothing");
  state = "visible";
  ui.w.document.dispatchEvent(new ui.w.Event("visibilitychange"));
  await until(() => status() === before + 1);
});

test("Connect to hub… shows why an address could not be reached and keeps the dialog open", async (t) => {
  const sentence = "Could not reach a hub at http://casa:17831. Check the address and that the hub is running.";
  const ui = await boot(t, {
    status: { ...replicaStatus(), hub: null, hubId: null, hubName: null, phase: "unlinked", volumes: [] },
    answers: (path) => (path === "/v1/connect" ? failure(sentence, 503) : undefined),
  });
  await until(() => ui.$('[data-action="connect"]'));
  await ui.click(ui.$('[data-action="connect"]'), () => ui.$("#dialog").open);
  ui.$('#dialog [name="url"]').value = "http://casa:17831";
  [..."123456"].forEach((digit, i) => (ui.$(`#dialog [data-code="pair"][data-digit="${i}"]`).value = digit));
  ui.$("#submit-dialog").click();
  await until(() => !ui.$("#dialog-error").hidden);
  assert.equal(ui.$("#dialog-error .notice-content p").textContent, sentence, "the reason is the visible line, not hidden under Details");
  assert.equal(ui.$("#dialog-error details"), null);
  assert.ok(ui.$("#dialog").open, "the address and the code stay for another try");
  assert.equal(ui.$('#dialog [name="url"]').value, "http://casa:17831");
  assert.deepEqual(ui.posts.find(([path]) => path === "/v1/connect")[1], { url: "http://casa:17831", code: "123456", reconcile: false });
});

test("Disconnect… with the hub away, or when the hub does not answer, offers Disconnect anyway, which keeps local files", async (t) => {
  const away = await boot(t, { status: { ...replicaStatus(), hubUnavailable: true }, route: "#/settings" });
  await until(() => hubRow(away));
  await away.click(hubRow(away).querySelector('[data-action="disconnect-hub"]'), () => away.$("#dialog").open);
  assert.equal(away.$("#submit-dialog").textContent, "Disconnect anyway");
  assert.match(away.$("#dialog-content").textContent, /cannot be reached/);
  away.$("#submit-dialog").click();
  await until(() => away.posts.some(([path]) => path === "/v1/disconnect"));
  assert.deepEqual(away.posts.find(([path]) => path === "/v1/disconnect"), ["/v1/disconnect", { confirmed: true, force: true }]);
  const silent = await boot(t, {
    status: replicaStatus(),
    route: "#/settings",
    answers: (path, body) => (path === "/v1/disconnect" && !body.force ? failure("Could not disconnect from the hub. Check the connection and retry to complete disconnection.", 503) : undefined),
  });
  await until(() => hubRow(silent));
  await silent.click(hubRow(silent).querySelector('[data-action="disconnect-hub"]'), () => silent.$("#dialog").open);
  assert.equal(silent.$("#submit-dialog").textContent, "Disconnect");
  silent.$("#submit-dialog").click();
  await until(() => silent.$("#dialog").open && silent.$("#submit-dialog").textContent === "Disconnect anyway");
  silent.$("#submit-dialog").click();
  await until(() => silent.posts.some(([path, body]) => path === "/v1/disconnect" && body.force));
});
