// CHANGELOG.md → release notes (publish.js changelogNotes).
import { test } from "node:test";
import assert from "node:assert/strict";
import { changelogNotes } from "../lib/publish.js";

const log = "# Changelog\n\n## [1.10.0] - 2026-12-10\n\n- Team roles\n- Faster sync\n  across devices\n### Fixed\n- A bug\n\n## 1.9.3\n- Old\n";

test("the version's section: list items, wrapped lines joined, sub-headings included", () => {
  assert.deepEqual(changelogNotes(log, "1.10.0"), ["Team roles", "Faster sync across devices", "A bug"]);
  assert.deepEqual(changelogNotes(log, "1.9.3"), ["Old"]);
});
test("no section, or a partial version: nothing", () => {
  assert.deepEqual(changelogNotes(log, "1.10"), []);
  assert.deepEqual(changelogNotes(log, "2.0.0"), []);
});
test("v prefix, (unreleased), no list: the lines", () => {
  assert.deepEqual(changelogNotes("## v2.0.0 (unreleased)\nJust text.\n", "2.0.0"), ["Just text."]);
});
