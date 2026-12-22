import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const repository = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const workflow = (name) => fs.readFileSync(path.join(repository, ".github", "workflows", name), "utf8").replace(/\r\n/g, "\n");
const posix = { skip: process.platform === "win32" };

function step(name, title) {
  const lines = workflow(name).split("\n");
  const from = lines.indexOf("        run: |", lines.indexOf(`      - name: ${title}`));
  const body = [];
  for (const line of lines.slice(from + 1)) {
    if (line && !line.startsWith("          ")) break;
    body.push(line.slice(10));
  }
  return body.join("\n");
}

function run(t, script, env, gh) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "arca-order-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const log = path.join(root, "log");
  const output = path.join(root, "output");
  fs.writeFileSync(log, "");
  fs.writeFileSync(output, "");
  for (const [name, body] of [["gh", `echo "gh $*" >> "$LOG"\n${gh}`], ["node", 'echo "node $*" >> "$LOG"'], ["git", "echo abc"]])
    fs.writeFileSync(path.join(root, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
  const result = spawnSync("bash", ["-e", "-c", script], {
    cwd: root,
    encoding: "utf8",
    env: { PATH: `${root}${path.delimiter}${process.env.PATH}`, LOG: log, GITHUB_OUTPUT: output, GITHUB_REPOSITORY: "owner/repo", ...env },
  });
  return { status: result.status, stdout: result.stdout, output: fs.readFileSync(output, "utf8"), calls: fs.readFileSync(log, "utf8") };
}

test("a release that finishes after a newer one never moves the desktop updater back", posix, (t) => {
  const script = step("publish.yml", "Publish the updater manifest on the rolling desktop-latest tag");
  const publish = (version, tags, status = 0) =>
    run(t, script, { VERSION: version, TAG: `v${version}` }, `case "$*" in *--paginate*) printf '%s\\n' ${tags.join(" ")}; exit ${status};; esac`);
  assert.match(script, /select\(\.draft \| not\)/, "an abandoned draft is not a published release");
  const moved = (result) => result.status === 0 && /release upload desktop-latest/.test(result.calls);
  const late = publish("0.10.48", ["v0.10.49", "desktop-latest", "v0.10.47"]);
  assert.equal(late.status, 0);
  assert.match(late.stdout, /::notice::Kept the updater manifest: 0\.10\.49 is already published/);
  assert.equal(late.calls.trim().split("\n").length, 1, "nothing but the query ran");
  assert.ok(moved(publish("0.10.49", ["v0.10.49", "desktop-latest", "v0.10.47"])), "the newest, also when run again");
  assert.ok(moved(publish("0.10.49", ["v0.10.47"])), "a listing that lags behind its own release");
  assert.ok(moved(publish("0.10.10", ["v0.10.9", "v0.9.99", "v9.0.0-beta"])), "numbers, not text, and only plain versions");
  assert.ok(!moved(publish("0.99.99", ["v1.0.0"])));
  const failed = publish("0.10.49", ["v0.10.47"], 1);
  assert.notEqual(failed.status, 0, "an unanswered query stops the job");
  assert.doesNotMatch(failed.calls, /upload|PATCH/);
});

test("a publish that finishes after a later one never puts the old website back", posix, (t) => {
  const script = step("publish-site.yml", "Look for a newer publish that already succeeded");
  const check = (number, newest, status = 0) => run(t, script, { RUN_NUMBER: number }, `echo ${newest}; exit ${status}`);
  assert.equal(check("452", 453).output, "superseded=453\n");
  assert.equal(check("453", 453).output, "");
  assert.equal(check("453", 452).output, "", "a listing that lags behind its own run");
  assert.equal(check("1000", 999).output, "");
  const manual = check("", 453);
  assert.deepEqual([manual.status, manual.output, manual.calls], [0, "", ""], "a manual dispatch deploys the head of main");
  assert.notEqual(check("453", 0, 1).status, 0, "an unanswered query stops the deployment");
});

test("the website deploys only behind that check, in order", () => {
  const site = workflow("publish-site.yml");
  assert.match(site, /select\(\.event != "pull_request"\)/, "a fork's branch named main never counts");
  assert.equal(site.slice(site.indexOf("\njobs:\n")).match(/^  [\w-]+:$/gm).length, 1, "re-running one failed job repeats the check");
  assert.match(site, /        id: check\n[\s\S]*?          fi\n      - name: Deploy to Cloudflare Pages\n        if: steps\.check\.outputs\.superseded == ''\n/, "nothing runs between the check and the upload");
  assert.match(site, /group: arca-site\n  cancel-in-progress: false\n  queue: max\n/, "a waiting deployment is never replaced by an older one");
});
