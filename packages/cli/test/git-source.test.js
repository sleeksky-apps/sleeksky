// The git repo a release is built from (publish.js repoName), for the app's logs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { repoName } from "../lib/publish.js";

test("ssh, https and ssh:// remotes → org/name", () => {
  assert.equal(repoName("git@github.com:sleeksky-apps/sleektasks.git"), "sleeksky-apps/sleektasks");
  assert.equal(repoName("https://github.com/yusufnb/zappy-app"), "yusufnb/zappy-app");
  assert.equal(repoName("https://github.com/a/b.git/"), "a/b");
  assert.equal(repoName("ssh://git@gitlab.example.com/team/app.git"), "team/app");
});
test("no remote → null", () => { assert.equal(repoName(""), null); assert.equal(repoName(null), null); });

import { gitSource } from "../lib/publish.js";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("gitSource reports uncommitted changes (publish refuses them)", () => {
  const d = mkdtempSync(join(tmpdir(), "gs-"));
  const g = (...a) => execFileSync("git", a, { cwd: d, stdio: "ignore" });
  try {
    g("init", "-q"); g("-c", "user.email=t@example.com", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "x");
    assert.equal(gitSource(d).changed, "");
    assert.match(gitSource(d).commit, /^[0-9a-f]{40}$/);
    writeFileSync(join(d, "a.txt"), "x");
    assert.match(gitSource(d).changed, /a\.txt/);
  } finally { rmSync(d, { recursive: true, force: true }); }
});
test("not a git repo → nulls, nothing changed", () => {
  const d = mkdtempSync(join(tmpdir(), "gs-"));
  try { assert.deepEqual(gitSource(d), { repo: null, commit: null, changed: "" }); } finally { rmSync(d, { recursive: true, force: true }); }
});
