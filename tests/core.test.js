'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

const FirebaseConfig = require('../_shared/firebase-config.js');
const Av = require('../_shared/availability-system.js');
const ContactMod = require('../_shared/contact-integration.js');
const { parseArgs } = require('../scripts/init-availability.js');
const { getBrandIds } = require('../scripts/copy-www.js');

// ─── 1. FirebaseConfig ───────────────────────────────────────────────

test('FirebaseConfig exports real non-placeholder Firebase credentials', () => {
  assert.equal(FirebaseConfig.firebase.projectId, 'availability-fe35f');
  assert.match(FirebaseConfig.firebase.databaseURL, /^https:\/\/availability-fe35f-default-rtdb\.firebaseio\.com\/?$/);
  assert.notEqual(FirebaseConfig.firebase.messagingSenderId, '123456789012');
  assert.ok(!FirebaseConfig.firebase.appId.includes('abc123def456'));
});

test('FirebaseConfig scopes brand IDs, storage prefixes, and availability paths', () => {
  const prevWin = global.window;
  try {
    global.window = { location: { pathname: '/3dinttour/ayat/' } };
    assert.equal(FirebaseConfig.getBrandId(), 'ayat');
    assert.equal(FirebaseConfig.getStoragePrefix(), 'tour_ayat_');
    assert.equal(FirebaseConfig.getAvailabilityPath(), '/availability');

    global.window = {
      location: { pathname: '/3dinttour/ayat/' },
      BRAND: { firebase: { namespaceByBrand: true } },
    };
    assert.equal(FirebaseConfig.getAvailabilityPath(), '/brands/ayat/availability');

    global.window = {
      location: { pathname: '/hosea/index.html' },
      BRAND: { firebase: { availabilityPath: '/brands/hosea/availability' } },
    };
    assert.equal(FirebaseConfig.getBrandId(), 'hosea');
    assert.equal(FirebaseConfig.getStoragePrefix(), 'tour_hosea_');
    assert.equal(FirebaseConfig.getAvailabilityPath(), '/brands/hosea/availability');

    global.window = { location: { pathname: '/' } };
    assert.equal(FirebaseConfig.getBrandId(), 'default');
  } finally {
    if (prevWin === undefined) delete global.window;
    else global.window = prevWin;
  }
});

// ─── 2. Firebase RTDB Security Rules ─────────────────────────────────

test('firebase/firebase-rules.json uses valid RTDB syntax and blocks privilege escalation', () => {
  const raw = fs.readFileSync(path.join(ROOT, 'firebase', 'firebase-rules.json'), 'utf8');
  assert.ok(!raw.includes('.contains('), 'must not use JS Array.contains()');
  const doc = JSON.parse(raw);
  assert.ok(doc.rules, 'rules object must exist');
  assert.equal(doc.rules.$other['.read'], false);
  assert.equal(doc.rules.$other['.write'], false);
  assert.notEqual(doc.rules.users.$uid['.write'], '$uid === auth.uid');
  const roleRule = String(doc.rules.users.$uid.role['.validate'] || doc.rules.users.$uid.role['.write'] || '');
  assert.match(roleRule, /admin/);
  assert.match(roleRule, /newData\.val\(\) === data\.val\(\)/);
  assert.match(String(doc.rules.logs.$logId['.write']), /!data\.exists\(\)/);
  assert.ok(doc.rules.brands.$brandId.availability, 'multi-brand availability rule must exist');
});

// ─── 3. AvailabilitySystem & Utils ───────────────────────────────────

test('AvailabilitySystem exports full module API', () => {
  for (const key of [
    'AvailabilitySystem',
    'AvailabilitySystemClass',
    'AuthManager',
    'FirebaseService',
    'StateManager',
    'FirebaseAdapter',
    'AuthAdapter',
    'TourDataSync',
    'UIManager',
    'Utils',
  ]) {
    assert.ok(Av[key], `missing export: ${key}`);
  }
});

test('Utils.escapeHtml & Utils.escapeAttr neutralize XSS payloads', () => {
  const payload = `<img src=x onerror="alert('xss')">&`;
  const escaped = Av.Utils.escapeHtml(payload);
  assert.ok(!escaped.includes('<img'));
  assert.ok(!escaped.includes('<'));
  assert.ok(escaped.includes('&lt;img'));
  assert.ok(escaped.includes('&amp;'));
});

test('Utils.serializeUser strips non-cloneable Firebase User methods safely', () => {
  const fakeFirebaseUser = {
    uid: 'u123',
    email: 'admin@example.com',
    displayName: 'Admin User',
    emailVerified: true,
    getIdToken() { return Promise.resolve('tok'); },
    metadata: { lastSignInTime: '2026-12-07' },
  };
  const serialized = Av.Utils.serializeUser(fakeFirebaseUser);
  assert.equal(serialized.uid, 'u123');
  assert.equal(serialized.email, 'admin@example.com');
  assert.equal(typeof serialized.getIdToken, 'undefined');
  // Must pass structuredClone without throwing DataCloneError
  assert.deepEqual(structuredClone(serialized), serialized);
});

test('StateManager stores non-cloneable-safe state and notifies subscribers', () => {
  const sm = new Av.StateManager({ currentUser: null, count: 0 });
  let observed = null;
  const unsub = sm.subscribe('count', (val) => { observed = val; });
  sm.set('count', 42);
  assert.equal(sm.get('count'), 42);
  assert.equal(observed, 42);
  unsub();
});

test('Utils.normalizeStatus, denormalizeStatus & safeStatus reject arbitrary status injection', () => {
  assert.equal(Av.Utils.normalizeStatus('available'), 'Available');
  assert.equal(Av.Utils.normalizeStatus('SOLD'), 'Sold');
  assert.equal(Av.Utils.normalizeStatus('unavailable'), 'Unavailable');
  assert.equal(Av.Utils.denormalizeStatus('Reserved'), 'reserved');
  assert.equal(Av.Utils.safeStatus('reserved'), 'reserved');
  assert.equal(Av.Utils.safeStatus('"><script>alert(1)</script>'), 'available');
});

test('AuthManager.hasRole does not bypass authorization when signed out', () => {
  assert.equal(Av.AuthManager.hasRole('admin'), false);
  assert.equal(Av.AuthManager.hasRole(['admin', 'manager']), false);
});

test('AuthAdapter.login rejects empty/unconfigured credentials instead of bypassing password', async () => {
  const sm = new Av.StateManager({ currentUser: null, isAuthenticated: false });
  const adapter = new Av.AuthAdapter(sm);
  const r1 = await adapter.login('admin@hosearealestate.com', '');
  assert.equal(r1.success, false);
  assert.ok(r1.error);

  const r2 = await adapter.login('admin@hosearealestate.com', 'wrong-password');
  assert.equal(r2.success, false);
  assert.ok(r2.error);
});

test('Utils.storageKey scopes keys per brand pathname', () => {
  const prevWin = global.window;
  try {
    global.window = { location: { pathname: '/ayat/' }, FirebaseConfig };
    const k1 = Av.Utils.storageKey('availability_cache');
    global.window = { location: { pathname: '/temer/' }, FirebaseConfig };
    const k2 = Av.Utils.storageKey('availability_cache');
    assert.notEqual(k1, k2);
    assert.ok(k1.includes('ayat'));
    assert.ok(k2.includes('temer'));
  } finally {
    if (prevWin === undefined) delete global.window;
    else global.window = prevWin;
  }
});

// ─── 4. Contact Integration ──────────────────────────────────────────

test('Contact.getSocialKey identifies Telegram (t.me) and X (x.com) accurately', () => {
  const { Contact } = ContactMod;
  assert.equal(Contact.getSocialKey({ url: 'https://t.me/ayatrealestate' }), 'telegram');
  assert.equal(Contact.getSocialKey({ url: 'https://telegram.me/gift' }), 'telegram');
  assert.equal(Contact.getSocialKey('x', { url: 'https://x.com/company' }), 'twitter');
  assert.equal(Contact.getSocialKey({ url: 'https://x.com/company' }), 'twitter');
  assert.equal(Contact.getSocialKey({ url: 'https://www.instagram.com/company/' }), 'instagram');
  assert.equal(Contact.getSocialKey({ url: 'https://www.facebook.com/company/' }), 'facebook');
  assert.equal(Contact.getSocialKey({ url: 'https://www.linkedin.com/company/test' }), 'linkedin');
  assert.equal(Contact.getSocialKey({ url: 'https://example.com/other' }), 'link');
});

test('Contact._utils rejects javascript:/data: URLs and escapes HTML', () => {
  const utils = ContactMod.Contact._utils;
  assert.ok(utils, 'Contact._utils should be exposed');
  assert.equal(utils.safeUrl('javascript:alert(1)'), '');
  assert.equal(utils.safeUrl('data:text/html,<script>alert(1)</script>'), '');
  assert.equal(utils.safeUrl('https://ayatrealestate.com/'), 'https://ayatrealestate.com/');
  assert.equal(utils.safeUrl('project/logo.png'), 'project/logo.png');
  // mailto: / tel: are rejected under default http/https allowlist and allowed when explicitly requested
  assert.equal(utils.safeUrl('mailto:info@example.com'), '');
  assert.equal(utils.safeUrl('mailto:info@example.com', ['mailto:']), 'mailto:info@example.com');
  assert.equal(utils.safeUrl('tel:+251900000000', ['tel:']), 'tel:+251900000000');

  const out = utils.escapeHtml(`<script>"test"</script>`);
  assert.ok(!out.includes('<script>'));
});

test('Contact.renderField renders radio group options cleanly without </input>', () => {
  const html = ContactMod.Contact.renderField({
    name: 'property_type',
    label: 'Property Type',
    type: 'radio',
    required: true,
    options: ['Shop', 'Apartment'],
  });
  assert.ok(!html.includes('</input>'), 'invalid closing </input> tag must not appear');
  assert.ok(html.includes('Shop'));
  assert.ok(html.includes('Apartment'));
  assert.equal((html.match(/type="radio"/g) || []).length, 2);
});

// ─── 5. Helper Scripts ───────────────────────────────────────────────

test('init-availability parseArgs and copy-www getBrandIds work cleanly', () => {
  const opts = parseArgs(['--brand', 'ayat', '--legacy', '--dry-run']);
  assert.equal(opts.brand, 'ayat');
  assert.equal(opts.legacy, true);
  assert.equal(opts.dryRun, true);

  const ids = getBrandIds();
  assert.deepEqual(
    [...ids].sort(),
    ['ayat', 'demahope', 'gift', 'hosea', 'metropolitan', 'temer'],
  );
});

// ─── 6. HTTP Smoke Test across Portal & All 6 Brands ─────────────────

test('HTTP smoke test serves root portal and all 6 brand PWAs with HTTP 200', async () => {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    let rel = decodeURIComponent(u.pathname);
    if (rel.endsWith('/')) rel += 'index.html';
    const full = path.resolve(ROOT, '.' + rel);
    if (!full.startsWith(ROOT) || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
    res.writeHead(200);
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(full).pipe(res);
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    const fetchStatus = async (urlPath, method = 'GET') => {
      const r = await fetch(`${base}${urlPath}`, { method });
      return { status: r.status, text: method === 'GET' ? await r.text() : '' };
    };

    const portal = await fetchStatus('/');
    assert.equal(portal.status, 200);
    assert.ok(portal.text.includes('brands.json'));

    const regRes = await fetchStatus('/brands.json');
    assert.equal(regRes.status, 200);
    const registry = JSON.parse(regRes.text);
    assert.equal(registry.brands.length, 6);

    const rootFav = await fetchStatus('/favicon.ico', 'HEAD');
    assert.equal(rootFav.status, 200);

    for (const brand of registry.brands) {
      const id = brand.id;
      const htmlRes = await fetchStatus(`/${id}/`);
      assert.equal(htmlRes.status, 200, `${id}/index.html should return 200`);
      assert.ok(htmlRes.text.includes('firebase-config.js'), `${id}/index.html loads firebase-config.js`);

      for (const jf of ['brand-config.json', 'tour-data.json', 'manifest.json', 'sw-manifest.json']) {
        const jr = await fetchStatus(`/${id}/${jf}`);
        assert.equal(jr.status, 200, `${id}/${jf} should return 200`);
        assert.doesNotThrow(() => JSON.parse(jr.text), `${id}/${jf} must parse as JSON`);
      }

      for (const asset of [
        'sw.js',
        'offline.html',
        'firebase-config.js',
        'availability-system.js',
        'contact-integration.js',
        'icon-192.png',
        'icon-512.png',
        'favicon.ico',
        'draco/draco_decoder.js',
        'draco/draco_decoder.wasm',
        'model/building.glb',
      ]) {
        const ar = await fetchStatus(`/${id}/${asset}`, 'HEAD');
        assert.equal(ar.status, 200, `${id}/${asset} should return 200`);
      }
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
