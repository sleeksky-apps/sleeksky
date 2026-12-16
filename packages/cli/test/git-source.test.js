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
