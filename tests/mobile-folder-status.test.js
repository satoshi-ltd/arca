import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const app = fs.readFileSync(new URL("../apps/mobile/src/App.jsx", import.meta.url), "utf8");

test("a folder's Status card, its Folders row and the Fold's Local copy read one per-folder state", () => {
  assert.match(app, /const folderIssue = \(f\) => f\?\.issue \|\| galleryConfig\(f\)\?\.issue;/);
  const state = app.slice(app.indexOf("const folderStateOf = (f, visited"), app.indexOf("const folderRowFor = "));
  assert.match(state, /issue: folderIssue\(f\),/);
  assert.match(state, /pending:\s+galleryConfig\(f\)\?\.enabled &&/, "the row's gallery pending rule is the one shared call");
  assert.doesNotMatch(state, /status\.error/, "another folder's error never marks this one");
  assert.match(app, /const state = folderStateOf\(f\);/);
  assert.match(app, /"Status",\s+folderStateOf\(currentFolder\),/);
  assert.doesNotMatch(app, /currentFolder\?\.issue \|\| status\.error|pending: false,\s+cycle: status\.busy/);
  assert.match(app, /\{localCopyNote\(\{\s+issue: folderIssue\(currentFolder\),/, "the Local copy card reads the same folder issue");
});
