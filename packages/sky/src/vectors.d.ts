/** One vector to store. Upserting an id that exists replaces it. */
export interface VectorItem {
  /** 1–48 bytes of A-Z, a-z, 0-9, ".", "_", ":" and "-". */
  id: string;
  /** Exactly the index's dimensions (sleeksky.json's resources.vectorize[].dimensions). */
  values: number[] | Float32Array | Float64Array;
  /** At most 64 bytes: the only thing queries filter on. */
  group?: string;
}

/** A query's match: score is cosine similarity, higher is better. */
export interface VectorMatch { id: string; score: number; group?: string }

export interface VectorQueryOptions {
  /** How many matches, 1–100 (default 10). */
  topK?: number;
  /** Only vectors in these groups (at most 50). */
  groups?: string[];
}

/** An app's vector index, the same on the platform, with the local stand-in and on a Vectorize index of its own. */
export interface Vectors {
  /** At most 500 items a call. */
  upsert(items: VectorItem[]): Promise<{ count: number }>;
  /** Best match first. */
  query(values: number[] | Float32Array | Float64Array, opts?: VectorQueryOptions): Promise<{ matches: VectorMatch[] }>;
  /** At most 1000 ids; unknown ids are ignored. On a raw Vectorize index, count is how many ids were given. */
  deleteByIds(ids: string[]): Promise<{ count: number }>;
  count(): Promise<number>;
  /** Deletes a batch; call until done. Throws vectors_unsupported on a raw Vectorize index. */
  clear(): Promise<{ done: boolean; count: number }>;
}

export interface VectorsOptions {
  /** true: treat the binding as a Vectorize index (found by its class name otherwise); false: never. */
  vectorize?: boolean;
  /** For a Vectorize index: check values against this size before sending them. */
  dimensions?: number;
}

export const VECTOR_LIMITS: Readonly<{
  upsert: 500; deleteByIds: 1000; topK: 100; defaultTopK: 10; groups: 50; idBytes: 48; groupBytes: 64; clearBatch: 1000;
}>;

/** True for a real Vectorize index binding (not SleekSky's vector storage or the local stand-in). */
export function isVectorizeIndex(binding: unknown): boolean;

/**
 * Wrap an app's vector binding (resources.vectorize), e.g. vectors(env.VECTORS). Errors are SkyErrors with code
 * vectors_invalid (400), vectors_quota (429), vectors_unsupported (501), ….
 */
export function vectors(binding: unknown, opts?: VectorsOptions): Vectors;
