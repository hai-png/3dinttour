#!/usr/bin/env node
/**
 * validate-project.js — Multi-brand project integrity, schema, parity & asset validator.
 * Zero external dependencies. Used locally (`npm run validate`) and in CI/CD workflows.
 */

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SHARED_DIR = path.join(ROOT, '_shared');
const BRANDS_SRC_DIR = path.join(ROOT, '_brands');

const SHARED_FILES = [
  'index.html',
  'offline.html',
  'sw.js',
  'firebase-config.js',
  'availability-system.js',
  'contact-integration.js',
];

const BRAND_SYNC_FILES = [
  'brand-config.json',
  'tour-data.json',
  'manifest.json',
  'favicon.ico',
  'icon-192.png',
  'icon-512.png',
];

const REQUIRED_CONFIG_KEYS = [
  'brand',
  'theme',
  'pwa',
  'contact',
  'project',
  'displaySettings',
  'ui',
  'seo',
  'messages',
];

const errors = [];
const warnings = [];

function fail(msg) {
  errors.push(msg);
}

function warn(msg) {
  warnings.push(msg);
}

function readJson(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    fail(`Invalid JSON in ${path.relative(ROOT, filePath)}: ${err.message}`);
    return null;
  }
}

function readPngSize(filePath) {
  const buf = fs.readFileSync(filePath);
  const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buf.length < 24 || !buf.subarray(0, 8).equals(PNG_SIG)) {
    return null;
  }
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

function isValidIcoOrSmallPng(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.length >= 4 && buf[0] === 0x00 && buf[1] === 0x00 && buf[2] === 0x01 && buf[3] === 0x00) {
    return { ok: true, format: 'ICO' };
  }
  const png = readPngSize(filePath);
  if (png && png.width <= 64 && png.height <= 64) {
    return { ok: true, format: `PNG ${png.width}x${png.height}` };
  }
  return { ok: false, format: png ? `oversized PNG ${png.width}x${png.height}` : 'unknown' };
}

function checkBrokenSymlinks(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const lstat = fs.lstatSync(full);
    if (lstat.isSymbolicLink()) {
      if (!fs.existsSync(full)) {
        fail(`Broken symlink: ${path.relative(ROOT, full)} -> ${fs.readlinkSync(full)}`);
      }
    } else if (lstat.isDirectory()) {
      checkBrokenSymlinks(full);
    }
  }
}

function validateFirebaseRules() {
  const rulesPath = path.join(ROOT, 'firebase', 'firebase-rules.json');
  const raw = fs.readFileSync(rulesPath, 'utf8');
  const parsed = readJson(rulesPath);
  if (!parsed || !parsed.rules) {
    fail('firebase/firebase-rules.json missing top-level "rules" key');
    return;
  }
  if (/\.contains\s*\(/.test(raw)) {
    fail('firebase/firebase-rules.json contains invalid JS .contains() syntax');
  }
  if (parsed.rules['$other']?.['.read'] !== false || parsed.rules['$other']?.['.write'] !== false) {
    fail('firebase/firebase-rules.json must default-deny $other reads and writes');
  }
  const userWrite = parsed.rules.users?.['$uid']?.['.write'];
  if (userWrite === '$uid === auth.uid') {
    fail('firebase/firebase-rules.json allows self-admin role escalation on users/$uid');
  }
  const roleRule = String(parsed.rules.users?.['$uid']?.role?.['.validate'] || parsed.rules.users?.['$uid']?.role?.['.write'] || '');
  if (!roleRule.includes('admin') || !roleRule.includes('data.val()')) {
    fail('firebase/firebase-rules.json must restrict non-admin users/$uid/role mutation');
  }
  const logWrite = String(parsed.rules.logs?.['$logId']?.['.write'] || '');
  if (!logWrite.includes('!data.exists()')) {
    fail('firebase/firebase-rules.json logs must be append-only (!data.exists())');
  }
}

function validateSharedHtml() {
  const sharedHtml = fs.readFileSync(path.join(SHARED_DIR, 'index.html'), 'utf8');
  const rootHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

  for (const [name, html] of [['_shared/index.html', sharedHtml], ['index.html', rootHtml]]) {
    if (/user-scalable\s*=\s*no/i.test(html)) {
      fail(`${name} blocks pinch-zoom (user-scalable=no)`);
    }
    const blankLinks = html.match(/<a\b[^>]*target="_blank"[^>]*>/gi) || [];
    for (const tag of blankLinks) {
      if (!/noopener/i.test(tag)) {
        fail(`${name} has target="_blank" without rel="noopener": ${tag.slice(0, 80)}`);
      }
    }
  }

  if (/setDecoderPath\s*\(\s*['"]\/draco\//i.test(sharedHtml)) {
    fail('_shared/index.html uses absolute /draco/ path instead of relative ./draco/');
  }
  if (/var\(--bg2\)/.test(sharedHtml)) {
    fail('_shared/index.html references undefined CSS variable var(--bg2)');
  }
  if (!/firebase-config\.js/.test(sharedHtml)) {
    fail('_shared/index.html does not load firebase-config.js');
  }
  const rootFav = isValidIcoOrSmallPng(path.join(ROOT, 'favicon.ico'));
  if (!rootFav.ok) {
    fail(`Root favicon.ico invalid or oversized (${rootFav.format})`);
  }
}

function validateBrand(entry) {
  const id = entry.id;
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) {
    fail(`Invalid brand id in brands.json: "${id}"`);
    return;
  }

  const srcDir = path.join(BRANDS_SRC_DIR, id);
  const outDir = path.join(ROOT, id);

  if (!fs.existsSync(srcDir)) {
    fail(`Missing source directory: _brands/${id}`);
    return;
  }
  if (!fs.existsSync(outDir)) {
    fail(`Missing built directory: ${id}/`);
    return;
  }

  // Verify shared file parity
  for (const sf of SHARED_FILES) {
    const sp = path.join(SHARED_DIR, sf);
    const op = path.join(outDir, sf);
    if (!fs.existsSync(op)) {
      fail(`${id}/${sf} is missing`);
      continue;
    }
    if (!fs.readFileSync(sp).equals(fs.readFileSync(op))) {
      fail(`${id}/${sf} is out of sync with _shared/${sf}`);
    }
  }

  // Verify draco decoders exist
  for (const df of ['draco_decoder.js', 'draco_decoder.wasm']) {
    if (!fs.existsSync(path.join(outDir, 'draco', df))) {
      fail(`${id}/draco/${df} is missing`);
    }
  }

  // Verify brand source -> output parity
  for (const bf of BRAND_SYNC_FILES) {
    const sp = path.join(srcDir, bf);
    const op = path.join(outDir, bf);
    if (!fs.existsSync(sp)) {
      fail(`_brands/${id}/${bf} is missing`);
      continue;
    }
    if (!fs.existsSync(op)) {
      fail(`${id}/${bf} is missing`);
      continue;
    }
    if (!fs.readFileSync(sp).equals(fs.readFileSync(op))) {
      fail(`${id}/${bf} is out of sync with _brands/${id}/${bf}`);
    }
  }

  // Validate icon formats & exact PWA dimensions
  const favCheck = isValidIcoOrSmallPng(path.join(outDir, 'favicon.ico'));
  if (!favCheck.ok) {
    fail(`${id}/favicon.ico invalid or oversized (${favCheck.format})`);
  }
  for (const [fn, expected] of [['icon-192.png', 192], ['icon-512.png', 512]]) {
    const sz = readPngSize(path.join(outDir, fn));
    if (!sz || sz.width !== expected || sz.height !== expected) {
      fail(`${id}/${fn} expected ${expected}x${expected} PNG, got ${sz ? `${sz.width}x${sz.height}` : 'non-PNG'}`);
    }
  }

  // Validate brand-config.json
  const bc = readJson(path.join(outDir, 'brand-config.json'));
  if (bc) {
    for (const key of REQUIRED_CONFIG_KEYS) {
      if (!(key in bc)) {
        fail(`${id}/brand-config.json missing required key "${key}"`);
      }
    }
    const bcPri = String(bc.theme?.primary || '').toLowerCase();
    const regPri = String(entry.primaryColor || '').toLowerCase();
    if (bcPri && regPri && bcPri !== regPri) {
      fail(`${id} primaryColor drift: brands.json="${regPri}" vs brand-config.json="${bcPri}"`);
    }
    if (bc.brand?.logo && !fs.existsSync(path.join(outDir, bc.brand.logo))) {
      fail(`${id}/brand-config.json logo not found: ${bc.brand.logo}`);
    }
  }

  // Validate manifest.json
  const mf = readJson(path.join(outDir, 'manifest.json'));
  if (mf) {
    if (!mf.id || mf.scope !== './' || !mf.start_url) {
      fail(`${id}/manifest.json missing id, start_url, or scope="./"`);
    }
    for (const ic of mf.icons || []) {
      if (ic.purpose === 'any maskable') {
        fail(`${id}/manifest.json combines "any maskable" in a single icon entry`);
      }
      if (!fs.existsSync(path.join(outDir, ic.src))) {
        fail(`${id}/manifest.json icon missing: ${ic.src}`);
      }
    }
  }

  // Validate tour-data.json & check every local media reference
  const td = readJson(path.join(outDir, 'tour-data.json'));
  if (td) {
    for (const k of ['defaultCamera', 'defaultTarget']) {
      if (!Array.isArray(td[k]) || td[k].length !== 3 || !td[k].every((n) => typeof n === 'number' && Number.isFinite(n))) {
        fail(`${id}/tour-data.json ${k} must be a 3-number array`);
      }
    }
    if (!Array.isArray(td.units) || td.units.length === 0) {
      fail(`${id}/tour-data.json has no units`);
    }
    if (!Array.isArray(td.gallery) || td.gallery.length === 0) {
      warn(`${id}/tour-data.json has empty gallery`);
    }
    if (!Array.isArray(td.hotspots) || td.hotspots.length === 0) {
      warn(`${id}/tour-data.json has empty hotspots`);
    }

    const checkRef = (val, ctx) => {
      if (!val || typeof val !== 'string') return;
      if (/^(https?:|data:|blob:)/i.test(val)) return;
      const rel = val.replace(/^\.\//, '');
      if (!fs.existsSync(path.join(outDir, rel))) {
        fail(`${id}/tour-data.json broken ref (${ctx}): ${val}`);
      }
    };

    checkRef(td.modelFile, 'modelFile');
    checkRef(td.hdri, 'hdri');
    if (td.media && typeof td.media === 'object') {
      for (const [mk, mv] of Object.entries(td.media)) {
        if (Array.isArray(mv)) mv.forEach((x, i) => checkRef(x, `media.${mk}[${i}]`));
        else checkRef(mv, `media.${mk}`);
      }
    }
    (td.gallery || []).forEach((g, i) => checkRef(typeof g === 'string' ? g : g?.url, `gallery[${i}]`));
    (td.hotspots || []).forEach((h) => {
      (h.images || []).forEach((x, i) => checkRef(typeof x === 'string' ? x : x?.url, `hotspot.${h.id}.images[${i}]`));
      (h.videos || []).forEach((x, i) => checkRef(typeof x === 'string' ? x : x?.url, `hotspot.${h.id}.videos[${i}]`));
    });
    (td.units || []).forEach((u) => {
      for (const uk of ['image', 'floorPlan', 'floorPlan3D', 'panorama']) {
        checkRef(u[uk], `unit.${u.id}.${uk}`);
      }
      (u.images || []).forEach((x, i) => checkRef(typeof x === 'string' ? x : x?.url, `unit.${u.id}.images[${i}]`));
      (u.videos || []).forEach((x, i) => checkRef(typeof x === 'string' ? x : x?.url, `unit.${u.id}.videos[${i}]`));
    });
  }

  // Validate sw-manifest.json
  const swmPath = path.join(outDir, 'sw-manifest.json');
  if (!fs.existsSync(swmPath)) {
    fail(`${id}/sw-manifest.json is missing`);
  } else {
    const swm = readJson(swmPath);
    if (swm) {
      if (!Array.isArray(swm.files) || swm.files.length === 0) {
        fail(`${id}/sw-manifest.json has no files`);
      } else {
        for (const f of swm.files) {
          if (typeof f.url !== 'string' || f.url.includes('\\')) {
            fail(`${id}/sw-manifest.json contains non-POSIX path: ${f.url}`);
            continue;
          }
          const rel = f.url.replace(/^\.\//, '');
          if (!fs.existsSync(path.join(outDir, rel))) {
            fail(`${id}/sw-manifest.json missing file on disk: ${f.url}`);
          }
        }
      }
    }
  }
}

function main() {
  const pkg = readJson(path.join(ROOT, 'package.json'));
  const registry = readJson(path.join(ROOT, 'brands.json'));

  validateFirebaseRules();
  validateSharedHtml();
  checkBrokenSymlinks(BRANDS_SRC_DIR);

  const brands = registry?.brands || [];
  if (brands.length === 0) {
    fail('brands.json contains no brands');
  }

  for (const entry of brands) {
    if (entry.logo) {
      const logoRel = entry.logo.replace(/^\.\//, '');
      if (!fs.existsSync(path.join(ROOT, logoRel))) {
        fail(`brands.json logo missing for ${entry.id}: ${entry.logo}`);
      }
    }
    validateBrand(entry);
  }

  console.log(`Validated ${pkg?.name || 'project'} (${brands.length} brands): ${errors.length} error(s), ${warnings.length} warning(s).`);
  for (const w of warnings) {
    console.warn(`  WARN: ${w}`);
  }
  for (const e of errors) {
    console.error(`  FAIL: ${e}`);
  }

  if (errors.length > 0) {
    process.exit(1);
  }
  console.log('ALL CHECKS PASSED.');
}

main();
