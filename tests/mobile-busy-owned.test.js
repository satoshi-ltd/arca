import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (file) => fs.readFileSync(new URL(`../apps/mobile/src/${file}`, import.meta.url), "utf8");
const app = read("App.jsx");

test("each action names itself and only its own control shows it running", () => {
  assert.match(app, /setActionKey\(options\.key \|\| null\);/);
  assert.match(app, /const running = busy \? actionKey : null;/);
  assert.match(app, /disabled=\{actionLocked\}\s+busy=\{running === "erase"\}\s+onPress=\{destroy\}/, "Erase spins only while erasing");
  assert.match(app, /destroy: true,\s+key: "erase",/);
  assert.doesNotMatch(app, /icon="trash"\s+busy=\{actionLocked\}/);
  assert.match(app, /busy=\{running === "pair"\}\s+blocked=\{actionLocked\}/, "Devices pairing spins only while pairing");
  for (const key of ["start", "retry", "download", "skip"]) assert.match(app, new RegExp(`key: "${key}"`));
  assert.match(app, /locked=\{actionLocked\}\s+running=\{running\}/);
});

test("onboarding buttons each spin for their own step and are only disabled otherwise", () => {
  const onboarding = read("Onboarding.jsx");
  assert.doesNotMatch(onboarding, /busy=\{busy\}/);
  assert.match(onboarding, /disabled=\{locked\}\s+busy=\{running === "start"\}/);
  assert.match(onboarding, /busy=\{running === "pair"\}\s+blocked=\{locked\}/);
  assert.match(onboarding, /disabled=\{locked\} busy=\{running === "retry"\}/);
  assert.match(onboarding, /busy=\{running === "download"\}/);
  assert.match(onboarding, /ghost\s+disabled=\{locked\}\s+busy=\{running === "skip"\}/, "Skip for now no longer spins with Start syncing");
});

test("a folder's Sync now spins from its tap until the cycle ends or while that folder syncs, and more versions spin while they load", () => {
  assert.match(app, /\(\(status\.busy && status\.syncingVolume === folder\.id\) \|\| syncAsked === folder\.id\)/);
  assert.match(app, /setSyncAsked\(id\);\s+startSync\(true\)\?\.finally\(\(\) => mounted\.current && setSyncAsked\(\(asked\) => \(asked === id \? null : asked\)\)\);/, "the tap spins until the sync it asked for settles");
  assert.match(app, /return replica\.sync\(force\)\.catch\(/);
  assert.match(app, /!status\.offline &&\s+!status\.paused &&\s+\(\(status\.busy/);
  assert.match(app, /loadingMore=\{moreVersions\}\s+loadMore=\{\(\) => \{\s+setMoreVersions\(true\);\s+getHistory\(sheet, true\)\s+\.catch\(\(e\) => setDetailError\(e\.message\)\)\s+\.finally\(\(\) => setMoreVersions\(false\)\);/);
  const history = read("FileHistory.jsx");
  assert.match(history, /label="Show more versions"\s+disabled=\{locked\}\s+busy=\{loadingMore\}/);
  assert.match(read("PairingForm.jsx"), /ghost disabled=\{busy \|\| blocked\} onPress=\{back\}/, "Back stays off while another action runs");
});
