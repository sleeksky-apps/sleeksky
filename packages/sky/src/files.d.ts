/** True for a real R2 bucket binding (not a SleekSky shared-storage binding). */
export function isR2Bucket(binding: unknown): binding is R2Bucket;
/** Who a shared-folder call is made as: a request (its session cookie or MCP token) or a user token. */
export type FilesAs = { as?: Request | string };
/**
 * R2's multipart upload. `size`: a streamed part's length in bytes, needed on the platform when it's over 25 MB (a
 * request's content-length, say); R2's own bucket ignores it.
 */
export type FilesMultipartUpload = Omit<R2MultipartUpload, "uploadPart"> & {
  uploadPart(partNumber: number, value: ReadableStream | ArrayBuffer | ArrayBufferView | string | Blob, options?: R2UploadPartOptions & { size?: number }): Promise<R2UploadedPart>;
};
/**
 * Wrap an app's R2 binding so the same code works on SleekSky's shared storage and on a bucket of the app's own.
 * A real R2Bucket is returned unchanged. On shared storage, getMany and putMany (up to 100) save subrequests.
 */
export function files(binding: unknown): Omit<R2Bucket, "createMultipartUpload" | "resumeMultipartUpload"> & {
  createMultipartUpload(key: string, options?: R2MultipartOptions & FilesAs): Promise<FilesMultipartUpload>;
  resumeMultipartUpload(key: string, uploadId: string, options?: FilesAs): FilesMultipartUpload;
  head(key: string, options?: FilesAs): Promise<R2Object | null>;
  get(key: string, options?: R2GetOptions & FilesAs): Promise<R2ObjectBody | null>;
  put(key: string, value: ReadableStream | ArrayBuffer | ArrayBufferView | string | null | Blob, options?: R2PutOptions & FilesAs): Promise<R2Object | null>;
  delete(keys: string | string[], options?: FilesAs): Promise<void>;
  list(options?: R2ListOptions & FilesAs): Promise<R2Objects>;
  getMany?(keys: string[]): Promise<(R2ObjectBody | null)[]>;
  putMany?(entries: { key: string; value: string | ArrayBuffer | ArrayBufferView; options?: R2PutOptions }[]): Promise<(R2Object | null)[]>;
};
