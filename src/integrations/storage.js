import { AsyncLocalStorage } from 'node:async_hooks';
import { env } from '../config/env.js';
import { unavailable } from '../shared/errors/app-error.js';
import { logger } from '../shared/logger.js';

// Supabase Storage over REST, using the same endpoints as @supabase/storage-js (no SDK dependency).
// The bucket must be private; clients only receive short-lived signed upload URLs.
export function createStorage(config, { fetch = globalThis.fetch } = {}) {
  const bucket = config.PRONUNCIATION_BUCKET;
  const baseUrl = () => `${config.SUPABASE_URL.replace(/\/+$/, '')}/storage/v1`;
  const objectPath = (key) => [bucket, ...key.split('/')].map(encodeURIComponent).join('/');
  // Logs why Storage failed (status and Supabase error text only, never the key or a signed URL).
  async function failure(operation, response, cause) {
    let storageError;
    if (response) {
      const data = await response.json().catch(() => null);
      storageError = String(data?.error ?? '').slice(0, 100) || undefined;
      const message = String(data?.message ?? '').slice(0, 200) || undefined;
      logger.error('storage_request_failed', { operation, status: response.status, storageError, message });
    } else {
      logger.error('storage_request_failed', { operation, cause: cause?.cause?.code ?? cause?.name });
    }
    return unavailable('Audio storage is temporarily unavailable.');
  }

  function requireConfigured() {
    if (!config.SUPABASE_URL || !config.SUPABASE_SERVICE_ROLE_KEY || !bucket) {
      throw unavailable('Audio storage is not configured.');
    }
  }

  async function request(operation, method, path, body) {
    requireConfigured();
    const key = config.SUPABASE_SERVICE_ROLE_KEY;
    try {
      return await fetch(`${baseUrl()}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${key}`,
          apikey: key,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(10000),
      });
    } catch (error) {
      // Network error or timeout; the message must not echo the URL or key.
      throw await failure(operation, undefined, error);
    }
  }

  return {
    requireConfigured,

    // Signed URL for one PUT upload of `key` (Supabase keeps it valid for about two hours).
    async createUploadUrl(key) {
      const response = await request('createUploadUrl', 'POST', `/object/upload/sign/${objectPath(key)}`, {});
      if (!response.ok) throw await failure('createUploadUrl', response);
      const data = await response.json().catch(() => null);
      const url = typeof data?.url === 'string' ? new URL(baseUrl() + data.url) : null;
      if (!url?.searchParams.get('token')) throw await failure('createUploadUrl');
      return { url: url.toString() };
    },

    // Short-lived signed GET URL for an assigned reviewer to listen to a speaking submission.
    async createDownloadUrl(key, expiresInSeconds = 300) {
      const response = await request('createDownloadUrl', 'POST', `/object/sign/${objectPath(key)}`, {
        expiresIn: expiresInSeconds,
      });
      if (response.status === 400 || response.status === 404) return null;
      if (!response.ok) throw await failure('createDownloadUrl', response);
      const data = await response.json().catch(() => null);
      const signed = typeof data?.signedURL === 'string' ? data.signedURL : data?.signedUrl;
      const url = typeof signed === 'string' ? new URL(baseUrl() + signed) : null;
      if (!url?.searchParams.get('token')) throw await failure('createDownloadUrl');
      return { url: url.toString() };
    },

    // Stored size and MIME type of `key`, or null when nothing was uploaded yet.
    async getObject(key) {
      const response = await request('getObject', 'GET', `/object/info/${objectPath(key)}`);
      // Supabase answers a missing object with 400 or 404 (storage-js `exists` treats both as absent).
      if (response.status === 400 || response.status === 404) return null;
      if (!response.ok) throw await failure('getObject', response);
      const data = await response.json().catch(() => null);
      const sizeBytes = Number(data?.size ?? data?.metadata?.size);
      const contentType = String(data?.content_type ?? data?.metadata?.mimetype ?? '').split(';')[0].trim().toLowerCase();
      if (!Number.isSafeInteger(sizeBytes) || !contentType) throw await failure('getObject');
      return { sizeBytes, contentType };
    },

    // File bytes of `key` for the grading worker, or null when the object is gone.
    async download(key) {
      const response = await request('download', 'GET', `/object/${objectPath(key)}`);
      if (response.status === 400 || response.status === 404) return null;
      if (!response.ok) throw await failure('download', response);
      return Buffer.from(await response.arrayBuffer());
    },

    async remove(key) {
      const response = await request('remove', 'DELETE', `/object/${encodeURIComponent(bucket)}`, { prefixes: [key] });
      if (!response.ok) throw await failure('remove', response);
    },
  };
}

// Request-scoped adapter, like runWithPool: createApp injects one; tests pass a fake.
const storageContext = new AsyncLocalStorage();
let defaultStorage;

export function runWithStorage(instance, work) {
  return storageContext.run(instance, work);
}

export function getStorage() {
  const scoped = storageContext.getStore();
  if (scoped !== undefined) return scoped;
  defaultStorage ??= createStorage(env);
  return defaultStorage;
}
