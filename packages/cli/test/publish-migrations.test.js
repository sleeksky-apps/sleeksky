import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { migrationsToCheck } from "../lib/publish.js";

const sha = (s) => createHash("sha256").update(s, "utf8").digest("hex");
const text = { "0001.sql": "CREATE TABLE a (x);", "0011.sql": "PRAGMA defer_foreign_keys = off;", "0019.sql": "CREATE TABLE b (y);" };
const read = (f) => text[f];

test("without a released list, every migration is checked", () => {
  assert.deepEqual(migrationsToCheck(Object.keys(text), null, read), ["0001.sql", "0011.sql", "0019.sql"]);
});

test("files released unchanged are skipped; new and edited ones are checked", () => {
  const released = { "0001.sql": sha(text["0001.sql"]), "0011.sql": sha(text["0011.sql"]) };
  assert.deepEqual(migrationsToCheck(Object.keys(text), released, read), ["0019.sql"]);
  const edited = { ...released, "0011.sql": sha("something else") };
  assert.deepEqual(migrationsToCheck(Object.keys(text), edited, read), ["0011.sql", "0019.sql"]);
  assert.deepEqual(migrationsToCheck(Object.keys(text), { "0001.sql": null }, read), ["0001.sql", "0011.sql", "0019.sql"]);
});
