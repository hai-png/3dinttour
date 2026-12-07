/*
 * Service Worker - Multi-Brand Offline PWA Support
 *
 * Scoped per brand registration path so multiple brands hosted on the same
 * origin (e.g., GitHub Pages /3dinttour/<brand>/) never collide or delete
 * each other's Cache Storage or IndexedDB entries.
 *
 * Caching strategy by asset type:
 *   • HTML/Navigation: Network-first → Cache → offline.html
 *   • JSON configs (brand-config, tour-data, manifest): Network-first → Cache
 *   • JS/CSS: Cache-first (with ignoreSearch fallback) → Network
 *   • Images: Stale-while-revalidate
 *   • Videos: Cache-first (skips 206 partial range responses)
 *   • Fonts & allowlisted CDN assets: Cache-first
 *   • .glb/.hdr models: Cache API → IndexedDB (normalized absolute URL) → Network
 */

const CACHE_VERSION = 'v14';

function getScopeSlug() {
  try {
    const scopePath = new URL(self.registration.scope).pathname;
    const parts = scopePath.split('/').filter(Boolean);
    const slug = (parts[parts.length - 1] || 'root')
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '');
    return slug || 'root';
  } catch (_) {
    return 'root';
  }
}

const SCOPE_SLUG = getScopeSlug();
const CACHE_PREFIX = `tour-${SCOPE_SLUG}-`;
const CACHE_NAME = `${CACHE_PREFIX}${CACHE_VERSION}`;
const MODEL_DB_NAME = `tour-models-${SCOPE_SLUG}`;
const OFFLINE_PAGE = './offline.html';

const CONFIG = {
  MAX_CACHE_SIZE: 30 * 1024 * 1024,      // 30 MB - skip Cache API entries above this
  INDEXEDDB_THRESHOLD: 5 * 1024 * 1024,  // 5 MB - mirror large assets in IndexedDB
};

// Exact CDN host allowlist
const ALLOWED_CDN_HOSTS = new Set([
  'cdn.jsdelivr.net',
  'unpkg.com',
  'www.gstatic.com',
  'fonts.googleapis.com',
  'fonts.gstatic.com',
]);

// Core app shell files (pre-cached independently during install)
const CORE_FILES = [
  './',
  './index.html',
  './offline.html',
  './manifest.json',
  './brand-config.json',
  './tour-data.json',
  './firebase-config.js',
  './availability-system.js',
  './contact-integration.js',
  './draco/draco_decoder.js',
  './draco/draco_decoder.wasm',
];

const THREE_CDN_ASSETS = [
  'https://cdn.jsdelivr.net/npm/three@0.163.0/build/three.module.js',
  'https://cdn.jsdelivr.net/npm/three@0.163.0/examples/jsm/controls/OrbitControls.js',
  'https://cdn.jsdelivr.net/npm/three@0.163.0/examples/jsm/loaders/GLTFLoader.js',
  'https://cdn.jsdelivr.net/npm/three@0.163.0/examples/jsm/loaders/DRACOLoader.js',
  'https://cdn.jsdelivr.net/npm/three@0.163.0/examples/jsm/loaders/RGBELoader.js',
  'https://cdn.jsdelivr.net/npm/three@0.163.0/examples/jsm/objects/Sky.js',
  'https://cdn.jsdelivr.net/npm/three@0.163.0/examples/jsm/libs/meshopt_decoder.module.js',
];

let activeCachingPromise = null;

function toAbsoluteUrl(rawUrl) {
  return new URL(rawUrl, self.location.href).href;
}

function getModelContentType(pathname) {
  if (/\.hdr$/i.test(pathname)) return 'application/octet-stream';
  if (/\.gltf$/i.test(pathname)) return 'model/gltf+json';
  return 'model/gltf-binary';
}

function matchInCache(request, options) {
  return caches.open(CACHE_NAME).then((cache) =>
    cache.match(request, options).then((hit) => {
      if (hit) return hit;
      if (options && options.ignoreSearch) return null;
      return cache.match(request, { ignoreSearch: true });
    })
  );
}

// Install: pre-cache each core app shell file independently so one missing file never blocks the rest
self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) =>
        Promise.allSettled(
          CORE_FILES.map((file) =>
            fetch(file, { cache: 'no-cache' }).then((resp) => {
              if (resp.ok) return cache.put(file, resp);
              console.warn('[SW] Core file returned HTTP', resp.status, file);
            })
          )
        )
      )
      .then(() => self.skipWaiting())
      .catch((err) => {
        console.warn('[SW] Install warning:', err.message);
        return self.skipWaiting();
      })
  );
});

// Activate: remove only old caches for THIS brand scope (never delete sibling brand caches)
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((names) =>
        Promise.all(
          names
            .filter((name) =>
              (name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME) ||
              /^tour-v\d+$/.test(name) // clean legacy unscoped caches (<= v13)
            )
            .map((name) => caches.delete(name))
        )
      )
      .then(() => self.clients.claim())
  );
});

// Fetch: route requests to appropriate caching strategies
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;

  let url;
  try {
    url = new URL(e.request.url);
  } catch (_) {
    return;
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

  // Bypass Firebase Realtime Database / Auth / Firestore API calls
  if (
    url.hostname.endsWith('.firebaseio.com') ||
    url.hostname.endsWith('.firebasedatabase.app') ||
    url.hostname.includes('firebaseapp.com') ||
    url.hostname.includes('identitytoolkit.googleapis.com') ||
    url.hostname.includes('securetoken.googleapis.com') ||
    url.hostname.includes('firestore.googleapis.com')
  ) {
    return;
  }

  // Strategy 1: .glb/.hdr model files (Cache API + IndexedDB)
  if (/\.(glb|gltf|hdr)$/i.test(url.pathname)) {
    e.respondWith(handleModelRequest(e.request, url));
    return;
  }

  // Strategy 2: HTML navigation (network-first → cache → offline page)
  if (
    e.request.mode === 'navigate' ||
    (e.request.headers.get('accept')?.includes('text/html') && !e.request.headers.get('sec-fetch-dest'))
  ) {
    e.respondWith(handleNavigationRequest(e.request));
    return;
  }

  // Strategy 3: Same-origin JSON configs/data (network-first so updates propagate)
  if (url.origin === self.location.origin && /\.json$/i.test(url.pathname)) {
    e.respondWith(handleJsonRequest(e.request));
    return;
  }

  // Strategy 4: Images (stale-while-revalidate)
  if (
    e.request.destination === 'image' ||
    /\.(jpg|jpeg|png|webp|gif|svg|ico)$/i.test(url.pathname)
  ) {
    e.respondWith(handleImageRequest(e.request));
    return;
  }

  // Strategy 5: Videos (cache-first, skip 206 partial range responses)
  if (
    e.request.destination === 'video' ||
    /\.(mp4|webm|ogg|mov)$/i.test(url.pathname)
  ) {
    e.respondWith(handleVideoRequest(e.request));
    return;
  }

  // Strategy 6: Fonts (cache-first)
  if (
    e.request.destination === 'font' ||
    /\.(woff2?|ttf|eot|otf)$/i.test(url.pathname)
  ) {
    e.respondWith(handleCacheFirstRequest(e.request, 'Font unavailable offline'));
    return;
  }

  // Strategy 7: Allowlisted CDN assets (cache-first)
  if (ALLOWED_CDN_HOSTS.has(url.hostname)) {
    e.respondWith(handleCacheFirstRequest(e.request, 'CDN resource unavailable offline'));
    return;
  }

  // Strategy 8: Same-origin JS/CSS/WASM (cache-first with ignoreSearch fallback)
  if (
    url.origin === self.location.origin &&
    (e.request.destination === 'script' ||
      e.request.destination === 'style' ||
      /\.(js|mjs|css|wasm)$/i.test(url.pathname))
  ) {
    e.respondWith(handleScriptRequest(e.request));
    return;
  }

  // Default for same-origin requests: cache-first with network fallback
  if (url.origin === self.location.origin) {
    e.respondWith(handleCacheFirstRequest(e.request, 'Not Found (Offline)'));
  }
});

// ─── Strategy: Navigation (network-first → cache → offline page) ───
function handleNavigationRequest(request) {
  return fetch(request)
    .then((response) => {
      if (response.ok) {
        const clone = response.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(request, clone).catch(() => {}));
      }
      return response;
    })
    .catch(() =>
      caches.open(CACHE_NAME).then((cache) =>
        cache.match(request)
          .then((hit) => hit || cache.match('./'))
          .then((hit) => hit || cache.match('./index.html'))
          .then((hit) => hit || cache.match(OFFLINE_PAGE))
          .then((hit) => hit || new Response(
            '<!DOCTYPE html><meta charset="utf-8"><title>Offline</title><h1>You are offline</h1><p>Please reconnect and reload.</p>',
            { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
          ))
      )
    );
}

// ─── Strategy: JSON data/config (network-first → cache) ───
function handleJsonRequest(request) {
  return fetch(request)
    .then((response) => {
      if (response.ok) {
        const clone = response.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(request, clone).catch(() => {}));
      }
      return response;
    })
    .catch(() =>
      matchInCache(request, { ignoreSearch: true }).then((cached) => {
        if (cached) return cached;
        return new Response('{}', {
          status: 503,
          statusText: 'Offline',
          headers: { 'Content-Type': 'application/json' },
        });
      })
    );
}

// ─── Strategy: Images (stale-while-revalidate) ───
function handleImageRequest(request) {
  return matchInCache(request).then((cached) => {
    const networkFetch = fetch(request)
      .then((response) => {
        if (response.ok) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, clone).catch(() => {}));
        }
        return response;
      })
      .catch(() => null);

    if (cached) return cached;

    return networkFetch.then((response) => {
      if (response) return response;
      return new Response('', { status: 404, statusText: 'Image unavailable offline' });
    });
  });
}

// ─── Strategy: Videos (cache-first, skip 206 range responses) ───
function handleVideoRequest(request) {
  return matchInCache(request).then((cached) => {
    if (cached) return cached;

    return fetch(request)
      .then((response) => {
        if (response.status === 206 || !response.ok) return response;
        const clone = response.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(request, clone).catch(() => {}));
        return response;
      })
      .catch(() => new Response('', { status: 404, statusText: 'Video unavailable offline' }));
  });
}

// ─── Strategy: JS/CSS/WASM (cache-first with ignoreSearch + error fallback) ───
function handleScriptRequest(request) {
  return matchInCache(request).then((cached) => {
    if (cached) return cached;

    return fetch(request)
      .then((response) => {
        if (response.ok) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, clone).catch(() => {}));
        }
        return response;
      })
      .catch(() => new Response('', { status: 503, statusText: 'Script unavailable offline' }));
  });
}

// ─── Strategy: Generic Cache-First ───
function handleCacheFirstRequest(request, offlineText) {
  return matchInCache(request).then((cached) => {
    if (cached) return cached;

    return fetch(request)
      .then((response) => {
        if (response.ok) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, clone).catch(() => {}));
        }
        return response;
      })
      .catch(() => new Response('', { status: 503, statusText: offlineText }));
  });
}

// ─── Strategy: Models & HDRIs (Cache API → IndexedDB → Network) ───
function handleModelRequest(request, url) {
  const absKey = url.href;
  return matchInCache(request).then((cached) => {
    if (cached) return cached;

    return getModelFromIndexedDB(absKey).then((blob) => {
      if (blob) {
        return new Response(blob, {
          status: 200,
          headers: { 'Content-Type': getModelContentType(url.pathname) },
        });
      }

      return fetch(request)
        .then((resp) => {
          if (!resp.ok || resp.status === 206) return resp;

          const cacheClone = resp.clone();
          const dbClone = resp.clone();

          cacheModelBlob(absKey, dbClone.blob());

          const len = parseInt(resp.headers.get('content-length') || '0', 10);
          if (!len || len <= CONFIG.MAX_CACHE_SIZE) {
            caches.open(CACHE_NAME).then((cache) => cache.put(request, cacheClone).catch(() => {}));
          }

          return resp;
        })
        .catch(() => new Response('', { status: 503, statusText: 'Model unavailable offline' }));
    });
  });
}

// ─── IndexedDB Helpers (scoped per brand, keyed by absolute URL) ───
function openModelDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(MODEL_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('models')) {
        db.createObjectStore('models', { keyPath: 'url' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function getModelFromIndexedDB(absUrl) {
  return openModelDB()
    .then(
      (db) =>
        new Promise((resolve) => {
          const tx = db.transaction('models', 'readonly');
          const req = tx.objectStore('models').get(absUrl);
          req.onsuccess = () => resolve(req.result ? req.result.blob : null);
          req.onerror = () => resolve(null);
        })
    )
    .catch(() => null);
}

function cacheModelBlob(absUrl, blobPromise) {
  return Promise.resolve(blobPromise)
    .then((blob) =>
      openModelDB().then(
        (db) =>
          new Promise((resolve) => {
            const tx = db.transaction('models', 'readwrite');
            tx.objectStore('models').put({ url: absUrl, blob, cached: Date.now() });
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
          })
      )
    )
    .catch(() => {});
}

// ─── Message Handler ───
self.addEventListener('message', (e) => {
  if (e.origin && e.origin !== self.location.origin) {
    console.warn('[SW] Ignoring message from unauthorized origin:', e.origin);
    return;
  }

  if (e.data === 'CACHE_EVERYTHING') {
    if (!activeCachingPromise) {
      activeCachingPromise = fetch('./sw-manifest.json', { cache: 'no-cache' })
        .then((r) => {
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          return r.json();
        })
        .then((manifest) => {
          const mediaUrls = Array.isArray(manifest.files) ? manifest.files.map((f) => f.url) : [];
          return startCaching([...mediaUrls, ...THREE_CDN_ASSETS]);
        })
        .catch(() => {
          console.warn('[SW] sw-manifest.json unavailable, caching minimal core fallback');
          return startCaching(['./model/building.glb', ...THREE_CDN_ASSETS]);
        })
        .finally(() => {
          activeCachingPromise = null;
        });
    }
    if (typeof e.waitUntil === 'function') {
      e.waitUntil(activeCachingPromise);
    }
  }

  if (e.data === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

async function startCaching(allAssets) {
  const uniqueAssets = [...new Set(allAssets.filter(Boolean))];
  const totalKnown = uniqueAssets.length;

  function sendProgress(cached, label) {
    self.clients.matchAll().then((clients) => {
      clients.forEach((client) => {
        client.postMessage({ type: 'CACHE_PROGRESS', cached, total: totalKnown, label });
      });
    });
  }

  let cache;
  try {
    cache = await caches.open(CACHE_NAME);
  } catch (err) {
    console.warn('[SW] Unable to open cache:', err.message);
    notifyOfflineReady(true);
    return;
  }

  let cached = 0;
  let failed = 0;
  let skipped = 0;

  for (let i = 0; i < uniqueAssets.length; i++) {
    const rawUrl = uniqueAssets[i];
    const absUrl = toAbsoluteUrl(rawUrl);
    const fileName = rawUrl.split('/').pop() || rawUrl;
    const isModelOrHdr = /\.(glb|gltf|hdr)$/i.test(rawUrl);

    // Skip already cached entries
    try {
      const existing = await cache.match(rawUrl);
      if (existing) {
        cached++;
        sendProgress(cached, `Cached ${cached}/${totalKnown}: ${fileName}`);
        continue;
      }
    } catch (_) {
      // continue to fetch
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), isModelOrHdr ? 60000 : 30000);

    try {
      const resp = await fetch(rawUrl, { signal: controller.signal });
      clearTimeout(timeoutId);

      if (!resp.ok) {
        failed++;
        sendProgress(cached, `Skipped (${resp.status}): ${fileName}`);
        continue;
      }

      if (resp.status === 206) {
        skipped++;
        sendProgress(cached, `Skipped (partial): ${fileName}`);
        continue;
      }

      const contentLength = parseInt(resp.headers.get('content-length') || '0', 10);
      if (contentLength > CONFIG.MAX_CACHE_SIZE) {
        // Still store large models in IndexedDB if possible
        if (isModelOrHdr) {
          await cacheModelBlob(absUrl, resp.clone().blob());
          cached++;
          sendProgress(cached, `Cached in DB ${cached}/${totalKnown}: ${fileName}`);
        } else {
          skipped++;
          sendProgress(cached, `Skipped (large): ${fileName}`);
        }
        continue;
      }

      if (contentLength > CONFIG.INDEXEDDB_THRESHOLD || isModelOrHdr) {
        await cacheModelBlob(absUrl, resp.clone().blob());
      }

      await cache.put(rawUrl, resp.clone());
      cached++;
      sendProgress(cached, `Caching ${cached}/${totalKnown}: ${fileName}`);
    } catch (err) {
      clearTimeout(timeoutId);
      failed++;
      sendProgress(cached, `Offline cache skipped: ${fileName}`);
    }

    if ((i + 1) % 5 === 0) {
      await new Promise((r) => setTimeout(r, 60));
    }
  }

  console.log(`[SW:${SCOPE_SLUG}] Cached ${cached}/${totalKnown} assets (${failed} failed, ${skipped} skipped)`);
  sendProgress(cached, `✓ ${cached}/${totalKnown} assets cached`);
  notifyOfflineReady(failed > 0);
}

function notifyOfflineReady(partial = false) {
  if (self.navigator?.storage?.estimate) {
    self.navigator.storage.estimate()
      .then((estimate) => {
        if (!estimate.quota || estimate.quota <= 0) return;
        const pct = (estimate.usage / estimate.quota) * 100;
        if (pct > 80) {
          console.warn(`[SW:${SCOPE_SLUG}] Storage usage at ${pct.toFixed(1)}%`);
        }
      })
      .catch(() => {});
  }

  self.clients.matchAll().then((clients) => {
    clients.forEach((client) => {
      client.postMessage({ type: 'OFFLINE_READY', partial });
    });
  });
}
