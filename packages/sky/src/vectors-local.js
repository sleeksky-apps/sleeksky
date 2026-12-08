// The platform's vector storage, for an app running on its own (Vectorize can't run under wrangler dev): brute-force
// cosine search over a sky_vectors table the stand-in makes in the app's D1 (env.DB). The same calls, checks and
// limits as the platform; dimensions come from the binding's props, or from the first vector stored. Fine for local
// development and small indexes, not for millions of vectors. Exported as the `Vectors` entrypoint of
// "@sleeksky/sky/standalone".

import { VECTOR_LIMITS, checkIds, checkItems, checkQuery, checkValues } from "./vectors.js";

const ready = new WeakSet();

async function table(db) {
  if (!db) throw new Error("vectors_unsupported: The local vector stand-in needs a D1 database: bind DB.");
  if (!ready.has(db)) {
    await db.prepare("CREATE TABLE IF NOT EXISTS sky_vectors (binding TEXT NOT NULL, id TEXT NOT NULL, grp TEXT, vec BLOB NOT NULL, PRIMARY KEY (binding, id))").run();
    ready.add(db);
  }
  return db;
}

/** values, scaled to length 1, as packed Float32 bytes. */
function pack(values) {
  let n = 0;
  for (const v of values) n += v * v;
  n = Math.sqrt(n);
  if (!n) throw new Error("vectors_invalid: values can't all be zero: cosine similarity needs a direction.");
  const f = new Float32Array(values.length);
  for (let i = 0; i < values.length; i++) f[i] = values[i] / n;
  return new Uint8Array(f.buffer);
}

/** A stored vector back as Float32 (D1 gives BLOBs as an ArrayBuffer, a view or an array of bytes). */
function unpack(blob) {
  const u8 = blob instanceof Uint8Array ? blob : ArrayBuffer.isView(blob) ? new Uint8Array(blob.buffer, blob.byteOffset, blob.byteLength)
    : blob instanceof ArrayBuffer ? new Uint8Array(blob) : Uint8Array.from(blob);
  const copy = new Uint8Array(u8.byteLength); copy.set(u8);
  return new Float32Array(copy.buffer);
}

const changes = (r) => r?.meta?.changes ?? r?.changes ?? 0;

/** One binding's vectors in a D1 database. `dimensions` is the declared size, if known. */
export function vectorsLocal(db, binding = "VECTORS", dimensions = null) {
  const dims = async (d) => {
    if (dimensions) return dimensions;
    const r = await d.prepare("SELECT length(vec) AS n FROM sky_vectors WHERE binding = ? LIMIT 1").bind(binding).first();
    return r ? r.n / 4 : null;
  };
  return {
    async upsert(items) {
      const d = await table(db);
      const list = checkItems(items, await dims(d));
      if (list.length) {
        const st = d.prepare("INSERT OR REPLACE INTO sky_vectors (binding, id, grp, vec) VALUES (?, ?, ?, ?)");
        await d.batch(list.map((it) => st.bind(binding, it.id, it.group, pack(it.values))));
      }
      return { count: list.length };
    },
    async query(values, opts) {
      const d = await table(db);
      const known = await dims(d);
      const v = checkValues(values, known);
      const { topK, groups } = checkQuery(opts);
      if ((groups && !groups.length) || !known) return { matches: [] };
      const q = unpack(pack(v));
      const sql = groups
        ? `SELECT id, grp, vec FROM sky_vectors WHERE binding = ? AND grp IN (${groups.map(() => "?").join(", ")})`
        : "SELECT id, grp, vec FROM sky_vectors WHERE binding = ?";
      const { results = [] } = await d.prepare(sql).bind(binding, ...(groups ?? [])).all();
      const scored = results.map((r) => {
        const x = unpack(r.vec);
        let s = 0;
        for (let i = 0; i < q.length; i++) s += q[i] * x[i];
        return r.grp === null || r.grp === undefined ? { id: r.id, score: s } : { id: r.id, score: s, group: r.grp };
      });
      scored.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1));
      return { matches: scored.slice(0, topK) };
    },
    async deleteByIds(ids) {
      const d = await table(db);
      const list = checkIds(ids);
      let count = 0;
      for (let i = 0; i < list.length; i += 90) { // D1 takes at most 100 bound values a statement
        const part = list.slice(i, i + 90);
        count += changes(await d.prepare(`DELETE FROM sky_vectors WHERE binding = ? AND id IN (${part.map(() => "?").join(", ")})`).bind(binding, ...part).run());
      }
      return { count };
    },
    async count() {
      const d = await table(db);
      return (await d.prepare("SELECT COUNT(*) AS n FROM sky_vectors WHERE binding = ?").bind(binding).first())?.n ?? 0;
    },
    async clear() {
      const d = await table(db);
      const n = VECTOR_LIMITS.clearBatch;
      const count = changes(await d.prepare("DELETE FROM sky_vectors WHERE rowid IN (SELECT rowid FROM sky_vectors WHERE binding = ? LIMIT ?)").bind(binding, n).run());
      const left = (await d.prepare("SELECT 1 AS x FROM sky_vectors WHERE binding = ? LIMIT 1").bind(binding).first()) ? 1 : 0;
      return { done: !left, count };
    },
  };
}
