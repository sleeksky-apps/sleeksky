// Shared folders when the app runs on its own (the platform's docs/shared-files.md): the app declares each shared
// binding (resources.r2 with scope account, package or user) as a plain local R2 bucket in wrangler.jsonc, and withSky
// wraps it here so it behaves like the platform's: the same folders, the same rules for who reads and writes, the
// person checked with the stand-in's user tokens, and who wrote it recorded. Without the wrapping a raw bucket would
// ignore `as`, and a write the platform refuses would work locally.

import { DEV_SECRET } from "./tokens.js";
import { readUserToken, signingKey, tokenOf } from "./users.js";

const SCOPES = ["account", "package", "user"];

function refuse(code, message) { return new Error(`${code}: ${message}`); }

async function personOf(env, as) {
  const token = typeof as === "string" ? as : as ? tokenOf(as) : null;
  if (!token) return null;
  const c = await readUserToken(token, (await signingKey(`${env.SKY_SECRET || DEV_SECRET}:user-token`)).publicKey);
  if (!c) throw refuse("user_invalid", "The person's token isn't valid, or has expired.");
  return c;
}

function checkKey(key) {
  if (typeof key !== "string" || key === "" || key.startsWith("/") || /[\u0000-\u001f\u007f]/.test(key) || key.split("/").some((s) => s === "." || s === ".."))
    throw new Error(`"${key}" isn't a valid key.`);
  return key;
}

// Who began each upload (upload id -> person): only they can go on with it, as on the platform. Kept in memory, so
// after a restart an upload from before it isn't checked.
const uploaders = new Map();
const MAX_UNSIZED = 25 * 1024 * 1024;

/** A streamed part the way the platform takes it: exactly `size` bytes, or read into memory when there's no size. */
async function sendPart(upload, n, value, size) {
  if (!(value instanceof ReadableStream)) return upload.uploadPart(n, value);
  if (size !== undefined) {
    const { readable, writable } = new FixedLengthStream(size);
    return (await Promise.all([upload.uploadPart(n, readable), value.pipeTo(writable)]))[0];
  }
  const chunks = []; let total = 0;
  for await (const c of value) {
    total += c.byteLength;
    if (total > MAX_UNSIZED) throw new Error("Give the size of a streamed part over 25 MB: uploadPart(n, stream, { size }).");
    chunks.push(c);
  }
  return upload.uploadPart(n, await new Blob(chunks).arrayBuffer());
}

/** A local bucket that answers like the platform's Shared entrypoint for one shared binding. */
export function sharedLocal(bucket, entry, env, pkg) {
  const scope = entry.scope, access = entry.access === "readwrite" ? "readwrite" : "read";
  const folder = (person) => {
    if (scope === "package") return `_pkg/${pkg}/`;
    if (scope === "account") return `_acct/local/${pkg}/`;
    if (!person) throw refuse("user_required", "A user folder is reached as the person: pass their session, MCP or job token as `as`.");
    return `_user/${person.sub}/${pkg}/`;
  };
  const read = async (as) => {
    const p = await personOf(env, as);
    if (scope === "user" && !p) throw refuse("user_required", "A user folder is read as the person.");
    return { p, prefix: folder(p) };
  };
  const write = async (as) => {
    const p = await personOf(env, as);
    if (!p) throw refuse("user_required", "Writing a shared folder needs a person: pass their session, MCP or job token as `as`.");
    const ok = scope === "user" || access === "readwrite" || p.role === "owner" || (scope === "package" && p.dev);
    if (!ok) throw refuse("user_forbidden", scope === "package" ? "Only the account's owners and the package's developers may write here." : "Only the account's owners may write here.");
    return { p, prefix: folder(p) };
  };
  // Objects keep their methods; only the key is shown relative to the folder.
  const rel = (prefix, o) => (o ? Object.defineProperty(o, "key", { value: o.key.slice(prefix.length), configurable: true }) : o);
  const strip = ({ as: _as, ...rest } = {}) => rest;
  const resume = async (key, uploadId, as) => {
    const { p, prefix } = await write(as);
    if (uploaders.has(uploadId) && uploaders.get(uploadId) !== p.sub) throw new Error("There's no such upload: it was finished, aborted or is over 7 days old.");
    return bucket.resumeMultipartUpload(prefix + checkKey(key), uploadId);
  };
  return {
    [Symbol.for("sleeksky.shared-local")]: true,
    async head(key, o) { const { prefix } = await read(o?.as); return rel(prefix, await bucket.head(prefix + checkKey(key))); },
    async get(key, o) { const { prefix } = await read(o?.as); return rel(prefix, await bucket.get(prefix + checkKey(key), strip(o))); },
    async list(o = {}) {
      const { prefix } = await read(o.as);
      const r = await bucket.list({ ...strip(o), prefix: prefix + (o.prefix ?? ""), startAfter: o.startAfter ? prefix + o.startAfter : undefined });
      return { ...r, objects: r.objects.map((x) => rel(prefix, x)), delimitedPrefixes: (r.delimitedPrefixes ?? []).map((d) => d.slice(prefix.length)) };
    },
    async put(key, value, o) {
      const { p, prefix } = await write(o?.as);
      const opts = strip(o);
      return rel(prefix, await bucket.put(prefix + checkKey(key), value, { ...opts, customMetadata: { ...(opts.customMetadata ?? {}), by: p.email, app: env.SKY_APP_ID || "local" } }));
    },
    async createMultipartUpload(key, o) {
      const { p, prefix } = await write(o?.as);
      const up = await bucket.createMultipartUpload(prefix + checkKey(key), { httpMetadata: o?.httpMetadata, customMetadata: { ...(o?.customMetadata ?? {}), by: p.email, app: env.SKY_APP_ID || "local" } });
      uploaders.set(up.uploadId, p.sub);
      return { key, uploadId: up.uploadId };
    },
    async uploadPart(key, uploadId, n, value, o) { return sendPart(await resume(key, uploadId, o?.as), n, value, o?.size); },
    async completeMultipartUpload(key, uploadId, parts, o) {
      const { prefix } = await write(o?.as);
      const done = await (await resume(key, uploadId, o?.as)).complete(parts);
      uploaders.delete(uploadId);
      return rel(prefix, done);
    },
    async abortMultipartUpload(key, uploadId, o) { await (await resume(key, uploadId, o?.as)).abort(); uploaders.delete(uploadId); },
    async delete(keys, o) { const { prefix } = await write(o?.as); await bucket.delete([keys].flat().map((k) => prefix + checkKey(k))); },
  };
}

/** env with each shared binding (from the manifest's resources.r2) wrapped. Bindings that aren't there are left alone. */
export function wrapShared(env, r2 = [], pkg = "local") {
  const shared = (r2 || []).filter((r) => SCOPES.includes(r?.scope) && env[r.binding] && !env[r.binding][Symbol.for("sleeksky.shared-local")]);
  if (!shared.length) return env;
  const out = { ...env };
  for (const r of shared) out[r.binding] = sharedLocal(env[r.binding], r, env, pkg);
  return out;
}
