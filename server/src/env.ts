import type { ArtifactError, ShareMode, ShareRole } from "./errors.js";

export interface Env {
  ASSETS: Fetcher;
  DB: D1Database;
  BLOBS: R2Bucket;
  DOC_ROOMS: DurableObjectNamespace;
  APP_ORIGIN: string;
  CONTENT_ORIGIN: string;
  ARTIFACT_TOKEN: string;
  LOCAL_DEV?: string;
  CF_ACCESS_TEAM_DOMAIN?: string;
  CF_ACCESS_AUD?: string;
  // Remote MCP host behind its own Access application (Managed OAuth).
  MCP_ORIGIN?: string;
  CF_ACCESS_MCP_AUD?: string;
}

export interface BlobStore {
  put(
    data: ArrayBuffer | Uint8Array,
    contentType?: string,
  ): Promise<{ sha256: string; size: number }>;
  get(
    sha256: string,
  ): Promise<{ body: ReadableStream | ArrayBuffer; contentType: string; size: number } | null>;
  putKey(key: string, data: string | Uint8Array): Promise<void>;
  getKey(key: string): Promise<string | null>;
}

export interface CatalogItem {
  artifact_id: string;
  kind: "doc" | "design";
  title: string;
  rev: number;
  share_mode: ShareMode;
  share_role: ShareRole;
  updated_at: string;
}

export interface BacklinkItem {
  artifact_id: string;
  kind: "doc" | "design";
  title: string;
}

export interface CatalogStore {
  list(opts: { kind?: "doc" | "design"; q?: string; limit?: number }): Promise<CatalogItem[]>;
  getMeta(
    artifactId: string,
  ): Promise<
    (CatalogItem & { share_token: string | null; current_version_id: string | null }) | null
  >;
  resolveShareToken(token: string): Promise<{
    artifact_id: string;
    kind: "doc" | "design";
    title: string;
    share_mode: ShareMode;
    share_role: ShareRole;
  } | null>;
  upsertDocIndex(params: {
    artifactId: string;
    title: string;
    rev: number;
    plainText: string;
    mentions: string[];
    shareMode?: ShareMode;
    shareRole?: ShareRole;
    shareToken?: string | null;
  }): Promise<void>;
  updateShare(
    artifactId: string,
    mode: ShareMode,
    role: ShareRole,
    token: string | null,
  ): Promise<void>;
  getBacklinks(artifactId: string): Promise<BacklinkItem[]>;
}

export type { ArtifactError };
