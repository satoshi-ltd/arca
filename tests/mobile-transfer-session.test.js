import test from "node:test";
import assert from "node:assert/strict";
import {
  TransferSession,
  shouldStopSync,
} from "../apps/mobile/src/transfer-session.js";

test("photo transfer lease starts once, stays active when hidden and releases on completion", async () => {
  let visible = true,
    starts = 0,
    stops = 0;
  let release;
  const session = new TransferSession({
    visible: () => visible,
    start: () => {
      starts++;
      return new Promise((resolve) => {
        release = resolve;
      });
    },
    stop: async () => {
      stops++;
    },
    update: async () => {},
  });
  const a = session.begin(),
    b = session.begin();
  assert.equal(starts, 1);
  release();
  assert.equal(await a, true);
  assert.equal(await b, true);
  visible = false;
  assert.equal(await session.begin(), true);
  await session.end();
  await session.end();
  assert.equal(stops, 1);
  assert.equal(session.active, false);
  assert.equal(await session.begin(), false);
});

test("failed native starts do not claim background execution and can retry", async () => {
  let fails = true;
  const session = new TransferSession({
    visible: () => true,
    start: async () => {
      if (fails) throw new Error("Restricted");
    },
    stop: async () => {},
    update: async () => {},
  });
  await assert.rejects(session.begin(), /Restricted/);
  assert.equal(session.active, false);
  fails = false;
  assert.equal(await session.begin(), true);
  await session.end();
});

test("ending during native startup releases the acquired service", async () => {
  let release,
    stopped = false;
  const session = new TransferSession({
    visible: () => true,
    start: () =>
      new Promise((resolve) => {
        release = resolve;
      }),
    stop: async () => {
      stopped = true;
    },
    update: async () => {},
  });
  const start = session.begin();
  const end = session.end();
  release();
  await Promise.all([start, end]);
  assert.equal(stopped, true);
  assert.equal(session.active, false);
});

test("a native start Android never answers stops holding transfers, and its late answer is released", async () => {
  let starts = 0,
    stops = 0,
    told = 0,
    release;
  const session = new TransferSession({
    visible: () => true,
    unanswered: () => told++,
    startMs: 20,
    start: () => {
      starts++;
      return new Promise((resolve) => {
        release = resolve;
      });
    },
    stop: async () => {
      stops++;
    },
    update: async () => {},
  });
  assert.equal(session.pending, false);
  const first = session.begin();
  assert.equal(session.pending, true, "a start in flight keeps the run alive in the background");
  assert.equal(await first, false, "the transfer goes on without the lease instead of waiting for ever");
  assert.equal(session.pending, false, "an unanswered start no longer counts as a lease");
  assert.equal(told, 1, "and the runtime is told, so a run that already left the app stops");
  assert.equal(await session.begin(), false, "later transfers do not wait again");
  assert.equal(starts, 1, "and no second start queues behind the first");
  await session.end();
  assert.equal(stops, 0, "ending a run never waits for the unanswered start");
  release();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(stops, 1, "a service that starts after its run ended is released at once");
  assert.equal(session.active, false);
  const again = session.begin();
  assert.equal(starts, 2, "the next run starts afresh");
  release();
  assert.equal(await again, true);
  await session.end();
  assert.equal(stops, 2);
});

test("a late native start is adopted by the run that is still waiting for it", async () => {
  let release,
    stops = 0;
  const session = new TransferSession({
    visible: () => true,
    startMs: 20,
    start: () =>
      new Promise((resolve) => {
        release = resolve;
      }),
    stop: async () => {
      stops++;
    },
    update: async () => {},
  });
  assert.equal(await session.begin(), false);
  release();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(session.active, true, "the run holds the lease from then on");
  assert.equal(await session.begin(), true);
  await session.end();
  assert.equal(stops, 1);
});

test("the transfer session asks for the notification permission only while it is unanswered", async () => {
  const { readFile } = await import("node:fs/promises");
  const runtime = await readFile(new URL("../apps/mobile/src/runtime.js", import.meta.url), "utf8");
  assert.match(
    runtime,
    /const permission = await Notifications\.getPermissionsAsync\(\);\s+if \(!permission\.granted && permission\.canAskAgain\) await Notifications\.requestPermissionsAsync\(\);\s+await native\.startTransfer\(\);/,
    "a granted or refused permission never goes through the Activity again",
  );
  assert.match(runtime, /export const canContinueInBackground = \(\) => transfer\.active \|\| transfer\.pending;/);
  assert.match(
    runtime,
    /unanswered: \(\) => \{\s+if \(AppState\.currentState !== "active"\) currentReplica\?\.suspend\([^)]*\);\s+\},/,
    "a run in the background with no session is suspended like any other",
  );
});

test("sync stops only when the app is backgrounded without a transfer lease", () => {
  assert.equal(shouldStopSync("inactive", false), false);
  assert.equal(shouldStopSync("active", false), false);
  assert.equal(shouldStopSync("background", false), true);
  assert.equal(shouldStopSync("background", true), false);
});

test("Android never stops the transfer service before it is in the foreground, which would kill the app and its music", async () => {
  const { readFile } = await import("node:fs/promises");
  const read = (name) =>
    readFile(new URL(`../apps/mobile/modules/arca-network/android/src/main/java/expo/modules/arcanetwork/${name}`, import.meta.url), "utf8");
  const module = await read("ArcaNetworkModule.kt");
  const service = await read("TransferService.kt");
  const start = module.slice(module.indexOf('AsyncFunction("startTransfer")'), module.indexOf('AsyncFunction("stopTransfer")'));
  const stop = module.slice(module.indexOf('AsyncFunction("stopTransfer")'), module.indexOf('AsyncFunction("transferProgress")'));
  assert.ok(start.indexOf("TransferService.gate.requested()") >= 0 && start.indexOf("TransferService.gate.requested()") < start.indexOf("startForegroundService"));
  assert.match(stop, /if \(TransferService\.gate\.released\(\)\)\s+appContext\.reactContext\?\.let \{ it\.stopService\(/);
  assert.equal(stop.match(/stopService/g).length, 1);
  const created = service.slice(service.indexOf("override fun onCreate()"), service.indexOf("private fun notification("));
  assert.ok(created.indexOf("gate.promoted()") > created.lastIndexOf("startForeground(ID"));
  assert.match(service, /else if \(!gate\.keep\(\)\) stopSelf\(\)\s+else super\.onStartCommand\(intent, flags, startId\)/);
  for (const reason of ["paused", "timeout", "closed"])
    assert.match(service, new RegExp(`onStopped\\?\\.invoke\\("${reason}"\\); halt\\(\\)`));
  assert.match(service, /private fun halt\(\) \{ gate\.ended\(\); stopSelf\(\) \}/);
  assert.match(service, /override fun onDestroy\(\) \{\s+instance = null\s+gate\.ended\(\)/, "a service the system destroyed is never stopped again from outside");
});
