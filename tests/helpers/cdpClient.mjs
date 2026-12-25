/**
 * Zero-dependency headless Chrome + Chrome DevTools Protocol (CDP) E2E harness
 * using Node 22+ native WebSocket. Supports macOS & Ubuntu 24.04 CI runners.
 */

import fs from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const TRANSPARENT_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAQ0KLbQAAAAASUVORK5CYII=';

// Fixed winter UTC instant (2026-12-24 14:07 PST / 2026-12-25 07:07 JST -> +17h, +1D)
export const FIXED_E2E_EPOCH_MS = Date.parse('2026-12-24T22:07:00Z');

const CANDIDATE_CHROME_BINS = [
  process.env.CHROME_BIN,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter(Boolean);

export async function findChromeBinary() {
  for (const bin of CANDIDATE_CHROME_BINS) {
    try {
      await fs.access(bin, fsConstants.X_OK);
      return bin;
    } catch {
      // Try next candidate
    }
  }
  return null;
}

async function terminateProcessAndDir(proc, userDataDir) {
  if (proc && proc.exitCode === null) {
    await new Promise((resolve) => {
      const killTimer = setTimeout(() => {
        try {
          proc.kill('SIGKILL');
        } catch {
          // Ignore
        }
        resolve();
      }, 2000);
      proc.once('exit', () => {
        clearTimeout(killTimer);
        resolve();
      });
      try {
        proc.kill('SIGTERM');
      } catch {
        clearTimeout(killTimer);
        resolve();
      }
    });
  }
  if (userDataDir) {
    await fs.rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  }
}

export class CdpBrowserSession {
  constructor({ proc, ws, userDataDir, baseUrl }) {
    this.proc = proc;
    this.ws = ws;
    this.userDataDir = userDataDir;
    this.baseUrl = baseUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.pageErrors = [];
    this.consoleErrors = [];
    this.unexpectedExternalRequests = [];
    this.stubbedTileRequests = 0;

    const rejectAllPending = (reason) => {
      for (const { reject, timer } of this.pending.values()) {
        clearTimeout(timer);
        reject(new Error(reason));
      }
      this.pending.clear();
    };

    ws.addEventListener('close', () => rejectAllPending('CDP WebSocket closed'));
    ws.addEventListener('error', () => rejectAllPending('CDP WebSocket error'));
    proc.once('exit', (code) => rejectAllPending(`Chrome process exited (code=${code})`));

    ws.addEventListener('message', (evt) => {
      const msg = JSON.parse(String(evt.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject, timer } = this.pending.get(msg.id);
        clearTimeout(timer);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`CDP ${msg.error.code}: ${msg.error.message}`));
        else resolve(msg.result);
      } else if (msg.method) {
        const handlers = this.listeners.get(msg.method);
        if (handlers) {
          for (const fn of [...handlers]) fn(msg.params || {});
        }
      }
    });
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }

  off(method, fn) {
    const list = this.listeners.get(method);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }

  send(method, params = {}, timeoutMs = 15000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP command timed out after ${timeoutMs}ms: ${method}`));
        }
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  async evalJs(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      const detail =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        'Uncaught evaluation error';
      throw new Error(`Browser eval failed: ${detail}`);
    }
    return res.result?.value;
  }

  async waitFor(predicateExpr, { timeoutMs = 10000, intervalMs = 50, label = predicateExpr } = {}) {
    const deadline = Date.now() + timeoutMs;
    let lastVal;
    while (Date.now() < deadline) {
      lastVal = await this.evalJs(predicateExpr);
      if (lastVal) return lastVal;
      await new Promise((r) => setTimeout(r, intervalMs));
    }
    throw new Error(`Timed out after ${timeoutMs}ms waiting for: ${label} (last=${JSON.stringify(lastVal)})`);
  }

  async click(selector) {
    const ok = await this.evalJs(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      el.scrollIntoView({ block: 'center' });
      el.click();
      return true;
    })()`);
    if (!ok) throw new Error(`click(): element not found: ${selector}`);
  }

  async fill(selector, value) {
    const ok = await this.evalJs(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      el.value = ${JSON.stringify(value)};
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    if (!ok) throw new Error(`fill(): element not found: ${selector}`);
  }

  async navigate(url, timeoutMs = 15000) {
    let handler;
    let timer;
    const loadDone = new Promise((resolve, reject) => {
      handler = () => {
        clearTimeout(timer);
        this.off('Page.loadEventFired', handler);
        resolve();
      };
      timer = setTimeout(() => {
        this.off('Page.loadEventFired', handler);
        reject(new Error(`Page.navigate timed out after ${timeoutMs}ms: ${url}`));
      }, timeoutMs);
      this.on('Page.loadEventFired', handler);
    });
    try {
      await this.send('Page.navigate', { url }, timeoutMs);
      await loadDone;
    } catch (err) {
      clearTimeout(timer);
      this.off('Page.loadEventFired', handler);
      throw err;
    }
  }

  async captureFailureDiagnostics(name, outDir = path.resolve(process.cwd(), 'test-artifacts')) {
    try {
      await fs.mkdir(outDir, { recursive: true });
      const safeName = name.replace(/[^a-z0-9_-]+/gi, '_');
      const shot = await this.send('Page.captureScreenshot', { format: 'png' }, 4000);
      await fs.writeFile(path.join(outDir, `${safeName}.png`), Buffer.from(shot.data, 'base64'));
      await fs.writeFile(
        path.join(outDir, `${safeName}.json`),
        JSON.stringify(
          {
            pageErrors: this.pageErrors,
            consoleErrors: this.consoleErrors,
            unexpectedExternalRequests: this.unexpectedExternalRequests,
          },
          null,
          2
        )
      );
    } catch {
      // Best-effort diagnostics
    }
  }

  async close() {
    try {
      await this.send('Browser.close', {}, 1000);
    } catch {
      // On Linux Chrome frequently closes the socket before replying to Browser.close
    }
    try {
      this.ws.close();
    } catch {
      // Ignore
    }
    await terminateProcessAndDir(this.proc, this.userDataDir);
  }
}

export async function launchHeadlessChrome({ baseUrl, fixedEpochMs = FIXED_E2E_EPOCH_MS }) {
  if (typeof WebSocket !== 'function') {
    throw new Error(
      `Global WebSocket requires Node.js >= 22.4.0 for E2E tests (current: ${process.version}).`
    );
  }

  const chromeBin = await findChromeBinary();
  if (!chromeBin) {
    throw new Error('No Chrome/Chromium binary found (set CHROME_BIN to override).');
  }

  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'skyline-e2e-'));
  const args = [
    '--headless=new',
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-dev-shm-usage',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-sync',
    '--disable-domain-reliability',
    '--disable-extensions',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
    '--remote-debugging-port=0',
    '--remote-debugging-address=127.0.0.1',
    `--user-data-dir=${userDataDir}`,
    'about:blank',
  ];

  const proc = spawn(chromeBin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  let ws = null;

  try {
    const browserWsUrl = await new Promise((resolve, reject) => {
      let stderrBuf = '';
      const timer = setTimeout(() => {
        reject(new Error(`Timed out waiting for Chrome DevTools WS URL. stderr:\n${stderrBuf}`));
      }, 15000);

      proc.stderr.on('data', (chunk) => {
        stderrBuf += chunk.toString('utf8');
        const m = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (m) {
          clearTimeout(timer);
          resolve(m[1]);
        }
      });
      proc.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Chrome exited early with code ${code}. stderr:\n${stderrBuf}`));
      });
    });

    // Poll /json/list briefly in case the initial page target initializes slightly after stderr log
    const parsed = new URL(browserWsUrl);
    let pageTarget = null;
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      const res = await fetch(`http://${parsed.host}/json/list`);
      if (res.ok) {
        const targets = await res.json();
        pageTarget = targets.find((t) => t.type === 'page') || targets[0] || null;
        if (pageTarget?.webSocketDebuggerUrl) break;
      }
      await new Promise((r) => setTimeout(r, 80));
    }
    if (!pageTarget?.webSocketDebuggerUrl) {
      throw new Error('Could not locate Chrome page target WebSocket URL.');
    }

    ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out opening CDP WebSocket')), 8000);
      ws.addEventListener(
        'open',
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true }
      );
      ws.addEventListener(
        'error',
        (err) => {
          clearTimeout(timer);
          reject(new Error(`WS error: ${err.message || err}`));
        },
        { once: true }
      );
    });

    const session = new CdpBrowserSession({ proc, ws, userDataDir, baseUrl });

    await session.send('Page.enable');
    await session.send('Runtime.enable');
    await session.send('Network.enable');
    await session.send('Network.setBypassServiceWorker', { bypass: true });

    // Inject deterministic winter clock (2026-12-24T22:07:00Z) & stub Service Worker registration
    // so E2E is immune to DST shifts, time-of-day day-delta flips, 10s handoff races, and SW background fetches.
    await session.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `(() => {
        const FIXED_NOW = ${Number(fixedEpochMs)};
        const RealDate = Date;
        class FrozenDate extends RealDate {
          constructor(...args) {
            if (args.length === 0) super(FIXED_NOW);
            else super(...args);
          }
          static now() { return FIXED_NOW; }
        }
        FrozenDate.UTC = RealDate.UTC;
        FrozenDate.parse = RealDate.parse;
        globalThis.Date = FrozenDate;

        if (navigator.serviceWorker && typeof navigator.serviceWorker.register === 'function') {
          navigator.serviceWorker.register = () => Promise.resolve({ scope: '/' });
        }
      })();`,
    });

    await session.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await session.send('Emulation.setTimezoneOverride', { timezoneId: 'America/Los_Angeles' });
    await session.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
    });

    await session.send('Browser.grantPermissions', {
      origin: baseUrl,
      permissions: ['geolocation'],
    });
    await session.send('Emulation.setGeolocationOverride', {
      latitude: 37.5841,
      longitude: -122.3661,
      accuracy: 25,
    });

    session.on('Runtime.exceptionThrown', (params) => {
      const desc =
        params.exceptionDetails?.exception?.description ||
        params.exceptionDetails?.text ||
        'Unknown Runtime.exceptionThrown';
      session.pageErrors.push(desc);
    });
    session.on('Runtime.consoleAPICalled', (params) => {
      if (params.type === 'error') {
        const text = (params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
        session.consoleErrors.push(text);
      }
    });

    // Register Fetch.requestPaused handler BEFORE enabling Fetch interception (only external https://)
    session.on('Fetch.requestPaused', async (params) => {
      const reqUrl = params.request?.url || '';
      try {
        const parsedReq = new URL(reqUrl);
        if (
          parsedReq.hostname === 'server.arcgisonline.com' ||
          parsedReq.hostname.endsWith('.tile.openstreetmap.fr')
        ) {
          session.stubbedTileRequests += 1;
          await session.send('Fetch.fulfillRequest', {
            requestId: params.requestId,
            responseCode: 200,
            responseHeaders: [
              { name: 'Content-Type', value: 'image/png' },
              { name: 'Access-Control-Allow-Origin', value: '*' },
              { name: 'Cache-Control', value: 'public, max-age=3600' },
            ],
            body: TRANSPARENT_PNG_BASE64,
          });
          return;
        }
        session.unexpectedExternalRequests.push(reqUrl);
        await session.send('Fetch.failRequest', {
          requestId: params.requestId,
          errorReason: 'BlockedByClient',
        });
      } catch {
        try {
          await session.send('Fetch.failRequest', {
            requestId: params.requestId,
            errorReason: 'Aborted',
          });
        } catch {
          // Session closing
        }
      }
    });
    await session.send('Fetch.enable', {
      patterns: [{ urlPattern: 'https://*' }],
    });

    return session;
  } catch (err) {
    try {
      ws?.close();
    } catch {
      // Ignore
    }
    await terminateProcessAndDir(proc, userDataDir);
    throw err;
  }
}
