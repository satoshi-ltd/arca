import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (file) => fs.readFileSync(new URL(`../apps/mobile/src/${file}`, import.meta.url), "utf8");
const app = read("App.jsx");
const { errorNotice } = await import("../apps/desktop/src/notice-contract.js");

test("a run with a place keeps its error there instead of the floating stack", () => {
  assert.match(app, /\) \{\s+setPlaceError\(\{ place: options\.place, message: placeMessage\(e, options\.hubOnly\), code: e\.code \}\);\s+return;\s+\}/);
  assert.match(app, /const placeMessage = \(e, hubOnly = false\) => \{\s+const item = errorNotice\(e\?\.message \|\| "Could not complete this action\.", \{ hubName: client\.state\(\)\.catalog\?\.name, hubOnly: !!hubOnly \}\);\s+return item\.title === "Could not complete action" \? item\.body : `\$\{item\.title\}\. \$\{item\.body\}`;/, "a placed error uses the notice wording");
  assert.match(app, /const clearPlace = \(place\) => setPlaceError\(\(shown\) => \(shown\?\.place === place \? null : shown\)\);/);
  assert.match(app, /setPlaceError\(null\);\s+\}, \[view\]\);/, "leaving a screen forgets its placed error");
  assert.match(app, /if \(options\.place\) setPlaceError\(null\);/);
  assert.match(app, /const placed = \(place\) =>\s+placeError\?\.place === place && <InlineMessage tone="error">\{placeError\.message\}<\/InlineMessage>;/);
});

test("settings switches, the device name, theme and text size show their errors in their own card", () => {
  assert.match(app, /run\(\(\) => setNotifications\(v\), \{ place: "notifications" \}\)\}/, "a denied permission stays in its card, with Open settings");
  for (const place of ["pause", "background"]) {
    assert.match(app, new RegExp(`\\{ place: "${place}" \\}\\)\\s*\\}?\\s*/>\\s+\\{placed\\("${place}"\\)\\}`), place);
  }
  assert.match(app, /\}, \{ place: "name" \}\);/);
  assert.match(app, /<\/DeviceRow>\s+\{placed\("name"\)\}/);
  for (const place of ["theme", "textSize"]) {
    assert.match(app, new RegExp(`\\.then\\(\\(\\) => clearPlace\\("${place}"\\), \\(e\\) => setPlaceError\\(\\{ place: "${place}", message: placeMessage\\(e\\) \\}\\)\\)`));
    assert.match(app, new RegExp(`\\{placed\\("${place}"\\)\\}`));
  }
  assert.doesNotMatch(app, /\.set\("(theme|textSize)", value\)[\s\S]{0,80}setError\(/);
});

test("a name saved only on the phone is news, not a failure", () => {
  assert.doesNotMatch(app, /setError\(\s+`Name saved on this device, but not updated on the hub/);
  assert.match(app, /title: "Name saved on this device",\s+body: `Not updated on the hub yet\. It reaches the hub once \$\{client\.state\(\)\.catalog\?\.name \|\| "your hub"\} answers\.`/);
});

test("a pairing failure other than the code stays on the form, with the address and code kept", () => {
  assert.equal((app.match(/key: "pair", place: "pair"/g) || []).length, 2, "onboarding and Devices");
  assert.match(app, /failure=\{placeError\?\.place === "pair" \? placeError\.message : ""\}/);
  assert.match(app, /pairFailure=\{placeError\?\.place === "pair" \? placeError\.message : ""\}/);
  assert.equal((app.match(/setAddress=\{editAddress\}/g) || []).length, 2, "editing the address clears the failure");
  assert.match(app, /if \(options\.place && !e\.journaled && !\(options\.place === "pair" && client\.state\(\)\.connection\)\) \{/, "a failure after the hub accepted the pairing floats, since the form is gone");
  assert.match(app, /back=\{\(\) => \{\s+clearPlace\("pair"\);/);
  assert.match(app, /function editCode\(value\) \{\s+setPairError\(""\);\s+clearPlace\("pair"\);/);
  const item = errorNotice("Network request failed", { hubName: "Casa", hubOnly: true });
  assert.equal(`${item.title}. ${item.body}`, "Hub Casa unreachable. This needs Casa. Try again when it is reachable.");
  assert.match(read("Onboarding.jsx"), /blocked=\{locked\}\s+failure=\{pairFailure\}/);
  assert.match(read("PairingForm.jsx"), /\{!!failure && <InlineMessage tone="error">\{failure\}<\/InlineMessage>\}\s+<Button\s+label=\{`Pair this \$\{device\}`\}/);
});

test("inline hub errors name the hub and say a hub-only read needs it", () => {
  assert.match(read("Notice.jsx"), /export function ErrorNotice\(\{ error, retry, hubName, hubOnly = false \}\) \{[\s\S]*?errorNotice\(error, \{ hubName, hubOnly \}\)/);
  assert.match(read("FolderRecent.jsx"), /<ErrorNotice error=\{error\} hubName=\{hubName\} hubOnly /);
  assert.match(read("FileHistory.jsx"), /<ErrorNotice error=\{error\} hubName=\{hubName\} hubOnly retry=\{retry\} \/>/);
  assert.match(app, /error=\{historyError\}\s+hubName=\{catalog\?\.name\}\s+hubOnly/);
  assert.match(app, /hubOnly=\{errorCode\.current\.message === error && !!errorCode\.current\.hubOnly\}/);
  const item = errorNotice("Network request failed", { hubName: "Casa", hubOnly: true });
  assert.match(item.body, /^This needs Casa\./);
});

test("an error shown in its sheet is not shown again in the stack", () => {
  assert.match(app, /if \(error && ownSheet && sheet === shownSheet\) sheetShownError\.current = error;/, "a sheet already closing leaves its error to the stack");
  assert.match(app, /if \(error && sheetShownError\.current === error\) notices\.clear\("action"\);\s+else if \(error\) \{\s+sheetShownError\.current = null;\s+notices\.push\(/, "another error resets the memory");
  assert.match(app, /sheetShownError\.current = null;\s+if \(options\.place\)/, "a new action starts fresh");
});
