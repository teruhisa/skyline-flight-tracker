import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as healthFn from '../functions/api/health.js';
import * as configFn from '../functions/api/config.js';
import * as calendarIcsFn from '../functions/api/calendar-ics.js';
import * as airportActivityFn from '../functions/api/airport-activity.js';
import * as flightLookupFn from '../functions/api/flight-lookup.js';
import * as destinationWeatherFn from '../functions/api/destination-weather.js';
import * as atisFn from '../functions/api/atis.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.resolve(ROOT_DIR, 'public');
const MAX_API_BODY_BYTES = 16 * 1024;

export const STATIC_SECURITY_HEADERS = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'geolocation=(self), camera=(), microphone=(), payment=(), usb=()',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self' https://accounts.google.com/gsi/client; style-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/style; img-src 'self' data: blob: https://server.arcgisonline.com https://*.tile.openstreetmap.fr; media-src 'self' https: blob:; connect-src 'self' https://www.googleapis.com https://accounts.google.com https://server.arcgisonline.com https://*.tile.openstreetmap.fr; frame-src https://accounts.google.com; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
});

/**
 * Pure zero-dependency .env parser for loading gitignored runtime secrets locally.
 */
export function parseDotEnv(content) {
  const vars = {};
  for (const rawLine of String(content || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (key) vars[key] = val;
  }
  return vars;
}

async function loadLocalEnvFiles() {
  const merged = {};
  for (const filename of ['.env', '.env.local']) {
    try {
      const content = await fs.readFile(path.join(ROOT_DIR, filename), 'utf8');
      Object.assign(merged, parseDotEnv(content));
    } catch {
      // Optional gitignored file
    }
  }
  return merged;
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const API_ROUTES = {
  '/api/health': healthFn,
  '/api/config': configFn,
  '/api/calendar-ics': calendarIcsFn,
  '/api/airport-activity': airportActivityFn,
  '/api/flight-lookup': flightLookupFn,
  '/api/destination-weather': destinationWeatherFn,
  '/api/atis': atisFn,
};

function readNodeRequestBody(req, maxBytes = MAX_API_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let overflowed = false;
    req.on('data', (chunk) => {
      if (overflowed) return;
      total += chunk.length;
      if (total > maxBytes) {
        overflowed = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (overflowed) {
        const err = new Error('PAYLOAD_TOO_LARGE');
        err.code = 'PAYLOAD_TOO_LARGE';
        reject(err);
        return;
      }
      resolve(Buffer.concat(chunks));
    });
    req.on('error', reject);
  });
}

function getAllowedMethodsForHandler(apiHandler) {
  const methods = [];
  if (typeof apiHandler.onRequestGet === 'function') methods.push('GET');
  if (typeof apiHandler.onRequestPost === 'function') methods.push('POST');
  if (typeof apiHandler.onRequestOptions === 'function') methods.push('OPTIONS');
  return methods.join(', ');
}

/**
 * Creates a zero-dependency local HTTP server that mounts public/ static files
 * and the exact Cloudflare Pages Functions handlers in functions/api/*.
 */
export function createAppServer(options = {}) {
  const env = {
    GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID || '',
    AIRLABS_KEY: process.env.AIRLABS_KEY || '',
    AVIATIONSTACK_KEY: process.env.AVIATIONSTACK_KEY || '',
    ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS || '',
    ...(options.env || {}),
  };

  return http.createServer(async (req, res) => {
    try {
      const host = req.headers.host || '127.0.0.1';
      let fullUrl;
      try {
        fullUrl = new URL(req.url || '/', `http://${host}`);
      } catch {
        res.writeHead(400, { 'Content-Type': 'text/plain' });
        res.end('Bad Request');
        return;
      }

      // Dispatch /api/* to Cloudflare Pages Functions handlers with exact method parity
      const apiHandler = API_ROUTES[fullUrl.pathname];
      if (apiHandler) {
        const fn =
          req.method === 'GET'
            ? apiHandler.onRequestGet
            : req.method === 'POST'
              ? apiHandler.onRequestPost
              : req.method === 'OPTIONS'
                ? apiHandler.onRequestOptions
                : null;

        if (!fn) {
          res.writeHead(405, {
            'Content-Type': 'application/json; charset=utf-8',
            Allow: getAllowedMethodsForHandler(apiHandler),
            'X-Content-Type-Options': 'nosniff',
          });
          res.end(JSON.stringify({ error: 'Method Not Allowed' }));
          return;
        }

        let bodyBuf;
        if (req.method === 'POST') {
          try {
            bodyBuf = await readNodeRequestBody(req, MAX_API_BODY_BYTES);
          } catch (err) {
            if (err?.code === 'PAYLOAD_TOO_LARGE') {
              res.writeHead(413, { 'Content-Type': 'application/json; charset=utf-8' });
              res.end(JSON.stringify({ error: 'Request payload too large.' }));
              return;
            }
            throw err;
          }
        }

        const webReq = new Request(fullUrl.toString(), {
          method: req.method,
          headers: req.headers,
          body: req.method === 'POST' ? bodyBuf : undefined,
        });
        const webRes = await fn({ request: webReq, env });

        res.writeHead(webRes.status, Object.fromEntries(webRes.headers.entries()));
        const buf = Buffer.from(await webRes.arrayBuffer());
        res.end(buf);
        return;
      }

      // Unknown /api/* routes return 404 JSON (matching functions/api/[[path]].js on Cloudflare Pages)
      if (fullUrl.pathname.startsWith('/api/')) {
        res.writeHead(404, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(JSON.stringify({ error: 'API endpoint not found.' }));
        return;
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { 'Content-Type': 'text/plain', Allow: 'GET, HEAD' });
        res.end('Method Not Allowed');
        return;
      }

      // Serve static files from public/ with strict path-traversal containment
      const rawPathname = String(req.url || '/').split('?')[0];
      if (/(?:^|\/)\.\.(?:\/|$)/.test(rawPathname) || rawPathname.includes('\\')) {
        res.writeHead(403, { 'Content-Type': 'text/plain' });
        res.end('Forbidden');
        return;
      }

      let relPath;
      try {
        relPath = decodeURIComponent(fullUrl.pathname);
      } catch {
        res.writeHead(400, { 'Content-Type': 'text/plain' });
        res.end('Bad Request');
        return;
      }
      if (relPath === '/') relPath = '/index.html';

      // Never expose Cloudflare Pages config files (_headers, _routes.json, _redirects) as static downloads (case-insensitive for APFS)
      const relLower = relPath.toLowerCase();
      if (relLower === '/_headers' || relLower === '/_routes.json' || relLower === '/_redirects') {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Not Found');
        return;
      }

      const targetPath = path.resolve(PUBLIC_DIR, `.${relPath}`);
      const relFromPublic = path.relative(PUBLIC_DIR, targetPath);
      if (relFromPublic.startsWith('..') || path.isAbsolute(relFromPublic)) {
        res.writeHead(403, { 'Content-Type': 'text/plain' });
        res.end('Forbidden');
        return;
      }

      let fileBuf;
      let ext = path.extname(targetPath).toLowerCase();
      try {
        fileBuf = await fs.readFile(targetPath);
      } catch {
        // SPA fallback for unknown non-asset paths
        if (!ext) {
          fileBuf = await fs.readFile(path.join(PUBLIC_DIR, 'index.html'));
          ext = '.html';
        } else {
          res.writeHead(404, { 'Content-Type': 'text/plain' });
          res.end('Not Found');
          return;
        }
      }

      const headers = {
        ...STATIC_SECURITY_HEADERS,
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      };
      if (relPath === '/sw.js') {
        headers['Service-Worker-Allowed'] = '/';
        headers['Cache-Control'] = 'no-cache';
      }
      res.writeHead(200, headers);
      res.end(req.method === 'HEAD' ? undefined : fileBuf);
    } catch {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Internal server error' }));
    }
  });
}

// Start standalone when executed directly (`node server/dev.mjs`)
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 8788);
  const host = process.env.HOST || '127.0.0.1';
  const fileEnv = await loadLocalEnvFiles();
  const runtimeEnv = {
    GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID || fileEnv.GOOGLE_CLIENT_ID || '',
    AIRLABS_KEY: process.env.AIRLABS_KEY || fileEnv.AIRLABS_KEY || '',
    AVIATIONSTACK_KEY: process.env.AVIATIONSTACK_KEY || fileEnv.AVIATIONSTACK_KEY || '',
    ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS || fileEnv.ALLOWED_ORIGINS || '',
  };
  const server = createAppServer({ env: runtimeEnv });
  server.listen(port, host, () => {
    const airlabsStatus = runtimeEnv.AIRLABS_KEY ? 'AirLabs key loaded from env' : 'keyless mode';
    console.log(`Skyline Flight Tracker dev server running at http://${host}:${port} (${airlabsStatus})`);
  });
}
