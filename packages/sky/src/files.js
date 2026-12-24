// files(binding): the same R2 code on SleekSky's shared storage and on a bucket of your own.
//
// On the platform an app's R2 binding (for example env.SITE) may be a service binding to shared storage. Its results
// come back as plain objects: key, size, etag, httpEtag, uploaded, httpMetadata, customMetadata, body (a stream), but
// no methods. files() adds back what R2 objects have (text, json, arrayBuffer, blob, bodyUsed, writeHttpMetadata).
// Given a real R2Bucket (the app running on its own), it returns it unchanged.
//
// Shared folders (resources.r2 with scope account, package or user; the platform's docs/shared-files.md): every call
// takes `as` in its options, the person it's made as: a request (its session cookie or MCP token) or a user token.
// Writes always need one; reads of a user folder too. A refusal throws a SkyError with code user_required,
// user_forbidden, user_invalid or user_expired.

import { SkyError } from "./index.js";
import { tokenOf } from "./users.js";

/** A real R2 bucket. A service stub answers to any property name, so its methods can't be used to tell them apart. */
export function isR2Bucket(binding) { return binding?.constructor?.name === "R2Bucket"; }

function withMethods(o) {
  if (!o || typeof o !== "object") return o;
  if (typeof o.text === "function") return o; // already an R2 object (a local bucket behind withSky's wrapping)
  let used = false;
  const read = () => { if (used) throw new TypeError("This object's body was already read."); used = true; return new Response(o.body ?? null); };
  Object.defineProperty(o, "bodyUsed", { get: () => used, configurable: true });
  return Object.assign(o, {
    text: () => read().text(),
    json: () => read().json(),
    arrayBuffer: () => read().arrayBuffer(),
    bytes: async () => new Uint8Array(await read().arrayBuffer()),
    blob: () => read().blob(),
    writeHttpMetadata(headers) {
      const m = o.httpMetadata ?? {};
      if (m.contentType) headers.set("content-type", m.contentType);
      if (m.contentLanguage) headers.set("content-language", m.contentLanguage);
      if (m.contentDisposition) headers.set("content-disposition", m.contentDisposition);
      if (m.contentEncoding) headers.set("content-encoding", m.contentEncoding);
      if (m.cacheControl) headers.set("cache-control", m.cacheControl);
      if (m.cacheExpiry) headers.set("expires", new Date(m.cacheExpiry).toUTCString());
    },
  });
}

/** `as` as a token: a request's session cookie or MCP token, or the token itself. Other options pass unchanged. */
function opts(options) {
  if (!options || options.as === undefined) return options;
  const as = typeof options.as === "string" ? options.as : tokenOf(options.as);
  return { ...options, as: as ?? undefined };
}

/** A refusal about the person (its code leads the message, as sky-storage sends it) as a SkyError with that code. */
async function call(fn) {
  try { return await fn(); } catch (e) {
    const m = /^(?:Error: )?(user_required|user_forbidden|user_invalid|user_expired): (.*)$/s.exec(String(e?.message ?? ""));
    if (m) throw new SkyError(m[2], m[1] === "user_forbidden" ? 403 : 401, { error: m[2], code: m[1], ...(m[1] === "user_forbidden" ? {} : { action: { signin: true } }) });
    throw e;
  }
}

/** The largest value sent to the platform whole: a call between Workers carries at most 32 MB outside a stream. */
const MAX_WHOLE = 16 * 1024 * 1024;

/** A part as the platform takes it: a Blob, or anything big, goes as a stream with its size. */
function part(value, options) {
  const blob = value instanceof Blob ? value
    : (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) && value.byteLength > MAX_WHOLE ? new Blob([value])
    : typeof value === "string" && value.length > MAX_WHOLE / 4 ? new Blob([value]) : null;
  return blob ? { value: blob.stream(), size: blob.size } : { value, size: options?.size };
}

/** R2's upload object over the platform's calls, which take the key and upload id each time. `as`: a shared folder's person. */
function upload(binding, key, uploadId, options) {
  const as = opts(options?.as === undefined ? undefined : { as: options.as });
  return {
    key, uploadId,
    uploadPart: (partNumber, value, o) => call(() => {
      const p = part(value, o);
      return binding.uploadPart(key, uploadId, partNumber, p.value, { ...as, ...(p.size === undefined ? {} : { size: p.size }) });
    }),
    complete: (parts) => call(async () => withMethods(await binding.completeMultipartUpload(key, uploadId, parts.map((p) => ({ partNumber: p.partNumber, etag: p.etag })), as))),
    abort: () => call(() => binding.abortMultipartUpload(key, uploadId, as)),
  };
}

/** Wrap an app's R2 binding so it behaves like an R2Bucket whether it's shared or the app's own. */
export function files(binding) {
  if (!binding) throw new TypeError("files() needs an R2 binding, such as env.SITE.");
  if (isR2Bucket(binding)) return binding;
  return {
    head: (key, options) => call(async () => withMethods(await binding.head(key, opts(options)))),
    get: (key, options) => call(async () => withMethods(await binding.get(key, opts(options)))),
    getMany: async (keys) => (await binding.getMany(keys)).map(withMethods),
    put: (key, value, options) => call(async () => withMethods(await binding.put(key, value, opts(options)))),
    createMultipartUpload: (key, options) => call(async () => upload(binding, key, (await binding.createMultipartUpload(key, opts(options))).uploadId, options)),
    resumeMultipartUpload: (key, uploadId, options) => upload(binding, key, uploadId, options),
    putMany: async (entries) => (await binding.putMany(entries)).map(withMethods),
    delete: (keys, options) => call(() => binding.delete(keys, opts(options))),
    list: (options) => call(async () => { const r = await binding.list(opts(options)); r.objects = r.objects.map(withMethods); return r; }),
  };
}
