import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

import { BUNDLED_AIRLINE_LOGOS } from '../public/js/domain/airlineIcon.js';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');

async function walkJsFiles(dir, ignoreDirs = new Set()) {
  const results = [];
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (ignoreDirs.has(full)) continue;
      results.push(...(await walkJsFiles(full, ignoreDirs)));
    } else if (entry.isFile() && (entry.name.endsWith('.js') || entry.name.endsWith('.mjs'))) {
      results.push(full);
    }
  }
  return results;
}

async function existsCaseExactWithin(baseDir, absPath) {
  const rel = path.relative(baseDir, absPath);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return false;
  if (!rel) return true;
  const segments = rel.split(path.sep);
  let current = baseDir;
  for (const seg of segments) {
    let names;
    try {
      names = await fs.readdir(current);
    } catch {
      return false;
    }
    if (!names.includes(seg)) return false;
    current = path.join(current, seg);
  }
  return true;
}

async function main() {
  const errors = [];

  // 1. Node syntax check across all required first-party JS/ESM directories
  const scanDirs = [
    path.join(ROOT, 'public', 'js'),
    path.join(ROOT, 'functions'),
    path.join(ROOT, 'server'),
    path.join(ROOT, 'scripts'),
    path.join(ROOT, 'tests'),
  ];
  const jsFiles = [path.join(PUBLIC_DIR, 'sw.js')];
  let publicJsFiles = [];
  for (const d of scanDirs) {
    try {
      const found = await walkJsFiles(d, new Set([path.join(PUBLIC_DIR, 'vendor')]));
      if (found.length === 0) {
        errors.push(`Required source directory has 0 JS/ESM files: ${path.relative(ROOT, d)}`);
      }
      if (d === path.join(ROOT, 'public', 'js')) publicJsFiles = found;
      jsFiles.push(...found);
    } catch (err) {
      errors.push(`Failed to scan required directory ${path.relative(ROOT, d)}: ${err.message}`);
    }
  }

  const concurrency = 8;
  let cursor = 0;
  async function syntaxWorker() {
    while (cursor < jsFiles.length) {
      const file = jsFiles[cursor++];
      try {
        await execFileAsync(process.execPath, ['--check', file]);
      } catch (err) {
        errors.push(`Syntax error in ${path.relative(ROOT, file)}: ${err.stderr || err.message}`);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, jsFiles.length) }, syntaxWorker));

  // 2. Validate manifest.webmanifest JSON & case-exact icon paths within PUBLIC_DIR
  const manifestPath = path.join(PUBLIC_DIR, 'manifest.webmanifest');
  try {
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
    if (!manifest.name || !manifest.short_name || !manifest.start_url) {
      errors.push('manifest.webmanifest missing required fields (name, short_name, start_url)');
    }
    for (const icon of manifest.icons || []) {
      const iconAbs = path.resolve(PUBLIC_DIR, icon.src.replace(/^\/+/, ''));
      if (!(await existsCaseExactWithin(PUBLIC_DIR, iconAbs))) {
        errors.push(`manifest.webmanifest icon missing or outside public/ (case-exact): ${icon.src}`);
      }
    }
  } catch (err) {
    errors.push(`Invalid manifest.webmanifest: ${err.message}`);
  }

  // 3. Validate public/sw.js SHELL_ASSETS exist case-exact, no duplicates, AND cover all public/js/** modules
  const swSrc = await fs.readFile(path.join(PUBLIC_DIR, 'sw.js'), 'utf8');
  const match = swSrc.match(/const SHELL_ASSETS = \[([\s\S]*?)\];/);
  if (!match) {
    errors.push('Could not parse SHELL_ASSETS array in public/sw.js');
  } else {
    const assets = Array.from(match[1].matchAll(/['"]([^'"]+)['"]/g)).map((m) => m[1]);
    if (assets.length === 0) {
      errors.push('SHELL_ASSETS in public/sw.js parsed 0 entries');
    }
    const seen = new Set();
    for (const asset of assets) {
      if (seen.has(asset)) {
        errors.push(`Duplicate SHELL_ASSETS entry in public/sw.js: ${asset}`);
      }
      seen.add(asset);
      const diskPath =
        asset === '/'
          ? path.join(PUBLIC_DIR, 'index.html')
          : path.resolve(PUBLIC_DIR, asset.replace(/^\/+/, ''));
      if (!(await existsCaseExactWithin(PUBLIC_DIR, diskPath))) {
        errors.push(`SHELL_ASSETS path missing or outside public/ (case-exact): ${asset}`);
      }
    }
    // Reverse PWA offline check: every first-party JS module under public/js/ must be precached
    for (const absFile of publicJsFiles) {
      const webPath = '/' + path.relative(PUBLIC_DIR, absFile).split(path.sep).join('/');
      if (!seen.has(webPath)) {
        errors.push(`Offline PWA drift: ${webPath} is missing from public/sw.js SHELL_ASSETS`);
      }
    }
  }

  // 4. Validate all BUNDLED_AIRLINE_LOGOS PNG files exist case-exact with PNG magic header
  for (const iata of BUNDLED_AIRLINE_LOGOS) {
    const logoPath = path.join(PUBLIC_DIR, 'icons', 'airlines', `${iata}.png`);
    if (!(await existsCaseExactWithin(PUBLIC_DIR, logoPath))) {
      errors.push(`Bundled airline logo missing (case-exact): /icons/airlines/${iata}.png`);
      continue;
    }
    const buf = await fs.readFile(logoPath);
    if (buf.length < 100 || buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) {
      errors.push(`Invalid PNG binary for /icons/airlines/${iata}.png`);
    }
  }

  // 5. Validate functions/api/*.js <-> server/dev.mjs API_ROUTES parity
  const fnEntries = await fs.readdir(path.join(ROOT, 'functions', 'api'), { withFileTypes: true });
  const fnRoutes = fnEntries
    .filter((e) => e.isFile() && e.name.endsWith('.js') && !e.name.startsWith('['))
    .map((e) => `/api/${e.name.replace(/\.js$/, '')}`)
    .sort();
  const devSrc = await fs.readFile(path.join(ROOT, 'server', 'dev.mjs'), 'utf8');
  const routesBlock = devSrc.match(/const API_ROUTES = \{([\s\S]*?)\};/);
  if (!routesBlock) {
    errors.push('Could not find API_ROUTES in server/dev.mjs');
  } else {
    const devRoutes = Array.from(routesBlock[1].matchAll(/['"](\/api\/[^'"]+)['"]/g))
      .map((m) => m[1])
      .sort();
    if (devRoutes.length === 0) {
      errors.push('API_ROUTES in server/dev.mjs parsed 0 routes');
    } else if (JSON.stringify(fnRoutes) !== JSON.stringify(devRoutes)) {
      errors.push(
        `API route parity mismatch: functions/api=[${fnRoutes.join(', ')}] vs server/dev.mjs=[${devRoutes.join(', ')}]`
      );
    }
  }

  // 6. Validate wrangler.toml points to public
  const wranglerSrc = await fs.readFile(path.join(ROOT, 'wrangler.toml'), 'utf8');
  if (!/pages_build_output_dir\s*=\s*"public"/.test(wranglerSrc)) {
    errors.push('wrangler.toml must specify pages_build_output_dir = "public"');
  }

  if (errors.length) {
    console.error(`Lint failed with ${errors.length} error(s):`);
    for (const e of errors) console.error(`  - ${e}`);
    process.exit(1);
  }

  console.log(
    `Lint OK: ${jsFiles.length} JS/ESM files syntax-checked, manifest/SW/${BUNDLED_AIRLINE_LOGOS.size} airline PNGs/API route parity verified.`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
