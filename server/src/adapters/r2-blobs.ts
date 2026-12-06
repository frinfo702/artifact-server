import type { BlobStore } from "../env.js";

async function sha256Hex(data: Uint8Array): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", data as BufferSource);
  const bytes = new Uint8Array(buf);
  let hex = "";
  for (const b of bytes) hex += b.toString(16).padStart(2, "0");
  return hex;
}

export class R2BlobStore implements BlobStore {
  constructor(private readonly bucket: R2Bucket) {}

  async put(data: ArrayBuffer | Uint8Array, contentType = "application/octet-stream") {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    const sha256 = await sha256Hex(bytes);
    const key = `blobs/${sha256}`;
    const existing = await this.bucket.head(key);
    if (!existing) {
      await this.bucket.put(key, bytes, { httpMetadata: { contentType } });
    }
    return { sha256, size: bytes.byteLength };
  }

  async get(sha256: string) {
    const obj = await this.bucket.get(`blobs/${sha256}`);
    if (!obj) return null;
    return {
      body: obj.body,
      contentType: obj.httpMetadata?.contentType ?? "application/octet-stream",
      size: obj.size,
    };
  }

  async putKey(key: string, data: string | Uint8Array) {
    await this.bucket.put(key, data);
  }

  async getKey(key: string) {
    const obj = await this.bucket.get(key);
    if (!obj) return null;
    return await obj.text();
  }
}
