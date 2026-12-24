import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as healthFn from '../functions/api/health.js';
import * as configFn from '../functions/api/config.js';
import * as calendarIcsFn from '../functions/api/calendar-ics.js';
import * as airportActivityFn from '../functions/api/airport-activity.js';
import * as flightLookupFn from '../functions/api/flight-lookup.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.resolve(ROOT_DIR, 'public');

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
};

/**
 * Creates a zero-dependency local HTTP server that mounts public/ static files
 * and the exact Cloudflare Pages Functions handlers in functions/api/*.
 */
export function createAppServer(options = {}) {
  const env = {
    GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID || '',
    AIRLABS_KEY: process.env.AIRLABS_KEY || '',
    AVIATIONSTACK_KEY: process.env.AVIATIONSTACK_KEY || '',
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

      // Dispatch /api/* to Cloudflare Pages Functions handlers (strict GET/OPTIONS parity)
      const apiHandler = API_ROUTES[fullUrl.pathname];
      if (apiHandler) {
        const webReq = new Request(fullUrl.toString(), {
          method: req.method,
          headers: req.headers,
        });
        const fn =
          req.method === 'GET'
            ? apiHandler.onRequestGet
            : req.method === 'OPTIONS'
              ? apiHandler.onRequestOptions
              : null;
        const webRes = fn
          ? await fn({ request: webReq, env })
          : new Response(JSON.stringify({ error: 'Method Not Allowed' }), {
              status: 405,
              headers: { 'Content-Type': 'application/json', Allow: 'GET, OPTIONS' },
            });

        res.writeHead(webRes.status, Object.fromEntries(webRes.headers.entries()));
        const buf = Buffer.from(await webRes.arrayBuffer());
        res.end(buf);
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
  const host = process.env.HOST || '0.0.0.0';
  const fileEnv = await loadLocalEnvFiles();
  const runtimeEnv = {
    GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID || fileEnv.GOOGLE_CLIENT_ID || '',
    AIRLABS_KEY: process.env.AIRLABS_KEY || fileEnv.AIRLABS_KEY || '',
    AVIATIONSTACK_KEY: process.env.AVIATIONSTACK_KEY || fileEnv.AVIATIONSTACK_KEY || '',
  };
  const server = createAppServer({ env: runtimeEnv });
  server.listen(port, host, () => {
    const airlabsStatus = runtimeEnv.AIRLABS_KEY ? 'AirLabs key loaded from env' : 'keyless mode';
    console.log(`Skyline Flight Tracker dev server running at http://localhost:${port} (${airlabsStatus})`);
  });
}
