import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { JSDOM } from "jsdom";

const source = (name) => fs.readFileSync(new URL(`../apps/desktop/src/${name}`, import.meta.url), "utf8");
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

async function boot(t, status, { answers = {}, commands = {}, hash = "", setup = false } = {}) {
  const dom = new JSDOM(html, { runScripts: "outside-only", url: `http://tauri.localhost/${hash}` });
  const w = dom.window;
  const calls = [];
  const pending = new Set();
  t.after(async () => {
    do {
      await Promise.allSettled([...pending]);
      await new Promise((resolve) => setTimeout(resolve, 50));
    } while (pending.size || w.document.body?.getAttribute("aria-busy") === "true");
    w.close();
  });
  w.setInterval = () => 0;
  w.__TAURI__ = {
    core: {
      invoke: (command, args) => {
        const request = (async () => {
          if (commands[command]) return commands[command](args);
          if (command === "bootstrap") return { setup, status };
          if (command !== "api") return {};
          calls.push(args.route);
          for (const [prefix, answer] of Object.entries(answers)) if (args.route.startsWith(prefix)) return answer(args);
          if (args.route === "/v1/status") return status;
          if (args.route === "/v1/favorites") return { favorites: [] };
          return {};
        })();
        pending.add(request);
        request.then(
          () => pending.delete(request),
          () => pending.delete(request),
        );
        return request;
      },
    },
    event: { listen: async () => () => {}, emit: async () => {} },
  };
  w.eval(`(async()=>{${script}\n})()`);
  const q = (selector) => w.document.querySelector(selector);
  return { w, q, qa: (selector) => [...w.document.querySelectorAll(selector)], calls };
}

const folder = (id, sync) => ({ id, name: id, selected: 1, conflicts: 0, files: 20, bytes: 2048, sync });
const VIEWS = { "/v1/history": () => ({ versions: [] }), "/v1/activity": () => ({ versions: [] }), "/v1/files": () => ({ files: [], entries: [] }), "/v1/remote": () => ({ volumes: [] }), "/v1/machines": () => ({ machines: [] }) };
const now = () => new Date().toISOString();
const device = (extra) => ({ id: "mac", name: "macbook", role: "replica", phase: "idle", hub: "http://casa:17831", hubName: "casa", platform: "darwin", volumes: [], devices: [], ...extra });

test("before the first sync the sidebar and the folder say Not synced yet; Pending is neutral and needs an earlier sync", async (t) => {
  const first = await boot(t, device({ volumes: [folder("fresh", { state: "idle" })] }), { answers: VIEWS });
  await until(() => first.q('.folder-card[data-id="fresh"]'));
  assert.equal(first.q("#connection").textContent, "Not synced yet");
  assert.equal(first.q("#connection").className, "id");
  assert.match(first.q("#connection").innerHTML, /clock/);
  assert.equal(first.q("#last-sync").textContent, "No completed sync yet");
  const ui = await boot(t, device({ volumes: [folder("fresh", { state: "idle" }), folder("known", { state: "idle", lastCompleted: now() })] }), { answers: VIEWS });
  await until(() => ui.q('.folder-card[data-id="known"]'));
  assert.match(ui.q('.folder-card[data-id="fresh"] .meta').textContent, /^Not synced yet · /);
  assert.match(ui.q('.folder-card[data-id="known"] .meta').textContent, /^Pending · /);
  ui.q('.folder-card[data-id="known"]').click();
  await until(() => ui.q(".stat-status"));
  assert.ok(ui.q(".stat-status").classList.contains("id"));
});

test("disconnected is neutral, and every connect button has one name and Folders one primary", async (t) => {
  const gone = device({ phase: "unlinked", hub: "", lastSync: now(), volumes: [folder("docs", { state: "synced", lastCompleted: now() })] });
  for (const [remembered, label] of [[undefined, "Connect to hub…"], ["http://casa:17831", "Reconnect…"]]) {
    const ui = await boot(t, { ...gone, disconnectedHub: remembered });
    await until(() => ui.q(".heading-actions [data-action=connect]"));
    assert.equal(ui.q("#connection").className, "id");
    assert.equal(ui.q("#status-device .status-dot").className, "status-dot id");
    const buttons = ui.qa("#content [data-action=connect]");
    assert.deepEqual(buttons.map((el) => el.textContent), [label, label]);
    assert.deepEqual(buttons.map((el) => el.className), ["primary", "secondary"]);
    ui.q('[data-view="settings"]').click();
    await until(() => ui.q("#machine-name"));
    assert.equal(ui.q("#content [data-action=connect]").className, "primary", "Settings has no other primary");
  }
});

test("preferences that cannot be read keep their switches in place, dimmed, and say so", async (t) => {
  const ui = await boot(t, device({ lastSync: now() }), {
    hash: "#/settings",
    commands: { desktop_preferences: () => Promise.reject(new Error("no service")) },
  });
  await until(() => ui.qa(".row-error").length === 2);
  for (const id of ["launch-at-login", "notifications-enabled"]) {
    const control = ui.q(`#${id}`);
    assert.equal(control.disabled, true);
    const row = control.closest(".setting-row");
    assert.ok(row.classList.contains("switch-saving"));
    assert.equal(row.querySelector(".row-main .message.message-error.row-error").textContent, "Could not read this setting.");
  }
});

test("a Media section that fails to load is the shared failure with its reason and Retry", async (t) => {
  const ui = await boot(t, device({ role: "hub", hub: "", lastSync: now() }), {
    hash: "#/settings",
    answers: {
      "/v1/images": () => Promise.reject(new Error("Preview index is locked")),
      "/v1/video/settings": () => Promise.reject(new Error("Preview index is locked")),
    },
  });
  await until(() => ui.q("#image-settings .empty") && ui.q("#video-settings .empty"));
  for (const id of ["image-settings", "video-settings"]) {
    assert.equal(ui.q(`#${id} .empty h2`).textContent, "Content unavailable");
    assert.equal(ui.q(`#${id} .empty p`).textContent, "Preview index is locked");
    assert.match(ui.q(`#${id} .empty button`).innerHTML, /refresh-cw[\s\S]*Retry/);
  }
});

test("each setup step marks the field that is wrong and sends nothing", async (t) => {
  const ui = await boot(t, device({ needsSetup: true, name: "", root: "/data", hub: "" }));
  const submit = () => ui.q("#setup-form").dispatchEvent(new ui.w.Event("submit", { bubbles: true, cancelable: true }));
  const reason = (target) => ui.w.document.getElementById(target.getAttribute("aria-describedby"))?.textContent;
  await until(() => ui.q("#setup-form"));
  submit();
  await until(() => ui.q("#setup-form [name=name]"));
  const name = ui.q("#setup-form [name=name]");
  name.value = " ";
  submit();
  await until(() => name.getAttribute("aria-invalid") === "true");
  assert.equal(reason(name), "Choose a name of up to 100 characters.");
  assert.equal(ui.q("#setup-error").hidden, true);
  name.value = "macbook";
  name.dispatchEvent(new ui.w.Event("input", { bubbles: true }));
  assert.equal(name.getAttribute("aria-invalid"), null);
  submit();
  await until(() => ui.q("#setup-form [name=url]"));
  const address = ui.q("#setup-form [name=url]");
  for (const wrong of ["", "casa", "casa:17831"]) {
    address.value = wrong;
    submit();
    await until(() => address.getAttribute("aria-invalid") === "true" && ui.w.document.body.getAttribute("aria-busy") !== "true");
    assert.match(reason(address), /^Enter the full hub address/, wrong);
    assert.equal(reason(ui.q("#setup-form .code-inputs")), "Enter all six digits.");
    assert.equal(ui.w.document.activeElement, address, "the first wrong field takes the focus");
    address.dispatchEvent(new ui.w.Event("input", { bubbles: true }));
  }
  assert.equal(ui.q("#setup-error").hidden, true);
  assert.equal(ui.calls.some((route) => /connect|\/v1\/setup$/.test(route)), false);
});

test("a device whose folders synced before never claims it has no completed sync", async (t) => {
  const ui = await boot(t, device({ lastSync: null, volumes: [folder("docs", { state: "pending", lastCompleted: now() })] }), { answers: VIEWS });
  await until(() => ui.q('.folder-card[data-id="docs"]'));
  assert.equal(ui.q("#connection").textContent, "Pending");
  assert.match(ui.q("#last-sync").textContent, /^Last sync /);
});

test("setup that lost its pairing returns to the code and says why", async (t) => {
  const paired = device({ onboarding: true, root: "/data" });
  let current = paired;
  const ui = await boot(t, paired, {
    answers: { "/v1/status": () => current, "/v1/setup-info": () => ({ root: "/data", freeBytes: 1e9 }), "/v1/remote": () => Promise.reject(new Error("no")) },
  });
  await until(() => ui.q("#setup-back") && ui.q("#setup-form [name=root]"));
  current = { ...paired, hub: "" };
  ui.q("#setup-back").onclick();
  await until(() => /Finish setup/.test(ui.q("#setup-form h1").textContent));
  ui.q("#setup-form").dispatchEvent(new ui.w.Event("submit", { bubbles: true, cancelable: true }));
  await until(() => ui.q("#setup-form .code-inputs"));
  assert.equal(ui.q("#setup-error").hidden, false);
  assert.match(ui.q("#setup-error").textContent, /no longer paired/);
});
