import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { JSDOM } from "jsdom";
import { init } from "../packages/daemon/storage.js";
import { start } from "../packages/daemon/server.js";
import { savePosition } from "../packages/daemon/audio-positions.js";
import {
  artistGroups,
  artistLetter,
  audioPositionSignature,
  buildLibrary,
  formatDuration,
  nextRepeat,
  playedItems,
  rememberPlayed,
  shuffleOrder,
} from "../apps/desktop/src/music-library.js";
import { artistLetter as phoneLetter, buildLibrary as buildPhoneLibrary } from "../apps/mobile/src/music-library.js";

const source = (name) =>
  fs.readFileSync(new URL(`../apps/desktop/src/${name}`, import.meta.url), "utf8");
const html = source("index.html");
const script = [
  source("gallery-timeline-layout.js").replace(/export /g, ""),
  source("photo-zoom.js").replace(/export /g, ""),
  source("file-icons.js").replace(/export /g, ""),
  source("music-library.js").replace(/export /g, ""),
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

const COVER = "a".repeat(64);
const track = (path, tags = {}) => ({
  path,
  hash: `hash-${path}`,
  size: 1000,
  title: null,
  artist: null,
  albumArtist: null,
  album: null,
  track: null,
  disc: null,
  year: null,
  genre: null,
  duration: null,
  codec: null,
  cover: null,
  added: null,
  ...tags,
});
const TRACKS = [
  track("Miles Davis/Kind of Blue/02 Freddie Freeloader.mp3", { title: "Freddie Freeloader", artist: "Miles Davis", albumArtist: "Miles Davis", album: "Kind of Blue", track: 2, year: 1959, duration: 586, cover: COVER, added: "2026-01-01T00:00:00.000Z" }),
  track("Miles Davis/Kind of Blue/01 So What.mp3", { title: "So What", artist: "Miles Davis", albumArtist: "Miles Davis", album: "Kind of Blue", track: 1, year: 1959, duration: 562, cover: COVER, added: "2026-01-01T00:00:00.000Z" }),
  track("Coltrane/Blue Train/01 Blue Train.flac", { title: "Blue Train", artist: "John Coltrane", album: "Blue Train", track: 1, duration: 643, added: "2026-03-01T00:00:00.000Z" }),
  track("Loose/untagged.ogg"),
];

async function open(t, { role = "hub", selected = true, folders = ["Music"], manualCovers = false, library = null, storageFails = false, web = false, others = [], positions = null } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "arca-desktop-music-"));
  init(home, { port: 0, name: "Casa" });
  const daemon = await start(home, { timer: false });
  const volumes = folders.map((name) => daemon.engine.store.addVolume(name));
  const plain = others.map((name) => daemon.engine.store.addVolume(name));
  for (const item of volumes) daemon.engine.music.mark(item.id);
  const volume = volumes[0];
  for (const row of positions?.(volume) || []) savePosition(daemon.engine.store, { id: daemon.engine.config.id, name: daemon.engine.config.name }, row);
  const dom = new JSDOM(html, {
    runScripts: "outside-only",
    url: `http://tauri.localhost/#/folders/${volume.id}`,
  });
  const pending = new Set();
  t.after(async () => {
    do {
      await Promise.allSettled([...pending]);
      await new Promise((resolve) => setImmediate(resolve));
    } while (pending.size);
    dom.window.close();
    await daemon.engine.music?.background;
    await daemon.close();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const w = dom.window;
  const ui = { patch: (value) => value, poll: null, timers: new Map(), observed: new Set(), listeners: {}, emitted: [], edits: [], answers: {} };
  w.setInterval = (callback, ms) => {
    if (ms === 5000) ui.poll = callback;
    if (ms === 30000) ui.audioPositionRefresh = callback;
    return 0;
  };
  const setTimer = w.setTimeout.bind(w);
  const clearTimer = w.clearTimeout.bind(w);
  let timerId = 0;
  w.setTimeout = (callback, ms, ...rest) => {
    if (ms !== 5000) return setTimer(callback, ms, ...rest);
    const id = `music-${++timerId}`;
    ui.timers.set(id, callback);
    return id;
  };
  w.clearTimeout = (id) => (ui.timers.has(id) ? ui.timers.delete(id) : clearTimer(id));
  const played = [];
  Object.defineProperty(w.HTMLMediaElement.prototype, "paused", {
    configurable: true,
    get() {
      return !this.playing;
    },
  });
  w.HTMLMediaElement.prototype.play = function () {
    this.playing = true;
    played.push(this.getAttribute("src"));
    this.dispatchEvent(new w.Event("play"));
    return Promise.resolve();
  };
  w.HTMLMediaElement.prototype.pause = function () {
    if (!this.playing) return;
    this.playing = false;
    this.dispatchEvent(new w.Event("pause"));
  };
  w.HTMLMediaElement.prototype.load = function () {};
  w.HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  w.HTMLDialogElement.prototype.close = function () {
    this.removeAttribute("open");
  };
  ui.metadata = 0;
  Object.defineProperty(w.navigator, "mediaSession", {
    configurable: true,
    value: { metadata: null, playbackState: "none", setActionHandler() {} },
  });
  w.MediaMetadata = class {
    constructor(value) {
      ui.metadata++;
      Object.assign(this, value);
    }
  };
  if (storageFails)
    for (const name of ["getItem", "setItem", "removeItem"])
      w.Storage.prototype[name] = () => {
        throw new w.DOMException("Storage is disabled", "SecurityError");
      };
  w.IntersectionObserver = class {
    constructor(callback) {
      this.callback = callback;
    }
    observe(target) {
      if (manualCovers) ui.observed.add([this, target]);
      else queueMicrotask(() => this.callback([{ isIntersecting: true, target }]));
    }
    unobserve() {}
    disconnect() {}
  };
  ui.reveal = () => {
    const items = [...ui.observed];
    ui.observed.clear();
    for (const [observer, target] of items) observer.callback([{ isIntersecting: true, target }]);
  };
  const routes = [];
  const status = () => {
    const value = daemon.engine.status();
    if (role === "hub") return ui.patch(value);
    return ui.patch({
      ...value,
      role: "replica",
      hub: "http://127.0.0.1:9",
      hubId: "hub-casa",
      hubName: "Casa",
      volumes: value.volumes.map((v) => ({ ...v, selected: selected ? 1 : 0 })),
    });
  };
  let tickets = 0;
  const invoke = async (command, args) => {
    if (command === "bootstrap") return { setup: false, status: status() };
    if (command !== "api") return {};
    routes.push(args.route);
    for (const [prefix, answer] of Object.entries(ui.answers))
      if (args.route.startsWith(prefix)) return answer(new URLSearchParams(args.route.split("?")[1] || ""), args);
    if (args.route === "/v1/status") {
      if (ui.expired) throw Object.assign(new Error("Unauthorized"), { status: 401 });
      return status();
    }
    if (args.route.startsWith("/v1/music/library?")) {
      const query = new URLSearchParams(args.route.split("?")[1]);
      return library ? library(query.get("volume")) : { version: "v1", indexing: false, tracks: TRACKS };
    }
    if (args.route === "/v1/music/playlist") {
      ui.edits.push(args.body);
      return { path: (args.body.action === "rename" && ui.renamedTo) || args.body.path || `Playlists/${args.body.name}.m3u8`, hash: "edited" };
    }
    if (args.route.startsWith("/v1/music/cover?"))
      return { data: `data:image/jpeg;base64,${new URLSearchParams(args.route.split("?")[1]).get("key").slice(0, 4)}` };
    if (args.route.startsWith("/v1/music/playback?")) {
      const query = new URLSearchParams(args.route.split("?")[1]);
      return { url: `http://127.0.0.1:1/v1/music/media?ticket=${encodeURIComponent(query.get("path"))}${tickets++ ? `&n=${tickets}` : ""}` };
    }
    const response = await fetch(`http://127.0.0.1:${daemon.port}${args.route}`, {
      method: args.method,
      ...(args.body ? { body: JSON.stringify(args.body) } : {}),
      headers: { authorization: `Bearer ${daemon.engine.config.adminToken}` },
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error);
    return data;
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
    w.fetch = (route, init = {}) =>
      track(
        invoke("api", {
          route,
          method: init.method || "GET",
          body: init.body ? JSON.parse(init.body) : null,
        }).then(
          (data) => new Response(JSON.stringify(data), { status: 200 }),
          (error) => new Response(JSON.stringify({ error: error.message }), { status: error.status || 500 }),
        ),
      );
  else
    w.__TAURI__ = {
      core: { invoke: (...args) => track(invoke(...args)) },
      event: {
        listen: async (name, handler) => {
          ui.listeners[name] = handler;
          return () => {};
        },
        emit: async (name, payload) => {
          ui.emitted.push([name, payload]);
        },
      },
    };
  ui.command = (command) => ui.listeners["music-command"]?.({ payload: { command } });
  w.eval(`(async()=>{${script}\n})()`);
  const $ = (selector) => w.document.querySelector(selector);
  const $$ = (selector) => [...w.document.querySelectorAll(selector)];
  const idle = () => w.document.body.getAttribute("aria-busy") !== "true";
  const text = (selector) => $(selector)?.textContent.trim();
  const tabs = () => $$('.music-page .segmented[aria-label="Library"] button').map((el) => el.textContent.trim());
  const cards = () => $$(".music-page .music-card strong").map((el) => el.textContent);
  const artists = () => $$(".music-page .music-artist-row strong").map((el) => el.textContent);
  const click = async (selector, ready) => {
    $(selector).click();
    await until(() => ready() && idle());
  };
  const crumbs = () => $$("#content .music-trail :is(button, [aria-current])").map((el) => el.textContent.trim());
  const up = (label, ready) => {
    const crumb = $$("#content .music-trail button").find((el) => el.textContent.trim() === label);
    crumb.click();
    return until(() => ready() && idle());
  };
  return Object.assign(ui, { w, daemon, volume, volumes, plain, routes, played, status, $, $$, idle, text, tabs, cards, artists, click, crumbs, up });
}

test("music grouping matches the phone: album keys, untagged names, sort orders and recent additions", () => {
  const library = buildLibrary({
    tracks: [
      ...TRACKS,
      track("Comp/One.mp3", { title: "One", artist: "A", album: "Comp", added: "2026-02-01T00:00:00.000Z" }),
      track("Comp/Two.mp3", { title: "Two", artist: "B", album: "Comp" }),
      track("Disc/CD2/01 Late.mp3", { title: "Late", artist: "C", albumArtist: "C", album: "Disc", disc: 2, track: 1 }),
      track("Disc/CD1/02 Early.mp3", { title: "Early", artist: "C", albumArtist: "C", album: "Disc", disc: 1, track: 2 }),
    ],
  });
  assert.deepEqual(library.albumList.map((album) => album.title), ["Blue Train", "Comp", "Disc", "Kind of Blue", "Loose"]);
  const blue = library.albums.get(library.albumList[3].id);
  assert.deepEqual(blue.tracks.map((item) => item.title), ["So What", "Freddie Freeloader"]);
  assert.equal(blue.artist, "Miles Davis");
  assert.equal(blue.year, 1959);
  assert.equal(blue.duration, 1148);
  assert.equal(blue.cover, COVER);
  assert.equal(library.albumList[1].artist, "Various artists");
  assert.deepEqual(library.albumList[2].tracks.map((item) => item.title), ["Early", "Late"]);
  const loose = library.albumList[4];
  assert.equal(loose.tracks[0].title, "untagged");
  assert.equal(loose.artist, "Unknown artist");
  assert.deepEqual(library.artists.map((artist) => artist.name), ["C", "John Coltrane", "Miles Davis", "Unknown artist", "Various artists"]);
  assert.deepEqual(library.playlists, []);
  assert.deepEqual(library.recent.map((album) => album.title), ["Blue Train", "Comp", "Kind of Blue"]);
  assert.equal(formatDuration(3723), "1:02:03");
  assert.equal(formatDuration(562), "9:22");
  assert.equal(formatDuration(0), "");
  assert.deepEqual(["off", "all", "one"].map(nextRepeat), ["all", "one", "off"]);
  const order = shuffleOrder(5, 3, () => 0);
  assert.equal(order[0], 3);
  assert.deepEqual([...order].sort(), [0, 1, 2, 3, 4]);
  let history = [];
  for (let i = 0; i < 25; i++) history = rememberPlayed(history, { kind: "album", id: `a${i}` });
  history = rememberPlayed(history, { kind: "album", id: "a10" });
  assert.equal(history.length, 20);
  assert.equal(history[0].id, "a10");
  assert.equal(history.filter((entry) => entry.id === "a10").length, 1);
  assert.deepEqual(
    playedItems(library, [{ kind: "playlist", id: "Lists/z.m3u" }, { kind: "album", id: "gone" }, { kind: "album", id: blue.id }]).map(({ kind, item }) => [kind, item.title]),
    [["album", "Kind of Blue"]],
    "only albums and playlists still in the library are listed",
  );
});

test("a music folder opens on its Artists tab; Albums is a grid; Recent falls back to recent additions, then lists what this device played", async (t) => {
  const ui = await open(t);
  const { $, $$, w } = ui;
  await until(() => $(".music-page .music-artist-row") && ui.idle());
  assert.deepEqual(ui.tabs(), ["Artists", "Albums", "Recent"]);
  assert.equal($('.music-page .segmented button[aria-pressed="true"]').textContent.trim(), "Artists");
  assert.deepEqual(ui.artists(), ["John Coltrane", "Miles Davis", "Unknown artist"]);
  await ui.click('[data-action="music-tab"][data-id="albums"]', () => ui.cards().length === 3 && ui.cards()[0] === "Blue Train");
  assert.deepEqual(ui.cards(), ["Blue Train", "Kind of Blue", "Loose"]);
  assert.match(ui.text(".detail-title p"), /^4 tracks · 3 albums · /);
  assert.equal(ui.text('.heading-actions [data-action="music-mode"]'), "View folder");
  assert.ok($('.heading-actions [data-action="music-mode"]').classList.contains("secondary"), "leaving the library is never the screen's primary");
  assert.equal($(".heading-actions .primary"), null, "the header holds no primary button");
  assert.ok($(".heading-actions .folder-actions-menu"), "the hub keeps its Folder actions menu");
  assert.equal($(".music-page input"), null, "the library has no search field");
  await until(() => $(".music-card .music-cover img"));
  assert.equal($(".music-card .music-cover img").getAttribute("src"), "data:image/jpeg;base64,aaaa");
  assert.ok(ui.routes.some((route) => route.startsWith("/v1/music/cover?") && route.includes(`key=${COVER}`) && route.endsWith("size=small")));

  await ui.click('[data-action="music-tab"][data-id="recent"]', () => $(".music-caption"));
  assert.match(ui.text(".music-caption"), /^Recently added/);
  assert.deepEqual(ui.cards(), ["Blue Train", "Kind of Blue"]);

  await ui.click('[data-action="music-tab"][data-id="albums"]', () => ui.cards().length === 3);
  await ui.click('.music-card[data-action="music-album"]:nth-child(2)', () => $(".music-head"));
  assert.equal(ui.text(".music-head h2"), "Kind of Blue");
  assert.equal(ui.text(".music-head-info p"), "Miles Davis · 1959 · 2 tracks · 19:08");
  assert.deepEqual(ui.crumbs(), ["Folders", "Music", "Kind of Blue"]);
  assert.deepEqual($$(".music-head .heading-actions button:not(.favorite-star)").map((el) => el.textContent.trim()), ["Play", "Shuffle"]);
  const rows = () => $$(".music-tracks .music-track[data-path]");
  assert.deepEqual(
    rows().map((row) => [...row.querySelector(".music-track-play").children].filter((el) => el.className !== "music-track-playing").map((el) => el.textContent.trim())),
    [["1", "So What", "Miles Davis", "9:22"], ["2", "Freddie Freeloader", "Miles Davis", "9:46"]],
  );
  assert.ok(!$(".music-tracks").classList.contains("music-with-album"), "an album's table keeps its four columns");
  assert.equal($("#music-player").hidden, true);

  rows()[1].querySelector(".music-track-play").click();
  await until(() => !$("#music-player").hidden && ui.played.length === 1 && ui.idle());
  assert.equal(ui.played[0], `http://127.0.0.1:1/v1/music/media?ticket=${encodeURIComponent("Miles Davis/Kind of Blue/02 Freddie Freeloader.mp3")}`);
  assert.ok(ui.routes.some((route) => route.startsWith("/v1/music/playback?") && route.includes("hash=hash-Miles")));
  assert.deepEqual(rows().map((row) => row.classList.contains("playing")), [false, true]);
  assert.equal(rows()[1].getAttribute("aria-current"), "true");
  assert.equal(ui.text(".music-player-track strong"), "Freddie Freeloader");
  assert.equal(ui.text(".music-player-track p"), "Miles Davis · Kind of Blue");
  assert.deepEqual(
    $$("#music-player .music-player-controls button").map((el) => el.getAttribute("aria-label")),
    ["Shuffle", "Previous", "Pause", "Next", "Repeat"],
  );
  assert.equal($('#music-player [data-player="next"]').disabled, true, "the last track has no next without repeat");
  assert.equal($('#music-player input[aria-label="Seek"]').type, "range");
  assert.equal($('#music-player input[aria-label="Volume"]').type, "range");
  assert.equal(ui.text('[data-music-time="total"]'), "9:46");
  const audio = $("audio");
  audio.currentTime = 65;
  audio.dispatchEvent(new w.Event("timeupdate"));
  assert.equal(ui.text('[data-music-time="elapsed"]'), "1:05");

  $('#music-player [data-player="repeat"]').click();
  assert.equal($('#music-player [data-player="repeat"]').getAttribute("aria-label"), "Repeat all");
  assert.equal($('#music-player [data-player="repeat"]').getAttribute("aria-pressed"), "true");
  $('#music-player [data-player="next"]').click();
  await until(() => ui.played.length === 2 && ui.idle());
  assert.equal(ui.text(".music-player-track strong"), "So What", "repeat all wraps to the first track");
  assert.deepEqual(rows().map((row) => row.classList.contains("playing")), [true, false]);
  $('#music-player [data-player="toggle"]').click();
  assert.equal(audio.paused, true);
  assert.equal($('#music-player [data-player="toggle"]').getAttribute("aria-label"), "Play");

  await ui.up("Music", () => ui.cards().length === 3);
  await ui.click('[data-action="music-tab"][data-id="recent"]', () => ui.tabs().length && $('.music-page .segmented button[aria-pressed="true"]').textContent.trim() === "Recent");
  assert.equal($(".music-caption"), null);
  assert.deepEqual(ui.cards(), ["Kind of Blue"]);
  const saved = JSON.parse(w.localStorage.getItem(`arca-music-recent:${ui.status().id}:${ui.volume.id}`));
  assert.deepEqual(saved.map((entry) => entry.kind), ["album"]);
  assert.ok(!ui.routes.some((route) => /recent/i.test(route) && route.startsWith("/v1/music")), "the history never reaches the hub");

  await ui.click('[data-action="back-folders"]', () => $(".folder-card"));
  assert.equal($("#music-mini").hidden, false, "the player survives navigation in the sidebar");
  assert.equal(ui.text(".music-player-track strong"), "So What");
  $('[data-view="devices"]').click();
  await until(() => $('[data-view="devices"]').classList.contains("active") && ui.idle());
  assert.equal($("#music-mini").hidden, false);
});

test("Artists open the artist's albums and then the album, and an album plays shuffled; Recent skips older playlist entries", async (t) => {
  const ui = await open(t);
  const { $, $$, w } = ui;
  await until(() => $(".music-page .music-artist-row") && ui.idle());
  assert.deepEqual(ui.artists(), ["John Coltrane", "Miles Davis", "Unknown artist"]);
  assert.deepEqual($$(".music-artist-row > span:nth-child(2) > span").map((el) => el.textContent), ["1 album · 1 track", "1 album · 2 tracks", "1 album · 1 track"]);
  await ui.click('.music-artist-row[data-id*="miles davis"]', () => $('.music-head [data-action="music-shuffle-artist"]'));
  assert.equal(ui.text(".music-head h2"), "Miles Davis");
  assert.equal(ui.text(".music-head-info p"), "1 album · 2 tracks");
  assert.deepEqual(ui.crumbs(), ["Folders", "Music", "Miles Davis"]);
  assert.deepEqual([...$(".music-head > .music-cover").classList].filter((name) => name !== "has-cover"), ["music-cover", "large"]);
  assert.deepEqual(ui.cards(), ["Kind of Blue"]);
  await ui.click('.music-card[data-action="music-album"]', () => $('.music-head [data-action="music-play"]'));
  assert.deepEqual(ui.crumbs(), ["Folders", "Music", "Miles Davis", "Kind of Blue"]);
  await ui.up("Miles Davis", () => $('.music-head [data-action="music-shuffle-artist"]'));
  await ui.up("Music", () => $(".music-artist-row") && !$(".music-head"));

  await ui.click('.music-artist-row[data-id*="miles davis"]', () => $('.music-head [data-action="music-shuffle-artist"]'));
  await ui.click('.music-card[data-action="music-album"]', () => $('.music-head [data-action="music-play"]'));
  w.Math.random = () => 0.99;
  $('[data-action="music-shuffle"]').click();
  await until(() => ui.played.length === 1 && ui.idle());
  assert.equal(ui.text(".music-player-track strong"), "Freddie Freeloader", "Shuffle starts from a random track of the album");
  assert.equal($('#music-player [data-player="shuffle"]').getAttribute("aria-pressed"), "true");
  const primary = () => $(".music-head .heading-actions .primary");
  const headButton = primary();
  await until(() => primary().textContent.trim() === "Pause");
  assert.equal(primary().dataset.action, "music-toggle", "while the album plays its Play button pauses it");
  assert.equal(primary(), headButton, "and is patched in place, so keyboard focus stays");
  $("audio").pause();
  await until(() => primary().textContent.trim() === "Play" && primary().dataset.action === "music-toggle");
  assert.equal(primary(), headButton, "a paused album's Play resumes the loaded track instead of restarting the album");
  const key = `arca-music-recent:${ui.status().id}:${ui.volume.id}`;
  const saved = JSON.parse(w.localStorage.getItem(key));
  assert.deepEqual(saved.map((entry) => entry.kind), ["album"]);
  w.localStorage.setItem(key, JSON.stringify([{ kind: "playlist", id: "Lists/road.m3u8" }, ...saved]));
  await ui.up("Music", () => $(".music-artist-row"));
  await ui.click('[data-action="music-tab"][data-id="recent"]', () => ui.cards().length === 1 && !$(".music-caption"));
  assert.deepEqual(ui.cards(), ["Kind of Blue"]);
});

test("View folder switches to Files and Recent with stats and the side column, and Library returns", async (t) => {
  const ui = await open(t);
  const { $ } = ui;
  await until(() => $(".music-page .music-artist-row") && ui.idle());
  await ui.click('[data-action="music-mode"]', () => $(".folder-stats") && $(".detail-side"));
  assert.equal($(".music-page"), null);
  assert.ok($('.segmented[aria-label="Folder content"]'));
  assert.equal(ui.text('.heading-actions [data-action="music-mode"]'), "Library");
  assert.ok($(".heading-actions .folder-actions-menu"));
  await ui.click('[data-action="music-mode"]', () => $(".music-page .music-artist-row"));
  assert.equal($('.music-page .segmented button[aria-pressed="true"]').textContent.trim(), "Artists");
  assert.equal(ui.text('.heading-actions [data-action="music-mode"]'), "View folder");
});

test("a desktop replica draws the same library without Folder actions and plays from its own daemon; an unselected folder stays files", async (t) => {
  const ui = await open(t, { role: "replica" });
  const { $ } = ui;
  await until(() => $(".music-page .music-artist-row") && ui.idle());
  assert.equal($(".folder-actions-menu"), null);
  assert.equal(ui.text('.heading-actions [data-action="music-mode"]'), "View folder");
  await ui.click('[data-action="music-tab"][data-id="albums"]', () => $('.music-card[data-action="music-album"]'));
  await ui.click('.music-card[data-action="music-album"]:nth-child(2)', () => $(".music-head"));
  $('[data-action="music-play"]').click();
  await until(() => ui.played.length === 1 && ui.idle());
  assert.equal(ui.text(".music-player-track strong"), "So What");
  assert.ok(ui.routes.some((route) => route.startsWith("/v1/music/playback?")));
  const saved = ui.w.localStorage.getItem(`arca-music-recent:hub-casa:${ui.volume.id}`);
  assert.ok(saved, "a replica keys its history by hub and folder");

  const other = await open(t, { role: "replica", selected: false });
  await until(() => other.$(".folder-stats") && other.idle());
  assert.equal(other.$(".music-page"), null);
  assert.equal(other.$('[data-action="music-mode"]'), null);
});

async function playAlbum(ui, row = 0) {
  if (!ui.$('.music-card[data-action="music-album"]'))
    await ui.click('[data-action="music-tab"][data-id="albums"]', () => ui.$('.music-card[data-action="music-album"]'));
  await ui.click('.music-card[data-action="music-album"]:nth-child(2)', () => ui.$(".music-head"));
  const before = ui.played.length;
  ui.$$(".music-tracks .music-track[data-path] .music-track-play")[row].click();
  await until(() => ui.played.length === before + 1 && ui.idle());
}
const grid = (ui) => until(() => ui.$(".music-page .music-artist-row") && ui.idle());

test("desktop and phone group the same rows into the same albums, artists, track order and recent additions", () => {
  const rows = [
    ...TRACKS,
    track("Comp/One.mp3", { title: "One", artist: "A", album: "Comp", added: "2026-02-01T00:00:00.000Z" }),
    track("Comp/Two.mp3", { title: "Two", artist: "B", album: "Comp", added: "2026-02-03T00:00:00.000Z" }),
    track("Disc/CD2/01 Late.mp3", { title: "Late", artist: "C", albumArtist: "C", album: "Disc", disc: 2, track: 1 }),
    track("Disc/CD1/02 Early.mp3", { title: "Early", artist: "C", albumArtist: "C", album: "Disc", disc: 1, track: 2 }),
    track("Disc/CD1/01 First.mp3", { title: "First", artist: "C", albumArtist: "c ", album: "disc", disc: 1, track: 1 }),
    track("Series/Album 10/1.mp3", { title: "Ten", artist: "Ärzte", album: "Album 10", year: 2010, cover: "1".repeat(64), added: "2026-04-01T00:00:00.000Z" }),
    track("Series/Album 2/1.mp3", { title: "Two", artist: "ärzte", album: "Album 2", year: 2002, cover: "2".repeat(64) }),
    track("Digits/1.mp3", { title: "Changes", artist: "2Pac", album: "Hits" }),
    track("Same/X/1.mp3", { title: "X one", artist: "Zed", album: "Same" }),
    track("Same/Y/1.mp3", { title: "Y one", artist: "Amy", album: "Same" }),
    track("root.flac", { title: "Root" }),
    track("Untitled/b 2.mp3"),
    track("Untitled/b 10.mp3"),
  ];
  const raw = { tracks: rows };
  const desk = buildLibrary(raw);
  const phone = buildPhoneLibrary([
    { id: "music", library: raw, present: new Map(rows.map((row) => [row.path, row.hash])) },
  ]);
  const phoneTrack = (id) => phone.tracks.get(id);
  const phoneAlbums = phone.albumOrder.map((id) => phone.albums.get(id));
  assert.deepEqual(
    desk.albumList.map((album) => [album.title, album.artist, album.year, album.cover, album.duration]),
    phoneAlbums.map((album) => [album.title, album.artist, album.year, album.cover, album.duration]),
  );
  assert.deepEqual(
    desk.albumList.map((album) => album.tracks.map((item) => [item.path, item.title, item.artist])),
    phoneAlbums.map((album) => album.tracks.map((id) => [phoneTrack(id).path, phoneTrack(id).title, phoneTrack(id).artist])),
  );
  assert.deepEqual(
    desk.artists.map((artist) => [artist.letter, artist.name, artist.cover, artist.albums.map((album) => album.title)]),
    phone.artists.map((artist) => [artist.letter, artist.name, artist.cover, artist.albums.map((id) => phone.albums.get(id).title)]),
  );
  assert.equal(desk.artists.find((artist) => artist.letter === "A" && artist.albums.length === 2).cover, "1".repeat(64), "the newest album's cover");
  assert.equal(desk.artists.at(-1).name, "2Pac");
  assert.deepEqual(
    desk.recent.map((album) => album.title),
    phone.recent.map((id) => phone.albums.get(id).title),
  );
});

test("the player stops, empties and clears the media session when the hub changes or its folder is no longer a library", async (t) => {
  const ui = await open(t);
  const { $, w } = ui;
  await grid(ui);
  await playAlbum(ui);
  assert.equal($("#music-player").hidden, false);
  assert.equal(w.navigator.mediaSession.metadata.title, "So What");
  ui.patch = (value) => ({ ...value, hubId: "another-hub" });
  await ui.poll();
  await until(() => $("#music-player").hidden && ui.idle());
  assert.equal($("audio").getAttribute("src"), null);
  assert.equal($("audio").paused, true);
  assert.equal(w.navigator.mediaSession.metadata, null);
  assert.equal(w.navigator.mediaSession.playbackState, "none");

  ui.patch = (value) => value;
  await ui.poll();
  $(".music-tracks .music-track[data-path] .music-track-play").click();
  await until(() => ui.played.length === 2 && !$("#music-player").hidden && ui.idle());
  ui.patch = (value) => ({ ...value, volumes: value.volumes.map((v) => ({ ...v, music: false })) });
  await ui.poll();
  await until(() => $("#music-player").hidden && ui.idle());
  assert.equal($("audio").getAttribute("src"), null);
});

test("a hidden window that is playing still stops when its folder is no longer a library", async (t) => {
  const ui = await open(t);
  await grid(ui);
  await playAlbum(ui);
  Object.defineProperty(ui.w.document, "visibilityState", { configurable: true, get: () => "hidden" });
  ui.patch = (value) => ({ ...value, volumes: value.volumes.map((v) => ({ ...v, music: false })) });
  await ui.poll();
  await until(() => ui.$("#music-player").hidden && ui.idle());
  assert.equal(ui.$("audio").getAttribute("src"), null);
});

test("an expired desktop ticket is renewed once and playback resumes where it stopped; a second failure explains it", async (t) => {
  const ui = await open(t);
  const { $, w } = ui;
  await grid(ui);
  await playAlbum(ui);
  const audio = $("audio");
  Object.defineProperty(audio, "readyState", { configurable: true, get: () => 4 });
  audio.currentTime = 120;
  Object.defineProperty(audio, "error", { configurable: true, get: () => ({ code: 2 }) });
  audio.dispatchEvent(new w.Event("error"));
  await until(() => ui.played.length === 2 && ui.idle());
  assert.notEqual(ui.played[1], ui.played[0], "a new ticket");
  audio.currentTime = 0;
  audio.dispatchEvent(new w.Event("loadedmetadata"));
  assert.equal(audio.currentTime, 120);
  assert.equal($(".notice-card"), null);
  Object.defineProperty(audio, "error", { configurable: true, get: () => ({ code: 4 }) });
  audio.dispatchEvent(new w.Event("error"));
  await until(() => /format may not be supported/.test(ui.text("#notice") || "") && ui.idle());
  assert.equal(ui.played.length, 2);
  assert.equal($('#music-player [data-player="toggle"]').getAttribute("aria-label"), "Play");
});

test("Next, Previous and a finished track keep keyboard focus on the same player control", async (t) => {
  const ui = await open(t);
  const { $, w } = ui;
  await grid(ui);
  await playAlbum(ui);
  const next = $('#music-player [data-player="next"]');
  next.focus();
  next.click();
  await until(() => ui.played.length === 2 && ui.idle());
  assert.equal(ui.text(".music-player-track strong"), "Freddie Freeloader");
  assert.equal(w.document.activeElement, next);
  $('#music-player [data-player="repeat"]').click();
  const toggle = $('#music-player [data-player="toggle"]');
  toggle.focus();
  $("audio").dispatchEvent(new w.Event("ended"));
  await until(() => ui.played.length === 3 && ui.idle());
  assert.equal(ui.text(".music-player-track strong"), "So What");
  assert.equal(w.document.activeElement, toggle);
  const previous = $('#music-player [data-player="previous"]');
  previous.focus();
  previous.click();
  await until(() => ui.played.length === 4 && ui.idle());
  assert.equal(ui.text(".music-player-track strong"), "Freddie Freeloader", "Previous wraps with repeat all");
  assert.equal(w.document.activeElement, previous);
});

test("while the hub reads an audio library its header counts in place, and the albums never move", async (t) => {
  let answer = { version: "v1", indexing: true, tracks: TRACKS };
  const ui = await open(t, { library: () => answer });
  const { $ } = ui;
  const tick = async (ready) => {
    const [[id, run]] = [...ui.timers].slice(-1);
    ui.timers.delete(id);
    run();
    await until(() => ready() && ui.idle());
  };
  await until(() => $(".music-page .music-artist-row") && ui.idle());
  const line = $(".detail-title p");
  assert.equal(line.textContent, "Reading… 3 tracks so far");
  assert.equal($(".music-page .music-caption"), null);
  assert.equal($("#library-status").textContent, line.textContent);
  answer = { version: "v2", indexing: true, tracks: [...TRACKS, track("New/One.mp3", { artist: "New", album: "One" })] };
  await tick(() => $(".detail-title p").textContent === "Reading… 4 tracks so far");
  assert.equal($("#library-status").textContent, "Reading… 3 tracks so far", "each count is not read aloud");
  answer = { ...answer, version: "v3", indexing: false };
  await tick(() => /^\d+ tracks · \d+ albums/.test($(".detail-title p").textContent));
  assert.equal($("#library-status").textContent, $(".detail-title p").textContent, "the end of the reading is");
});

test("each indexing library keeps its own refresh timer, also after a failed refresh", async (t) => {
  let calls = 0;
  const ui = await open(t, {
    folders: ["Music", "Records"],
    library: () => {
      calls++;
      if (calls === 3) throw new Error("Hub unavailable");
      return { version: "v1", indexing: true, tracks: TRACKS };
    },
  });
  await grid(ui);
  assert.equal(ui.timers.size, 1);
  ui.w.location.hash = `#/folders/${ui.volumes[1].id}`;
  await until(() => ui.text(".detail-title h1") === "Records" && ui.$(".music-page .music-artist-row") && ui.idle());
  assert.equal(ui.timers.size, 2, "opening another indexing library keeps the first one's timer");
  const [[id, run]] = [...ui.timers].slice(-1);
  ui.timers.delete(id);
  run();
  await until(() => calls === 3 && ui.idle());
  await until(() => ui.timers.size === 2);
});

test("a library being indexed never groups unread tracks under Unknown artist", async (t) => {
  const unread = TRACKS.map((row) => track(row.path));
  let answer = { version: "v1", indexing: true, tracks: unread };
  const ui = await open(t, { library: () => answer });
  const refresh = async (ready) => {
    const [[id, run]] = [...ui.timers].slice(-1);
    ui.timers.delete(id);
    run();
    await until(() => ready() && ui.idle());
  };
  await until(() => /Reading this library/.test(ui.text("#content") || "") && ui.idle());
  assert.equal(ui.$(".music-page .music-artist-row"), null);
  assert.doesNotMatch(ui.text("#content"), /Unknown artist/);
  answer = { version: "v2", indexing: true, tracks: [TRACKS[0], ...unread.slice(1)] };
  await refresh(() => ui.artists().length);
  assert.deepEqual(ui.artists(), ["Miles Davis"], "only the tracks already read are listed");
  answer = { version: "v2", indexing: false, unchanged: true };
  await refresh(() => ui.artists().length === 2);
  assert.deepEqual(ui.artists(), ["Miles Davis", "Unknown artist"], "a track read without tags joins Unknown artist once indexing ends");
});

test("a refreshed library updates the queue: tracks keep their new hash and removed ones leave", async (t) => {
  let version = 1;
  const extra = track("Miles Davis/Kind of Blue/03 Blue in Green.mp3", { title: "Blue in Green", artist: "Miles Davis", albumArtist: "Miles Davis", album: "Kind of Blue", track: 3, duration: 337 });
  const ui = await open(t, {
    library: () =>
      version === 1
        ? { version: "v1", indexing: false, tracks: [...TRACKS, extra] }
        : {
            version: "v2",
            indexing: false,
            tracks: TRACKS.map((row) => (row.title === "Freddie Freeloader" ? { ...row, hash: "hash-retagged" } : row)),
          },
  });
  const { $ } = ui;
  await grid(ui);
  await playAlbum(ui);
  assert.equal($('#music-player [data-player="next"]').disabled, false);
  version = 2;
  await ui.click('[data-action="back-folders"]', () => $(".folder-card"));
  await ui.click('.folder-card[data-action="folder-detail"]', () => $(".music-page .music-artist-row"));
  await until(() => ui.routes.filter((route) => route.startsWith("/v1/music/library?")).length === 2 && ui.idle());
  $('#music-player [data-player="next"]').click();
  await until(() => ui.played.length === 2 && ui.idle());
  assert.match(ui.routes.filter((route) => route.startsWith("/v1/music/playback?")).at(-1), /hash=hash-retagged/);
  assert.equal($('#music-player [data-player="next"]').disabled, true, "the removed third track left the queue");
});

test("the library and player work when this browser refuses local storage", async (t) => {
  const ui = await open(t, { storageFails: true });
  const { $, w } = ui;
  await grid(ui);
  await ui.click('[data-action="music-tab"][data-id="recent"]', () => $(".music-caption"));
  await ui.click('[data-action="music-tab"][data-id="albums"]', () => ui.cards().length === 3);
  await playAlbum(ui);
  assert.equal($("#music-player").hidden, false);
  const level = $('#music-player [data-player="volume"]');
  level.value = "0.3";
  level.dispatchEvent(new w.Event("input", { bubbles: true }));
  assert.equal($("audio").volume, 0.3);
  await ui.up("Music", () => ui.cards().length === 3);
  await ui.click('[data-action="music-tab"][data-id="recent"]', () => $(".music-caption"));
});

test("only the playing track's cover rebuilds the media session metadata", async (t) => {
  const rows = TRACKS.map((row) => (row.title === "Blue Train" ? { ...row, cover: "b".repeat(64) } : row));
  const ui = await open(t, { manualCovers: true, library: () => ({ version: "v1", indexing: false, tracks: rows }) });
  await grid(ui);
  await playAlbum(ui);
  const built = ui.metadata;
  await ui.up("Music", () => ui.cards().length === 3);
  const before = ui.routes.length;
  ui.reveal();
  await until(() => ui.$$(".music-card .music-cover img").length === 2 && ui.idle());
  const covers = ui.routes.slice(before).filter((route) => route.startsWith("/v1/music/cover?"));
  assert.ok(covers.some((route) => route.includes("b".repeat(64))));
  assert.equal(ui.metadata - built, covers.filter((route) => route.includes(COVER)).length);
});

test("an erased or reset device stops the player when it returns to onboarding", async (t) => {
  const ui = await open(t);
  await grid(ui);
  await playAlbum(ui);
  ui.patch = (value) => ({ ...value, needsSetup: true });
  await ui.poll();
  await until(() => ui.$("#music-player").hidden);
  assert.equal(ui.$("audio").getAttribute("src"), null);
});

test("the web admin plays a session URL and stops the player when its session ends", async (t) => {
  const ui = await open(t, { web: true });
  await grid(ui);
  await playAlbum(ui);
  assert.match(ui.played[0], /^\/v1\/music\/media\?volume=/);
  assert.ok(!ui.routes.some((route) => route.startsWith("/v1/music/playback?")), "the browser needs no ticket");
  ui.expired = true;
  await ui.poll();
  await until(() => ui.$("#music-player").hidden);
  assert.equal(ui.$("audio").getAttribute("src"), null);
});

test("a renewed track that fails again before its metadata never seeks the next track, and an error while a ticket loads is ignored", async (t) => {
  const ui = await open(t);
  const { $, w } = ui;
  await grid(ui);
  await playAlbum(ui);
  const audio = $("audio");
  let ready = 4;
  Object.defineProperty(audio, "readyState", { configurable: true, get: () => ready });
  const fail = (code) => {
    Object.defineProperty(audio, "error", { configurable: true, get: () => ({ code }) });
    audio.dispatchEvent(new w.Event("error"));
  };
  audio.currentTime = 95;
  fail(2);
  await until(() => ui.played.length === 2 && ui.idle());
  ready = 0;
  audio.currentTime = 0;
  fail(2);
  await until(() => /interrupted/.test(ui.text("#notice") || "") && ui.idle());
  const tickets = () => ui.routes.filter((route) => route.startsWith("/v1/music/playback?")).length;
  const before = tickets();
  $('#music-player [data-player="next"]').click();
  fail(2);
  await until(() => ui.played.length === 3 && ui.idle());
  assert.equal(tickets(), before + 1, "an error from the previous source during the ticket wait renews nothing");
  assert.equal(ui.text(".music-player-track strong"), "Freddie Freeloader");
  audio.dispatchEvent(new w.Event("loadedmetadata"));
  assert.equal(audio.currentTime, 0, "the next track starts at the beginning");
});

test("a refreshed library updates the playing track's title and media session", async (t) => {
  let tagged = false;
  const ui = await open(t, {
    library: () => ({
      version: tagged ? "v2" : "v1",
      indexing: !tagged,
      tracks: TRACKS.map((row) => (row.title === "So What" && !tagged ? { ...row, title: null } : row)),
    }),
  });
  const { $, w } = ui;
  await grid(ui);
  await playAlbum(ui);
  assert.equal(ui.text(".music-player-track strong"), "01 So What");
  tagged = true;
  const [[id, run]] = [...ui.timers];
  ui.timers.delete(id);
  run();
  await until(() => ui.text(".music-player-track strong") === "So What" && ui.idle());
  assert.equal(w.navigator.mediaSession.metadata.title, "So What");
});

test("Play waits for a library read already in flight after the caches were cleared", async (t) => {
  let gate = null;
  const ui = await open(t, {
    library: () => gate?.promise || { version: "v1", indexing: true, tracks: TRACKS },
  });
  const { $ } = ui;
  await grid(ui);
  await playAlbum(ui);
  ui.patch = (value) => ({ ...value, hubId: "another-hub" });
  await ui.poll();
  await until(() => $("#music-player").hidden && ui.idle());
  ui.patch = (value) => value;
  await ui.poll();
  let release = null;
  gate = { promise: new Promise((resolve) => (release = resolve)) };
  const [[id, run]] = [...ui.timers];
  ui.timers.delete(id);
  run();
  $(".music-tracks .music-track[data-path] .music-track-play").click();
  await new Promise((resolve) => setTimeout(resolve, 30));
  release({ version: "v1", indexing: false, tracks: TRACKS });
  await until(() => ui.played.length === 2 && !$("#music-player").hidden && ui.idle());
  assert.equal(ui.text(".music-player-track strong"), "So What");
});

test("Play after a failure before the metadata loaded resumes where the track last played", async (t) => {
  const ui = await open(t);
  const { $, w } = ui;
  await grid(ui);
  await playAlbum(ui);
  const audio = $("audio");
  let ready = 4;
  Object.defineProperty(audio, "readyState", { configurable: true, get: () => ready });
  const fail = () => {
    Object.defineProperty(audio, "error", { configurable: true, get: () => ({ code: 2 }) });
    audio.dispatchEvent(new w.Event("error"));
  };
  audio.currentTime = 95;
  fail();
  await until(() => ui.played.length === 2 && ui.idle());
  ready = 0;
  audio.currentTime = 0;
  audio.playing = false;
  fail();
  await until(() => /interrupted/.test(ui.text("#notice") || "") && ui.idle());
  $('#music-player [data-player="toggle"]').click();
  await until(() => ui.played.length === 3 && ui.idle());
  audio.dispatchEvent(new w.Event("loadedmetadata"));
  assert.equal(audio.currentTime, 95);
});

test("every album tile and the album header share one fixed cover size: 160px, 120px under 760px", () => {
  const css = source("style.css");
  assert.match(source("tokens.css"), /--detail-tile: 40px;/);
  const rule = (selector) => {
    const start = css.indexOf(`\n${selector} {`);
    return start < 0 ? "" : css.slice(start, css.indexOf("}", start));
  };
  assert.match(rule(".music-page"), /--music-tile: calc\(var\(--detail-tile\) \* 4\);/);
  assert.match(rule(".music-grid"), /grid-template-columns: repeat\(auto-fill, var\(--music-tile\)\);/);
  assert.match(rule(".music-grid"), /justify-content: start;/);
  assert.match(rule(".music-head > .music-cover"), /width: var\(--music-tile\);/);
  assert.match(rule(".music-card .music-cover"), /margin-bottom/);
  const narrow = css.slice(css.lastIndexOf("@media (max-width: 760px)"));
  assert.match(narrow, /\.music-page \{\s*--music-tile: calc\(var\(--detail-tile\) \* 3\);/);
  assert.doesNotMatch(css, /\.music-grid \{[^}]*minmax/);
});

test("artists sort into letter groups with # last, and an artist's art is its newest album with a cover", () => {
  const key = (n) => String(n).repeat(64);
  const evora = (album, year, cover) =>
    track(`Evora/${album}/1.mp3`, { title: album, artist: "Évora", albumArtist: "Évora", album, year, cover });
  const library = buildLibrary({
    tracks: [
      evora("Old", 1990, key(1)),
      evora("New", 2004, key(2)),
      evora("Bare", 2010),
      evora("Undated", undefined, key(3)),
      evora("Same", 1990, key(1)),
      track("Pac/1.mp3", { title: "Changes", artist: "2Pac", album: "Hits" }),
      track("Kino/1.mp3", { title: "Gruppa", artist: "Кино", album: "Gruppa krovi" }),
      track("Abba/1.mp3", { title: "Gold", artist: "abba", album: "Gold", cover: key(4) }),
      track("Zappa/1.mp3", { title: "Peaches", artist: "Zappa", album: "Hot Rats" }),
      track("Oy/1.mp3", { title: "Link", artist: "Øystein Sevåg", album: "Link" }),
    ],
  });
  assert.deepEqual(
    library.artists.map((artist) => [artist.letter, artist.name]),
    [["A", "abba"], ["E", "Évora"], ["O", "Øystein Sevåg"], ["Z", "Zappa"], ["#", "2Pac"], ["#", "Кино"]],
  );
  const names = ["Øystein", "Łukasz", "Đorđe", "Ðavid", "Æther", "œuvre", "Þór", "ßtar", "ﬁfty", "Ａｂｃ", "İlhan", "ıvan", "Ärzte", "2Pac", "Кино", ""];
  const letters = ["O", "L", "D", "D", "A", "O", "T", "S", "F", "A", "I", "I", "A", "#", "#", "#"];
  assert.deepEqual(names.map(artistLetter), letters, "letters without a decomposition and compatibility forms still find their letter");
  assert.deepEqual(names.map(phoneLetter), letters, "the phone files them under the same letters");
  const art = library.artists[1];
  assert.equal(art.cover, key(2), "the newest dated album with a cover; one without a year counts as oldest");
  assert.deepEqual(art.covers, [key(2), key(1), key(3)], "distinct covers, newest first");
  assert.deepEqual(
    art.albums.map((album) => album.title),
    ["Old", "Same", "New", "Bare", "Undated"],
    "the artist page keeps its album order",
  );
  assert.deepEqual(
    artistGroups(library.artists).map((group) => [group.letter, group.artists.length]),
    [["A", 1], ["E", 1], ["O", 1], ["Z", 1], ["#", 2]],
  );
});

test("Artists is an A–Z index with # last, track counts and a strip of the next five covers, 120 rows at a time", async (t) => {
  const key = (n) => n.toString(16).padStart(64, "0");
  const bill = Array.from({ length: 7 }, (_, index) =>
    track(`Bill/${1961 + index}/1.mp3`, { title: `Take ${index}`, artist: "Bill Evans", albumArtist: "Bill Evans", album: `Album ${1961 + index}`, year: 1961 + index, cover: key(1961 + index) }),
  );
  const zebras = Array.from({ length: 117 }, (_, index) => {
    const n = String(index + 1).padStart(3, "0");
    return track(`Zebra/${n}/1.mp3`, { title: `Z ${n}`, artist: `Zebra ${n}`, album: `Zebra ${n}` });
  });
  const ui = await open(t, {
    library: () => ({
      version: "v1",
      indexing: false,
      tracks: [
        ...bill,
        track("Chet/1.mp3", { title: "My Funny Valentine", artist: "Chet Baker", album: "Sings", cover: key(1) }),
        track("Pac/1.mp3", { title: "Changes", artist: "2Pac", album: "Hits" }),
        track("Arzte/1.mp3", { title: "Schrei nach Liebe", artist: "Ärzte", album: "Bestie" }),
        ...zebras,
      ],
    }),
  });
  const { $, $$ } = ui;
  await until(() => $(".music-page .music-artist-row") && ui.idle());
  const letters = () => $$(".music-view .section-label").map((el) => el.textContent);
  assert.deepEqual(letters(), ["A", "B", "C", "Z"]);
  assert.equal(ui.artists().length, 120);
  assert.deepEqual(ui.artists().slice(0, 4), ["Ärzte", "Bill Evans", "Chet Baker", "Zebra 001"]);
  assert.equal($(".music-view .music-grid"), null);
  const row = (name) => $(`.music-artist-row[data-id*="${name}"]`);
  const keys = (el) => [...el.querySelectorAll(".music-cover")].map((cover) => new URLSearchParams(cover.dataset.musicCover).get("key"));
  assert.equal(row("bill evans").children[1].lastElementChild.textContent, "7 albums · 7 tracks");
  assert.deepEqual(keys(row("bill evans")), [1967, 1966, 1965, 1964, 1963, 1962].map(key), "the newest cover, then the next five");
  assert.equal(row("bill evans").querySelector(".music-artist-albums").getAttribute("aria-hidden"), "true");
  assert.equal(row("bill evans").querySelector(".music-artist-albums svg, .music-artist-albums [data-icon]"), null, "strip covers carry no glyph");
  assert.equal(row("chet baker").querySelector(".music-artist-albums").children.length, 0);
  await ui.click('[data-action="music-more"]', () => letters().length === 5);
  assert.deepEqual(letters(), ["A", "B", "C", "Z", "#"]);
  assert.deepEqual(ui.artists().slice(-2), ["Zebra 117", "2Pac"]);
  assert.equal(row("2pac").querySelector(".music-cover").dataset.musicCover, undefined);
  assert.equal($('[data-action="music-more"]'), null);
});

test("a focused row at the top or bottom of a rounded card keeps its focus ring inside the card's corners", () => {
  const css = source("style.css");
  assert.match(css, /\n\.history-group \{[^}]*border-radius: var\(--r-surface\);\s*overflow: hidden;/);
  assert.match(css, /\n\.history-group > :first-child:focus-visible \{\s*border-top-left-radius: calc\(var\(--r-surface\) - 1px\);\s*border-top-right-radius: calc\(var\(--r-surface\) - 1px\);/);
  assert.match(css, /\n\.history-group > :last-child:focus-visible \{\s*border-bottom-left-radius: calc\(var\(--r-surface\) - 1px\);\s*border-bottom-right-radius: calc\(var\(--r-surface\) - 1px\);/);
  assert.match(css, /\n\.music-row:focus-visible \{\s*outline-offset: -2px;/, "the picker's rows draw their ring inside, where the card clips");
});

test("the player bar opens the playing album from its cover, title and album name, and the artist from its name", async (t) => {
  const ui = await open(t, { folders: ["Music", "Records"] });
  const { $, $$, w } = ui;
  await grid(ui);
  await playAlbum(ui, 0);
  const title = $("#music-player .music-player-title");
  const [artist, album] = $$("#music-player .music-player-link");
  assert.equal(ui.text(".music-player-track strong"), "So What");
  assert.equal(ui.text(".music-player-track p"), "Miles Davis · Kind of Blue");
  assert.equal(title.getAttribute("aria-label"), "So What, open Kind of Blue");
  assert.equal(title.dataset.tooltip, "Open Kind of Blue");
  assert.deepEqual([artist.textContent, artist.dataset.tooltip, artist.dataset.player], ["Miles Davis", "Open Miles Davis", "artist"]);
  assert.deepEqual([album.textContent, album.dataset.tooltip, album.dataset.player], ["Kind of Blue", "Open Kind of Blue", "show"]);
  const cover = $("#music-player .music-player-cover");
  assert.deepEqual([cover.dataset.player, cover.getAttribute("tabindex"), cover.getAttribute("aria-hidden")], ["show", "-1", "true"], "the cover repeats the title's action for the pointer only");
  const away = async () => {
    w.location.hash = `#/folders/${ui.volumes[1].id}`;
    await until(() => ui.text(".detail-title h1") === "Records" && ui.idle());
  };
  await away();
  artist.click();
  await until(() => ui.text(".music-head h2") === "Miles Davis" && ui.idle());
  assert.deepEqual(ui.crumbs(), ["Folders", "Music", "Miles Davis"]);
  assert.equal(w.document.activeElement, $('#music-player [data-player="toggle"]'), "focus moves to the bar's Play/Pause");
  album.click();
  await until(() => ui.text(".music-head h2") === "Kind of Blue" && ui.idle());
  assert.deepEqual(ui.crumbs(), ["Folders", "Music", "Kind of Blue"]);
  await away();
  title.click();
  await until(() => ui.text(".music-head h2") === "Kind of Blue" && ui.crumbs()[1] === "Music" && ui.idle());
  await away();
  cover.click();
  await until(() => ui.text(".music-head h2") === "Kind of Blue" && ui.crumbs()[1] === "Music" && ui.idle());
  $('#music-player [data-player="next"]').click();
  await until(() => ui.played.length === 2 && ui.idle());
  assert.equal($("#music-player .music-player-title"), title, "the bar is patched in place");
  assert.equal(title.getAttribute("aria-label"), "Freddie Freeloader, open Kind of Blue");
});

test("an artist name with no page of its own opens the album artist's page", async (t) => {
  const ui = await open(t, {
    library: () => ({
      version: "v1",
      indexing: false,
      tracks: [track("Hits/01 One.mp3", { title: "One", artist: "Solo Act", albumArtist: "Hits Crew", album: "Hits", track: 1, duration: 60 })],
    }),
  });
  const { $ } = ui;
  await until(() => $(".music-page .music-artist-row") && ui.idle());
  await ui.click('[data-action="music-tab"][data-id="albums"]', () => $('.music-card[data-action="music-album"]'));
  await ui.click('.music-card[data-action="music-album"]', () => $(".music-tracks .music-track[data-path]"));
  $(".music-tracks .music-track[data-path] .music-track-play").click();
  await until(() => ui.played.length === 1 && ui.idle());
  assert.equal($("#music-player .music-player-link").textContent, "Solo Act");
  $("#music-player .music-player-link").click();
  await until(() => ui.text(".music-head h2") === "Hits Crew" && ui.idle());
});

test("the bar's and the card's titles underline on hover, so they read as links", () => {
  const css = source("style.css");
  assert.match(css, /@media \(hover: hover\) \{\s*\.music-player-title:hover strong,\s*\.music-player-link:hover,\s*\.music-mini-track:hover strong \{\s*text-decoration: underline;/);
  assert.match(css, /\n\.music-tracks\.music-with-album \.music-track-play \{\s*grid-template-columns: var\(--space-6\) minmax\(0, 2fr\) minmax\(0, 1fr\) minmax\(0, 1fr\) calc\(var\(--space-6\) \* 2\);/);
  const narrow = css.slice(css.lastIndexOf("@media (max-width: 760px)"));
  assert.match(narrow, /\.music-tracks \.music-track-play > :nth-last-child\(2\),\s*\.music-tracks\.music-with-album \.music-track-play > :nth-last-child\(3\) \{\s*display: none;/, "under 760px a playlist hides Artist and Album");
  assert.match(css, /\n\.music-player-link \{\s*max-width: 100%;\s*overflow: hidden;\s*white-space: nowrap;\s*text-overflow: ellipsis;/, "a long album name ellipsizes");
});

test("no artist cover is round and the album strip hides under 760px", () => {
  const css = source("style.css");
  assert.doesNotMatch(css, /music-round|\.music-artist[\s,{]/);
  assert.doesNotMatch(source("app.js"), /music-round/);
  assert.match(css, /\n\.music-row\.music-artist-row \{\s*grid-template-columns: var\(--detail-tile\) minmax\(0, 1fr\) auto var\(--space-4\);/);
  const narrow = css.slice(css.lastIndexOf("@media (max-width: 760px)"));
  assert.match(narrow, /\.music-row\.music-artist-row \{\s*grid-template-columns: var\(--detail-tile\) minmax\(0, 1fr\) var\(--space-4\);\s*\}\s*\.music-artist-albums \{\s*display: none;/);
});

test("the one search opens each result in its own view: a song plays in its album, a photo opens the gallery viewer, Command-Enter shows it in its folder", async (t) => {
  const EPISODE = track("Podcasts/The Wild Project/2026-09-01 Blue zones.mp3", { title: "Blue zones", album: "The Wild Project", genre: "Podcast", duration: 3600 });
  const LIST = { path: "Playlists/Blue mood.m3u8", name: "Blue mood", hash: "list", editable: true, entries: ["Coltrane/Blue Train/01 Blue Train.flac"] };
  const ui = await open(t, { others: ["photos"], library: () => ({ version: "v1", indexing: false, tracks: [...TRACKS, EPISODE], playlists: [LIST] }) });
  const { $, $$, w } = ui;
  const music = ui.volume.id;
  const photos = ui.plain[0].id;
  ui.patch = (value) => ({ ...value, volumes: value.volumes.map((v) => (v.id === photos ? { ...v, gallery: true } : v)) });
  const library = buildLibrary({ tracks: [...TRACKS, EPISODE], playlists: [LIST] });
  const kind = library.albumList.find((album) => album.title === "Kind of Blue");
  const show = library.shows[0];
  const at = (rows) => rows.map((row) => ({ volume: music, folder: "Music", ...row }));
  const groups = [
    { type: "folders", count: 1, rows: [{ id: photos, name: "photos" }] },
    { type: "songs", count: 2, rows: at([{ path: "Miles Davis/Kind of Blue/02 Freddie Freeloader.mp3", hash: "hash-Miles Davis/Kind of Blue/02 Freddie Freeloader.mp3", title: "Freddie Freeloader", artist: "Miles Davis", album: "Kind of Blue", albumId: kind.id, cover: COVER, duration: 586 }]) },
    { type: "albums", count: 1, rows: at([{ id: kind.id, path: kind.tracks[0].path, title: "Kind of Blue", artist: "Miles Davis", cover: COVER, songs: 2 }]) },
    { type: "artists", count: 1, rows: at([{ id: library.artists.find((a) => a.name === "Miles Davis").id, name: "Miles Davis", cover: COVER, albums: 1, songs: 2 }]) },
    { type: "shows", count: 1, rows: at([{ id: show.id, path: EPISODE.path, name: "The Wild Project", cover: null, episodes: 1 }]) },
    { type: "episodes", count: 1, rows: at([{ path: EPISODE.path, hash: EPISODE.hash, title: "Blue zones", show: "The Wild Project", showId: show.id, cover: null, duration: 3600, date: "2026-09-01" }]) },
    { type: "playlists", count: 1, rows: at([{ id: LIST.path, name: "Blue mood", cover: null, songs: 1 }]) },
    { type: "photos", count: 1, rows: [{ volume: photos, folder: "photos", gallery: true, path: "2025/09/blue-door.jpg", name: "blue-door.jpg", hash: "p1", size: 10, rev: 3, kind: "image", date: "2025-09-14T10:00:00", cursor: "2025-09-14T10:00:00|2025/09/blue-door.jpg" }] },
    { type: "files", count: 1, rows: [{ volume: photos, folder: "photos", gallery: true, path: "plans/blueprint.pdf", name: "blueprint.pdf", hash: "f1", size: 2400, rev: 4 }] },
  ];
  const searches = [];
  ui.answers["/v1/search?"] = (query) => {
    searches.push(Object.fromEntries(query));
    return { groups };
  };
  const galleries = [];
  ui.answers["/v1/gallery?"] = (query) => {
    galleries.push(Object.fromEntries(query));
    return { indexing: false, timeline: [{ month: "2025-09", count: 1, rev: 3, videos: 0 }], days: { "2025-09-14": 1 }, undated: { count: 0, videos: 0, rev: 0 }, items: [{ path: "2025/09/blue-door.jpg", hash: "p1", size: 10, rev: 3, date: "2025-09-14T10:00:00", cursor: "2025-09-14T10:00:00|2025/09/blue-door.jpg", kind: "image", dateSource: "metadata" }], next: null, previous: null };
  };
  ui.answers["/v1/gallery/"] = () => ({});
  ui.answers["/v1/browse?"] = (query) => ({
    entries: query.get("prefix") === "plans" ? [{ name: "blueprint.pdf", path: "plans/blueprint.pdf", directory: 0, files: 1, size: 2400, rev: 4, hash: "f1" }, { name: "zz.txt", path: "plans/zz.txt", directory: 0, files: 1, size: 1, rev: 1, hash: "f2" }] : [],
    next: null,
  });
  w.HTMLDialogElement.prototype.close = function () {
    this.removeAttribute("open");
    this.dispatchEvent(new w.Event("close"));
  };
  await grid(ui);
  assert.equal($('[data-action="music-search-toggle"]'), null, "the library has no search of its own");
  assert.equal($(".music-page input"), null);
  const press = (key, extra = {}) => w.document.body.dispatchEvent(new w.KeyboardEvent("keydown", { key, bubbles: true, ...extra }));
  const dialog = () => w.document.getElementById("palette");
  const search = async (query = "blue") => {
    press("k", { metaKey: true });
    const input = dialog().querySelector(".pal-input");
    input.value = query;
    input.dispatchEvent(new w.Event("input", { bubbles: true }));
    await until(() => dialog().querySelector('[aria-label="Files"]'));
  };
  const choose = async (label, extra = {}) => {
    const rows = [...dialog().querySelectorAll("[data-pal]")];
    const index = rows.findIndex((row) => row.closest(".pal-group").getAttribute("aria-label") === label);
    assert.ok(index >= 0, label);
    for (let i = 0; i < index; i++) press("ArrowDown");
    press("Enter", extra);
    await until(() => !dialog().open && ui.idle());
  };
  await search();
  assert.equal(dialog().querySelector(".pal-scopes"), null, "no scope segments");
  assert.deepEqual([...dialog().querySelectorAll(".pal-group")].map((g) => g.getAttribute("aria-label")), ["Folders", "Songs", "Albums", "Artists", "Shows", "Episodes", "Playlists", "Photos", "Files"]);
  assert.match(dialog().querySelector('[aria-label="Songs"]').textContent, /Freddie Freeloader\s*Miles Davis · Kind of Blue\s*Play in album/);
  assert.match(dialog().querySelector('[aria-label="Episodes"]').textContent, /Blue zones\s*The Wild Project · 1 h 0 min\s*Play/);
  assert.equal(dialog().querySelector('[aria-label="Photos"] .pal-cap').textContent, "Sep 14, 2025", "a photo is captioned with its capture date");
  assert.equal(dialog().querySelector('[aria-label="Artists"] .pal-icon').classList.contains("pal-round"), true);
  assert.equal(dialog().querySelector('[aria-label="Songs"] [data-music-cover]').dataset.musicCover, new URLSearchParams({ volume: music, key: COVER }).toString(), "song rows carry the library cover");
  assert.equal(dialog().querySelector('[aria-label="Songs"] [data-pal]').getAttribute("aria-label"), "song, Freddie Freeloader, Miles Davis · Kind of Blue");
  assert.equal(searches.at(-1).type, undefined);

  await choose("Songs");
  await until(() => ui.played.length === 1 && ui.idle());
  assert.equal(ui.text(".music-head h2"), "Kind of Blue", "a song opens its album");
  assert.equal(ui.text(".music-player-track strong"), "Freddie Freeloader", "and plays from that song");
  assert.equal($('#music-player [data-player="next"]').disabled, true, "within its album's queue");
  assert.deepEqual(ui.crumbs(), ["Folders", "Music", "Kind of Blue"], "there is no Results crumb");

  await search();
  await choose("Artists");
  assert.equal(ui.text(".music-head h2"), "Miles Davis");
  assert.equal(ui.played.length, 1, "opening an artist plays nothing");
  await search();
  await choose("Albums");
  assert.equal(ui.text(".music-head h2"), "Kind of Blue");
  await search();
  await choose("Playlists");
  assert.equal(ui.text(".music-head h2"), "Blue mood");
  await search();
  await choose("Shows");
  assert.equal(ui.text(".music-head h2"), "The Wild Project");
  assert.equal(ui.played.length, 1);
  await search();
  await choose("Episodes");
  await until(() => ui.played.length === 2 && ui.idle());
  assert.equal(ui.text(".music-head h2"), "The Wild Project", "an episode opens its show");
  assert.equal(ui.text(".music-player-track strong"), "Blue zones");

  await search();
  await choose("Photos");
  await until(() => $("#dialog.photo-viewer[open]"));
  assert.equal(galleries[0].from, "2025-09-14T10:00:00|2025/09/blue-door.jpg", "the gallery loads around the photo");
  assert.equal(galleries[0].volume, photos);
  $("#dialog").removeAttribute("open");

  await search();
  await choose("Files", { metaKey: true });
  await until(() => $('.browser-file-row[aria-current="true"]'));
  assert.equal($('.browser-file-row[aria-current="true"] strong').textContent, "blueprint.pdf", "Command-Enter shows the item selected in its folder");
  assert.equal(w.document.activeElement, $('.browser-file-row[aria-current="true"]'));
  assert.equal($('[data-action="folder-search-toggle"]'), null, "the file browser has no search of its own");

  await search();
  await choose("Files");
  await until(() => ui.routes.some((route) => route.startsWith("/v1/history?") && route.includes("blueprint.pdf")));
});

test("Show all narrows the palette to one type behind a chip that Backspace removes", async (t) => {
  const ui = await open(t);
  const { w } = ui;
  const rows = (n, offset = 0) => Array.from({ length: n }, (_, i) => ({ volume: ui.volume.id, folder: "Music", path: `s/${offset + i}.mp3`, hash: `h${offset + i}`, title: `Song ${offset + i}`, artist: "A", album: "B", albumId: "x", cover: null, duration: 60 }));
  const searches = [];
  ui.answers["/v1/search?"] = (query) => {
    searches.push(Object.fromEntries(query));
    if (query.get("type") === "songs") return { groups: [{ type: "songs", count: 25, rows: rows(Math.min(20, 25 - Number(query.get("offset"))), Number(query.get("offset"))) }] };
    return { groups: [{ type: "songs", count: 25, rows: rows(4) }, { type: "files", count: 1, rows: [{ volume: ui.volume.id, folder: "Music", path: "a.txt", name: "a.txt", hash: "f", size: 1, rev: 1 }] }] };
  };
  await grid(ui);
  w.document.body.dispatchEvent(new w.KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }));
  const dialog = w.document.getElementById("palette");
  const input = dialog.querySelector(".pal-input");
  input.value = "song";
  input.dispatchEvent(new w.Event("input", { bubbles: true }));
  await until(() => dialog.querySelector(".pal-more"));
  assert.equal(dialog.querySelectorAll('[aria-label="Songs"] .pal-row:not(.pal-more)').length, 3, "three rows per group");
  assert.equal(dialog.querySelector(".pal-more").textContent, "Show all 25 songs");
  dialog.querySelector(".pal-more").click();
  await until(() => dialog.querySelector(".pal-chip") && dialog.querySelectorAll('[aria-label="Songs"] .pal-row:not(.pal-more)').length === 20);
  assert.deepEqual(searches.at(-1), { q: "song", type: "songs", limit: "20", offset: "0" });
  assert.equal(dialog.querySelector('[aria-label="Files"]'), null, "the chip narrows to one type");
  assert.match(dialog.querySelector(".pal-chip").textContent, /Songs/);
  assert.match(dialog.querySelector(".pal-foot").textContent, /Remove filter.*Show in folder.*25 songs/);
  dialog.querySelector(".pal-more").click();
  await until(() => dialog.querySelectorAll('[aria-label="Songs"] .pal-row:not(.pal-more)').length === 25 && !dialog.querySelector(".pal-more"));
  assert.equal(searches.at(-1).offset, "20", "Show more pages with an offset");
  input.value = "";
  input.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Backspace", bubbles: true }));
  await until(() => !dialog.querySelector(".pal-chip"));
  assert.equal(w.document.activeElement, input);
});

test("Shuffle plays the whole library or an artist's tracks in shuffled order and records nothing in Recent", async (t) => {
  const ui = await open(t);
  const { $, w } = ui;
  await grid(ui);
  assert.deepEqual(
    [...$(".music-tools").children].map((el) => (el.matches(".segmented") ? "tabs" : el.textContent.trim())),
    ["tabs", "Shuffle"],
  );
  assert.equal($('.music-tools [data-action="music-shuffle-all"] [data-icon]').dataset.icon, "shuffle");
  w.Math.random = () => 0.5;
  const titles = async () => {
    const seen = [ui.text(".music-player-track strong")];
    while (!$('#music-player [data-player="next"]').disabled) {
      const count = ui.played.length;
      $('#music-player [data-player="next"]').click();
      await until(() => ui.played.length === count + 1 && ui.idle());
      seen.push(ui.text(".music-player-track strong"));
    }
    return seen;
  };
  $('[data-action="music-shuffle-all"]').click();
  await until(() => ui.played.length === 1 && ui.idle());
  assert.equal($('#music-player [data-player="shuffle"]').getAttribute("aria-pressed"), "true");
  assert.deepEqual((await titles()).sort(), ["Blue Train", "Freddie Freeloader", "So What", "untagged"]);
  await ui.click('[data-action="music-tab"][data-id="artists"]', () => $(".music-artist-row"));
  await ui.click('.music-artist-row[data-id*="miles davis"]', () => $('[data-action="music-shuffle-artist"]'));
  const before = ui.played.length;
  $('[data-action="music-shuffle-artist"]').click();
  await until(() => ui.played.length === before + 1 && ui.idle());
  assert.deepEqual((await titles()).sort(), ["Freddie Freeloader", "So What"]);
  assert.equal(w.localStorage.getItem(`arca-music-recent:${ui.status().id}:${ui.volume.id}`), null);
  await ui.up("Music", () => $(".music-artist-row"));
  await ui.click('[data-action="music-tab"][data-id="recent"]', () => $(".music-caption"));
});

test("the library Shuffle beside the tabs shows only at a tab root, not on artist or album pages", async (t) => {
  const ui = await open(t);
  const { $, w } = ui;
  const shuffle = () => $('.music-tools [data-action="music-shuffle-all"]');
  await grid(ui);
  assert.ok(shuffle(), "Artists list");
  await ui.click('.music-artist-row[data-id*="miles davis"]', () => $('[data-action="music-shuffle-artist"]'));
  assert.equal(shuffle(), null, "artist page");
  assert.equal($(".music-tools"), null, "an artist page opens on its own header");
  await ui.click('.music-card[data-action="music-album"]', () => $('[data-action="music-play"]'));
  assert.equal(shuffle(), null, "album page");
  await ui.up("Music", () => !$(".music-head") && shuffle());
  await ui.click('[data-action="music-tab"][data-id="albums"]', () => !$(".music-head") && shuffle());
  await ui.click('[data-action="music-tab"][data-id="recent"]', () => $(".music-caption") && shuffle());
});

test("desktop albums are their album directory, album artist and title, with disc folders joined and releases first", async () => {
  const { buildLibrary } = await import("../apps/desktop/src/music-library.js");
  const row = (path, tags) => ({ path, hash: `h-${path}`, size: 1, title: null, artist: null, albumArtist: null, album: null, track: null, disc: null, year: null, duration: null, cover: null, added: null, release: null, ...tags });
  const library = buildLibrary({ tracks: [
    row("Miles/Kind of Blue/01.flac", { title: "One", albumArtist: "Miles Davis", album: "Kind of Blue", track: 1 }),
    row("Miles/Kind of Blue/Disc 2/01.flac", { title: "Bonus", albumArtist: "Miles Davis", album: "Kind of Blue", track: 1, disc: 2 }),
    row("Miles/Kind of Blue (Remaster)/01.flac", { title: "One", albumArtist: "Miles Davis", album: "Kind of Blue", track: 1 }),
    row("Rips/A/1.flac", { title: "R1", albumArtist: "Ann", album: "First", release: "rel-1" }),
    row("Rips/B/2.flac", { title: "R2", albumArtist: "Ann", album: "First", release: "rel-1" }),
  ] });
  const albums = [...library.albums.values()].map((album) => album.tracks.length).sort();
  assert.deepEqual(albums, [1, 2, 2], "the disc folder and the release join; the remaster stays apart");
  const rows = [
    row("Miles/Kind of Blue/CD1/01.flac", { title: "One" }),
    row("Miles/Kind of Blue/Disk 2/01.flac", { title: "Two" }),
    row("CD 2/01.flac", { title: "Root disc" }),
    row("loose.flac", { title: "Loose" }),
    row("Rips/A/1.flac", { title: "R1", albumArtist: "Ann", album: "First", release: "rel-1" }),
    row("Rips/B/2.flac", { title: "R2", albumArtist: "Ann", album: "Other", release: "rel-1" }),
  ];
  const desktop = buildLibrary({ tracks: rows });
  const phone = buildPhoneLibrary([{ id: "f", library: { tracks: rows }, present: new Map(rows.map((item) => [item.path, item.hash])) }]);
  const shape = (albums) => [...albums.values()].map((album) => [album.title, album.tracks.length]).sort();
  assert.deepEqual(shape(desktop.albums), shape(phone.albums), "desktop and phone group the same way");
  assert.deepEqual(shape(desktop.albums), [["CD 2", 1], ["First", 2], ["Kind of Blue", 2], ["Unknown album", 1]]);
});

test("off an audio library the sidebar card replaces the bar while a track is loaded; in any audio library the bar shows", async (t) => {
  const ui = await open(t, { folders: ["Music", "Records"], others: ["Docs"] });
  const { $, w } = ui;
  const bar = () => !$("#music-player").hidden && !$("#music-player").classList.contains("music-elsewhere");
  const card = () => !$("#music-mini").hidden;
  await grid(ui);
  assert.deepEqual([bar(), card()], [false, false], "nothing loaded");
  await playAlbum(ui);
  assert.deepEqual([bar(), card()], [true, false], "the library shows the bar");
  assert.equal($("#music-mini").nextElementSibling, $(".status-card"));
  await ui.up("Music", () => $('[data-action="music-mode"]'));
  await ui.click('[data-action="music-mode"]', () => $(".folder-stats"));
  assert.deepEqual([bar(), card()], [false, true], "the music folder's files view");
  await ui.click('[data-action="music-mode"]', () => $(".music-page"));
  assert.deepEqual([bar(), card()], [true, false]);
  for (const name of ["devices", "history", "settings"]) {
    $(`[data-view="${name}"]`).click();
    await until(() => $(`[data-view="${name}"]`).classList.contains("active") && ui.idle());
    assert.deepEqual([bar(), card()], [false, true], name);
  }
  w.location.hash = `#/folders/${ui.plain[0].id}`;
  await until(() => ui.text(".detail-title h1, .heading h1") === "Docs" && ui.idle());
  assert.deepEqual([bar(), card()], [false, true], "another folder");
  w.location.hash = `#/folders/${ui.volumes[1].id}`;
  await until(() => ui.text(".detail-title h1") === "Records" && $(".music-page") && ui.idle());
  assert.deepEqual([bar(), card()], [true, false], "any audio library");
  $('[data-view="devices"]').click();
  await until(() => $('[data-view="devices"]').classList.contains("active") && card() && ui.idle());
  const opener = $("#music-mini .music-mini-track");
  assert.equal(opener.getAttribute("aria-label"), "So What by Miles Davis, open Kind of Blue");
  assert.equal(opener.dataset.tooltip, "Open Kind of Blue");
  assert.equal(ui.text("#music-mini .music-mini-text strong"), "So What");
  assert.equal(ui.text("#music-mini .music-mini-text > span"), "Miles Davis");
  const toggle = $('#music-mini [data-player="toggle"]');
  assert.ok(toggle.classList.contains("music-mini-play"));
  assert.equal(toggle.getAttribute("aria-label"), "Pause");
  toggle.click();
  assert.equal($("audio").paused, true);
  assert.equal(toggle.getAttribute("aria-label"), "Play");
  assert.ok(card(), "a paused track keeps the card");
  assert.equal($('#music-mini [data-player="next"]'), null, "the card keeps one control: Play/Pause");
  $("audio").dispatchEvent(new w.Event("ended"));
  await until(() => ui.played.length === 2 && ui.idle());
  assert.equal(ui.text("#music-mini .music-mini-text strong"), "Freddie Freeloader");
  assert.ok($("#music-mini progress.music-mini-progress"), "the card carries a 2 px progress edge");
  opener.focus();
  opener.click();
  await until(() => $(".music-head h2") && ui.idle());
  assert.equal(ui.text(".music-head h2"), "Kind of Blue");
  assert.equal(w.document.activeElement, $('#music-player [data-player="toggle"]'), "focus moves to the bar's Play/Pause");
  assert.deepEqual(ui.crumbs(), ["Folders", "Music", "Kind of Blue"]);
  assert.deepEqual([bar(), card()], [true, false]);
  ui.patch = (value) => ({ ...value, hubId: "another-hub" });
  await ui.poll();
  await until(() => $("#music-player").hidden && ui.idle());
  assert.deepEqual([bar(), card()], [false, false], "both leave when the player stops");
});

test("the main window publishes music-state for the tray and answers each music-command", async (t) => {
  const ui = await open(t);
  const { $ } = ui;
  const states = () => ui.emitted.filter(([name]) => name === "music-state").map(([, payload]) => payload);
  await grid(ui);
  assert.deepEqual(states(), [null], "a fresh window publishes null");
  ui.command("state");
  assert.deepEqual(states(), [null, null], "it answers on request with nothing loaded");
  await playAlbum(ui);
  assert.deepEqual({ ...states().at(-1) }, {
    title: "So What",
    artist: "Miles Davis",
    album: "Kind of Blue",
    folder: ui.volume.id,
    cover: COVER,
    playing: true,
    next: true,
  });
  ui.command("toggle");
  assert.equal(states().at(-1).playing, false);
  ui.command("toggle");
  assert.equal(states().at(-1).playing, true);
  const before = states().length;
  ui.command("next");
  await until(() => ui.played.length === 3 && ui.idle());
  assert.deepEqual(
    states().slice(before).map((state) => [state.title, state.playing, state.next]),
    [["Freddie Freeloader", true, false]],
    "a track change publishes one state, and Next is off at the end of the list",
  );
  $('#music-player [data-player="repeat"]').click();
  assert.equal(states().at(-1).next, true, "repeat all enables Next");
  $('#music-player [data-player="repeat"]').click();
  $('#music-player [data-player="repeat"]').click();
  ui.command("previous");
  await until(() => ui.played.length === 4 && ui.idle());
  assert.equal(states().at(-1).title, "So What");
  const count = states().length;
  ui.command("state");
  assert.equal(states().length, count + 1);
  $('[data-view="devices"]').click();
  await until(() => $('[data-view="devices"]').classList.contains("active") && ui.idle());
  ui.command("show");
  await until(() => $(".music-head h2") && ui.idle());
  assert.equal(ui.text(".music-head h2"), "Kind of Blue");
  ui.patch = (value) => ({ ...value, hubId: "another-hub" });
  await ui.poll();
  await until(() => $("#music-player").hidden && ui.idle());
  assert.equal(states().at(-1), null, "a stop publishes null");
});

test("under 761px the sidebar card hides and the bar shows everywhere; notices rise only above a shown bar", () => {
  const css = source("style.css");
  const narrow = css.slice(css.lastIndexOf("@media (max-width: 760px) {\n  #music-mini"));
  assert.match(narrow, /^@media \(max-width: 760px\) \{\n  #music-mini \{\n    display: none;\n  \}/);
  assert.match(css, /\n\.music-player\.music-elsewhere \{\n  display: none;\n\}/);
  assert.match(narrow, /^@media \(max-width: 760px\) \{\n  #music-mini \{\n    display: none;\n  \}\n  \.music-player\.music-elsewhere \{\n    display: grid;\n  \}/);
  assert.doesNotMatch(css, /min-width: 761px/, "one query decides both, so fractional widths never show both");
  assert.match(css, /body:has\(#music-player:not\(\[hidden\]\):not\(\.music-elsewhere\)\) #notice \{/);
  assert.match(css, /\.music-mini-play \{\n  width: var\(--button-small-height\);/);
  assert.match(css, /\.music-mini-progress \{\s*position: absolute;/);
});

const SO_WHAT = "Miles Davis/Kind of Blue/01 So What.mp3";
const BLUE_TRAIN = "Coltrane/Blue Train/01 Blue Train.flac";
const PLAYLISTS = [
  { path: "Playlists/Road trip.m3u8", name: "Road trip", hash: "h1", editable: true, entries: [SO_WHAT, BLUE_TRAIN, SO_WHAT, "Missing/Gone.mp3", null] },
  { path: "Playlists/Hand.m3u", name: "Hand", hash: "h2", editable: false, entries: [BLUE_TRAIN] },
];
const withPlaylists = (playlists = PLAYLISTS) => () => ({ version: `v${playlists.length}`, indexing: false, tracks: TRACKS, playlists });

test("the Playlists tab appears between Albums and Recent once a playlist exists, and a playlist page plays its resolved entries in order", async (t) => {
  let playlists = PLAYLISTS;
  const ui = await open(t, { library: () => withPlaylists(playlists)() });
  const { $, $$, w } = ui;
  await grid(ui);
  assert.deepEqual(ui.tabs(), ["Artists", "Albums", "Playlists", "Recent"]);
  await ui.click('[data-action="music-tab"][data-id="playlists"]', () => $('.music-card[data-action="music-playlist"]'));
  assert.deepEqual(ui.cards(), ["Hand", "Road trip"]);
  assert.equal($('.music-card[data-id="Playlists/Road trip.m3u8"] > span:last-child').textContent, "5 tracks");
  await ui.click('.music-card[data-id="Playlists/Road trip.m3u8"]', () => $(".music-head"));
  assert.equal(ui.text(".music-head h2"), "Road trip");
  assert.equal(ui.text(".music-head-info p"), "5 tracks · 29:27");
  assert.deepEqual(ui.crumbs(), ["Folders", "Music", "Road trip"]);
  assert.match($(".music-head > .music-cover").dataset.musicCover, new RegExp(`key=${COVER}`));
  assert.deepEqual(
    $$('.music-head [aria-label="Playlist actions"] + .menu-items button').map((el) => el.textContent.trim()),
    ["Rename…", "Delete playlist…"],
  );
  const rows = () => $$(".music-tracks .music-track:not(.music-track-head)");
  assert.deepEqual(
    rows().map((row) => [row.querySelector("strong").textContent, row.querySelector("strong + span").textContent]),
    [["So What", "Miles Davis"], ["Blue Train", "John Coltrane"], ["So What", "Miles Davis"], ["Gone", "Not in this folder"], ["Unknown entry", "Not in this folder"]],
  );
  assert.ok($(".music-tracks").classList.contains("music-with-album"));
  assert.deepEqual($$(".music-track-head .music-track-play > span:not([data-icon])").map((el) => el.textContent), ["#", "Title", "Artist", "Album"]);
  assert.deepEqual(
    rows().map((row) => row.querySelector("strong + span + span").textContent),
    ["Kind of Blue", "Blue Train", "Kind of Blue", "", ""],
    "a playlist names each track's album; an unresolved entry leaves it empty",
  );
  assert.equal(rows()[3].querySelector("button.music-track-play"), null, "an unresolved entry never plays");
  assert.ok(rows()[3].classList.contains("music-track-missing"));
  assert.deepEqual(
    [...rows()[0].querySelectorAll(".menu-items button")].map((el) => el.textContent.trim()),
    ["Add to playlist…", "Remove from playlist", "Delete…"],
  );
  $('[data-action="music-play"]').click();
  await until(() => ui.played.length === 1 && ui.idle());
  const titles = [ui.text(".music-player-track strong")];
  while (!$('#music-player [data-player="next"]').disabled) {
    const count = ui.played.length;
    $('#music-player [data-player="next"]').click();
    await until(() => ui.played.length === count + 1 && ui.idle());
    titles.push(ui.text(".music-player-track strong"));
  }
  assert.deepEqual(titles, ["So What", "Blue Train", "So What"], "resolved entries in order, duplicates kept");
  assert.deepEqual(rows().map((row) => row.classList.contains("playing")), [false, false, true, false, false], "the playing appearance is marked by position");
  const saved = JSON.parse(w.localStorage.getItem(`arca-music-recent:${ui.status().id}:${ui.volume.id}`));
  assert.deepEqual(saved.map((entry) => [entry.kind, entry.id]), [["playlist", "Playlists/Road trip.m3u8"]]);
  await ui.up("Music", () => ui.cards().length === 2);
  await ui.click('.music-card[data-id="Playlists/Hand.m3u"]', () => ui.text(".music-head h2") === "Hand");
  assert.equal($('.music-head [aria-label="Playlist actions"]'), null, "a hand-made .m3u is read only");
  assert.deepEqual([...$$(".music-tracks .music-track:not(.music-track-head) .menu-items button")].map((el) => el.textContent.trim()), ["Add to playlist…", "Delete…"]);
  await ui.up("Music", () => ui.cards().length === 2);
  await ui.click('[data-action="music-tab"][data-id="recent"]', () => ui.cards().length);
  assert.deepEqual(ui.cards(), ["Road trip"], "Recent lists played playlists");
  playlists = [];
  await ui.click('[data-action="back-folders"]', () => $(".folder-card"));
  await ui.click('.folder-card[data-action="folder-detail"]', () => $(".music-page .music-artist-row"));
  await until(() => !ui.tabs().includes("Playlists") && ui.idle());
  assert.deepEqual(ui.tabs(), ["Artists", "Albums", "Recent"], "the tab leaves with the last playlist");
});

test("Add to playlist… opens a picker of editable playlists and New playlist…, and each choice edits through the playlist route", async (t) => {
  const ui = await open(t, { library: withPlaylists() });
  const { $, $$ } = ui;
  await grid(ui);
  await ui.click('[data-action="music-tab"][data-id="albums"]', () => $('.music-card[data-action="music-album"]'));
  await ui.click('.music-card[data-action="music-album"]:nth-child(2)', () => $(".music-head"));
  const menu = $(".music-tracks .music-track[data-path] .music-track-menu");
  assert.equal(menu.querySelector("summary").getAttribute("aria-label"), "Track actions");
  assert.ok(menu.closest(".music-track").querySelector("button.music-track-play"), "the row is no longer one button");
  menu.open = true;
  await ui.click(".music-track-menu [data-action=\"music-add\"]", () => $("#dialog").open);
  assert.equal(menu.open, false);
  assert.equal(ui.text("#dialog-title"), "Add to playlist");
  assert.equal(ui.text("#dialog .modal-title p"), "So What · Miles Davis");
  assert.deepEqual($$("#dialog .music-picker .music-row strong").map((el) => el.textContent), ["Road trip", "New playlist…"]);
  assert.equal($("#submit-dialog").hidden, true);
  await ui.click('#dialog [data-action="music-pick"]', () => !$("#dialog").open && ui.edits.length === 1);
  assert.deepEqual({ ...ui.edits[0] }, { volume: ui.volume.id, action: "add", path: "Playlists/Road trip.m3u8", hash: "h1", track: SO_WHAT });
  await until(() => /Added to Road trip/.test(ui.text("#notice") || ""));
  $(".music-tracks .music-track[data-path] .music-track-menu").open = true;
  await ui.click('.music-track-menu [data-action="music-add"]', () => $("#dialog").open);
  await ui.click('#dialog [data-action="music-pick-new"]', () => $("#dialog input[name=name]"));
  $("#dialog input[name=name]").value = "Late night";
  $("#submit-dialog").click();
  await until(() => !$("#dialog").open && ui.edits.length === 2 && ui.idle());
  assert.deepEqual({ ...ui.edits[1] }, { volume: ui.volume.id, action: "create", name: "Late night", track: SO_WHAT });
});

test("a playlist page renames, deletes and removes entries through the playlist route", async (t) => {
  const ui = await open(t, { library: withPlaylists() });
  const { $, $$ } = ui;
  await grid(ui);
  await ui.click('[data-action="music-tab"][data-id="playlists"]', () => $('.music-card[data-action="music-playlist"]'));
  await ui.click('.music-card[data-id="Playlists/Road trip.m3u8"]', () => $(".music-head"));
  const rows = () => $$(".music-tracks .music-track:not(.music-track-head)");
  rows()[3].querySelector(".music-track-menu").open = true;
  await ui.click('.music-track-missing [data-action="music-remove"]', () => ui.edits.length === 1);
  assert.deepEqual({ ...ui.edits[0] }, { volume: ui.volume.id, action: "remove", path: "Playlists/Road trip.m3u8", hash: "h1", position: 3, track: "Missing/Gone.mp3" });
  $('.music-head [aria-label="Playlist actions"]').closest("details").open = true;
  await ui.click('[data-action="music-playlist-rename"]', () => $("#dialog").open);
  assert.equal($("#dialog input[name=name]").value, "Road trip");
  $("#dialog input[name=name]").value = "Night drive";
  $("#submit-dialog").click();
  await until(() => !$("#dialog").open && ui.edits.length === 2 && ui.idle());
  assert.deepEqual({ ...ui.edits[1] }, { volume: ui.volume.id, action: "rename", path: "Playlists/Road trip.m3u8", hash: "h1", name: "Night drive" });
  await until(() => ui.text(".music-head h2") === "Road trip" && ui.idle());
  $('.music-head [aria-label="Playlist actions"]').closest("details").open = true;
  await ui.click('[data-action="music-playlist-delete"]', () => $("#dialog").open);
  assert.equal(ui.text("#dialog-title"), "Delete playlist?");
  assert.ok($("#submit-dialog").classList.contains("danger"));
  $("#submit-dialog").click();
  await until(() => !$("#dialog").open && ui.edits.length === 3 && ui.idle());
  assert.deepEqual({ ...ui.edits[2] }, { volume: ui.volume.id, action: "delete", path: "Playlists/Road trip.m3u8", hash: "h1" });
});

test("renaming a playlist keeps it in Recent under its new file", async (t) => {
  const ui = await open(t, { library: withPlaylists() });
  const { $, w } = ui;
  await grid(ui);
  const key = `arca-music-recent:${ui.status().id}:${ui.volume.id}`;
  w.localStorage.setItem(key, JSON.stringify([{ kind: "playlist", id: "Playlists/Road trip.m3u8" }, { kind: "album", id: "keep" }]));
  ui.renamedTo = "Playlists/Night drive.m3u8";
  await ui.click('[data-action="music-tab"][data-id="playlists"]', () => $('.music-card[data-action="music-playlist"]'));
  await ui.click('.music-card[data-id="Playlists/Road trip.m3u8"]', () => $(".music-head"));
  $('.music-head [aria-label="Playlist actions"]').closest("details").open = true;
  await ui.click('[data-action="music-playlist-rename"]', () => $("#dialog").open);
  $("#dialog input[name=name]").value = "Night drive";
  $("#submit-dialog").click();
  await until(() => !$("#dialog").open && ui.edits.length === 1 && ui.idle());
  assert.deepEqual(
    JSON.parse(w.localStorage.getItem(key)).map((entry) => [entry.kind, entry.id]),
    [["playlist", "Playlists/Night drive.m3u8"], ["album", "keep"]],
  );
});

test("on a replica still syncing, an entry naming a file it does not have yet reads Not on this device yet", async (t) => {
  const ui = await open(t, { role: "replica", library: withPlaylists() });
  const { $, $$ } = ui;
  await grid(ui);
  ui.patch = (value) => ({ ...value, volumes: value.volumes.map((v) => ({ ...v, sync: { state: "syncing" } })) });
  await ui.poll();
  await ui.click('[data-action="music-tab"][data-id="playlists"]', () => $('.music-card[data-action="music-playlist"]'));
  await ui.click('.music-card[data-id="Playlists/Road trip.m3u8"]', () => $(".music-head"));
  assert.deepEqual(
    $$(".music-track-missing strong + span").map((el) => el.textContent),
    ["Not on this device yet", "Not in this folder"],
  );
});

test("a long track shows its progress, offers to pick it up and asks before it is deleted", async (t) => {
  const episode = track("Show/2026-10-06 Episode.mp3", { title: "Episode 412", artist: "Show", albumArtist: "Show", album: "Show", track: 1, duration: 18612 });
  const ui = await open(t, { library: () => ({ version: "v1", indexing: false, tracks: [episode] }) });
  const { $, w } = ui;
  const saved = await fetch(`http://127.0.0.1:${ui.daemon.port}/v1/audio-position`, {
    method: "POST",
    headers: { authorization: `Bearer ${ui.daemon.engine.config.adminToken}`, "content-type": "application/json" },
    body: JSON.stringify({ volume: ui.volume.id, path: episode.path, hash: episode.hash, position: 3730, duration: 18612, at: Date.now() - 240000 }),
  });
  assert.equal(saved.status, 200);
  await until(() => $(".music-page .music-artist-row") && ui.idle());
  await until(() => $(".resume-card"));
  assert.match($(".resume-card").textContent, /Episode 412.*Pick up where you left off.*1:02:10.*this device/s);
  await ui.click('[data-action="music-tab"][data-id="albums"]', () => $('.music-card[data-action="music-album"]'));
  await ui.click('.music-card[data-action="music-album"]', () => $(".music-tracks .music-track[data-path]"));
  assert.equal($(".music-track[data-path] .music-progress").getAttribute("value"), "20");
  assert.match($(".music-track[data-path] .music-track-play").textContent, /4 h 8 min left/);
  assert.equal($(".music-track[data-path] .music-left").textContent, "4 h 8 min left", "time left reads in the body face");
  assert.match(source("style.css"), /\n\.music-track-play > \.music-left,\n\.music-track-play > \.music-length \{\s*font-family: var\(--font-ui\);\s*font-size: var\(--text-body\);/);
  $(".music-track[data-path] .music-track-menu summary").click();
  w.document.querySelector('[data-action="music-delete"]').click();
  await until(() => w.document.querySelector("#dialog").hasAttribute("open"));
  assert.match(w.document.querySelector("#dialog").textContent, /Delete Episode 412\?.*removed from every device.*History keeps it/s);
});

test("audio position refresh detects progress within a minute and changes in device or completion", () => {
  const positions = new Map([["a", { volume: "music", path: "Show/episode.mp3", hash: "h1", position: 1200, updated: 1, device: "phone", name: "Phone" }]]);
  const finished = new Map();
  const before = audioPositionSignature(positions, finished, "music");
  positions.set("a", { ...positions.get("a"), position: 1215, updated: 2 });
  assert.notEqual(audioPositionSignature(positions, finished, "music"), before, "a fifteen-second save redraws the displayed progress");
  positions.set("a", { ...positions.get("a"), device: "laptop", name: "Laptop" });
  assert.notEqual(audioPositionSignature(positions, finished, "music"), before, "the Continue card refreshes its device label");
  positions.clear();
  finished.set("a", { volume: "music", path: "Show/episode.mp3", hash: "h1", updated: 3 });
  assert.notEqual(audioPositionSignature(positions, finished, "music"), before, "completion removes stale progress");
});

test("an open library refreshes Continue from the hub every 30 seconds", async (t) => {
  const episode = track("Show/2026-10-06 Episode.mp3", { title: "Episode 412", album: "Show", genre: "Podcast", duration: 18612 });
  const song = track("Miles/01 So What.mp3", { title: "So What", artist: "Miles Davis", album: "Kind of Blue", duration: 562 });
  const ui = await open(t, {
    library: () => ({ version: "v1", indexing: false, tracks: [episode, song] }),
    positions: (volume) => [{ volume: volume.id, path: episode.path, hash: episode.hash, position: 1200, duration: episode.duration, at: Date.now() - 60000 }],
  });
  await until(() => ui.$(".resume-card") && ui.idle());
  assert.match(ui.$(".resume-card").textContent, /20:00/);
  savePosition(ui.daemon.engine.store, { id: "other-device", name: "Phone" }, {
    volume: ui.volume.id,
    path: episode.path,
    hash: episode.hash,
    position: 1215,
    duration: episode.duration,
    at: Date.now(),
  });
  ui.audioPositionRefresh();
  await until(() => /20:15/.test(ui.$(".resume-card")?.textContent || ""));
  assert.match(ui.$(".resume-card").textContent, /Phone/);
});

test("podcast episodes get their own tab with shows and episodes newest first, and stay out of the music tabs", async (t) => {
  const old = track("The Wild Project/2026-10-01 Salud mental.mp3", { title: "Salud mental", album: "The Wild Project", genre: "Podcast", duration: 7500 });
  const fresh = track("The Wild Project/2026-10-08 Episodio 386.mp3", { title: "Episodio 386", album: "The Wild Project", genre: "Podcast", duration: 18606 });
  const song = track("Miles/01 So What.mp3", { title: "So What", artist: "Miles Davis", album: "Kind of Blue", duration: 562 });
  const ui = await open(t, { library: () => ({ version: "v1", indexing: false, tracks: [old, song, fresh] }) });
  const { $, $$ } = ui;
  await until(() => $(".music-page .music-artist-row") && ui.idle());
  assert.deepEqual(ui.tabs(), ["Artists", "Albums", "Recent", "Podcasts"]);
  assert.deepEqual(ui.artists(), ["Miles Davis"], "episodes are not artists");
  await ui.click('[data-action="music-tab"][data-id="podcasts"]', () => $('.music-card[data-action="music-show"]'));
  assert.match($('.music-card[data-action="music-show"]').textContent, /The Wild Project.*Oct 8/s);
  await ui.click('.music-card[data-action="music-show"]', () => $(".music-head h2"));
  assert.equal(ui.text(".music-head h2"), "The Wild Project");
  assert.match(ui.text(".music-head-info p"), /^2 episodes · 7 h 15 min$/);
  const titles = [...$$(".music-tracks .music-track[data-path] strong")].map((el) => el.textContent);
  assert.deepEqual(titles, ["Episodio 386", "Salud mental"], "newest first");
  assert.match($(".music-tracks .music-track[data-path] .music-track-play").textContent, /Oct 8, 2026/);
  assert.deepEqual($$(".music-tracks .music-track[data-path] .music-track-number").map((el) => el.textContent.trim()), ["", ""], "episodes are not numbered");
  assert.ok($(".music-tracks .music-track[data-path] .music-track-number [data-icon='play'], .music-tracks .music-track[data-path] .music-track-number svg"));
  assert.equal($(".music-track-head .music-track-play > span").textContent, "", "the header has no # either");
  assert.deepEqual($$(".music-tracks .music-track[data-path] .music-length").map((el) => el.textContent), ["5 h 10 min", "2 h 5 min"], "episode lengths read in hours and minutes");
  assert.equal($(".music-tracks .music-track[data-path] .music-track-play > .mono:last-child"), null);
  const header = () => $(".music-head .heading-actions .primary").textContent.trim();
  const headerButton = $(".music-head .heading-actions .primary");
  assert.equal(header(), "Play", "nothing plays yet");
  await ui.click(".music-tracks .music-track[data-path] .music-track-play", () => $("audio").playing);
  await until(() => header() === "Pause");
  assert.equal($(".music-head .heading-actions .primary").dataset.action, "music-tile-play", "the same button pauses what plays");
  assert.equal($(".music-head .heading-actions .primary"), headerButton, "the button is patched in place so keyboard focus stays on it");
  const playing = $(".music-tracks .music-track[data-path] .music-track-play").closest(".music-track").dataset.path;
  $("audio").pause();
  await until(() => header() === "Continue");
  assert.equal($(".music-head .heading-actions .primary").dataset.id, playing, "a paused episode resumes that very episode, not the first one of the show");
  assert.equal($(".music-head .heading-actions .primary"), headerButton);
});

test("a folder of only podcasts opens on its shows and offers no music tabs", async (t) => {
  const episode = track("Show/2026-10-08 Episode.mp3", { title: "Episode", album: "Show", genre: "Podcast", duration: 3000 });
  const ui = await open(t, { library: () => ({ version: "v1", indexing: false, tracks: [episode] }) });
  const { $ } = ui;
  await until(() => $('.music-card[data-action="music-show"]') && ui.idle());
  assert.deepEqual(ui.tabs(), [], "a lone Podcasts tab is never drawn");
  assert.equal($(".music-page .segmented"), null);
  assert.equal($(".music-page .folder-browser-tools"), null, "no tools row is left without tabs");
  assert.deepEqual(
    [...$(".heading-actions").children].map((el) => el.dataset.action || el.className),
    ["favorite-toggle", "music-mode", "details-menu folder-actions-menu"],
    "the header keeps the Favorites star, View folder and the actions menu, with no search button",
  );
  assert.equal($('[data-action="music-search-toggle"]'), null);
  assert.match(ui.text(".detail-title p"), /^1 episode · 1 show · /);
  assert.deepEqual(ui.crumbs(), ["Folders", "Music"]);
});

test("podcast shows resume from their own tile: in progress first, then New, then the rest, with no Continue tile", async (t) => {
  const day = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
  const episode = (show, n, title, duration = 4200) => track(`${show}/${day(n)} ${title}.mp3`, { title, album: show, genre: "Podcast", duration });
  const wild = episode("The Wild Project", 30, "#385 · Salud mental y redes");
  const radio = episode("Salud en la radio", 40, "Radio", 3000);
  const lex = episode("Lex Fridman Podcast", 1, "Lex", 6000);
  const corte = episode("Al Corte", 2, "Corte");
  const julian = episode("Julian Dorey Podcast", 3, "Julian");
  const old = episode("Hardcore History", 60, "History", 9000);
  const ui = await open(t, { library: () => ({ version: "v1", indexing: false, tracks: [wild, radio, lex, corte, julian, old] }) });
  const { $, $$, w } = ui;
  const saved = (row, position, updated) => ({ volume: ui.volume.id, path: row.path, hash: row.hash, position, duration: row.duration, device: "other", name: "Laptop", updated });
  const answer = { positions: [saved(radio, 1200, Date.now() - 60000), saved(wild, 1680, Date.now() - 600000)], finished: [{ volume: ui.volume.id, path: corte.path, hash: corte.hash, updated: Date.now() - 3600000 }] };
  ui.answers["/v1/audio-positions"] = () => answer;
  const names = () => [...$(".music-grid").children].map((el) => el.querySelector(".music-card strong").textContent);
  await until(() => $$(".music-continue-play").length === 2 && ui.idle());
  assert.equal($(".resume-card"), null);
  assert.equal($('.music-card[data-action="music-resume"]'), null, "there is no Continue tile");
  assert.deepEqual(names(), ["Salud en la radio", "The Wild Project", "Lex Fridman Podcast", "Julian Dorey Podcast", "Al Corte", "Hardcore History"]);
  const tile = (name) => [...$(".music-grid").children].find((el) => el.querySelector(".music-card strong").textContent === name);
  const wildTile = tile("The Wild Project");
  assert.ok(wildTile.classList.contains("music-continue"));
  const card = wildTile.querySelector(".music-card");
  assert.equal(card.dataset.action, "music-show", "the cover and name open the show");
  assert.equal(card.getAttribute("aria-label"), "The Wild Project, 42 min left");
  assert.equal(card.querySelector("strong + span").textContent, "42 min left");
  assert.equal(card.querySelector(".music-cover .music-cover-bar").getAttribute("value"), "40");
  const play = wildTile.querySelector(":scope > .music-continue-play");
  assert.ok(play, "the play button is a sibling of the card, not nested in it");
  assert.equal(play.getAttribute("aria-label"), "Continue #385 · Salud mental y redes, 42 min left");
  assert.equal(play.dataset.tooltip, "#385 · Salud mental y redes");
  assert.equal(card.hasAttribute("title"), false);
  assert.deepEqual(
    [...wildTile.querySelectorAll(".music-continue-menu .menu-items button")].map((el) => [el.dataset.action, el.textContent.trim()]),
    [["music-resume", "Continue"], ["music-resume-start", "Start over"], ["music-resume-clear", "Remove from Continue"], ["music-show", "Open show"]],
  );
  assert.equal(tile("Lex Fridman Podcast").querySelector(".music-continue-menu"), null, "a show without a position has no Continue menu");
  assert.equal(wildTile.querySelector(".music-continue-menu summary").getAttribute("aria-label"), "The Wild Project actions");
  assert.equal(tile("Lex Fridman Podcast").querySelector(".music-continue-play"), null, "shows without progress have no play button");
  const lexTile = tile("Lex Fridman Podcast");
  assert.equal(lexTile.querySelector(".music-cover > .pill.music-cover-new").textContent, "New", "a New show carries the pill inside its cover");
  assert.match(lexTile.querySelector("strong + span").textContent, /^[A-Z][a-z]{2} \d{1,2}(, \d{4})?$/, "its caption keeps only the day");
  assert.match(lexTile.getAttribute("aria-label"), /^Lex Fridman Podcast, New · [A-Z][a-z]{2} \d{1,2}(, \d{4})?$/, "screen readers still hear New");
  assert.equal(wildTile.querySelector(".music-cover-new"), null, "a show in progress is never New");
  assert.equal(tile("Al Corte").querySelector(".music-cover-new"), null, "a finished newest episode is played, not New");
  assert.match(tile("Al Corte").querySelector("strong + span").textContent, /^1 episode · /);
  await ui.click(".music-continue-play[data-id]", () => ui.played.length === 1);
  $("audio").dispatchEvent(new w.Event("loadedmetadata"));
  assert.equal($("audio").currentTime, 1200, "the first tile resumes its show's saved episode");
  assert.ok($(".music-grid"), "the grid stays on screen");
  await until(() => tile("Salud en la radio").querySelector(".music-continue-play").getAttribute("aria-label").startsWith("Pause "));
  assert.equal(tile("Salud en la radio").querySelector(".music-continue-play").dataset.symbol, "pause", "the loaded tile mirrors the player");
  Object.defineProperty($("audio"), "duration", { configurable: true, value: 3000 });
  $("audio").currentTime = 2990;
  await ui.click('.music-continue-play[data-symbol="pause"]', () => $("audio").paused);
  assert.equal(ui.played.length, 1, "the loaded tile pauses instead of restarting");
  await until(() => tile("Salud en la radio").querySelector(".music-continue-play")?.dataset.symbol === "play");
  assert.deepEqual(names(), ["Salud en la radio", "The Wild Project", "Lex Fridman Podcast", "Julian Dorey Podcast", "Al Corte", "Hardcore History"], "the order never moves while the root is on screen");
  await ui.click('.music-card[data-action="music-show"]', () => $(".music-head h2"));
  await ui.up("Music", () => $(".music-grid"));
  assert.deepEqual(names(), ["The Wild Project", "Lex Fridman Podcast", "Julian Dorey Podcast", "Al Corte", "Salud en la radio", "Hardcore History"], "reopening the root reorders: the finished show joins the rest");
  const css = source("style.css");
  assert.match(css, /\n\.music-card strong\.music-two \{[^}]*-webkit-line-clamp: 2;/);
  assert.match(css, /\n\.music-cover > \.pill\.music-cover-new \{\s+position: absolute;\s+top: var\(--space-2\);\s+left: var\(--space-2\);\s+z-index: 1;\s+padding-right: var\(--pill-left\);\s+background: var\(--surface\);\s+color: var\(--green\);\s+\}/, "the pill sits at the play button's inset with surface fill and accent ink");
  assert.doesNotMatch(css, /\.music-new\b/);
  assert.match(css, /\n\.music-continue-play \{[^}]*top: calc\(var\(--music-tile\) - var\(--control-height\) - var\(--space-2\) - var\(--space-3\)\);[^}]*width: calc\(var\(--control-height\) \+ var\(--space-2\)\);[^}]*background: var\(--fill\);/);
  assert.match(css, /\n\.music-continue:hover > \.music-continue-menu,\n\.music-continue:focus-within > \.music-continue-menu,/);
});

test("play on the paused loaded episode jumps to a later position another device saved after this desktop last played it", async (t) => {
  const day = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  const episode = track(`The Wild Project/${day} #385.mp3`, { title: "#385", album: "The Wild Project", genre: "Podcast", duration: 4200 });
  const ui = await open(t, { library: () => ({ version: "v1", indexing: false, tracks: [episode] }) });
  const { $, w } = ui;
  const row = (position, updated) => ({ volume: ui.volume.id, path: episode.path, hash: episode.hash, position, duration: 4200, device: "phone", name: "Android", updated });
  let answer = { positions: [row(1200, Date.now() - 60000)], finished: [] };
  ui.answers["/v1/audio-positions"] = () => answer;
  const audio = () => $("audio");
  const press = async (playing) => {
    $(".music-continue-play[data-id]").click();
    await until(() => audio().paused === !playing && ui.idle());
  };
  await until(() => $(".music-continue-play[data-id]") && ui.idle());
  await press(true);
  audio().dispatchEvent(new w.Event("loadedmetadata"));
  assert.equal(audio().currentTime, 1200);
  await until(() => $('.music-continue-play[data-symbol="pause"]'));
  audio().currentTime = 1500;
  audio().dispatchEvent(new w.Event("timeupdate"));
  await press(false);
  await new Promise((resolve) => setTimeout(resolve, 5));
  answer = { positions: [row(3480, Date.now())], finished: [] };
  await press(true);
  assert.equal(audio().currentTime, 3480, "the phone's newer place wins over the paused player's own");
  assert.equal(ui.played.length, 2);
  await new Promise((resolve) => setTimeout(resolve, 5));
  audio().dispatchEvent(new w.Event("timeupdate"));
  ui.command("toggle");
  await until(() => audio().paused);
  audio().currentTime = 600;
  ui.command("toggle");
  await until(() => !audio().paused && ui.idle());
  assert.equal(audio().currentTime, 600, "a position saved before this desktop last played it never moves the player");
});

test("a seek or Previous on this desktop while paused, and its own pause save, are never overridden", async (t) => {
  const day = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  const episode = track(`The Wild Project/${day} #385.mp3`, { title: "#385", album: "The Wild Project", genre: "Podcast", duration: 4200 });
  const ui = await open(t, { library: () => ({ version: "v1", indexing: false, tracks: [episode] }) });
  const { $, w } = ui;
  const row = (position, updated, device = "phone") => ({ volume: ui.volume.id, path: episode.path, hash: episode.hash, position, duration: 4200, device, name: "Android", updated });
  let answer = { positions: [row(1200, Date.now() - 60000)], finished: [] };
  ui.answers["/v1/audio-positions"] = () => answer;
  const audio = () => $("audio");
  const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
  const toggle = async (playing) => {
    ui.command("toggle");
    await until(() => audio().paused === !playing && ui.idle());
  };
  await until(() => $(".music-continue-play[data-id]") && ui.idle());
  $(".music-continue-play[data-id]").click();
  await until(() => !audio().paused && ui.idle());
  audio().dispatchEvent(new w.Event("loadedmetadata"));
  audio().currentTime = 1500;
  audio().dispatchEvent(new w.Event("timeupdate"));
  await toggle(false);
  await tick();
  answer = { positions: [row(1500, Date.now())], finished: [] };
  await tick();
  const seek = $('#music-player [data-player="seek"]');
  seek.value = "300";
  seek.dispatchEvent(new w.Event("input", { bubbles: true }));
  audio().dispatchEvent(new w.Event("seeked"));
  await toggle(true);
  assert.equal(audio().currentTime, 300, "a seek back here is newer than the other device's save");
  await toggle(false);
  answer = { positions: [row(1500, Date.now() + 60000, ui.status().id)], finished: [] };
  await toggle(true);
  assert.equal(audio().currentTime, 300, "this desktop's own save, stamped later by the hub, is not another device's place");
  await toggle(false);
  await tick();
  answer = { positions: [row(1500, Date.now())], finished: [] };
  await tick();
  ui.command("previous");
  assert.equal(audio().currentTime, 0);
  await toggle(true);
  assert.equal(audio().currentTime, 0, "Previous restarts the episode here and keeps it there");
});

test("a toggle while play waits for positions cancels it, a second play reuses it, and an offline hub skips the wait", async (t) => {
  const day = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  const episode = track(`The Wild Project/${day} #385.mp3`, { title: "#385", album: "The Wild Project", genre: "Podcast", duration: 4200 });
  const ui = await open(t, { role: "replica", library: () => ({ version: "v1", indexing: false, tracks: [episode] }) });
  const { $, w } = ui;
  const handlers = {};
  w.navigator.mediaSession.setActionHandler = (name, run) => (handlers[name] = run);
  const row = { volume: ui.volume.id, path: episode.path, hash: episode.hash, position: 1200, duration: 4200, device: "phone", name: "Android", updated: Date.now() - 60000 };
  let release = null;
  ui.answers["/v1/audio-positions"] = () => {
    if (!release) return { positions: [row], finished: [] };
    return new Promise((resolve) => {
      const done = () => resolve({ positions: [row], finished: [] });
      release.push(done);
      setTimeout(done, 3000);
    });
  };
  const audio = () => $("audio");
  await until(() => $(".music-continue-play[data-id]") && ui.idle());
  $(".music-continue-play[data-id]").click();
  await until(() => !audio().paused && ui.idle());
  ui.command("toggle");
  await until(() => audio().paused);
  const played = ui.played.length;
  release = [];
  ui.command("toggle");
  await until(() => release.length === 1);
  ui.command("toggle");
  release.splice(0).forEach((resolve) => resolve());
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(audio().paused, true, "the second toggle paused the pending play");
  assert.equal(ui.played.length, played);
  const first = handlers.play();
  const second = handlers.play();
  assert.equal(first, second, "a second play while waiting reuses the first");
  assert.equal(release.length, 1);
  release.splice(0).forEach((resolve) => resolve());
  await first;
  assert.equal(audio().paused, false);
  assert.equal(ui.played.length, played + 1);
  handlers.pause();
  await until(() => audio().paused);
  ui.patch = (value) => ({ ...value, hubUnavailable: true });
  await ui.poll();
  const asked = release.length;
  ui.command("toggle");
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(audio().paused, false, "an unreachable hub is not waited for");
  assert.equal(release.length, asked);
});

test("the synced jump follows podcast episodes of any length and never moves a music track", async (t) => {
  const day = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  const episode = track(`Short Show/${day} #12.mp3`, { title: "#12", album: "Short Show", genre: "Podcast", duration: 900 });
  const ui = await open(t, { library: () => ({ version: "v1", indexing: false, tracks: [episode] }) });
  const { $, w } = ui;
  const row = (position, updated) => ({ volume: ui.volume.id, path: episode.path, hash: episode.hash, position, duration: 900, device: "phone", name: "Android", updated });
  let answer = { positions: [row(300, Date.now() - 60000)], finished: [] };
  ui.answers["/v1/audio-positions"] = () => answer;
  const audio = () => $("audio");
  await until(() => $(".music-continue-play[data-id]") && ui.idle());
  $(".music-continue-play[data-id]").click();
  await until(() => !audio().paused && ui.idle());
  audio().dispatchEvent(new w.Event("loadedmetadata"));
  ui.command("toggle");
  await until(() => audio().paused);
  audio().currentTime = 320;
  await new Promise((resolve) => setTimeout(resolve, 5));
  answer = { positions: [row(700, Date.now())], finished: [] };
  ui.command("toggle");
  await until(() => !audio().paused && ui.idle());
  assert.equal(audio().currentTime, 700, "a fifteen-minute episode takes the newer place too");

  const song = track("Long Mix/01 Mix.mp3", { title: "Mix", artist: "DJ", album: "Long Mix", track: 1, duration: 4200 });
  const music = await open(t, { library: () => ({ version: "v1", indexing: false, tracks: [song] }) });
  const songRow = { volume: music.volume.id, path: song.path, hash: song.hash, position: 3480, duration: 4200, device: "phone", name: "Android", updated: Date.now() - 60000 };
  music.answers["/v1/audio-positions"] = () => ({ positions: [songRow], finished: [] });
  const player = () => music.$("audio");
  await until(() => music.$(".music-page") && music.idle());
  await music.click('[data-action="music-tab"][data-id="albums"]', () => music.$('.music-card[data-action="music-album"]'));
  await music.click('.music-card[data-action="music-album"]', () => music.$(".music-tracks .music-track[data-path]"));
  music.$(".music-tracks .music-track[data-path] .music-track-play").click();
  await until(() => music.played.length === 1 && !player().paused && music.idle());
  music.command("toggle");
  await until(() => player().paused);
  player().currentTime = 600;
  await new Promise((resolve) => setTimeout(resolve, 5));
  songRow.updated = Date.now();
  music.command("toggle");
  await until(() => !player().paused && music.idle());
  assert.equal(player().currentTime, 600, "a long music track resumes where this desktop paused it");
});

test("a desktop replica offers Continue only for episodes whose content it already holds", async (t) => {
  const day = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
  const episode = (show, n, title, extra = {}) => ({ ...track(`${show}/${day(n)} ${title}.mp3`, { title, album: show, genre: "Podcast", duration: 4200 }), ...extra });
  const held = episode("The Wild Project", 30, "Held");
  const arriving = episode("Al Corte", 2, "Arriving", { pending: true });
  const ui = await open(t, { role: "replica", library: () => ({ version: "v1", indexing: false, tracks: [held, arriving] }) });
  const { $, $$ } = ui;
  const saved = (row, position) => ({ volume: ui.volume.id, path: row.path, hash: row.hash, position, duration: row.duration, device: "other", name: "Laptop", updated: Date.now() - 60000 });
  ui.answers["/v1/audio-positions"] = () => ({ positions: [saved(arriving, 1200), saved(held, 600)], finished: [] });
  await until(() => $$(".music-continue-play").length === 1 && ui.idle());
  assert.deepEqual($$(".music-continue-play").map((el) => el.dataset.id), [held.path], "the episode still syncing has no play button");
  const tile = [...$(".music-grid").children].find((el) => el.querySelector(".music-card strong").textContent === "Al Corte");
  assert.equal(tile.classList.contains("music-continue"), false);
  await ui.click('.music-card[data-action="music-show"][aria-label^="Al Corte"]', () => $(".music-head h2"));
  assert.equal($('.music-head [data-action="music-resume"]'), null, "the show header offers Play, not Continue");
  assert.ok($('.music-head [data-action="music-play"]'));
});

test("long audio with no artist and no genre counts as a podcast episode, short untagged audio stays music", async (t) => {
  const spoken = track("Charla/2026-10-03 Episodio sin etiquetas.mp3", { title: "Episodio sin etiquetas", duration: 4200 });
  const loose = track("Loose/clip.mp3", { title: "Clip", duration: 180 });
  const ui = await open(t, { library: () => ({ version: "v1", indexing: false, tracks: [spoken, loose] }) });
  const { $ } = ui;
  await until(() => $(".music-page .music-artist-row") && ui.idle());
  assert.deepEqual(ui.artists(), ["Unknown artist"]);
  await ui.click('[data-action="music-tab"][data-id="podcasts"]', () => $('.music-card[data-action="music-show"]'));
  assert.match($('.music-card[data-action="music-show"]').textContent, /Charla.*Oct 3/s);
});

test("the sleep menu closes on a choice, Escape and an outside click, and its tooltip never covers it", async (t) => {
  const ui = await open(t);
  const { $, w } = ui;
  await grid(ui);
  await playAlbum(ui);
  const menu = () => $("#music-player .sleep-menu");
  const summary = () => $("#music-player .sleep-button");
  summary().click();
  assert.equal(menu().open, true);
  summary().focus();
  await new Promise((resolve) => setTimeout(resolve, 260));
  assert.equal(w.document.querySelector(".tooltip"), null, "no tooltip over the open menu");
  summary().dispatchEvent(new w.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  assert.equal(menu().open, false, "Escape closes it");
  summary().click();
  $(".music-head h2").click();
  assert.equal(menu().open, false, "an outside click closes it");
  summary().click();
  $('#music-player [data-sleep="30"]').click();
  assert.equal(menu().open, false, "a choice closes it");
  assert.ok(menu().classList.contains("sleep-active"));
  const css = source("style.css");
  assert.match(css, /\n\.sleep-menu > \.sleep-button\.ghost\.icon-button \{[^}]*width: auto;/, "the running label widens the button instead of overlapping mute");
  assert.match(css, /\n\.sleep-active > \.sleep-button\.ghost\.icon-button \{\s*color: var\(--green\);/, "a running timer is accent");
});

test("an audio library has one trail from Folders: the folder header and tabs only at its root, each crumb but the last opens its level", async (t) => {
  const episode = track("Show/2026-10-08 Episode.mp3", { title: "Episode", album: "Show", genre: "Podcast", duration: 3000 });
  const ui = await open(t, { library: () => ({ version: "v1", indexing: false, tracks: [...TRACKS, episode] }) });
  const { $, $$, w } = ui;
  await grid(ui);
  const links = () => $$("#content .music-trail button").map((el) => el.textContent.trim());
  const root = () => !!$(".detail-title h1") && !!$(".music-page .segmented");
  assert.deepEqual(ui.crumbs(), ["Folders", "Music"]);
  assert.deepEqual(links(), ["Folders"]);
  assert.ok(root(), "the root keeps the folder header and its tabs");
  assert.equal($("#content .back"), null, "no back link besides the trail");
  await ui.click('.music-artist-row[data-id*="miles davis"]', () => $('[data-action="music-shuffle-artist"]'));
  assert.deepEqual(ui.crumbs(), ["Folders", "Music", "Miles Davis"]);
  assert.deepEqual(links(), ["Folders", "Music"]);
  assert.equal($$("#content .music-trail").length, 1);
  assert.equal($("#content .back"), null);
  assert.equal($(".detail-title"), null, "the artist header is the page header");
  assert.equal($(".music-page .segmented"), null);
  await ui.click('.music-card[data-action="music-album"]', () => $('[data-action="music-play"]'));
  assert.deepEqual(ui.crumbs(), ["Folders", "Music", "Miles Davis", "Kind of Blue"]);
  assert.equal($("#content .back"), null);
  $("#content").dispatchEvent(new w.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await until(() => ui.text(".music-head h2") === "Miles Davis" && ui.idle());
  assert.deepEqual(ui.crumbs(), ["Folders", "Music", "Miles Davis"], "Escape goes up one level");
  await ui.click('.music-card[data-action="music-album"]', () => $('[data-action="music-play"]'));
  w.history.back();
  await until(() => ui.text(".music-head h2") === "Miles Davis" && ui.idle());
  assert.deepEqual(ui.crumbs(), ["Folders", "Music", "Miles Davis"], "browser Back goes up one level");
  w.history.back();
  await until(() => root() && !$(".music-head") && ui.idle());
  assert.deepEqual(ui.crumbs(), ["Folders", "Music"], "going up never leaves a page to replay on Back");
  await ui.click('.music-artist-row[data-id*="miles davis"]', () => $('[data-action="music-shuffle-artist"]'));
  await ui.click('.music-card[data-action="music-album"]', () => $('[data-action="music-play"]'));
  await ui.up("Music", () => root() && !$(".music-head"));
  w.history.forward();
  await until(() => ui.text(".music-head h2") === "Miles Davis" && ui.idle());
  w.history.back();
  await until(() => root() && !$(".music-head") && ui.idle());
  await ui.click('[data-action="music-tab"][data-id="podcasts"]', () => $('.music-card[data-action="music-show"]'));
  await ui.click('.music-card[data-action="music-show"]', () => ui.text(".music-head h2") === "Show");
  assert.deepEqual(ui.crumbs(), ["Folders", "Music", "Show"]);
  assert.equal($("#content .back"), null);
  assert.equal($(".detail-title"), null);
  await ui.up("Folders", () => $(".folder-card"));
});

test("the library trail is a quiet path at the control size: soft 24 px crumbs, 4 px gaps, a bold current place cut with an ellipsis", () => {
  const css = source("style.css");
  assert.match(css, /\n\.folder-breadcrumb\.music-trail \{[^}]*min-height: var\(--space-6\);[^}]*gap: var\(--space-1\);[^}]*overflow: hidden;[^}]*padding: 0;[^}]*border-bottom: 0;[^}]*font-size: var\(--text-control\);/);
  assert.match(css, /\n\.music-trail \.small-button \{\s+height: var\(--space-6\);\s+min-height: var\(--space-6\);\s+padding: 0 var\(--space-1\);\s+border-radius: var\(--r-small\);\s+color: var\(--soft\);/);
  assert.match(css, /\n\.music-trail \[aria-current\] \{\s+min-width: calc\(var\(--detail-tile\) \* 2\);\s+flex-shrink: 1;\s+overflow: hidden;\s+text-overflow: ellipsis;\s+font-weight: 600;/);
  assert.doesNotMatch(css, /text-button/);
  assert.match(source("app.js"), /button\(escape\(label\), action, id, "ghost small-button"\)/);
});

test("an episode chosen in the search resumes from its synced position, and its row says the time left", async (t) => {
  const older = track("The Wild Project/2026-10-01 Salud mental.mp3", { title: "Salud mental", album: "The Wild Project", genre: "Podcast", duration: 4200 });
  const ui = await open(t, { library: () => ({ version: "v1", indexing: false, tracks: [...TRACKS, older] }) });
  const { $, w } = ui;
  await fetch(`http://127.0.0.1:${ui.daemon.port}/v1/audio-position`, {
    method: "POST",
    headers: { authorization: `Bearer ${ui.daemon.engine.config.adminToken}`, "content-type": "application/json" },
    body: JSON.stringify({ volume: ui.volume.id, path: older.path, hash: older.hash, position: 1200, duration: 4200, at: Date.now() }),
  });
  const show = buildLibrary({ tracks: [older] }).shows[0];
  ui.answers["/v1/search?"] = () => ({
    groups: [{ type: "episodes", count: 1, rows: [{ volume: ui.volume.id, folder: "Music", path: older.path, hash: older.hash, title: "Salud mental", show: "The Wild Project", showId: show.id, cover: null, duration: 4200, date: "2026-10-01" }] }],
  });
  await grid(ui);
  await until(() => $(".resume-card") && ui.idle());
  w.document.body.dispatchEvent(new w.KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true }));
  const dialog = w.document.getElementById("palette");
  const input = dialog.querySelector(".pal-input");
  input.value = "salud";
  input.dispatchEvent(new w.Event("input", { bubbles: true }));
  await until(() => dialog.querySelector('[aria-label="Episodes"] [data-pal]'));
  assert.match(dialog.querySelector('[aria-label="Episodes"] [data-pal]').textContent, /The Wild Project · 50 min left\s*Resume/);
  w.document.body.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await until(() => ui.played.length === 1 && ui.idle());
  assert.equal(ui.text(".music-player-track strong"), "Salud mental");
  assert.equal(ui.text(".music-head h2"), "The Wild Project");
  $("audio").dispatchEvent(new w.Event("loadedmetadata"));
  assert.equal($("audio").currentTime, 1200, "the episode resumes where it was left");
});

test("the resume card is one section gap above the library, not more", () => {
  const css = source("style.css");
  const card = /\n\.resume-card \{[^}]*\}/.exec(css)[0];
  assert.match(card, /margin-bottom: calc\(var\(--section-gap\) - var\(--space-4\)\);/);
  assert.match(css, /\n\.music-page \{[^}]*gap: var\(--space-4\);/);
});

test("an episode's play glyph shows only on hover or focus, and its length reads in the body face", () => {
  const css = source("style.css");
  assert.match(css, /\n\.music-episodes \.music-track-number > \* \{[^}]*visibility: hidden;/);
  assert.match(css, /\n\.music-episodes \.music-track-play:is\(:hover, :focus-visible\) > \.music-track-number > \* \{\s*visibility: visible;/);
  assert.match(css, /\n\.music-track-play > \.music-left,\n\.music-track-play > \.music-length \{\s*font-family: var\(--font-ui\);/);
});

test("an episode row keeps room for its time left beside the show and date", () => {
  assert.match(source("style.css"), /\n\.music-episodes \.music-track-play \{\s*grid-template-columns: var\(--space-6\) minmax\(0, 2fr\) minmax\(0, 1fr\) calc\(var\(--space-6\) \* 4\);/);
});

test("an episode never inherits music's shuffle or repeat, music gets them back, and End of episode ends with the item it was set on", async (t) => {
  const old = track("Show/2026-10-01 Older.mp3", { title: "Older", album: "Show", genre: "Podcast", duration: 3000 });
  const fresh = track("Show/2026-10-08 Newer.mp3", { title: "Newer", album: "Show", genre: "Podcast", duration: 3000 });
  const ui = await open(t, { library: () => ({ version: "v1", indexing: false, tracks: [...TRACKS, old, fresh] }) });
  const { $, $$, w } = ui;
  await grid(ui);
  await playAlbum(ui);
  $('#music-player [data-player="repeat"]').click();
  $('#music-player [data-player="repeat"]').click();
  $('#music-player [data-player="shuffle"]').click();
  assert.equal($('#music-player [data-player="repeat"]').getAttribute("aria-label"), "Repeat one");
  await ui.up("Music", () => $(".music-page .segmented"));
  await ui.click('[data-action="music-tab"][data-id="podcasts"]', () => $('.music-card[data-action="music-show"]'));
  await ui.click('.music-card[data-action="music-show"]', () => $(".music-head h2"));
  let before = ui.played.length;
  $$(".music-tracks .music-track[data-path] .music-track-play")[0].click();
  await until(() => ui.played.length === before + 1 && ui.idle());
  assert.equal(ui.text(".music-player-track strong"), "Newer");
  before = ui.played.length;
  $("audio").dispatchEvent(new w.Event("ended"));
  await until(() => ui.played.length === before + 1 && ui.idle());
  assert.equal(ui.text(".music-player-track strong"), "Older", "the show plays on in order instead of repeating or shuffling");
  $("#music-player .sleep-button").click();
  $('#music-player [data-sleep="end"]').click();
  assert.ok($("#music-player .sleep-menu").classList.contains("sleep-active"));
  before = ui.played.length;
  $$(".music-tracks .music-track[data-path] .music-track-play")[0].click();
  await until(() => ui.played.length === before + 1 && ui.idle());
  assert.equal(ui.text(".music-player-track strong"), "Newer");
  assert.equal($("#music-player .sleep-menu").classList.contains("sleep-active"), false, "leaving the episode turns End of episode off");
  await ui.up("Music", () => $(".music-page .segmented"));
  await playAlbum(ui);
  assert.equal($('#music-player [data-player="repeat"]').getAttribute("aria-label"), "Repeat one", "music keeps its repeat");
  assert.equal($('#music-player [data-player="shuffle"]').getAttribute("aria-pressed"), "true", "and its shuffle");
});

test("the resume card menu removes the item from Continue and the next newest position takes the card", async (t) => {
  const first = track("Show/2026-10-06 Episode 1.mp3", { title: "Episode 1", artist: "Show", albumArtist: "Show", album: "Show", track: 1, duration: 18612 });
  const second = track("Show/2026-10-07 Episode 2.mp3", { title: "Episode 2", artist: "Show", albumArtist: "Show", album: "Show", track: 2, duration: 18612 });
  const at = Date.now();
  const ui = await open(t, {
    library: () => ({ version: "v1", indexing: false, tracks: [first, second] }),
    positions: (volume) => [
      { volume: volume.id, path: first.path, hash: first.hash, position: 1300, duration: 18612, at: at - 60000 },
      { volume: volume.id, path: second.path, hash: second.hash, position: 2400, duration: 18612, at },
    ],
  });
  const { $, $$ } = ui;
  const url = `http://127.0.0.1:${ui.daemon.port}`;
  await until(() => $(".music-page .music-artist-row") && ui.idle());
  await until(() => $(".resume-card"));
  assert.match($(".resume-card").textContent, /Episode 2/);
  assert.deepEqual(
    $$(".resume-card .resume-menu .menu-items button").map((el) => [el.dataset.action, el.textContent.trim()]),
    [["music-resume-clear", "Remove from Continue"]],
  );
  $(".resume-card .resume-menu summary").click();
  $('.resume-card [data-action="music-resume-clear"]').click();
  await until(() => /Episode 1/.test($(".resume-card")?.textContent || ""));
  const { positions, finished } = await (await fetch(url + "/v1/audio-positions", { headers: { authorization: `Bearer ${ui.daemon.engine.config.adminToken}` } })).json();
  assert.deepEqual(positions.map((row) => row.path), [first.path]);
  assert.deepEqual(finished.map((row) => row.path), [second.path]);
});

test("a show tile's menu removes its episode from Continue and the tile falls back to its normal state", async (t) => {
  const day = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
  const episode = (show, n, title) => track(`${show}/${day(n)} ${title}.mp3`, { title, album: show, genre: "Podcast", duration: 4200 });
  const wild = episode("The Wild Project", 30, "#385");
  const radio = episode("Salud en la radio", 40, "Radio");
  const ui = await open(t, {
    library: () => ({ version: "v1", indexing: false, tracks: [wild, radio] }),
    positions: (volume) => [
      { volume: volume.id, path: wild.path, hash: wild.hash, position: 1680, duration: 4200, at: Date.now() - 60000 },
    ],
  });
  const { $, $$ } = ui;
  const url = `http://127.0.0.1:${ui.daemon.port}`;
  await until(() => $$(".music-continue-play").length === 1 && ui.idle());
  assert.equal($$('.music-grid [data-action="music-resume-clear"]').length, 1, "only the tile with a position offers it");
  $(".music-continue-menu summary").click();
  $('.music-continue-menu [data-action="music-resume-clear"]').click();
  await until(() => $$(".music-continue-play").length === 0);
  assert.equal($(".music-cover-bar"), null);
  assert.equal($$('.music-grid [data-action="music-resume-clear"]').length, 0);
  const { positions, finished } = await (await fetch(url + "/v1/audio-positions", { headers: { authorization: `Bearer ${ui.daemon.engine.config.adminToken}` } })).json();
  assert.deepEqual(positions, []);
  assert.deepEqual(finished.map((row) => row.path), [wild.path]);
});

test("when the hub already holds a newer row the card's removal changes nothing locally and rereads the hub", async (t) => {
  const first = track("Show/2026-10-06 Episode 1.mp3", { title: "Episode 1", artist: "Show", albumArtist: "Show", album: "Show", track: 1, duration: 18612 });
  const ui = await open(t, {
    library: () => ({ version: "v1", indexing: false, tracks: [first] }),
    positions: (volume) => [{ volume: volume.id, path: first.path, hash: first.hash, position: 1300, duration: 18612, at: Date.now() - 60000 }],
  });
  const { $ } = ui;
  await until(() => $(".music-page .music-artist-row") && ui.idle());
  await until(() => $(".resume-card"));
  savePosition(ui.daemon.engine.store, { id: "other", name: "Other" }, { volume: ui.volume.id, path: first.path, hash: first.hash, position: 3000, duration: 18612, at: Date.now() + 30000 });
  $(".resume-card .resume-menu summary").click();
  $('.resume-card [data-action="music-resume-clear"]').click();
  await until(() => /50:00/.test($(".resume-card")?.textContent || ""));
  assert.match($(".resume-card").textContent, /Episode 1.*Other/s);
});

test("album and playlist pages share one Play button that follows playback", () => {
  const source = fs.readFileSync(new URL("../apps/desktop/src/app.js", import.meta.url), "utf8");
  assert.match(source, /\$\{musicHeadPlay\(v, album\)\}\$\{button\("Shuffle"/);
  assert.match(source, /list\.tracks\.length \? musicHeadPlay\(v, list\) \+ button\("Shuffle"/);
  assert.match(source, /if \(name === "music-toggle"\) return musicPlayPause\(\);/);
  assert.match(source, /"music-tile-play",\s+"music-toggle",/, "the toggle is a navigation action like the tile's");
});

test("an album page's Play follows any playback of its tracks, and starts the album again once it has ended", async (t) => {
  const ui = await open(t);
  const { $, w } = ui;
  await until(() => $(".music-page .music-artist-row") && ui.idle());
  await ui.click('.music-artist-row[data-id*="miles davis"]', () => $('.music-head [data-action="music-shuffle-artist"]'));
  $('.music-head [data-action="music-shuffle-artist"]').click();
  await until(() => ui.played.length === 1 && ui.idle());
  await ui.click('.music-card[data-action="music-album"]', () => $('.music-head [data-action="music-toggle"], .music-head [data-action="music-play"]'));
  const primary = () => $(".music-head .heading-actions .primary");
  await until(() => primary().textContent.trim() === "Pause");
  assert.equal(primary().dataset.action, "music-toggle", "a track of this album plays from an artist shuffle, so its page offers Pause");
  Object.defineProperty($("audio"), "ended", { configurable: true, get: () => true });
  $("audio").pause();
  await until(() => primary().dataset.action === "music-play");
  assert.equal(primary().textContent.trim(), "Play", "after the last track ended Play starts the album from the top");
  delete $("audio").ended;
});

test("only the song that plays carries live progress, inside its columns: a row that stops being current gets its length back", async (t) => {
  const ui = await open(t);
  const { $, $$ } = ui;
  await until(() => $(".music-page .music-artist-row") && ui.idle());
  await ui.click('.music-artist-row[data-id*="miles davis"]', () => $('.music-head [data-action="music-shuffle-artist"]'));
  await ui.click('.music-card[data-action="music-album"]', () => $('.music-head [data-action="music-play"]'));
  const rows = () => $$(".music-tracks .music-track[data-path]");
  const first = rows()[0];
  const before = first.querySelector(".music-track-play > .mono:last-child").textContent;
  $('.music-head [data-action="music-play"]').click();
  await until(() => ui.played.length === 1 && first.classList.contains("playing"));
  const audio = $("audio");
  Object.defineProperty(audio, "duration", { configurable: true, get: () => 200 });
  Object.defineProperty(audio, "currentTime", { configurable: true, get: () => 3 });
  audio.dispatchEvent(new ui.w.Event("timeupdate"));
  await until(() => first.querySelector(":scope > .music-row-line"));
  assert.equal(first.querySelector(".music-track-play > .mono:last-child").textContent, "−3:17", "the current song counts down in the length column");
  assert.equal(first.querySelector(".music-left"), null, "in the same figures as the other lengths");
  assert.equal(first.querySelector(".music-sub .music-progress"), null, "no second bar pushes the artist out of line");
  assert.equal(first.querySelector(":scope > .music-row-line").value, 2, "the progress runs along the row's edge");
  $('#music-player [data-player="next"]').click();
  await until(() => !first.classList.contains("playing"));
  assert.equal(first.querySelector(".music-progress, .music-row-line"), null, "the track that stopped being current keeps no bar");
  assert.equal(first.querySelector(".music-track-play > .mono:last-child").textContent, before, "and shows its length again");
  assert.equal(first.querySelector(".music-left"), null);
});

test("a long episode that earned a saved position while playing keeps its bar when you skip away", () => {
  const source = fs.readFileSync(new URL("../apps/desktop/src/app.js", import.meta.url), "utf8");
  assert.match(source, /if \(!playing && !audioPositions\.has\(positionKey\(list\.dataset\.volume, row\.dataset\.path\)\)\) \{\s+row\.querySelector\("\.music-progress\[data-live\]"\)\?\.remove\(\);/);
});

test("the playing song's line sits on the row's bottom edge and hides a saved bar under the artist", () => {
  const css = fs.readFileSync(new URL("../apps/desktop/src/style.css", import.meta.url), "utf8");
  const source = fs.readFileSync(new URL("../apps/desktop/src/app.js", import.meta.url), "utf8");
  assert.match(css, /\n\.music-row-line \{\s+position: absolute;\s+inset: auto 0 0;\s+width: 100%;\s+height: 2px;/);
  assert.match(css, /\n\.music-track:last-child > \.music-row-line \{\s+inset: auto var\(--r-surface\) 0;\s+width: auto;/, "the last row's line stays inside the card's rounded corners");
  assert.match(css, /\n\.music-track\.playing:not\(\.music-track-episode\) \.music-sub > \.music-progress \{\s+display: none;/);
  assert.match(source, /<div class="music-track\$\{row\.track\.podcast \? " music-track-episode" : ""\}\$\{awayClass\(held\)\}"/, "an episode is marked wherever it is listed");
  assert.match(source, /if \(length\.classList\.contains\("music-left"\)\) length\.dataset\.wasLeft = "";/);
  assert.match(source, /length\.classList\.toggle\("music-left", length\.dataset\.wasLeft !== undefined\);/, "a saved row gets its time-left face back when it stops playing");
  assert.match(css, /\n\.music-row-line::-webkit-progress-value \{\s+background: var\(--green\);/);
});

test("while a slow hub still sends a streamed library, the daemon's saved answers keep the window asking until the new one lands", async (t) => {
  let reads = 0;
  const ui = await open(t, {
    role: "replica",
    library: () => {
      reads++;
      if (reads === 1) return { version: "v1", indexing: false, saved: true, tracks: TRACKS };
      if (reads < 4) return { version: "v1", indexing: false, unchanged: true, saved: true };
      return { version: "v2", indexing: false, tracks: TRACKS.filter((row) => !row.path.startsWith("Miles Davis/")) };
    },
  });
  await until(() => reads >= 4 && ui.idle());
  await until(() => !ui.$$(".music-page .music-artist-row").some((row) => row.textContent.includes("Miles Davis")));
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(reads, 4, "a live answer ends the asking");
});

test("Continue and Start over play the episode inside its show and a long track inside its album, with Next enabled", async (t) => {
  const episode = (day, title) => track(`Show/${day} ${title}.mp3`, { title, album: "Show", genre: "Podcast", duration: 4200 });
  const newest = episode("2026-10-08", "Three");
  const middle = episode("2026-10-07", "Two");
  const oldest = episode("2026-10-06", "One");
  const side = (n) => track(`Live/0${n}.mp3`, { title: `Set ${n}`, artist: "Band", albumArtist: "Band", album: "Live", track: n, duration: 3000 });
  const sets = [side(1), side(2)];
  const at = Date.now();
  const ui = await open(t, {
    library: () => ({ version: "v1", indexing: false, tracks: [newest, middle, oldest, ...sets] }),
    positions: (volume) => [
      { volume: volume.id, path: middle.path, hash: middle.hash, position: 1300, duration: 4200, at: at - 60000 },
      { volume: volume.id, path: sets[0].path, hash: sets[0].hash, position: 900, duration: 3000, at },
    ],
  });
  const { $, w } = ui;
  const next = () => $('#music-player [data-player="next"]');
  const enabled = () => next() && !next().disabled && next().getAttribute("aria-disabled") !== "true";
  const loaded = (title) => until(() => $("#music-player")?.textContent.includes(title) && ui.idle());
  await until(() => $(".resume-card") && ui.idle());
  assert.match($(".resume-card").textContent, /Set 1/);
  $('.resume-card [data-action="music-resume"]').click();
  await loaded("Set 1");
  $("audio").dispatchEvent(new w.Event("loadedmetadata"));
  assert.equal($("audio").currentTime, 900);
  assert.ok(enabled(), "the album follows a long track");
  next().click();
  await loaded("Set 2");

  await ui.click('[data-action="music-tab"][data-id="podcasts"]', () => $(".music-continue-play[data-id]"));
  for (const [selector, position] of [
    [".music-continue-play[data-id]", 1300],
    ['.music-continue-menu [data-action="music-resume"]', 1300],
    ['.music-continue-menu [data-action="music-resume-start"]', 0],
  ]) {
    const played = ui.played.length;
    $("audio").currentTime = 0;
    $(selector).click();
    await until(() => ui.played.length > played && ui.idle());
    await loaded("Two");
    $("audio").dispatchEvent(new w.Event("loadedmetadata"));
    assert.equal(Math.round($("audio").currentTime), position, selector);
    assert.ok(enabled(), selector);
    next().click();
    await loaded("One");
  }
});

test("an episode's player skips 15 s back and 30 s forward, links the show once and shows a date only when it has one", async (t) => {
  const dated = track("Show/2026-10-08 One.mp3", { title: "One", album: "Show", genre: "Podcast", duration: 3000 });
  const bonus = track("Show/Bonus.mp3", { title: "Bonus", album: "Show", genre: "Podcast", duration: 3000 });
  const song = track("Miles/01 So What.mp3", { title: "So What", artist: "Miles Davis", album: "Kind of Blue", duration: 562 });
  const ui = await open(t, { library: () => ({ version: "v1", indexing: false, tracks: [dated, bonus, song] }) });
  const { $, $$, w } = ui;
  const controls = () => $$("#music-player .music-player-controls button").map((el) => el.getAttribute("aria-label"));
  await until(() => $(".music-page .music-artist-row") && ui.idle());
  await ui.click('[data-action="music-tab"][data-id="podcasts"]', () => $('.music-card[data-action="music-show"]'));
  await ui.click('.music-card[data-action="music-show"]', () => $(".music-tracks .music-track[data-path]"));
  const row = (path) => $$(".music-tracks .music-track[data-path]").find((el) => el.dataset.path === path).querySelector(".music-track-play");
  row(dated.path).click();
  await until(() => ui.text(".music-player-track strong") === "One" && ui.idle() && !$("audio").paused);
  assert.deepEqual(controls(), ["Back 15 seconds", "Previous", "Pause", "Next", "Forward 30 seconds"]);
  assert.deepEqual($$("#music-player .video-skip-count").map((el) => el.textContent), ["15", "30"]);
  const audio = $("audio");
  audio.currentTime = 100;
  $('#music-player [data-player="forward30"]').click();
  assert.equal(audio.currentTime, 130);
  $('#music-player [data-player="back15"]').click();
  assert.equal(audio.currentTime, 115);
  audio.currentTime = 5;
  $('#music-player [data-player="back15"]').click();
  assert.equal(audio.currentTime, 0, "never before the start");
  audio.currentTime = 60;
  audio.dispatchEvent(new w.Event("error"));
  await until(() => ui.idle());
  $('#music-player [data-player="forward30"]').click();
  assert.equal(audio.currentTime, 60, "nothing to skip in an episode that failed");
  assert.equal(ui.text(".music-player-track p"), "Show · Oct 8, 2026");
  assert.deepEqual($$("#music-player .music-player-link").map((el) => [el.textContent, el.dataset.player]), [["Show", "show"]], "the date is not a link");
  assert.equal($("#music-mini .music-mini-track").getAttribute("aria-label"), "One, Show, open Show");
  row(bonus.path).click();
  await until(() => ui.text(".music-player-track strong") === "Bonus" && ui.idle());
  assert.equal(ui.text(".music-player-track p"), "Show", "no dot without a date");
  await ui.click('[data-action="music-crumb"][data-id="0"]', () => $('[data-action="music-tab"][data-id="albums"]'));
  await ui.click('[data-action="music-tab"][data-id="albums"]', () => $('.music-card[data-action="music-album"]'));
  await ui.click('.music-card[data-action="music-album"]', () => $(".music-tracks .music-track[data-path]"));
  row(song.path).click();
  await until(() => ui.text(".music-player-track strong") === "So What" && ui.idle());
  assert.deepEqual(controls().filter((name) => /Shuffle|Repeat|seconds/.test(name)), ["Shuffle", "Repeat"], "music keeps shuffle and repeat");
  assert.equal(ui.text(".music-player-track p"), "Miles Davis · Kind of Blue");
});

test("under 760px the resume card's buttons take a second line and an episode's still narrows", () => {
  const css = source("style.css");
  const at = css.lastIndexOf("@media screen and (max-width: 760px)");
  const narrow = css.slice(at, css.indexOf("\n}\n", at));
  assert.match(narrow, /\.resume-card \{\s*flex-wrap: wrap;/);
  assert.match(narrow, /\.resume-card > \.primary \{\s*margin-left: calc\(var\(--detail-tile\) \+ var\(--row-gap\)\);/);
  assert.match(narrow, /\.video-episode-play \{\s*grid-template-columns: calc\(var\(--detail-tile\) \* 2\) minmax\(0, 1fr\);/);
  for (const rule of ["\n.resume-card {", "\n.resume-text {", "\n.video-episode-play {"]) assert.ok(css.lastIndexOf(rule) < at, `${rule.trim()} comes before its narrow override`);
});

test("Next before a resumed episode's metadata arrives leaves the skips working on the next one", async (t) => {
  const episode = (day, title) => track(`Show/${day} ${title}.mp3`, { title, album: "Show", genre: "Podcast", duration: 4200 });
  const [middle, oldest] = [episode("2026-10-07", "Two"), episode("2026-10-06", "One")];
  const ui = await open(t, {
    library: () => ({ version: "v1", indexing: false, tracks: [middle, oldest] }),
    positions: (volume) => [{ volume: volume.id, path: middle.path, hash: middle.hash, position: 1300, duration: 4200, at: Date.now() }],
  });
  const { $ } = ui;
  const loaded = (title) => until(() => ui.text(".music-player-track strong") === title && ui.idle() && !$("audio").paused);
  await until(() => $(".music-continue-play[data-id]") && ui.idle());
  $(".music-continue-play[data-id]").click();
  await loaded("Two");
  $('#music-player [data-player="next"]').click();
  await loaded("One");
  $("audio").currentTime = 100;
  $('#music-player [data-player="forward30"]').click();
  assert.equal($("audio").currentTime, 130);
});
