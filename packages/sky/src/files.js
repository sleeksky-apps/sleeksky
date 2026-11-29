// files(binding): the same R2 code on SleekSky's shared storage and on a bucket of your own.
//
// On the platform an app's R2 binding (for example env.SITE) may be a service binding to shared storage. Its results
// come back as plain objects: key, size, etag, httpEtag, uploaded, httpMetadata, customMetadata, body (a stream), but
// no methods. files() adds back what R2 objects have (text, json, arrayBuffer, blob, bodyUsed, writeHttpMetadata).
// Given a real R2Bucket (dedicated storage, or the app running on its own), it returns it unchanged.

/** A real R2 bucket. A service stub answers to any property name, so its methods can't be used to tell them apart. */
export function isR2Bucket(binding) { return binding?.constructor?.name === "R2Bucket"; }

function withMethods(o) {
  if (!o || typeof o !== "object") return o;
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

/** Wrap an app's R2 binding so it behaves like an R2Bucket whether it's shared or the app's own. */
export function files(binding) {
  if (!binding) throw new TypeError("files() needs an R2 binding, such as env.SITE.");
  if (isR2Bucket(binding)) return binding;
  return {
    head: async (key) => withMethods(await binding.head(key)),
    get: async (key, options) => withMethods(await binding.get(key, options)),
    getMany: async (keys) => (await binding.getMany(keys)).map(withMethods),
    put: async (key, value, options) => withMethods(await binding.put(key, value, options)),
    putMany: async (entries) => (await binding.putMany(entries)).map(withMethods),
    delete: (keys) => binding.delete(keys),
    list: async (options) => { const r = await binding.list(options); r.objects = r.objects.map(withMethods); return r; },
  };
}
