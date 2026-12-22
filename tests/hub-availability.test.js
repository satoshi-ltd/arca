import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs";
import os from "node:os";
import net from "node:net";
import http from "node:http";
import path from "node:path";
import { init, digest } from "../packages/daemon/storage.js";
import { start } from "../packages/daemon/server.js";
import { HUB_UNAVAILABLE } from "../packages/daemon/engine.js";
import { canWatchDirectory, withWatchEvent } from "./watch-support.js";

async function setup(t, options = { timer: false }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "arca-availability-"));
  const nodes = [];
  t.after(async () => {
    for (const n of nodes.reverse()) await n.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  async function node(name, role, extra = {}) {
    const home = path.join(root, name);
    init(home, { name, role, port: 0 });
    const n = await start(home, { ...options, ...extra });
    nodes.push(n);
    n.api = async (route, data, credential = n.engine.config.adminToken) => {
      const r = await fetch(`http://127.0.0.1:${n.port}${route}`, {
        method: data === undefined ? "GET" : "POST",
        headers: {
          Authorization: `Bearer ${credential}`,
          "X-Arca-Directories": "1",
          "X-Arca-Path-Transitions": "1",
          "Content-Type": "application/json",
        },
        ...(data === undefined ? {} : { body: JSON.stringify(data) }),
      }).catch((error) => {
        throw new Error(
          `${name} ${route}: ${error.cause?.code || error.cause?.message || error.message}`,
          { cause: error },
        );
      });
      const body = await r.json();
      if (!r.ok)
        throw Object.assign(new Error(body.error), {
          status: r.status,
          code: body.code,
        });
      return body;
    };
    n.sync = () => n.engine.exclusive(() => n.engine.cycle());
    return n;
  }
  const hub = await node("hub", "hub");
  const volume = await hub.api("/v1/volumes", { name: "Documents" });
  const connect = async (name, extra) => {
    const replica = await node(name, "replica", extra);
    const invite = await hub.api("/v1/devices", { name, role: "replica" });
    await replica.api("/v1/connect", {
      url: `http://127.0.0.1:${hub.port}`,
      token: invite.token,
    });
    await replica.api("/v1/select", { id: volume.id });
    replica.invite = invite;
    return replica;
  };
  return { root, hub, volume, connect, node };
}
const write = (n, v, name, content) => {
  const file = path.join(n.engine.store.volume(v.id).path, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
};
const read = (n, v, name) =>
  fs.readFileSync(path.join(n.engine.store.volume(v.id).path, name), "utf8");
async function listen(t, server) {
  const sockets = new Set();
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const drop = () => {
    for (const socket of sockets) socket.destroy();
  };
  t.after(
    () =>
      new Promise((resolve) => {
        drop();
        server.close(resolve);
      }),
  );
  return { url: `http://127.0.0.1:${server.address().port}`, drop };
}
const silent = async (t) => {
  let connections = 0;
  const control = await listen(
    t,
    net.createServer(() => {
      connections++;
    }),
  );
  return Object.assign(control, { connections: () => connections });
};
function throttle(from, to, rate) {
  from.on("data", (chunk) => {
    to.write(chunk);
    if (!rate) return;
    from.pause();
    setTimeout(() => from.resume(), (chunk.length / rate) * 1000);
  });
  from.on("end", () => to.end());
  from.on("error", () => to.destroy());
}
async function relay(t, target, control = {}) {
  const server = http.createServer((req, res) => {
    if (control.refuse) return req.socket.destroy();
    const upstream = http.request(
      new URL(req.url, target),
      { method: req.method, headers: req.headers },
      (answer) => {
        res.writeHead(answer.statusCode, answer.headers);
        if (control.cut?.(req))
          return answer.once("data", (chunk) => {
            res.write(chunk.subarray(0, 16), () => res.socket.destroy());
            answer.destroy();
          });
        throttle(answer, res, control.down);
      },
    );
    upstream.on("error", () => res.socket?.destroy());
    res.on("close", () => upstream.destroy());
    throttle(req, upstream, control.up);
  });
  const served = await listen(t, server);
  control.url = served.url;
  control.drop = served.drop;
  return control;
}
// Stalled hub requests only time out after 10–25 s; a few seconds proves an action never waited behind one.
const within = async (limit, work) => {
  const started = Date.now();
  const result = await work();
  assert.ok(Date.now() - started < limit, `took ${Date.now() - started} ms`);
  return result;
};
const waitFor = async (condition, limit = 5000) => {
  const started = Date.now();
  while (!(await condition())) {
    if (Date.now() - started > limit) assert.fail("condition not reached");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
};

test("hub-only actions fail fast and backup enables locally while the hub is unavailable", async (t) => {
  const { root, hub, volume, connect } = await setup(t);
  write(hub, volume, "note.txt", "one");
  await hub.sync();
  const replica = await connect("fail-fast");
  await replica.sync();
  const rev = replica.engine.store.current(volume.id, "note.txt").rev;
  replica.engine.config.hub.url = "http://127.0.0.1:1";
  await assert.rejects(replica.sync());
  assert.equal(replica.engine.hubUnavailable, true);
  const unreachable = await silent(t);
  replica.engine.config.hub.url = unreachable.url;
  const requests = [];
  const actionContext = new AsyncLocalStorage();
  const hubAction = replica.engine.hubAction.bind(replica.engine);
  replica.engine.hubAction = (...args) => actionContext.run(true, () => hubAction(...args));
  const request = replica.engine.request.bind(replica.engine);
  replica.engine.request = (route, ...args) => {
    if (actionContext.getStore()) requests.push(route);
    return request(route, ...args);
  };
  assert.throws(() => replica.engine.hubAction("/v1/backup-ack", { enabled: true, revision: 0 }), {
    status: 503,
    message: "Hub unavailable. Try again when it is reachable.",
  });
  for (const [route, body] of [
    ["/v1/restore", { volume: volume.id, path: "note.txt", rev }],
    ["/v1/select", { id: volume.id }],
    [
      "/v1/conflict-choice",
      {
        volume: volume.id,
        path: "note.txt.conflict-x",
        choice: "original",
        originalRev: rev,
        conflictRev: rev,
      },
    ],
  ])
    await within(3000, () =>
      assert.rejects(replica.api(route, body), {
        status: 503,
        message: "Hub unavailable. Try again when it is reachable.",
      }),
    );
  await within(30000, () => replica.api("/v1/settings", { name: "Renamed" }));
  const backup = await within(30000, () =>
    replica.api("/v1/backup", {
      enabled: true,
      path: path.join(root, "backup"),
    }),
  );
  assert.equal(backup.enabled, true);
  assert.equal(
    backup.error,
    "Backup enabled; waiting for the hub to acknowledge",
  );
  assert.equal(replica.engine.config.backup.enabled, true);
  assert.deepEqual(requests, [], "hubAction never sends a request while offline");
});

test("a replica relays live web-approval requests and never replays a saved one while the hub is unavailable", async (t) => {
  const { hub, connect } = await setup(t);
  const replica = await connect("approver");
  await hub.api("/v1/web-approvers", { id: replica.invite.id, enabled: true });
  const base = `http://127.0.0.1:${hub.port}`;
  const created = await (
    await fetch(base + "/auth/approval", {
      method: "POST",
      headers: { Origin: base, "Content-Type": "application/json" },
      body: JSON.stringify({ action: "create" }),
    })
  ).json();
  const live = await replica.api("/v1/web-approvals");
  assert.deepEqual(
    live.requests.map((r) => r.id),
    [created.id],
  );
  assert.equal(live.offline, undefined);
  assert.equal((await replica.api("/v1/status")).webApprovals, 1, "the window's poll refreshes the tray's count");
  await replica.api("/v1/web-approvals", { id: created.id, decision: "deny" });
  assert.deepEqual((await replica.api("/v1/web-approvals")).requests, []);
  assert.equal((await replica.api("/v1/status")).webApprovals, 0);
  const create = async () =>
    (
      await fetch(base + "/auth/approval", {
        method: "POST",
        headers: { Origin: base, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "create" }),
      })
    ).json();
  const typo = await create();
  await assert.rejects(
    replica.api("/v1/web-approvals", { id: typo.id, decision: "allow", reference: typo.reference === "000000" ? "000001" : "000000" }),
    { status: 422, message: "That number belongs to a different request." },
  );
  assert.deepEqual((await replica.api("/v1/web-approvals")).requests, []);
  const typed = await create();
  assert.equal((await replica.api("/v1/web-approvals", { id: typed.id, decision: "allow", reference: typed.reference })).state, "approved");
  replica.engine.store.db
    .prepare("INSERT OR REPLACE INTO remote_views VALUES(?,?,?)")
    .run(
      `${replica.engine.config.hub.id}:/v1/web-approvals`,
      JSON.stringify({
        requests: [
          {
            id: "saved",
            reference: "123456",
            created: Date.now(),
            expires: Date.now() + 600000,
          },
        ],
      }),
      Date.now(),
    );
  const offline = { requests: [], offline: true };
  replica.engine.config.hub.url = (await silent(t)).url;
  assert.deepEqual(
    await within(5000, () => replica.api("/v1/web-approvals")),
    offline,
  );
  replica.engine.config.hub.url = "http://127.0.0.1:1";
  assert.deepEqual(
    await within(1000, () => replica.api("/v1/web-approvals")),
    offline,
  );
  await assert.rejects(replica.sync());
  assert.equal(replica.engine.hubUnavailable, true);
  replica.engine.config.hub.url = (await silent(t)).url;
  assert.deepEqual(
    await within(1000, () => replica.api("/v1/web-approvals")),
    offline,
  );
  await within(1000, () =>
    assert.rejects(
      replica.api("/v1/web-approvals", { id: "saved", decision: "deny" }),
      {
        status: 503,
        message: "Hub unavailable. Try again when it is reachable.",
      },
    ),
  );
});

test("a replica's status counts the hub's web sign-in requests it may approve, refreshed by the hub's events", async (t) => {
  const { hub, connect } = await setup(t);
  const replica = await connect("tray-approver", { timer: true, eventRetryMs: 100 });
  await waitFor(() => replica.engine.status().phase === "idle" && replica.engine.lastSync, 20000);
  const base = `http://127.0.0.1:${hub.port}`;
  const create = async () =>
    (
      await fetch(base + "/auth/approval", {
        method: "POST",
        headers: { Origin: base, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "create" }),
      })
    ).json();
  const count = async () => (await replica.api("/v1/status")).webApprovals;
  let relays = 0,
    failing = 0;
  const request = replica.engine.request.bind(replica.engine);
  replica.engine.request = (route, ...rest) => {
    if (route === "/v1/web-approvals") {
      relays++;
      if (failing > 0) {
        failing--;
        return Promise.reject(Object.assign(new Error("hub hiccup"), { hubUnavailable: true }));
      }
    }
    return request(route, ...rest);
  };
  hub.engine.config.webApprovers = [hub.engine.config.id];
  await create();
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.equal(await count(), 0, "a replica without approval authority counts nothing");
  assert.equal(relays, 0, "and never asks the hub for requests");
  await hub.api("/v1/web-approvers", { id: replica.invite.id, enabled: true });
  await waitFor(async () => (await count()) === 1, 10000);
  const second = await create();
  await waitFor(async () => (await count()) === 2, 10000);
  await hub.api("/v1/web-approvals", { id: second.id, decision: "deny" });
  await waitFor(async () => (await count()) === 1, 10000);
  failing = 1;
  const before = relays;
  await create();
  await waitFor(() => relays > before && failing === 0, 10000);
  assert.equal(await count(), 1, "a failed relay keeps the last count instead of hiding it");
  await waitFor(async () => (await count()) === 2, 15000);
  assert.doesNotMatch(JSON.stringify(await replica.api("/v1/status")), new RegExp(`${second.id}|${second.reference}`));
  await hub.api("/v1/web-approvers", { id: replica.invite.id, enabled: false });
  await waitFor(async () => (await count()) === 0, 10000);
  await hub.api("/v1/web-approvers", { id: replica.invite.id, enabled: true });
  await waitFor(async () => (await count()) === 2, 10000);
  const linked = replica.engine.config.hub.id;
  replica.engine.config.hub.id = "relinked";
  assert.equal(await count(), 0, "a count read from another hub is never shown");
  replica.engine.config.hub.id = linked;
  await replica.api("/v1/pause", { paused: true });
  assert.equal(await count(), 0, "a paused replica stops watching, so it shows nothing it cannot keep current");
});

test("a replica's web sign-in count follows a hub restart that brings the request count back to the same number", async (t) => {
  const { root, hub, connect } = await setup(t);
  const replica = await connect("restart-approver", { timer: true, eventRetryMs: 100 });
  await waitFor(() => replica.engine.status().phase === "idle" && replica.engine.lastSync, 20000);
  await hub.api("/v1/web-approvers", { id: replica.invite.id, enabled: true });
  const base = `http://127.0.0.1:${hub.port}`;
  const create = async () =>
    (
      await fetch(base + "/auth/approval", {
        method: "POST",
        headers: { Origin: base, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "create" }),
      })
    ).json();
  const count = async () => (await replica.api("/v1/status")).webApprovals;
  await create();
  const denied = await create();
  await hub.api("/v1/web-approvals", { id: denied.id, decision: "deny" });
  await waitFor(async () => (await count()) === 1, 10000);
  let open;
  const gate = new Promise((resolve) => (open = resolve));
  const request = replica.engine.request.bind(replica.engine);
  replica.engine.request = async (route, ...rest) => {
    if (route.startsWith("/v1/events")) await gate;
    return request(route, ...rest);
  };
  const close = hub.close;
  hub.close = async () => {};
  await close();
  const again = await start(path.join(root, "hub"), { timer: false, port: hub.port });
  try {
    let created = 0;
    await waitFor(async () => {
      created += await create().then(() => 1, () => 0);
      return created === 3;
    }, 5000);
    open();
    await waitFor(async () => (await count()) === 3, 20000);
  } finally {
    await replica.api("/v1/pause", { paused: true });
    await again.close();
  }
});

test("a hub that accepts connections but never answers marks the replica offline within seconds", async (t) => {
  const { connect } = await setup(t);
  const replica = await connect("silent-catalog");
  await replica.sync();
  replica.engine.config.hub.url = (await silent(t)).url;
  await within(12500, () => assert.rejects(replica.sync()));
  assert.equal(replica.engine.hubUnavailable, true);
});

test("a failed hub event poll makes the replica check the hub at once", async (t) => {
  const { hub, connect } = await setup(t);
  const control = await relay(t, `http://127.0.0.1:${hub.port}`);
  const replica = await connect("event-check", {
    timer: true,
    eventRetryMs: 200,
  });
  replica.engine.config.hub.url = control.url;
  await replica.sync();
  await waitFor(() => !replica.engine.hubUnavailable && !replica.engine.error);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  control.refuse = true;
  control.drop();
  await within(4000, () => waitFor(() => replica.engine.hubUnavailable, 4000));
});

function traced(replica) {
  const calls = [];
  const request = replica.engine.request.bind(replica.engine);
  replica.engine.request = (route, ...rest) => {
    calls.push({ route, url: replica.engine.config.hub.url, at: Date.now() });
    return request(route, ...rest);
  };
  return calls;
}

test("a silent hub that comes back is noticed within seconds", async (t) => {
  const { connect } = await setup(t);
  const replica = await connect("return", {
    timer: true,
    metadataTimeoutMs: 1000,
    eventRetryMs: 200,
    eventProbeMs: 2000,
  });
  const calls = traced(replica);
  await replica.sync();
  await waitFor(() => calls.some((c) => c.route.startsWith("/v1/events")));
  const online = replica.engine.config.hub.url;
  replica.engine.config.hub.url = "http://127.0.0.1:1";
  await waitFor(() => replica.engine.hubUnavailable, 40000);
  const quiet = (await silent(t)).url;
  replica.engine.config.hub.url = quiet;
  await waitFor(
    () => calls.some((c) => c.route === "/v1/events?" && c.url === quiet),
    40000,
  );
  replica.engine.config.hub.url = online;
  await within(15000, () => waitFor(() => !replica.engine.hubUnavailable, 15000));
});

test("offline probes stay paced while a cycle still waits on the hub", async (t) => {
  const { connect } = await setup(t);
  const replica = await connect("paced", {
    timer: true,
    metadataTimeoutMs: 4000,
    eventRetryMs: 1000,
  });
  const calls = traced(replica);
  await replica.sync();
  const online = replica.engine.config.hub.url;
  replica.engine.config.hub.url = "http://127.0.0.1:1";
  await assert.rejects(replica.sync());
  replica.engine.config.hub.url = (await silent(t)).url;
  const stale = replica.sync().catch(() => {});
  await new Promise((resolve) => setTimeout(resolve, 200));
  replica.engine.config.hub.url = online;
  const from = Date.now();
  await new Promise((resolve) => setTimeout(resolve, 3000));
  const probes = calls.filter(
    (c) => c.route.startsWith("/v1/events") && c.at >= from,
  ).length;
  assert.ok(probes <= 4, `${probes} event requests in 3 s`);
  await stale;
});

test("offline reads on a replica serve saved data without waiting on the hub once per folder", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const others = [];
  for (const name of ["Photos", "Music", "Notes"])
    others.push(await hub.api("/v1/volumes", { name }));
  write(hub, volume, "report.txt", "one");
  await hub.sync();
  write(hub, volume, "report.txt", "two");
  await hub.sync();
  const replica = await connect("reader");
  for (const other of others) await replica.api("/v1/select", { id: other.id });
  await replica.sync();
  const quiet = (await silent(t)).url;
  const online = replica.engine.config.hub.url;
  replica.engine.config.hub.url = quiet;
  const history = await within(5000, () =>
    replica.api("/v1/activity?limit=50"),
  );
  assert.equal(history.offline, true);
  assert.ok(history.versions.some((row) => row.path === "report.txt"));
  const current = replica.engine.store.current(volume.id, "report.txt");
  const old = replica.engine.store
    .db.prepare("SELECT rev FROM files WHERE volume=? AND path=?")
    .get(volume.id, "report.txt").rev - 1;
  const preview = `/v1/gallery/preview?${new URLSearchParams({
    volume: volume.id,
    path: "report.txt",
    hash: current.hash,
    rev: String(old),
  })}`;
  await within(5000, () =>
    assert.rejects(replica.api(preview), {
      status: 504,
      message: /took too long to prepare this preview/,
    }),
  );
  replica.engine.config.hub.url = "http://127.0.0.1:1";
  await assert.rejects(replica.sync());
  assert.equal(replica.engine.hubUnavailable, true);
  replica.engine.config.hub.url = quiet;
  await within(1000, () =>
    assert.rejects(replica.api(preview), { status: 503 }),
  );
  const file = await within(1000, () =>
    replica.api(
      `/v1/history?${new URLSearchParams({ volume: volume.id, path: "report.txt", limit: "50" })}`,
    ),
  );
  assert.equal(file.offline, true);
  assert.equal(file.localOnly, undefined);
  assert.ok(file.versions.length >= 2, "saved folder history covers the file");
  const machines = await within(1000, () => replica.api("/v1/machines"));
  assert.equal(machines.offline, true);
  assert.ok(machines.machines.length >= 2, "machines were saved after sync");
  replica.engine.config.hub.url = online;
});

test("history skips a folder the hub no longer shares while the saved catalog still lists it", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const other = await hub.api("/v1/volumes", { name: "Archive" });
  write(hub, volume, "kept.txt", "kept");
  await hub.sync();
  const replica = await connect("stale-catalog");
  await replica.api("/v1/select", { id: other.id });
  await replica.sync();
  await hub.api("/v1/delete-share", { id: other.id, confirmedName: "Archive" });
  const history = await replica.api("/v1/activity?limit=50");
  assert.ok(history.versions.some((row) => row.path === "kept.txt"));
});

test("file history after a failed sync and a cleared hub connection answers from the local row", async (t) => {
  const { hub, volume, connect } = await setup(t);
  write(hub, volume, "solo.txt", "solo");
  await hub.sync();
  const replica = await connect("disconnected");
  await replica.sync();
  replica.engine.config.hub.url = "http://127.0.0.1:1";
  await assert.rejects(replica.sync());
  replica.engine.clearHubConnection();
  const file = await replica.api(
    `/v1/history?${new URLSearchParams({ volume: volume.id, path: "solo.txt", limit: "50" })}`,
  );
  assert.equal(file.versions[0].path, "solo.txt");
});

test("local file actions never queue behind a pending hub action or a paused report", async (t) => {
  const { hub, volume, connect } = await setup(t);
  write(hub, volume, "a.txt", "a");
  write(hub, volume, "b.txt", "b");
  await hub.sync();
  const replica = await connect("responsive");
  await replica.sync();
  const url = replica.engine.config.hub.url;
  const stalled = await silent(t);
  replica.engine.config.hub.url = stalled.url;
  const rev = (name) => replica.engine.store.current(volume.id, name).rev;
  const restore = replica
    .api("/v1/restore", { volume: volume.id, path: "a.txt", rev: rev("a.txt") })
    .catch((error) => error);
  await waitFor(() => stalled.connections() > 0);
  await within(3000, () =>
    replica.api("/v1/rename-file", {
      volume: volume.id,
      path: "b.txt",
      name: "c.txt",
      rev: rev("b.txt"),
    }),
  );
  assert.equal(read(replica, volume, "c.txt"), "b");
  replica.engine.config.hub.url = "http://127.0.0.1:1";
  await assert.rejects(replica.sync());
  replica.engine.config.hub.url = (await silent(t)).url;
  replica.engine.setPaused(true);
  replica.engine.lastReport = null;
  const paused = replica.sync();
  await within(3000, () =>
    replica.api("/v1/delete-file", {
      volume: volume.id,
      path: "a.txt",
      rev: rev("a.txt"),
    }),
  );
  await paused;
  replica.engine.config.hub.url = url;
  stalled.drop();
  assert.ok((await restore) instanceof Error);
});

test("a gateway error marks the hub offline, and a body lost while the hub still answers is that folder's problem alone", async (t) => {
  const { hub, volume, connect } = await setup(t);
  write(hub, volume, "a.txt", "first");
  await hub.sync();
  const replica = await connect("gateway");
  await replica.sync();
  const machines = await replica.api("/v1/machines");
  const url = replica.engine.config.hub.url;
  const gateway = await listen(
    t,
    http.createServer((req, res) => {
      res.writeHead(502);
      res.end("Bad gateway");
    }),
  );
  replica.engine.config.hub.url = gateway.url;
  await assert.rejects(replica.sync(), (error) => error.hubUnavailable);
  assert.equal(replica.engine.status().phase, "offline");
  assert.equal(replica.engine.status().volumes[0].sync.state, "pending");
  const saved = await replica.api("/v1/machines");
  assert.equal(saved.offline, true);
  assert.deepEqual(saved.machines, machines.machines);
  await assert.rejects(replica.sync());
  assert.equal(replica.engine.status().phase, "offline");

  replica.engine.config.hub.url = url;
  write(hub, volume, "large.bin", crypto.randomBytes(512 * 1024));
  await hub.sync();
  const cut = await relay(t, url, {
    cut: (req) => req.url.startsWith("/v1/blobs/"),
  });
  replica.engine.config.hub.url = cut.url;
  replica.engine.outageWaitMs = 1;
  await assert.rejects(replica.sync(), (error) => !error.hubUnavailable && error.folderOnly === true && /did not complete this folder’s requests/.test(error.message));
  assert.equal(replica.engine.status().phase, "error");
  assert.equal(replica.engine.hubUnavailable, false);
  assert.equal(replica.engine.status().volumes[0].sync.state, "error");
  replica.engine.config.hub.url = url;
  await replica.sync();
  assert.equal(replica.engine.status().phase, "idle");
  assert.equal(
    fs.statSync(
      path.join(replica.engine.store.volume(volume.id).path, "large.bin"),
    ).size,
    512 * 1024,
  );
});

test("a slow optional view keeps the replica online", async (t) => {
  const { hub, connect } = await setup(t);
  const replica = await connect("slow-view");
  await replica.sync();
  const fetcher = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (url, options) =>
    url === `http://127.0.0.1:${hub.port}/v1/machines`
      ? Promise.reject(new DOMException("View timed out", "TimeoutError"))
      : fetcher(url, options),
  );
  assert.equal((await replica.api("/v1/machines")).offline, true);
  assert.equal(replica.engine.status().phase, "idle");
  assert.equal(replica.engine.hubUnavailable, false);
});

test("slow links upload in smaller blocks and download without a total deadline", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const replica = await connect("slow-link", { transferIdleMs: 1500 });
  await replica.sync();
  const url = replica.engine.config.hub.url;
  const upload = crypto.randomBytes(1024 * 1024);
  write(replica, volume, "upload.bin", upload);
  const slowUp = await relay(t, url, { up: 512 * 1024 });
  replica.engine.config.hub.url = slowUp.url;
  const phases = new Set();
  const sample = setInterval(
    () => phases.add(replica.engine.status().phase),
    25,
  );
  try {
    await replica.sync();
  } catch (error) {
    throw new Error(`upload sync failed: ${error?.name} ${error?.message} (engine error: ${replica.engine.error})`, { cause: error });
  } finally {
    clearInterval(sample);
  }
  assert.equal(replica.engine.error, null);
  assert.equal(phases.has("offline"), false);
  assert.ok(replica.engine.uploadChunk < upload.length);
  assert.equal(
    hub.engine.store.current(volume.id, "upload.bin").hash,
    digest(upload),
  );

  replica.engine.config.hub.url = url;
  const download = crypto.randomBytes(1024 * 1024);
  write(hub, volume, "download.bin", download);
  await hub.sync();
  const slowDown = await relay(t, url, { down: 768 * 1024 });
  replica.engine.transferIdleMs = 1500;
  replica.engine.config.hub.url = slowDown.url;
  try {
    await replica.sync();
  } catch (error) {
    throw new Error(`download sync failed: ${error?.name} ${error?.message} (engine error: ${replica.engine.error})`, { cause: error });
  }
  assert.equal(replica.engine.error, null);
  assert.equal(
    digest(
      fs.readFileSync(
        path.join(replica.engine.store.volume(volume.id).path, "download.bin"),
      ),
    ),
    digest(download),
  );
});

test("a successful event poll ends the offline backoff at once", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const replica = await connect("returning", {
    timer: true,
    eventRetryMs: 100,
  });
  const link = await relay(t, replica.engine.config.hub.url);
  replica.engine.config.hub.url = link.url;
  await replica.api("/v1/sync", { background: true });
  await waitFor(
    () => replica.engine.status().phase === "idle" && replica.engine.lastSync,
    20000,
  );
  link.refuse = true;
  await replica.api("/v1/sync", { background: true });
  await waitFor(() => replica.engine.status().phase === "offline");
  write(replica, volume, "offline-edit.txt", "made offline");
  replica.engine.work.mark(volume.id);
  link.refuse = false;
  write(hub, volume, "hub-edit.txt", "changes the event cursor");
  await hub.sync();
  await waitFor(
    () => hub.engine.store.current(volume.id, "offline-edit.txt"),
    10000,
  );
  assert.equal(read(hub, volume, "offline-edit.txt"), "made offline");
});

test("a file saved while the hub is away shows within seconds, not at the next retry", async (t) => {
  if (!(await canWatchDirectory(2))) {
    t.skip("the operating system cannot deliver folder watcher events here");
    return;
  }
  const { hub, volume, connect } = await setup(t);
  write(hub, volume, "a.txt", "alpha");
  await hub.sync();
  const replica = await connect("away-watch", { timer: true, eventRetryMs: 100 });
  await waitFor(() => replica.engine.status().phase === "idle" && replica.engine.lastSync, 20000);
  const link = await relay(t, replica.engine.config.hub.url, { refuse: true });
  replica.engine.config.hub.url = link.url;
  await replica.api("/v1/sync", { background: true });
  await waitFor(() => replica.engine.status().phase === "offline", 20000);
  if (!(await withWatchEvent(t, replica.engine.store.volume(volume.id).path, "saved-offline.txt", async () => {
    write(replica, volume, "saved-offline.txt", "made while away");
  }, async () => {
    await waitFor(
      async () => (await listing(replica, volume)).some(([name, size]) => name === "saved-offline.txt" && size === 15),
      10000,
    );
  }))) return;
  if (!(await withWatchEvent(t, replica.engine.store.volume(volume.id).path, "while-backing-off.txt", async () => {
    write(replica, volume, "while-backing-off.txt", "second");
  }, async () => {
    await waitFor(
      async () => (await listing(replica, volume)).some(([name, size]) => name === "while-backing-off.txt" && size === 6),
      10000,
    );
  }))) return;
});

test("interrupted desktop snapshots release their hub leases", async (t) => {
  const { hub, volume, connect } = await setup(t);
  for (let i = 0; i < 3; i++) write(hub, volume, `file-${i}.txt`, String(i));
  await hub.sync();
  const replica = await connect("lease-release");
  const download = replica.engine.download.bind(replica.engine);
  let failures = 9;
  replica.engine.download = async (...args) => {
    if (failures-- > 0) throw new Error("Local disk refused the file");
    return download(...args);
  };
  for (let i = 0; i < 9; i++) await assert.rejects(replica.sync());
  const sessions = () =>
    hub.engine.store.db
      .prepare("SELECT COUNT(*) AS n FROM snapshot_sessions WHERE owner=?")
      .get(replica.invite.id).n;
  assert.equal(sessions(), 0);
  await replica.sync();
  assert.equal(replica.engine.error, null);
  assert.equal(read(replica, volume, "file-2.txt"), "2");
});

test("the daemon keeps idle connections long enough that clients never reuse a closing socket", async (t) => {
  const { hub } = await setup(t);
  const response = await fetch(`http://127.0.0.1:${hub.port}/v1/status`, {
    headers: { Authorization: `Bearer ${hub.engine.config.adminToken}` },
  });
  await response.arrayBuffer();
  assert.equal(response.headers.get("keep-alive"), "timeout=30");
});

test("a snapshot request abandoned during the hub scan leaves no lease", async (t) => {
  const { hub, volume, connect } = await setup(t);
  write(hub, volume, "a.txt", "a");
  await hub.sync();
  const replica = await connect("abandoned");
  const scan = hub.engine.scanHub.bind(hub.engine);
  let entered, release;
  const started = new Promise((resolve) => (entered = resolve));
  const gate = new Promise((resolve) => (release = resolve));
  t.mock.method(hub.engine, "scanHub", async (...args) => {
    entered();
    await gate;
    return scan(...args);
  });
  const controller = new AbortController();
  const pending = fetch(
    `http://127.0.0.1:${hub.port}/v1/snapshot?volume=${volume.id}`,
    {
      headers: {
        Authorization: `Bearer ${replica.invite.token}`,
        "X-Arca-Directories": "1",
        "X-Arca-Path-Transitions": "1",
      },
      signal: controller.signal,
    },
  ).catch(() => null);
  await started;
  controller.abort();
  await pending;
  await new Promise((resolve) => setTimeout(resolve, 50));
  release();
  await hub.engine.tail;
  await waitFor(
    () =>
      hub.engine.store.db
        .prepare("SELECT COUNT(*) AS n FROM snapshot_sessions")
        .get().n === 0,
  );
});

test("offline file pages use the newer local revision and missing files answer clearly", async (t) => {
  const { hub, volume, connect } = await setup(t);
  write(hub, volume, "page.txt", "one");
  await hub.sync();
  const replica = await connect("offline-page");
  await replica.sync();
  const route = `/v1/history?volume=${volume.id}&path=page.txt&limit=50`;
  await replica.api(route);
  write(hub, volume, "page.txt", "two");
  await hub.sync();
  await replica.sync();
  const current = replica.engine.store.current(volume.id, "page.txt");
  replica.engine.config.hub.url = "http://127.0.0.1:1";
  await assert.rejects(replica.sync());
  const saved = await replica.api(route);
  assert.equal(saved.offline, true);
  assert.equal(saved.versions[0].rev, current.rev);
  await replica.api("/v1/rename-file", {
    volume: volume.id,
    path: "page.txt",
    name: "renamed.txt",
    rev: saved.versions[0].rev,
  });
  for (const [route, body] of [
    ["/v1/rename-file", { name: "again.txt" }],
    ["/v1/delete-file", {}],
  ])
    await assert.rejects(
      replica.api(route, {
        volume: volume.id,
        path: "page.txt",
        rev: current.rev,
        ...body,
      }),
      (error) => error.status === 404 && error.message === "File not found",
    );
});

const away = (replica) => {
  const url = replica.engine.config.hub.url;
  replica.engine.config.hub.url = "http://127.0.0.1:1";
  return () => {
    replica.engine.config.hub.url = url;
  };
};
const browsed = async (replica, volume) =>
  (await replica.api(`/v1/browse?volume=${volume.id}&limit=200`)).entries;
const listing = async (replica, volume) =>
  (await browsed(replica, volume)).filter((entry) => entry.name !== ".arcaignore").map((entry) => [entry.name, entry.size, entry.rev]);
const totals = async (replica, volume) => {
  const row = (await replica.api("/v1/status")).volumes.find((item) => item.id === volume.id);
  const policy = (await browsed(replica, volume)).find((entry) => entry.name === ".arcaignore");
  return [row.files - 1, row.bytes - policy.size];
};

test("with the hub away a replica lists, renames and deletes its own local changes, and the next sync uploads exactly those", async (t) => {
  const { hub, volume, connect } = await setup(t);
  write(hub, volume, "a.txt", "alpha");
  write(hub, volume, "b.txt", "beta");
  await hub.sync();
  const replica = await connect("offline-local");
  await replica.sync();
  const trashed = [];
  replica.engine.moveToTrash = async (files) => {
    for (const file of files) {
      trashed.push(path.basename(file));
      fs.unlinkSync(file);
    }
  };
  const back = away(replica);
  await assert.rejects(replica.sync());
  const rev = (name) => replica.engine.store.current(volume.id, name).rev;
  assert.deepEqual(await listing(replica, volume), [["a.txt", 5, rev("a.txt")], ["b.txt", 4, rev("b.txt")]]);

  await replica.api("/v1/rename-file", { volume: volume.id, path: "a.txt", name: "c.txt", rev: rev("a.txt") });
  assert.deepEqual(await listing(replica, volume), [["b.txt", 4, rev("b.txt")], ["c.txt", 5, 0]], "a rename shows at once, with the new name");
  assert.deepEqual(await totals(replica, volume), [2, 9]);
  await replica.api("/v1/rename-file", { volume: volume.id, path: "c.txt", name: "d.txt", rev: 0 });
  assert.deepEqual((await listing(replica, volume)).map(([name]) => name), ["b.txt", "d.txt"], "a file renamed offline renames again");

  write(replica, volume, "b.txt", "beta, edited offline");
  await replica.engine.reconcileLocal(volume.id, ["b.txt"]);
  assert.deepEqual((await listing(replica, volume))[0].slice(0, 2), ["b.txt", 20], "an edit made on disk shows its new size");
  await replica.api("/v1/rename-file", { volume: volume.id, path: "b.txt", name: "e.txt", rev: rev("b.txt") });
  assert.equal(read(replica, volume, "e.txt"), "beta, edited offline", "an edited file renames without asking to sync");

  write(replica, volume, "n.txt", "never synced");
  await replica.engine.reconcileLocal(volume.id, ["n.txt"]);
  assert.deepEqual((await listing(replica, volume)).find(([name]) => name === "n.txt").slice(1), [12, 0]);
  assert.deepEqual(await totals(replica, volume), [3, 5 + 20 + 12]);

  await replica.api("/v1/delete-file", { volume: volume.id, path: "d.txt", rev: 0 });
  assert.deepEqual(trashed, [], "content the hub already holds is deleted without the Trash");
  await replica.api("/v1/delete-file", { volume: volume.id, path: "n.txt", rev: 0 });
  assert.deepEqual(trashed, ["n.txt"], "a file that never reached the hub goes to the Trash instead of vanishing");
  await assert.rejects(replica.api("/v1/delete-file", { volume: volume.id, path: "n.txt", rev: 0 }), { status: 404 });
  assert.deepEqual((await listing(replica, volume)).map(([name]) => name), ["e.txt"]);
  assert.deepEqual(await totals(replica, volume), [1, 20]);

  back();
  await replica.sync();
  assert.equal(replica.engine.store.db.prepare("SELECT count(*) AS n FROM local_files").get().n, 0, "the overlay clears once the hub has the changes");
  await hub.sync();
  assert.deepEqual(
    fs.readdirSync(hub.engine.store.volume(volume.id).path).filter((name) => !name.startsWith(".")).sort(),
    ["e.txt"],
    "the hub received exactly the rename of the edited file and the deletions",
  );
  assert.equal(read(hub, volume, "e.txt"), "beta, edited offline");
});

test("a silent hub and a case-only rename still behave offline, and a hub edit meanwhile is kept as a conflict", async (t) => {
  const { hub, volume, connect } = await setup(t);
  write(hub, volume, "a.txt", "alpha");
  write(hub, volume, "keep.txt", "keep");
  await hub.sync();
  const replica = await connect("offline-silent");
  await replica.sync();
  replica.engine.metadataTimeoutMs = 1500;
  const quiet = await silent(t);
  const url = replica.engine.config.hub.url;
  replica.engine.config.hub.url = quiet.url;
  await assert.rejects(replica.sync());
  assert.ok(quiet.connections() > 0, "the hub accepted the connection and never answered");
  const rev = (name) => replica.engine.store.current(volume.id, name).rev;
  await replica.api("/v1/rename-file", { volume: volume.id, path: "a.txt", name: "A.txt", rev: rev("a.txt") });
  assert.deepEqual((await listing(replica, volume)).map(([name]) => name), ["A.txt", "keep.txt"], "a case-only rename lists the file once");
  write(replica, volume, "keep.txt", "keep, edited here");
  await replica.engine.reconcileLocal(volume.id, ["keep.txt"]);
  assert.deepEqual((await listing(replica, volume)).find(([name]) => name === "keep.txt").slice(1, 2), [17]);
  write(hub, volume, "keep.txt", "keep, edited on the hub");
  await hub.sync();
  replica.engine.config.hub.url = url;
  await replica.sync();
  await replica.sync();
  const names = fs.readdirSync(replica.engine.store.volume(volume.id).path);
  assert.ok(names.some((name) => /^keep\.txt\.conflict-/.test(name)), "both edits survive as a conflict copy on the replica");
  assert.ok(fs.readdirSync(hub.engine.store.volume(volume.id).path).some((name) => /^keep\.txt\.conflict-/.test(name)), "and on the hub");
  assert.equal(replica.engine.store.db.prepare("SELECT count(*) AS n FROM local_files").get().n, 0);
});

test("the change feed wakes a waiting window the moment the hub is lost or returns", async (t) => {
  const { hub, volume, connect } = await setup(t);
  write(hub, volume, "a.txt", "alpha");
  await hub.sync();
  const replica = await connect("feed");
  await replica.sync();
  const url = replica.engine.config.hub.url;
  const cursor = async (after) => (await replica.api(`/v1/events${after ? `?after=${after}` : ""}`)).cursor;
  const before = await cursor();
  const waiting = within(8000, () => cursor(before));
  replica.engine.config.hub.url = "http://127.0.0.1:1";
  await assert.rejects(replica.sync());
  const lost = await waiting;
  assert.notEqual(lost, before, "losing the hub changes the cursor, so the window re-reads its status at once");
  const returning = within(8000, () => cursor(lost));
  replica.engine.config.hub.url = url;
  await replica.sync();
  assert.notEqual(await returning, lost, "and so does its return");
});

test("a hub's own cycles never change the cursor its replicas and phones wait on", async (t) => {
  const { hub, volume } = await setup(t);
  write(hub, volume, "a.txt", "alpha");
  await hub.sync();
  const cursor = async (after) => (await hub.api(`/v1/events${after ? `?after=${after}` : ""}`)).cursor;
  const before = await cursor();
  const waiting = cursor(before);
  for (let i = 0; i < 4; i++) {
    await hub.engine.exclusive(() => hub.engine.cycle({ incremental: false }));
    await new Promise((resolve) => setTimeout(resolve, 600));
  }
  assert.equal(await waiting, before, "a cycle that changed nothing wakes nobody");
  write(hub, volume, "b.txt", "beta");
  await hub.sync();
  assert.notEqual(await cursor(before), before, "a real change still does");
});

test("a cycle interrupted while the hub is away keeps its unreachable error", async (t) => {
  const { connect } = await setup(t);
  const replica = await connect("interrupted");
  await replica.sync();
  replica.engine.metadataTimeoutMs = 1500;
  const quiet = await silent(t);
  replica.engine.config.hub.url = quiet.url;
  await assert.rejects(replica.sync());
  assert.equal(replica.engine.hubUnavailable, true);
  const message = replica.engine.error;
  assert.ok(message);
  replica.engine.config.hub.url = quiet.url;
  const running = replica.engine.exclusive(() => replica.engine.cycle());
  await new Promise((resolve) => setTimeout(resolve, 200));
  replica.engine.interruptCycle();
  await running.catch(() => {});
  assert.equal(replica.engine.hubUnavailable, true);
  assert.equal(replica.engine.error, message, "pausing and resuming with the hub away does not erase why it is offline");
  assert.equal((await replica.api("/v1/status")).error, message);
});

test("once one saved view has timed out on a silent hub the next ones answer at once from saved data", async (t) => {
  const { hub, volume, connect } = await setup(t);
  write(hub, volume, "a.txt", "alpha");
  await hub.sync();
  const replica = await connect("silent-views");
  await replica.sync();
  const warm = await replica.api("/v1/machines");
  assert.ok(warm.machines.length);
  const quiet = await silent(t);
  replica.engine.config.hub.url = quiet.url;
  const started = Date.now();
  const first = await replica.api("/v1/machines");
  const afterFirst = Date.now() - started;
  assert.equal(first.offline, true, "the first view falls back to saved data after its 3 s deadline");
  assert.ok(afterFirst >= 2500 && afterFirst < 12000, `first took ${afterFirst} ms`);
  const rest = Date.now();
  for (let i = 0; i < 6; i++) assert.equal((await replica.api("/v1/machines")).offline, true);
  assert.ok(Date.now() - rest < 9000, `six more views took ${Date.now() - rest} ms; they cost 18 s while each waited its own deadline`);
});

test("a foreground sync with the hub away answers in plain words and never waits behind a second cycle", async (t) => {
  const { connect } = await setup(t);
  const replica = await connect("plain-sync");
  await replica.sync();
  replica.engine.config.hub.url = "http://127.0.0.1:1";
  await assert.rejects(replica.api("/v1/sync", {}), (error) => error.status === 503 && error.message === "Hub unavailable. Try again when it is reachable.");
  const started = Date.now();
  await assert.rejects(replica.api("/v1/sync", {}), { status: 503 });
  assert.ok(Date.now() - started < 9000);
});

test("a replica's file history reports its local copy of a conflict path, which is what the web conflict dialog links to", async (t) => {
  const { hub, volume, connect } = await setup(t);
  write(hub, volume, "note.txt", "original");
  await hub.sync();
  const replica = await connect("conflict-local");
  await replica.sync();
  replica.engine.config.hub.url = "http://127.0.0.1:1";
  write(replica, volume, "note.txt.conflict-device-1", "the other edit");
  await replica.engine.reconcileLocal(volume.id, ["note.txt.conflict-device-1"]);
  const history = await replica.api(`/v1/history?volume=${volume.id}&path=${encodeURIComponent("note.txt.conflict-device-1")}&limit=1`);
  assert.equal(history.local.hash, digest(Buffer.from("the other edit")));
  const download = await fetch(`http://127.0.0.1:${replica.port}/v1/gallery/download?${new URLSearchParams({ volume: volume.id, path: "note.txt.conflict-device-1", hash: history.local.hash })}`, { headers: { Authorization: `Bearer ${replica.engine.config.adminToken}`, Connection: "close" } });
  assert.equal(await download.text(), "the other edit", "the route the dialog links to serves exactly that copy");
});

test("a cycle that fails, and a paused replica, still show what changed locally", async (t) => {
  const { hub, volume, connect } = await setup(t);
  write(hub, volume, "a.txt", "alpha");
  await hub.sync();
  const replica = await connect("offline-cycle");
  await replica.sync();
  const back = away(replica);
  write(replica, volume, "z.txt", "zed");
  replica.engine.noteLocal(volume.id, "z.txt");
  await assert.rejects(replica.sync());
  assert.deepEqual((await listing(replica, volume)).map(([name, size]) => [name, size]), [["a.txt", 5], ["z.txt", 3]], "a failed cycle derives the local view");
  back();
  replica.engine.paused = true;
  write(replica, volume, "y.txt", "why");
  replica.engine.noteLocal(volume.id, "y.txt");
  await replica.sync();
  assert.deepEqual((await listing(replica, volume)).map(([name]) => name), ["a.txt", "y.txt", "z.txt"], "a paused replica derives it too");
  replica.engine.paused = false;
  await replica.sync();
  assert.equal(replica.engine.store.db.prepare("SELECT count(*) AS n FROM local_files").get().n, 0);
  assert.deepEqual((await listing(replica, volume)).map(([name]) => name), ["a.txt", "y.txt", "z.txt"]);
});

test("a crash-interrupted remote change is completed before the hub answers", async (t) => {
  const { hub, volume, connect } = await setup(t);
  write(hub, volume, "journal.txt", "base");
  await hub.sync();
  const replica = await connect("journal");
  await replica.sync();
  write(hub, volume, "journal.txt", "newer");
  await hub.sync();
  const row = hub.engine.store.current(volume.id, "journal.txt");
  fs.copyFileSync(
    hub.engine.store.blob(row.hash),
    replica.engine.store.blob(row.hash),
  );
  const local = replica.engine.store.current(volume.id, "journal.txt");
  replica.engine.store.queue(row, local.hash);
  replica.engine.config.hub.url = "http://127.0.0.1:1";
  await assert.rejects(replica.sync());
  assert.equal(read(replica, volume, "journal.txt"), "newer");
  assert.equal(
    replica.engine.store.db.prepare("SELECT COUNT(*) AS n FROM pending").get()
      .n,
    0,
  );
});

test("a finished upload is verified from the bytes the hub stored, after a restart or corruption", async (t) => {
  const { hub, connect } = await setup(t);
  const replica = await connect("stored-hash");
  const put = (hash, size, offset, content) =>
    fetch(
      `http://127.0.0.1:${hub.port}/v1/uploads/${hash}?offset=${offset}&size=${size}`,
      {
        method: "PUT",
        headers: { Authorization: `Bearer ${replica.invite.token}` },
        body: content,
      },
    ).then(async (r) => ({ status: r.status, ...(await r.json()) }));
  const part = (hash) => path.join(hub.engine.store.uploads, `${replica.invite.id}-${hash}.part`);
  const data = crypto.randomBytes(3000);
  const hash = digest(data);
  assert.equal((await put(hash, data.length, 0, data.subarray(0, 1000))).offset, 1000);
  assert.equal((await put(hash, data.length, 1000, data.subarray(1000))).complete, true);
  assert.deepEqual(fs.readFileSync(hub.engine.store.blob(hash)), data);

  const resumed = crypto.randomBytes(2000);
  const resumedHash = digest(resumed);
  fs.writeFileSync(part(resumedHash), resumed.subarray(0, 1000));
  assert.equal((await put(resumedHash, resumed.length, 1000, resumed.subarray(1000))).complete, true, "a part left by a restart resumes");
  assert.deepEqual(fs.readFileSync(hub.engine.store.blob(resumedHash)), resumed);

  const stored = Buffer.from("abcdef");
  const storedHash = digest(stored);
  assert.equal((await put(storedHash, 6, 0, stored.subarray(0, 3))).status, 200);
  fs.writeFileSync(part(storedHash), "BAD");
  const corrupt = await put(storedHash, 6, 3, stored.subarray(3));
  assert.equal(corrupt.status, 409, "bytes damaged on disk between blocks are never accepted");
  assert.match(corrupt.error, /hash mismatch/);
  assert.equal(fs.existsSync(hub.engine.store.blob(storedHash)), false);

  const wrong = crypto.randomBytes(1000);
  const expected = digest(crypto.randomBytes(1000));
  const rejected = await put(expected, wrong.length, 0, wrong);
  assert.match(rejected.error, /hash mismatch/);
  assert.equal(fs.existsSync(hub.engine.store.blob(expected)), false);
});

async function proposer(t) {
  const { hub, volume, connect } = await setup(t);
  const replica = await connect("proposer");
  const store = hub.engine.store;
  const folder = store.volume(volume.id).path;
  const upload = async (data) => {
    const hash = digest(data);
    const r = await fetch(`http://127.0.0.1:${hub.port}/v1/uploads/${hash}?offset=0&size=${data.length}`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${replica.invite.token}` },
      body: data,
    });
    assert.equal((await r.json()).complete, true);
    return hash;
  };
  const propose = (name, data, base = 0) =>
    hub.api("/v1/propose", { volume: volume.id, path: name, base, hash: digest(data), size: data.length }, replica.invite.token);
  // What stops every other request: reading or copying an object with the synchronous calls.
  const blocking = [];
  const { copyFileSync, openSync } = fs;
  const inObjects = (file) => typeof file === "string" && path.dirname(file) === store.objects;
  fs.copyFileSync = (source, ...rest) => {
    if (inObjects(source)) blocking.push("copy");
    return copyFileSync(source, ...rest);
  };
  fs.openSync = (file, ...rest) => {
    if (inObjects(file)) blocking.push("read");
    return openSync(file, ...rest);
  };
  t.after(() => Object.assign(fs, { copyFileSync, openSync }));
  const temporaries = () =>
    fs.readdirSync(folder, { recursive: true }).filter((name) => path.basename(String(name)).startsWith(".arca-") && path.basename(String(name)) !== ".arca-volume");
  return { hub, volume, replica, store, folder, upload, propose, blocking, temporaries };
}

test("the hub accepts a proposed file without reading or copying it on the event loop", async (t) => {
  const f = await proposer(t);
  const data = crypto.randomBytes(300000);
  await f.upload(data);
  const accepted = await f.propose("clips/long.mp4", data);
  assert.equal(accepted.conflict, false);
  assert.deepEqual(f.blocking, [], "the object is copied and verified before the commit, which only renames the copy");
  assert.deepEqual(fs.readFileSync(path.join(f.folder, "clips", "long.mp4")), data);
  assert.deepEqual(f.temporaries(), []);
  assert.equal(f.store.prepared.size, 0);

  const copyFile = fs.promises.copyFile;
  let copies = 0;
  fs.promises.copyFile = (...args) => {
    copies++;
    return copyFile(...args);
  };
  t.after(() => (fs.promises.copyFile = copyFile));
  assert.equal((await f.propose("clips/long.mp4", data)).row.rev, accepted.row.rev);
  assert.equal(copies, 0, "a repeat the hub already holds copies nothing");

  const edit = crypto.randomBytes(200000);
  await f.upload(edit);
  const edited = await f.propose("clips/long.mp4", edit, accepted.row.rev);
  assert.equal(edited.conflict, false);
  assert.equal(copies, 1);
  assert.deepEqual(f.blocking, []);
  assert.deepEqual(fs.readFileSync(path.join(f.folder, "clips", "long.mp4")), edit);
  assert.deepEqual(f.temporaries(), []);

  const rival = crypto.randomBytes(100000);
  await f.upload(rival);
  fs.writeFileSync(path.join(f.folder, "clips", "long.mp4"), "saved on the hub meanwhile");
  const conflict = await f.propose("clips/long.mp4", rival, edited.row.rev);
  assert.ok(conflict.conflictPath, "a proposal behind a hub-side save is kept as a conflict copy");
  assert.equal(copies, 2);
  assert.deepEqual(fs.readFileSync(path.join(f.folder, ...conflict.conflictPath.split("/"))), rival);
  assert.equal(fs.readFileSync(path.join(f.folder, "clips", "long.mp4"), "utf8"), "saved on the hub meanwhile");
  assert.equal((await f.propose("clips/long.mp4", rival, edited.row.rev)).conflictPath, conflict.conflictPath);
  assert.equal(copies, 2, "the repeat of a proposal already answered copies nothing, whatever its answer was");
  assert.deepEqual(f.blocking, []);
  assert.deepEqual(f.temporaries(), []);
});

test("a proposed file whose copy cannot be prepared is still written by the commit", async (t) => {
  const f = await proposer(t);
  const copyFile = fs.promises.copyFile;
  fs.promises.copyFile = async () => {
    throw new Error("the disk refused");
  };
  t.after(() => (fs.promises.copyFile = copyFile));
  const data = crypto.randomBytes(50000);
  await f.upload(data);
  assert.equal((await f.propose("notes.bin", data)).conflict, false);
  assert.deepEqual(fs.readFileSync(path.join(f.folder, "notes.bin")), data);
  assert.ok(f.blocking.includes("copy"), "the commit copied it itself");
  assert.deepEqual(f.temporaries(), []);
  assert.equal(f.store.prepared.size, 0);
});

test("a prepared copy that changed after it was verified is never written", async (t) => {
  const f = await proposer(t);
  const data = crypto.randomBytes(50000);
  const hash = await f.upload(data);
  await f.store.prepare(f.volume.id, "kept.bin", hash);
  const [{ tmp }] = [...f.store.prepared.values()];
  assert.deepEqual(fs.readFileSync(tmp), data);
  fs.appendFileSync(tmp, "tampered");
  f.store.commit(f.volume.id, "kept.bin", { hash, size: data.length }, f.replica.invite.id, true);
  assert.deepEqual(fs.readFileSync(path.join(f.folder, "kept.bin")), data);
  f.store.unprepare(f.volume.id, hash);
  assert.deepEqual(f.temporaries(), []);
  assert.equal(f.store.prepared.size, 0);
});

test("an event wait refused by a LAN policy change answers 412 like other LAN requests", async (t) => {
  const { hub, volume } = await setup(t);
  hub.engine.config.network = { allowLanHttp: true };
  const invite = await hub.api("/v1/devices", { name: "lan", role: "replica" });
  const lan = http.createServer((req, res) => {
    Object.defineProperty(req.socket, "remoteAddress", {
      value: "192.168.1.50",
      configurable: true,
    });
    hub.network.apiHandler(req, res);
  });
  const { url } = await listen(t, lan);
  const events = (after) =>
    fetch(`${url}/v1/events${after ? `?after=${after}` : ""}`, {
      headers: { Authorization: `Bearer ${invite.token}` },
    });
  const { cursor } = await (await events()).json();
  const waiting = events(cursor);
  await new Promise((resolve) => setTimeout(resolve, 50));
  hub.engine.config.network = { allowLanHttp: false };
  hub.engine.renameShare(volume.id, "Renamed");
  const refused = await waiting;
  assert.equal(refused.status, 412);
  assert.equal((await refused.json()).error, "LAN access disabled");
});

test("an interrupted push never proposes again what the hub already accepted", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const mac = await connect("mac");
  await mac.sync();
  for (let i = 0; i < 6; i++) write(mac, volume, `photos/${i}.jpg`, `photo ${i}`);
  const json = mac.engine.json.bind(mac.engine);
  const proposed = [];
  let allowed = 4;
  mac.engine.json = async (route, body, ...rest) => {
    if (route === "/v1/propose") {
      if (!allowed--) throw new Error("Hub 500: interrupted");
      proposed.push(body.path);
    }
    return json(route, body, ...rest);
  };
  await assert.rejects(mac.sync(), /interrupted/);
  const accepted = proposed.splice(0);
  assert.equal(accepted.length, 4);
  allowed = Infinity;
  await mac.sync();
  assert.equal(mac.engine.error, null);
  const all = ["photos", ...[0, 1, 2, 3, 4, 5].map((i) => `photos/${i}.jpg`)];
  assert.deepEqual(
    proposed.sort(),
    all.filter((name) => !accepted.includes(name)).sort(),
    "accepted proposals are recorded before the cycle completes",
  );
  for (let i = 0; i < 6; i++)
    assert.equal(
      hub.engine.store.current(volume.id, `photos/${i}.jpg`).hash,
      digest(`photo ${i}`),
    );
});

test("a desktop replica sends each photo's file date so undated photos keep their original month", async (t) => {
  const { hub, volume, connect } = await setup(t);
  const mac = await connect("mac");
  await mac.sync();
  write(mac, volume, "immich/uuid.jpg", "not really a jpeg");
  write(mac, volume, "notes.txt", "text");
  const file = path.join(mac.engine.store.volume(volume.id).path, "immich/uuid.jpg");
  const original = new Date("2023-03-19T00:21:52.000Z");
  fs.utimesSync(file, original, original);
  const json = mac.engine.json.bind(mac.engine);
  const bodies = [];
  mac.engine.json = async (route, body, ...rest) => {
    if (route === "/v1/propose") bodies.push(body);
    return json(route, body, ...rest);
  };
  await mac.sync();
  assert.equal(
    bodies.find((body) => body.path === "immich/uuid.jpg").modified,
    "2023-03-19T00:21:52.000Z",
  );
  assert.equal(bodies.find((body) => body.path === "notes.txt").modified, undefined);
  assert.equal(
    hub.engine.store.db
      .prepare("SELECT modified FROM gallery_metadata WHERE hash=?")
      .get(digest("not really a jpeg")).modified,
    "2023-03-19T00:21:52.000Z",
  );
  const other = await connect("other");
  await other.sync();
  const localDate = (replica) =>
    replica.engine.store.db
      .prepare("SELECT modified FROM gallery_metadata WHERE hash=?")
      .get(digest("not really a jpeg"))?.modified;
  assert.equal(localDate(mac), "2023-03-19T00:21:52.000Z", "the source replica keeps the date it sent");
  assert.equal(localDate(other), "2023-03-19T00:21:52.000Z", "another replica receives the hub's date");
  other.engine.config.hub.url = "http://127.0.0.1:1";
  const { galleryDate } = await import("../packages/core/gallery-date.js");
  assert.equal(galleryDate("immich/uuid.jpg", null, null, localDate(other)).date, "2023-03-19T00:21:52.000Z", "the date is stored locally, so it holds offline");
});

test("after a restart with the hub silent a replica checks the hub, never claims to sync, keeps its last sync and ends offline", async (t) => {
  const { root, connect } = await setup(t);
  const replica = await connect("cold");
  await replica.sync();
  const last = replica.engine.status().lastSync;
  assert.ok(last);
  const close = replica.close;
  replica.close = async () => {};
  await close();
  const home = path.join(root, "cold");
  const config = JSON.parse(fs.readFileSync(path.join(home, "config.json"), "utf8"));
  config.hub.url = (await silent(t)).url;
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify(config));
  const again = await start(home, { timer: false });
  try {
    const status = async () =>
      (
        await fetch(`http://127.0.0.1:${again.port}/v1/status`, {
          headers: { Authorization: `Bearer ${config.adminToken}` },
        })
      ).json();
    const restored = (await status()).lastSync;
    assert.ok(restored && Math.abs(Date.parse(restored) - Date.parse(last)) < 5000, `the last sync survives the restart: ${restored}`);
    again.engine.metadataTimeoutMs = 400;
    const phases = new Set();
    const cycle = again.engine.exclusive(() => again.engine.cycle());
    const sample = setInterval(() => phases.add(again.engine.status().phase), 2);
    await assert.rejects(cycle, (error) => error.hubUnavailable);
    clearInterval(sample);
    assert.ok(phases.has("checking"), [...phases].join());
    assert.equal(phases.has("syncing"), false, [...phases].join());
    const after = await status();
    assert.equal(after.phase, "offline");
    assert.equal(after.lastSync, restored);
    assert.equal(after.error, HUB_UNAVAILABLE);
  } finally {
    await again.close();
  }
});

test("a proxy's HTML error page never reaches the status and reads as the hub being unavailable", async (t) => {
  const { connect } = await setup(t);
  const replica = await connect("proxied");
  await replica.sync();
  let code = 502;
  const proxy = await listen(
    t,
    http.createServer((req, res) => {
      res.writeHead(code, { "Content-Type": "text/html" });
      res.end(`<html><body><h1>${code} Bad Gateway</h1></body></html>`);
    }),
  );
  replica.engine.config.hub.url = proxy.url;
  await assert.rejects(replica.sync(), (error) => !/<html/i.test(error.message));
  const status = replica.engine.status();
  assert.equal(status.phase, "offline");
  assert.equal(status.error, HUB_UNAVAILABLE);
  code = 404;
  await assert.rejects(replica.engine.request("/v1/catalog"), (error) => error.message === "Hub 404");
});

test("a hub error whose text mentions an angle-bracket name keeps its message; an untyped HTML document does not", async (t) => {
  const { connect } = await setup(t);
  const replica = await connect("plain");
  let reply = { type: "text/plain", body: "Cannot replace <draft> while it is open" };
  const hub = await listen(
    t,
    http.createServer((req, res) => {
      res.writeHead(409, { "Content-Type": reply.type });
      res.end(reply.body);
    }),
  );
  replica.engine.config.hub.url = hub.url;
  await assert.rejects(
    replica.engine.request("/v1/catalog"),
    (error) => error.message === "Hub 409: Cannot replace <draft> while it is open",
  );
  reply = { type: "application/octet-stream", body: "<!DOCTYPE html><html><body>Conflict</body></html>" };
  await assert.rejects(replica.engine.request("/v1/catalog"), (error) => error.message === "Hub 409");
});

test("a replica connected to a different hub checks it again before it claims to sync", async (t) => {
  const { connect } = await setup(t);
  const replica = await connect("moved");
  await replica.sync();
  assert.equal(replica.engine.hubVerified, replica.engine.config.hub.id);
  replica.engine.config.hub = { ...replica.engine.config.hub, id: "another-hub", url: (await silent(t)).url };
  replica.engine.metadataTimeoutMs = 400;
  const phases = new Set();
  const cycle = replica.engine.exclusive(() => replica.engine.cycle());
  const sample = setInterval(() => phases.add(replica.engine.status().phase), 2);
  await assert.rejects(cycle, (error) => error.hubUnavailable);
  clearInterval(sample);
  assert.ok(phases.has("checking"), [...phases].join());
  assert.equal(phases.has("syncing"), false, [...phases].join());
});

test("a scheduled cycle that cannot reach the hub reports the hub-unavailable message, not the transport error", async (t) => {
  const { connect } = await setup(t);
  const replica = await connect("scheduled", { timer: true, eventRetryMs: 100 });
  await waitFor(() => replica.engine.status().lastSync);
  const closed = net.createServer();
  await new Promise((resolve) => closed.listen(0, "127.0.0.1", resolve));
  const { port } = closed.address();
  await new Promise((resolve) => closed.close(resolve));
  replica.engine.config.hub.url = `http://127.0.0.1:${port}`;
  await replica.api("/v1/sync", { background: true });
  await waitFor(() => replica.engine.status().phase === "offline" && replica.engine.status().error, 4000);
  assert.equal(replica.engine.status().error, HUB_UNAVAILABLE);
});

test("until the hub learns a new name, a replica's file history starts with the local row", async (t) => {
  const { hub, volume, connect } = await setup(t);
  write(hub, volume, "a.txt", "one");
  await hub.sync();
  const replica = await connect("renaming");
  await replica.sync();
  const history = (path) => replica.api(`/v1/history?${new URLSearchParams({ volume: volume.id, path, limit: "50" })}`);
  const rename = async (from, name) => replica.api("/v1/rename-file", { volume: volume.id, path: from, name, rev: replica.engine.store.viewCurrent(volume.id, from).rev });
  assert.equal((await rename("a.txt", "b.txt")).path, "b.txt");
  const fresh = await history("b.txt");
  assert.equal(fresh.offline, undefined);
  assert.deepEqual(fresh.versions.map((row) => [row.path, row.created ?? null, row.deleted]), [["b.txt", null, 0]]);
  await replica.sync();
  const sent = await history("b.txt");
  assert.equal(sent.versions.length, 1);
  assert.ok(sent.versions[0].created, "the hub's own row replaces it");
  await rename("b.txt", "a.txt");
  const back = await history("a.txt");
  assert.equal(back.versions[0].deleted, 0, "a name used before does not read as deleted");
  assert.equal(back.versions[0].created ?? null, null);
  assert.equal(back.versions[1].deleted, 1, "its earlier history follows, the deletion included");
  await replica.sync();
  await rename("a.txt", "c.txt");
  await replica.sync();
  const online = away(replica);
  await assert.rejects(replica.sync());
  await rename("c.txt", "a.txt");
  const offline = await history("a.txt");
  assert.equal(offline.offline, true);
  assert.equal(offline.versions[0].deleted, 0, "offline too");
  assert.equal(offline.versions[0].created ?? null, null);
  online();
  await replica.sync();
  await hub.api("/v1/delete-file", { volume: volume.id, path: "a.txt", rev: hub.engine.store.current(volume.id, "a.txt").rev });
  assert.equal((await history("a.txt")).versions[0].deleted, 1, "a deletion this copy has not received yet still shows");
});
