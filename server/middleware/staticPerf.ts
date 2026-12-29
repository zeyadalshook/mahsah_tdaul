import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

const MIME_MAP: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

interface CachedCompressed {
  mtimeMs: number;
  etag: string;
  contentType: string;
  body: Buffer;
}

/**
 * Serves pre-built Vite static assets with in-memory Brotli/Gzip compression,
 * ETag/304 validation, and 1-year immutable caching for hashed `/assets/*` files.
 */
export function createCompressedStaticMiddleware(distDir: string): RequestHandler {
  const root = path.resolve(distDir);
  const rootPrefix = root.endsWith(path.sep) ? root : root + path.sep;
  const cache = new Map<string, CachedCompressed>();
  const MAX_CACHE_ENTRIES = 128;

  return (req: Request, res: Response, next: NextFunction) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (req.path.startsWith('/api/')) return next();

    const relPath = req.path === '/' ? 'index.html' : req.path.replace(/^\/+/, '');
    let decodedRel: string;
    try {
      decodedRel = decodeURIComponent(relPath);
    } catch {
      return next();
    }

    const fullPath = path.resolve(root, decodedRel);
    if (!fullPath.startsWith(rootPrefix)) return next();

    const ext = path.extname(fullPath).toLowerCase();
    const contentType = MIME_MAP[ext];
    if (!contentType) return next();

    let stat: fs.Stats;
    try {
      stat = fs.statSync(fullPath);
      if (!stat.isFile()) return next();
    } catch {
      return next();
    }

    const accept = (req.get('Accept-Encoding') || '').toLowerCase();
    const encoding: 'br' | 'gzip' | 'identity' =
      stat.size >= 1024 && accept.includes('br')
        ? 'br'
        : stat.size >= 1024 && accept.includes('gzip')
          ? 'gzip'
          : 'identity';

    const cacheKey = `${fullPath}::${encoding}`;
    let entry = cache.get(cacheKey);
    if (!entry || entry.mtimeMs !== stat.mtimeMs) {
      const raw = fs.readFileSync(fullPath);
      const body =
        encoding === 'br'
          ? zlib.brotliCompressSync(raw, {
              params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 },
            })
          : encoding === 'gzip'
            ? zlib.gzipSync(raw, { level: 6 })
            : raw;
      const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}-${encoding}"`;
      entry = { mtimeMs: stat.mtimeMs, etag, contentType, body };
      if (cache.size >= MAX_CACHE_ENTRIES) {
        const firstKey = cache.keys().next().value;
        if (firstKey) cache.delete(firstKey);
      }
      cache.set(cacheKey, entry);
    }

    const isImmutableAsset = req.path.startsWith('/assets/');
    res.setHeader('Content-Type', entry.contentType);
    res.setHeader('Vary', 'Accept-Encoding');
    res.setHeader('ETag', entry.etag);
    res.setHeader(
      'Cache-Control',
      isImmutableAsset ? 'public, max-age=31536000, immutable' : 'no-cache',
    );
    if (encoding !== 'identity') {
      res.setHeader('Content-Encoding', encoding);
    }

    if (req.get('If-None-Match') === entry.etag) {
      return res.status(304).end();
    }

    res.setHeader('Content-Length', String(entry.body.length));
    if (req.method === 'HEAD') return res.status(200).end();
    return res.status(200).send(entry.body);
  };
}
