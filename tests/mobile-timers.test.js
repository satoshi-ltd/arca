import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as later, clearTimeout as cancel, setInterval as every, clearInterval as stop, useNativeClock } from "../apps/mobile/src/timers.js";

const mobile = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "apps", "mobile");
const read = (...parts) => fs.readFileSync(path.join(mobile, ...parts), "utf8");
const turn = () => new Promise((resolve) => setImmediate(resolve));

// The native clock as the app sees it: a wait answers true when its time passed and false when it was ended first.
function nativeClock() {
  const waits = new Map();
  return {
    waits,
    ended: [],
    wait(id, ms) {
      return new Promise((resolve) => waits.set(id, { ms, resolve }));
    },
    endWait(id) {
      this.ended.push(id);
      waits.get(id)?.resolve(false);
      waits.delete(id);
    },
    pass(id) {
      waits.get(id).resolve(true);
      waits.delete(id);
    },
  };
}

test("without a native clock the timers are the platform's own", async () => {
  useNativeClock(null);
  let fired = 0;
  await new Promise((resolve) => later(() => (fired++, resolve()), 1));
  cancel(later(() => fired++, 1));
  const repeating = every(() => fired++, 1);
  stop(repeating);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(fired, 1);
});

test("with the native clock a wait fires when the native clock says so, never from a JavaScript timer", async (t) => {
  const clock = nativeClock();
  useNativeClock(clock);
  t.after(() => useNativeClock(null));
  const frames = t.mock.method(globalThis, "setTimeout", () => assert.fail("a JavaScript timer never fires in the background"));
  let fired = 0;
  const timer = later(() => fired++, 2000);
  assert.equal(frames.mock.callCount(), 0);
  const [[id, wait]] = [...clock.waits];
  assert.equal(wait.ms, 2000);
  assert.equal(timer.native, id);
  await turn();
  assert.equal(fired, 0, "nothing fires before the native clock answers");
  clock.pass(id);
  await turn();
  assert.equal(fired, 1);
  cancel(timer);
  assert.deepEqual(clock.ended, [], "a wait that already fired is not ended again");
});

test("a cleared wait ends on the native side and never runs, even when its answer arrives late", async (t) => {
  const clock = nativeClock();
  useNativeClock(clock);
  t.after(() => useNativeClock(null));
  let fired = 0;
  const timer = later(() => fired++, 15000);
  const [[id, wait]] = [...clock.waits];
  cancel(timer);
  assert.deepEqual(clock.ended, [id]);
  wait.resolve(true);
  await turn();
  assert.equal(fired, 0);
  const early = later(() => fired++, 5000);
  clock.waits.get(early.native).resolve(false);
  await turn();
  assert.equal(fired, 0, "a wait the native side ended early does not run");
});

test("an interval repeats on the native clock until it is cleared, also from inside its own callback", async (t) => {
  const clock = nativeClock();
  useNativeClock(clock);
  t.after(() => useNativeClock(null));
  let fired = 0;
  const watchdog = every(() => {
    if (++fired === 3) stop(watchdog);
  }, 30000);
  for (let round = 0; round < 5 && clock.waits.size; round++) {
    const [[id, wait]] = [...clock.waits];
    assert.equal(wait.ms, 30000);
    clock.pass(id);
    await turn();
  }
  assert.equal(fired, 3);
  assert.equal(clock.waits.size, 0, "no wait is left running after the interval is cleared");
});

test("a platform timer made before the native clock arrived is still cleared", async (t) => {
  useNativeClock(null);
  let fired = 0;
  const early = later(() => fired++, 5);
  useNativeClock(nativeClock());
  t.after(() => useNativeClock(null));
  cancel(early);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(fired, 0);
});

test("every module the sync runtime loads takes its timers from the native-backed module", () => {
  const src = path.join(mobile, "src");
  const loaded = new Set();
  const queue = [path.join(src, "replica.js"), path.join(src, "runtime.js")];
  while (queue.length) {
    const file = queue.pop();
    if (loaded.has(file)) continue;
    loaded.add(file);
    for (const [, target] of fs.readFileSync(file, "utf8").matchAll(/^(?:import|export)\b[^;]*?\bfrom\s+"(\.[^"]+)"/gm)) {
      const next = path.resolve(path.dirname(file), /\.[a-z]+$/.test(target) ? target : `${target}.js`);
      if (next.endsWith(".js") && fs.existsSync(next)) queue.push(next);
    }
  }
  const names = new Set([...loaded].filter((file) => path.dirname(file) === src).map((file) => path.basename(file)));
  for (const name of ["client.js", "native-request.js", "network-policy.js", "remote-views.js", "files.js", "transfer-session.js", "video-downloads.js", "video-sync.js", "gallery.js"])
    assert.ok(names.has(name), `${name} is loaded by the sync runtime`);
  // Interface code: it runs with the app on screen, where React Native's own timers fire.
  const onScreen = new Set(["incoming-files.js", "music-player.js"]);
  const waiting = [];
  for (const file of loaded) {
    const name = path.basename(file);
    if (name === "timers.js" || (path.dirname(file) === src && onScreen.has(name))) continue;
    const source = fs.readFileSync(file, "utf8");
    const used = [...new Set(source.match(/\b(?:set|clear)(?:Timeout|Interval)(?=\()/g) || [])];
    if (!used.length) continue;
    waiting.push(name);
    const imported = source.match(/import \{([^}]+)\} from "\.\/timers\.js";/)?.[1].split(",").map((part) => part.trim()) || [];
    for (const timer of used) assert.ok(imported.includes(timer), `${path.relative(mobile, file)} takes ${timer} from ./timers.js`);
  }
  assert.ok(waiting.includes("replica.js") && waiting.includes("client.js") && waiting.includes("remote-views.js"), waiting.join(" "));
  assert.match(read("src", "runtime.js"), /if \(Platform\.OS === "android"\) useNativeClock\(native\);/);
});

test("the Android module keeps the waits on coroutines of its own, off the display's frames and the shared module thread", () => {
  const module = read("modules", "arca-network", "android", "src", "main", "java", "expo", "modules", "arcanetwork", "ArcaNetworkModule.kt");
  for (const name of ["CoroutineScope", "cancel", "withTimeoutOrNull"]) assert.match(module, new RegExp(`^import kotlinx\\.coroutines\\.${name}$`, "m"));
  assert.match(module, /private val clock = CoroutineScope\(Dispatchers\.Default\)/);
  assert.match(module, /OnDestroy \{\s+clock\.cancel\(\)/);
  assert.match(module, /AsyncFunction\("wait"\)\.Coroutine \{ id: Int, ms: Double ->\s+val ended = CompletableDeferred<Unit>\(\)\s+waits\[id\] = ended\s+try \{\s+withTimeoutOrNull\(ms\.toLong\(\)\) \{ ended\.await\(\) \} == null\s+\} finally \{\s+waits\.remove\(id\)\s+\}\s+\}\.runOnQueue\(clock\)/);
  assert.match(module, /Function\("endWait"\) \{ id: Int -> waits\.remove\(id\)\?\.complete\(Unit\) \}/);
});
