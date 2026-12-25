import { register } from "node:module";
import { before, test } from "node:test";
import assert from "node:assert/strict";
import { seoDataAllowed, seoDataModel } from "../src/seo-data.js";

register("./stubs/hooks.mjs", import.meta.url);
let createSky;
before(async () => ({ createSky } = await import("../src/standalone.js")));

const ID = "07131248-1535-0216-1000-17384017ad04";

test("SEO data: any endpoint, as on the platform", () => {
  for (const p of ["serp/google/organic/live/advanced", "backlinks/summary/live", "on_page/lighthouse/live/json", "serp/google/organic/task_post"]) assert.ok(seoDataAllowed("POST", p), p);
  assert.ok(seoDataAllowed("GET", `serp/google/organic/task_get/advanced/${ID}`));
  assert.ok(!seoDataAllowed("DELETE", "serp/google/organic/task_post"));
});

test("SEO data: nothing account-wide, however it's spelled", () => {
  for (const p of ["appendix/user_data", "Appendix/user_data", "serp/tasks_ready", "serp/google/organic/tasks_fixed", "on_page/id_list", "serp/errors", "serp/google/organic/%74asks_ready", "serp/../appendix/user_data", "serp/tasks_ready/"]) {
    for (const m of ["GET", "POST"]) assert.ok(!seoDataAllowed(m, p), `${m} ${p}`);
  }
});

test("SEO data: usage is grouped by endpoint", () => {
  assert.equal(seoDataModel("backlinks/summary/live"), "seo-data/summary");
  assert.equal(seoDataModel("dataforseo_labs/google/ranked_keywords/live"), "seo-data/ranked_keywords");
  assert.equal(seoDataModel(`on_page/summary/${ID}`), "seo-data/summary");
});

test("SEO data: the stand-in passes calls on with the app's own login, reads (GET) included", async () => {
  const Sky = createSky({ keys: () => ({ dataforseo: { login: "me", password: "pw" } }) });
  const sent = [], real = globalThis.fetch;
  globalThis.fetch = async (url, init) => { new Request(url, init); sent.push([init.method, new URL(url).pathname, init.headers.authorization]); return Response.json({ status_code: 20000 }); };
  try {
    const s = new Sky({}, {}), call = (method, path) => s.fetch(new Request(`https://api.dataforseo.com/v3/${path}`, { method, ...(method === "POST" ? { body: "[{}]" } : {}) }));
    assert.equal((await call("POST", "on_page/lighthouse/live/json")).status, 200);
    assert.equal((await call("GET", `serp/google/organic/task_get/advanced/${ID}`)).status, 200);
    assert.equal((await call("GET", "appendix/user_data")).status, 404);
  } finally { globalThis.fetch = real; }
  const auth = `Basic ${btoa("me:pw")}`;
  assert.deepEqual(sent, [["POST", "/v3/on_page/lighthouse/live/json", auth], ["GET", `/v3/serp/google/organic/task_get/advanced/${ID}`, auth]]);
});
