/** True for a real R2 bucket binding (not a SleekSky shared-storage binding). */
export function isR2Bucket(binding: unknown): binding is R2Bucket;
/**
 * Wrap an app's R2 binding so the same code works on SleekSky's shared storage and on a bucket of the app's own.
 * A real R2Bucket is returned unchanged. On shared storage, getMany and putMany (up to 100) save subrequests.
 */
export function files(binding: unknown): R2Bucket & {
  getMany?(keys: string[]): Promise<(R2ObjectBody | null)[]>;
  putMany?(entries: { key: string; value: string | ArrayBuffer | ArrayBufferView; options?: R2PutOptions }[]): Promise<(R2Object | null)[]>;
};
