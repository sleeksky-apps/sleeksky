// vectors(binding): the same vector-search code on SleekSky's vector storage and on a Vectorize index of your own.
//
// An app declares `resources.vectorize: [{ binding: "VECTORS", dimensions: 512 }]` in sleeksky.json. On the platform
// env.VECTORS is a service binding to the platform's vector storage; running on its own it's either the `Vectors`
// stand-in from "@sleeksky/sky/standalone" (local development: brute-force search over D1) or a real VectorizeIndex
// on the app's own Cloudflare account. vectors() gives all three the same five calls:
//
//   upsert(items)            { id, values, group? }[] (at most 500): replaces ids that exist → { count }
//   query(values, opts?)     { topK = 10 (≤ 100), groups? (≤ 50) } → { matches: { id, score, group? }[] }, best first
//   deleteByIds(ids)         at most 1000; unknown ids are ignored → { count }
//   count()                  how many vectors the index holds
//   clear()                  deletes a batch → { done, count }; call until done (not on a raw Vectorize index)
//
// ids are 1–48 bytes of [A-Za-z0-9._:-]; `group` (at most 64 bytes) is the only thing queries filter on; scores are
// cosine similarity. Errors are SkyErrors whose code is vectors_invalid, vectors_quota, vectors_unsupported, ….

import { SkyError } from "./index.js";

export const VECTOR_LIMITS = Object.freeze({
  upsert: 500, deleteByIds: 1000, topK: 100, defaultTopK: 10, groups: 50, idBytes: 48, groupBytes: 64, clearBatch: 1000,
});

const ID_RE = /^[A-Za-z0-9._:-]+$/;
const bytes = (s) => new TextEncoder().encode(s).length;
const invalid = (message) => new Error(`vectors_invalid: ${message}`);

/** The id, checked: a string of 1–48 bytes of [A-Za-z0-9._:-]. */
export function checkId(id) {
  if (typeof id !== "string" || !id || id.length > VECTOR_LIMITS.idBytes || !ID_RE.test(id))
    throw invalid(`"${String(id).slice(0, 60)}" isn't a valid id: use 1–48 characters of A-Z, a-z, 0-9, ".", "_", ":" and "-".`);
  return id;
}

/** The group, checked: undefined/null for none, else a non-empty string of at most 64 bytes. */
export function checkGroup(group) {
  if (group === undefined || group === null) return null;
  if (typeof group !== "string" || !group || bytes(group) > VECTOR_LIMITS.groupBytes)
    throw invalid(`A group is a non-empty string of at most ${VECTOR_LIMITS.groupBytes} bytes.`);
  return group;
}

/** The values as a plain array of finite numbers, checked against `dimensions` when it's known. */
export function checkValues(values, dimensions) {
  const ok = Array.isArray(values) || (ArrayBuffer.isView(values) && !(values instanceof DataView));
  if (!ok || values.length === 0) throw invalid("values must be a non-empty array of numbers.");
  const out = Array.from(values);
  for (const v of out) if (typeof v !== "number" || !Number.isFinite(v)) throw invalid("values must all be finite numbers.");
  if (dimensions && out.length !== dimensions) throw invalid(`values has ${out.length} dimensions; this index has ${dimensions}.`);
  return out;
}

/** upsert's items, checked: at most 500 of { id, values, group? }. */
export function checkItems(items, dimensions) {
  if (!Array.isArray(items)) throw invalid("upsert takes an array of { id, values, group? }.");
  if (items.length > VECTOR_LIMITS.upsert) throw invalid(`At most ${VECTOR_LIMITS.upsert} items per upsert; got ${items.length}.`);
  // Without known dimensions, every item must match the first.
  const dims = dimensions || items[0]?.values?.length;
  return items.map((it) => {
    if (!it || typeof it !== "object") throw invalid("Each item is { id, values, group? }.");
    return { id: checkId(it.id), values: checkValues(it.values, dims), group: checkGroup(it.group) };
  });
}

/** query's options, checked: { topK, groups } with topK 1–100 (default 10) and groups null (any) or ≤ 50 groups. */
export function checkQuery(opts) {
  if (opts !== undefined && opts !== null && typeof opts !== "object") throw invalid("query's options are { topK?, groups? }.");
  const topK = opts?.topK ?? VECTOR_LIMITS.defaultTopK;
  if (!Number.isInteger(topK) || topK < 1 || topK > VECTOR_LIMITS.topK) throw invalid(`topK is a whole number from 1 to ${VECTOR_LIMITS.topK}.`);
  let groups = opts?.groups ?? null;
  if (groups !== null) {
    if (!Array.isArray(groups)) throw invalid("groups is an array of group names.");
    if (groups.length > VECTOR_LIMITS.groups) throw invalid(`At most ${VECTOR_LIMITS.groups} groups per query.`);
    groups = [...new Set(groups.map((g) => { if (g === null || g === undefined) throw invalid("groups can't hold an empty group."); return checkGroup(g); }))];
  }
  return { topK, groups };
}

/** deleteByIds's ids, checked: at most 1000, each a valid id. Duplicates are dropped. */
export function checkIds(ids) {
  if (!Array.isArray(ids)) throw invalid("deleteByIds takes an array of ids.");
  if (ids.length > VECTOR_LIMITS.deleteByIds) throw invalid(`At most ${VECTOR_LIMITS.deleteByIds} ids per deleteByIds; got ${ids.length}.`);
  return [...new Set(ids.map(checkId))];
}

/**
 * A real Vectorize index binding. A service stub answers to any property name, so its methods can't tell them apart:
 * go by the class's name (workerd's is VectorizeIndexImpl).
 */
export function isVectorizeIndex(binding) { return /^Vectorize/.test(binding?.constructor?.name ?? ""); }

const STATUS = { vectors_invalid: 400, vectors_not_found: 404, vectors_quota: 429, vectors_unsupported: 501 };

/** An error whose message leads with a vectors_* code (as the platform and the stand-in send it) as a SkyError. */
async function call(fn) {
  try { return await fn(); } catch (e) {
    const m = /^(?:Error: )?(vectors_[a-z_]+): (.*)$/s.exec(String(e?.message ?? ""));
    if (m) throw new SkyError(m[2], STATUS[m[1]] ?? 500, { error: m[2], code: m[1] });
    throw e;
  }
}

/** The platform's vector storage, or the local stand-in: calls go straight through. */
function passThrough(b) {
  return {
    upsert: (items) => call(() => b.upsert(items)),
    query: (values, opts) => call(() => b.query(values, opts)),
    deleteByIds: (ids) => call(() => b.deleteByIds(ids)),
    count: () => call(() => b.count()),
    clear: () => call(() => b.clear()),
  };
}

/**
 * A Vectorize index of the app's own. Create it with the cosine metric, and a metadata index on `g` so queries can
 * filter by group:
 *   npx wrangler vectorize create <name> --dimensions=512 --metric=cosine
 *   npx wrangler vectorize create-metadata-index <name> --property-name=g --type=string
 * Vectorize applies writes a few seconds later, so a query just after upsert may not see them yet.
 */
function adaptVectorize(index, dimensions) {
  return {
    upsert: (items) => call(async () => {
      const list = checkItems(items, dimensions);
      if (list.length) await index.upsert(list.map((it) => ({ id: it.id, values: it.values, ...(it.group !== null ? { metadata: { g: it.group } } : {}) })));
      return { count: list.length };
    }),
    query: (values, opts) => call(async () => {
      const v = checkValues(values, dimensions);
      const { topK, groups } = checkQuery(opts);
      if (groups && !groups.length) return { matches: [] };
      const r = await index.query(v, { topK, returnValues: false, returnMetadata: "indexed", ...(groups ? { filter: { g: { $in: groups } } } : {}) });
      const matches = (r?.matches ?? []).map((m) => {
        const g = m.metadata?.g;
        return typeof g === "string" ? { id: m.id, score: m.score, group: g } : { id: m.id, score: m.score };
      });
      return { matches };
    }),
    deleteByIds: (ids) => call(async () => {
      const list = checkIds(ids);
      if (list.length) await index.deleteByIds(list);
      // Vectorize doesn't say how many existed: count is how many ids were asked for.
      return { count: list.length };
    }),
    count: () => call(async () => {
      const d = await index.describe();
      return d?.vectorCount ?? d?.vectorsCount ?? 0;
    }),
    clear: () => call(async () => {
      throw new Error("vectors_unsupported: clear() needs the platform's vector storage or the local stand-in; a Vectorize index can't list its ids. Delete the ids you stored with deleteByIds, or recreate the index.");
    }),
  };
}

/**
 * Wrap an app's vector binding (resources.vectorize) so the same code works on the platform, with the local stand-in,
 * and with a Vectorize index of the app's own. opts.vectorize: true treats the binding as a Vectorize index whatever
 * its class; opts.dimensions checks values before they're sent to one.
 */
export function vectors(binding, opts = {}) {
  if (!binding) throw new TypeError("vectors() needs a vector binding, such as env.VECTORS.");
  if (opts.vectorize === true || (opts.vectorize !== false && isVectorizeIndex(binding))) return adaptVectorize(binding, opts.dimensions);
  return passThrough(binding);
}
