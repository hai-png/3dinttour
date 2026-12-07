# Comprehensive Codebase Audit Report & Remediation Plan

**Repository:** `hai-png/3dinttour`  
**Branch:** `arena/d50f5635-3dinttour` (base commit `438d4675e120f4111fcfaa6b69004d697b989d99`)  
**Audit Date:** 2026-12-07  
**Scope:** Complete file-by-file review of all source code, configurations, Firebase rules, Service Worker/PWA infrastructure, Electron shell, build/deploy/scraping/optimization scripts, CI/CD workflows, media/3D asset integrity, and documentation.  
**Note on Sub-Agents:** This execution environment does not expose a sub-agent spawning tool; every unique text file, configuration, script, workflow, document, symlink, and binary header (images, icons, GLB JSON chunks, MP4 hashes) was audited directly in parallel batches.

---

## 1. Executive Summary

`3dinttour` is a white-label, multi-brand 3D interactive property tour Progressive Web Application (PWA) built with vanilla HTML/CSS/JS, Three.js (`0.163.0` via jsDelivr), Firebase Realtime Database & Auth (`9.22.0` compat SDK), and an optional Electron wrapper. It hosts **6 Ethiopian real estate developer brands**: `ayat`, `demahope`, `gift`, `hosea`, `metropolitan`, and `temer`, assembled from `_shared/` (app code) and `_brands/<brand>/` (brand config + media) into self-contained output folders `<brand>/`.

While the multi-brand architecture and visual polish are promising, the audit uncovered **67 concrete findings** across runtime correctness, security, PWA offline behavior, 3D rendering, data/asset integrity, build tooling, CI/CD, Electron, and documentation:

| Severity | Count | Summary |
|---|---:|---|
| **CRITICAL** | 14 | Runtime crashes (`dCam`, `fpR`, `structuredClone(firebaseUser)`), broken login (`email` passed as password), invalid Firebase rules syntax + self-admin privilege escalation, absolute `/draco/` path 404, clipped skybox (`far=500` vs `sky=2500`), 90-second intro freeze, `build-brand.sh` destroying unbacked-up `.glb` models, `deploy-github-pages.sh` double `git@` URL |
| **HIGH** | 18 | XSS vulnerabilities across portal/app/contact/admin panel, prototype pollution in `merge()`, broken `Contact` modal race & fake form submission, `AuthAdapter` password bypass & `AuthManager.hasRole() \|\| true`, global `AvailabilitySystem` overwrite, cross-brand Service Worker cache & `localStorage` collisions, IndexedDB relative-vs-absolute key mismatch, SW query-string cache misses, broken media references in `tour-data.json`, missing `sw-manifest.json` in 5/6 brands |
| **MEDIUM** | 21 | Duplicate form submit handlers, broken shadows (`sun` at unit length 1), 98k-triangle flat cloud planes, GPU/event leaks in 3D Floor Plan & Panorama modals, uncolored 3D overlays after Firebase sync, accidental unit select on camera drag, broken `radio` field rendering (`demahope`), Telegram icon misidentified as Facebook, dark-mode contrast issues, duplicate/conflicting `@media` blocks, `brands.json` / `manifest.json` color & contact drift, empty galleries for `demahope`/`metropolitan`, oversized 2256×2560 `temer` icons, broken `optimize-*.sh` ffmpeg `.tmp` extensions, Electron `file://` CORS failure, broken `build-windows.yml` |
| **LOW** | 14 | Dead code (`Gestures`, `cacheModelViaIndexedDB`, `CACHE_TTL_CDN`), hardcoded Temer green shadows, identical fullscreen toggle icons, 0-byte `MEDIA-FIX-GUIDE.md`, duplicate `2026-03-18_10-01.jpg`, `lotSize` double `m²m²`, unused `displaySettings`, stale personal paths & inaccurate claims in docs, missing `serviceAccountKey.json` in `.gitignore`, deprecated `.substr()` calls |

---

## 2. Repository Inventory & Disk Footprint

- **Tracked files in ignored brand output folders:** 467 files across `ayat/`, `demahope/`, `gift/`, `hosea/`, `metropolitan/`, `temer/` (total working tree ~580 MB, `.git` ~68 MB due to git deduplication of identical binaries).
- **Binary duplication observations (documented — NOT rewritten in git to avoid unnecessary binary churn):**
  - All 6 brands share **byte-identical** `.glb` models (`model/building.glb` 25.15 MB, `3d-floor-plan/1-bed-01.glb` 5.03 MB, `2-bed-01.glb` 9.48 MB, `3d-bed-01.glb` 1.43 MB — 41.09 MB × 6 = 246.5 MB on disk). None exist in `_brands/`.
  - Inside `hosea/` (and every brand), `mainsowreel.mp4` (1.81 MB, SHA-256 `7f65001303a4`) is duplicated **12 times** across gallery, hero, hotspots (`ev_charging.mp4`, `green_terrace.mp4`), and all 8 `unit-image-video/*/` folders (~21.7 MB per brand).
  - 6 broken symlinks exist in `_brands/{gift,metropolitan,temer}/{model,3d-floor-plan}` pointing to `../hosea/{model,3d-floor-plan}` because `.glb` files are absent from `_brands/hosea/`.
  - `building.glb` has **8,836 nodes / 8,177 meshes** (`KHR_materials_ior`, no Draco compression); all 120 unit numbers (`301`–`1708`) match exact GLB node names; `building_bbox` is at `(44.04, 29.13, 13.09)` with size `(17.21, 80.74, 29.87)`.
  - `3d-floor-plan/*.glb` use `EXT_meshopt_compression`, `KHR_mesh_quantization`, `EXT_texture_webp` (not Draco).
  - `_shared/draco/` contains `draco_decoder.js` (703 KB) and `draco_decoder.wasm` (280 KB) but lacks `draco_wasm_wrapper.js`.

### Shared/Built Drift Status at Audit Time
- `_shared/*` vs `<brand>/*`: All 6 built folders matched `_shared/` identically.
- `_brands/<b/>` vs `<b/>`: `gift/icon-192.png` (4,243 B vs 3,769 B) and `gift/icon-512.png` (13,109 B vs 12,266 B) drifted.
- `sw-manifest.json`: Present **only** in `temer/`; missing in `ayat/`, `demahope/`, `gift/`, `hosea/`, `metropolitan/`.

---

## 3. Detailed Findings

### A. Critical Findings

| ID | File & Line(s) | Finding | Root Cause & Impact |
|---|---|---|---|
| **C-01** | `firebase/firebase-rules.json:10,33` | **Invalid Firebase Realtime Database rules syntax** | Uses JS array literal `.contains(...)` (`['available', ...].contains(newData.val())`). Firebase RTDB rules reject array literals and `.contains()`; rules **cannot deploy** to Firebase Console/CLI. |
| **C-02** | `firebase/firebase-rules.json:27-35` | **Self-admin privilege escalation & weak auth rules** | `users/$uid/.write` is `"$uid === auth.uid"`, permitting any authenticated user to set their own `role` to `"admin"`, unlocking `/settings`, `/logs`, and reading all `/users`. Additionally, `/availability` allows any authenticated user (even `viewer`) to overwrite/wipe the entire tree, `/logs` is not append-only and lacks `userId === auth.uid`, and `users/$uid/.read` lacks `auth != null` guard. |
| **C-03** | `_shared/availability-system.js:1090` | **Admin login sends email as password** | `authForm` submit listener calls `this.system.login(authEmail.value, authEmail.value)` instead of reading `authPassword.value`. Every password fails unless identical to the email. |
| **C-04** | `_shared/availability-system.js:1679,1202` | **Inline admin panel login reads wrong form inputs** | `_renderAuthSection()` renders `#am-login-form` (`#am-login-email`, `#am-login-password`) calling `AvailabilitySystem.handleLogin(event)`, which hardcodes reading `#auth-email` and `#auth-password` (empty modal inputs). Inline login always submits empty credentials. |
| **C-05** | `_shared/availability-system.js:39-40,197,361` | **`structuredClone` crashes on Firebase `User` object** | `onAuthStateChanged(user)` calls `state.set('currentUser', user)` which invokes `structuredClone(user)`. Firebase `User` instances contain methods/non-cloneable internals, throwing `DataCloneError` on sign-in. |
| **C-06** | `_shared/index.html:1538-1561` | **`ReferenceError: dCam is not defined` in `Mdl.load()`** | `dCam` and `dTgt` are private inside `E`'s IIFE (line 1110), yet `Mdl.load()` reads and assigns them directly. Caught silently by `boot()`'s `try/catch` (`Mdl.fallback()` is commented out), preventing auto-framing on every load. Resetting view also flies to `(1,1,1)` instead of framing the tower at `(44, 29, 13)`. Even without the crash, adding `[1,1,1]` directly to `center` would place the camera **inside** the 81m building. |
| **C-07** | `_shared/index.html:1073` | **Absolute Draco decoder path `/draco/` returns 404** | `dr.setDecoderPath('/draco/')` fails whenever a brand is served from a subdirectory (`/hosea/`, GitHub Pages `/3dinttour/hosea/`). Also missing `draco_wasm_wrapper.js` if WebAssembly mode is attempted. |
| **C-08** | `_shared/index.html:1120,1159` | **Skybox completely clipped beyond camera far plane** | `PerspectiveCamera` sets `far = 500`, while `Sky` box is scaled to `2500` (faces at `±1250`). Three.js clips the entire procedural sky behind the far plane. |
| **C-09** | `_shared/index.html:1928-1944` | **`ReferenceError: fpR is not defined` on fullscreen toggle** | `fullscreenchange` listener in `UI.wireAll()` directly accesses private `fpR` and `fpC` variables belonging to `FP`'s IIFE, throwing on every fullscreen enter/exit. |
| **C-10** | `_shared/index.html:2463-2485,2934-2940` | **Intro screen traps user up to 90 seconds** | `ProgressTracker.checkReady()` hides `#intro-enter` until `swCache` finishes. Worse, inside `<script type="module">` (deferred), `registerSW().then()` registers `window.addEventListener('load', ...)` **after** `load` may have already fired — so `CACHE_EVERYTHING` never starts and users are stuck on the splash screen for 90s. Even when triggered, it forces downloading ~79 MB before letting users click Explore. |
| **C-11** | `_shared/index.html:111` | **`applyBrand()` misses `DOMContentLoaded`** | Registers `document.addEventListener('DOMContentLoaded', ...)` inside an async `fetch('brand-config.json').then(...)`. If `DOMContentLoaded` already fired, logos and brand UI labels never render. |
| **C-12** | `_shared/index.html:997-998` | **`firebase-config.js` is never loaded** | `_shared/index.html` omits `<script src="firebase-config.js">`. Meanwhile `_shared/firebase-config.js:24-25` has placeholder `messagingSenderId: "123456789012"` and `appId: "1:123456789012:web:abc123def456"` that would override the real fallback values in `availability-system.js` if loaded! |
| **C-13** | `scripts/build-brand.sh:59-64` | **Destructive `rm -rf "$BRAND_OUT"` wipes unbacked-up `.glb` files + unvalidated `BRAND_NAME`** | All `.glb` models only live inside `<brand>/model/` and `<brand>/3d-floor-plan/` (absent from `_brands/`). Running `build-brand.sh` deletes them permanently! Also `BRAND_NAME` isn't validated against `../` path traversal, and line 139 injects `$BRAND_OUT` inside single quotes in `python3 -c`. |
| **C-14** | `scripts/deploy-github-pages.sh:10,138,140` | **Double `git@` remote URL breaks deployment** | `GITHUB_REPO="git@github.com:hai-png/3dinttour.git"` followed by `git remote add origin "git@$GITHUB_REPO"` yields `git@git@github.com:...`. |

---

### B. High Findings

| ID | File & Line(s) | Finding | Root Cause & Impact |
|---|---|---|---|
| **H-01** | `index.html:166-188` | **XSS in root brand portal** | Interpolates `brand.path`, `brand.logo`, `brand.name`, `brand.tagline`, `p`, and `err.message` directly into `innerHTML` with zero escaping or URL protocol validation. |
| **H-02** | `_shared/index.html:1680,1758,1777,1796,1988-2190,2520` | **XSS & inline handler injection throughout 3D viewer** | `showToast`, `HS.build`, `Srch.render`, `Gal.init`, `Pano.open`, `populateIntro`, `populateProject` (including `title:'${TD.projectName}'` inside `onclick` which breaks on apostrophes), `showUnit`, and `showHS` insert unescaped strings into `innerHTML`. |
| **H-03** | `_shared/contact-integration.js:68-165` | **XSS in Contact modal** | Interpolates `company.name`, `location`, `brandLogo`, phone labels/values (into inline `onclick="Contact.call('${p.value}')"`), emails, social URLs/handles, and form field attributes unescaped. |
| **H-04** | `_shared/availability-system.js:1194,1311-1315` | **XSS in Admin Panel (`user.email` & `status`)** | `_renderAuthSection` outputs raw `${user.email}` (unlike `_updateAuthUI`), and `_createUnitRow` interpolates raw `${status}` into class, `data-status`, and `_getStatusLabel(status)` fallback. |
| **H-05** | `_shared/index.html:61-70` | **Prototype pollution in `merge()`** | Deep-merge utility copies all enumerable keys from `brand-config.json` without blocking `__proto__`, `constructor`, or `prototype`. |
| **H-06** | `_shared/availability-system.js:775-805` | **`AuthAdapter.login()` ignores password entirely** | Checks only whether `email` exists in `brandAuth.demoUsers`; accepts any password including empty string. |
| **H-07** | `_shared/availability-system.js:2069` | **`AuthManager.hasRole()` always returns `true`** | `system.auth.hasRole?.(roles) || true` unconditionally bypasses role authorization checks. |
| **H-08** | `_shared/availability-system.js:1671-1701` | **`_setupGlobalHandlers()` clobbers `window.AvailabilitySystem` facade** | Overwrites the full `AvailabilitySystem` instance (and `AvailabilityManager`) with a minimal plain object during `init()`, breaking `getAvailability()`, `updateUnit()`, `isAuthenticated()`, `availabilityData`, `saveCache()`, etc. Also `Object.defineProperties` defines `config: { get value() ... }` (line 2100) instead of a real getter `get()`. |
| **H-09** | `_shared/contact-integration.js:21,41-52,616` | **Contact modal `TypeError` & stale empty-data race** | Line 21 crashes if `window.BRAND` is undefined (`window.BRAND.contact` unguarded). `DOMContentLoaded` calls `Contact.init()` before async `brand-config.json` finishes loading, and `if (this.modal) return;` permanently freezes the modal with empty `'Company'` placeholder data. |
| **H-10** | `_shared/contact-integration.js:244-276` | **Contact form reads wrong field names & fakes submission** | Reads `name`, `email`, `phone`, `message` instead of configured `contact_name`, `contact_email`, `contact_phone`, `contact_content` (and `property_type`, `preferred_sqm`). Never sends to `contactForm.endpoint`; runs `setTimeout(1000)` and tells users `"Message sent successfully!"` while silently discarding leads. |
| **H-11** | `_shared/contact-integration.js:228,266,271` | **Bare `getBrandMsg` throws `ReferenceError` if missing; unsafe `email()`/`whatsapp()`** | `getBrandMsg ? ...` throws if undeclared (must use `typeof`). `email()` crashes if `emails` array is empty; `whatsapp()` crashes if `number` is missing and opens `_blank` without `noopener,noreferrer`. |
| **H-12** | `_shared/sw.js:22-23,71-85,571` | **Cross-brand Service Worker cache & IndexedDB collision** | All 6 brands on the same origin share `CACHE_NAME = 'tour-v13'` and IndexedDB `'tour-models'`. Updating any brand's SW deletes all sibling brands' caches on `activate`. |
| **H-13** | `_shared/sw.js:34-47` vs `_shared/index.html:16,997-998` | **Query-string mismatch breaks offline cache hits** | `index.html` loads `availability-system.js?v=2.0.3` and `contact-integration.js?v=1.0.1`, while `CORE_FILES` pre-caches `./availability-system.js` and `./contact-integration.js` without `{ ignoreSearch: true }`. Offline script fetches miss cache and fail. |
| **H-14** | `_shared/sw.js:250-264` | **`handleScriptRequest` lacks `.catch()` handler** | Unhandled rejected Promise when offline and script is uncached. |
| **H-15** | `_shared/sw.js:311,488-493` | **IndexedDB key mismatch (relative vs absolute URL)** | `startCaching()` stores `./model/building.glb` as key, while `handleModelRequest()` reads `url.href` (`https://.../model/building.glb`). Pre-cached models never hit IndexedDB. Also `CACHE_EVERYTHING` runs without `e.waitUntil()`, allowing the browser to kill the SW mid-cache. |
| **H-16** | `_shared/sw.js:289-307` | **JSON configs cached cache-first forever** | `brand-config.json` and `tour-data.json` hit `handleDefaultRequest` (cache-first, no revalidation), so updated prices, contacts, or branding never reach returning users until `CACHE_VERSION` changes. |
| **H-17** | `_shared/availability-system.js:412,521,732` | **Cross-brand `localStorage` collision & unauthenticated queuing** | Global keys `availability_cache`, `availability_offline_queue`, `auth_*` leak/overwrite across brands on the same origin. `FirebaseAdapter.update()` also queues writes on `PERMISSION_DENIED`, and `saveAllChanges()` doesn't check `isAuthenticated()`. |
| **H-18** | `_brands/ayat/tour-data.json`, `_brands/temer/tour-data.json`, 5 brand dirs | **Broken media references & missing `sw-manifest.json`** | `ayat` hotspots `h1`/`h2` reference 3 non-existent files (`project/hotspots/...`). `temer` `media.projectFloorPlan` references missing `project/floor-plans/floorplan.jpg` (actual file: `seken-Floorplan.jpg`). Only `temer/` has `sw-manifest.json`; the other 5 brands fall back to a broken minimal list referencing non-existent `./project/logo.png`. |

---

### C. Medium Findings

| ID | File & Line(s) | Finding | Root Cause & Impact |
|---|---|---|---|
| **M-01** | `_shared/index.html:3231` + `_shared/availability-system.js:1087` | **Duplicate login form submit handler** | `#auth-form` has both inline `onsubmit="AvailabilitySystem.handleLogin(event)"` AND `addEventListener('submit', ...)`, firing two simultaneous auth requests. |
| **M-02** | `_shared/index.html:1144-1147` | **Directional light shadow frustum mispositioned** | `sun.position.copy(sunPosition)` uses a unit vector `(0.45, 0.77, -0.45)` inside/far from the building centered at `(44, 29, 13)`, with frustum `[-40, 40]` and `far=100`. Real shadows are clipped. |
| **M-03** | `_shared/index.html:1179-1215` | **98k-triangle flat cloud meshes & frozen upper layers** | 3 layers of `PlaneGeometry(600, 600, 128, 128)` = 98,304 triangles for a flat shader plane (1×1 segment = 6 triangles is identical). `updateClouds()` only advances `time` on layer 0. |
| **M-04** | `_shared/index.html:1810-1884` | **3D Floor Plan (`FP`) GPU/control leaks & broken procedural camera** | Reopening `FP` creates new `Scene` and `OrbitControls` without disposing old GPU resources or controls. `buildProcedural()` puts camera Y at `ctrX + dist*.8` (typo!) and aims at `(ctrX, 0, ctrZ)` even though geometry was centered at `(0, 0, 0)`. Uses `AL.glb()` which mutates intro progress bar counters. |
| **M-05** | `_shared/index.html:1788-1808` | **Panorama (`Pano`) loop, listener & texture leaks** | Opening a nav hotspot stacks an extra `requestAnimationFrame` loop and `resize` listener. Sphere disposal doesn't dispose `material.map` texture. |
| **M-06** | `_shared/index.html:1450-1485,1660-1745` | **Hotspot auto-tag word split bug, duplicates & broken pulse** | `normHLabel.split(/[\s_\-]+/)` runs *after* `norm()` stripped separators. `HS.build()` iterates dual-indexed `meshHotspots` (risking duplicates). `HS.selectHS()` checks `mesh.userData !== h._pulseData` (always `true`, stopping pulse on frame 1), snapshots `origMaterial` *after* mutating it, and leaks cloned materials. |
| **M-07** | `_shared/index.html:1592,1757-1770` | **Drag-click selects unit; `Srch.sync()` fails to recolor 3D overlays** | Canvas `click` fires after orbiting/dragging the camera. `Srch.sync()` never updates `ov.material.color` when unit status changes in Firebase, illuminates all 120 overlays at once, wipes active filters, and doesn't refresh an open unit detail card. |
| **M-08** | `_shared/index.html:271-334,768-811` | **Conflicting duplicate `@media (max-width: 768px)` CSS blocks & invalid nested `@media`** | Second mobile media query at the bottom overrides the first (breaking bottom-sheet layout). Nested `@media (max-width: 400px)` inside `@media (max-width: 768px)` fails in legacy CSS engines. |
| **M-09** | `_shared/index.html:3006-3025,2909` | **Broken `#update-banner` CSS & missing reload on SW update** | Uses undefined `var(--bg2)` (transparent background), overrides global `@keyframes slideUp`, and never reloads on `controllerchange` after posting `SKIP_WAITING`. |
| **M-10** | `_shared/index.html:3108-3120` | **Calls nonexistent `processOfflineQueue()`** | `FirebaseAdapter` defines `processQueue()`, not `processOfflineQueue()`. Also `processQueue()` never triggers when Firebase `.info/connected` transitions to `true`. |
| **M-11** | `_shared/availability-system.js:1124,1800,1920` + `_shared/index.html:3268-3285` | **Admin panel O(N²) re-render wipes unsaved edits & stale status counters** | `saveAllChanges()` triggers full `renderUnitsList()` per unit in a loop; incoming RTDB updates discard unsaved edits in other rows. `#am-connection-status`, `#am-units-count`, and `#sync-queue-count` are never updated. `FirebaseAdapter.startSync()` duplicates initial fetch (`once` + `on`). `FirebaseAdapter.init()` doesn't check `firebase.apps.length`. |
| **M-12** | `_shared/contact-integration.js:150-159,185-188` | **Broken `radio` fields (`demahope`), invalid `</input>`, Telegram icon bug** | `demahope` defines `property_type` as `type: "radio"` with `options: ["Shop", "Apartment"]` — renders 1 unlabeled radio input with closing `</input>`. `getSocialKey()` checks `url.includes('telegram')`, failing on `https://t.me/...` (displays Facebook icon for `ayat` & `gift`!). Secondary emails & `businessHours` omitted. |
| **M-13** | `_shared/index.html:79-85` + `_brands/{metropolitan,ayat,hosea}/brand-config.json` | **Low / invisible dark-mode contrast for brand primary text** | `metropolitan` uses `#0B1B35` as both `--pri` and dark `--card` — 1:1 contrast ratio on prices/badges! `ayat` (`#7B1E1E` on `#2A1515`) and `hosea` (`#1a5276` on `#132238`) also fall below WCAG AA. |
| **M-14** | `brands.json` vs `_brands/*/brand-config.json` & `manifest.json` | **Brand registry & PWA manifest drift** | `primaryColor`, phones, addresses, taglines, and `manifest.json` `theme_color`/`background_color` diverge across `ayat`, `demahope`, `gift`, `metropolitan`, `hosea` (e.g., `brands.json` shows `#8e44ad` purple for Ayat vs `#7B1E1E` crimson in `brand-config.json`; `#1a472a` green vs `#2D4CF5` blue for Dema Hope; `#c0392b` red vs `#2E7D32` green for GIFT). `gift` & `metropolitan` omit `ui`/`seo`/`messages`. |
| **M-15** | `_brands/{demahope,metropolitan,temer}/tour-data.json` | **Empty galleries (`demahope`, `metropolitan`) & empty hotspots (`temer`) + unit/metadata mismatches** | `demahope` and `metropolitan` have `gallery: []` despite 11 files in `project/gallery/`. `temer` has `hotspots: []` despite having `project/hotspots/` files and GLB meshes. `projectDetails.totalUnits` (84/90/100) disagrees with `units.length` (120) and `parking` vs `parkingType` key mismatch hides parking chip on 5/6 brands. |
| **M-16** | `temer/icon-*.png`, `temer/favicon.ico`, `favicon.ico`, `ayat/project/ayat-logo.png` | **Oversized / misnamed icon & logo binaries** | `temer/icon-192.png`, `temer/icon-512.png`, `temer/favicon.ico`, and root `favicon.ico` are all 2256×2560 PNGs (81.7 KB each — breaks PWA icon size requirements). `gift/icon-*.png` drifted from `_brands/gift/`. `ayat/project/ayat-logo.png` is actually WEBP encoded with `.png` extension. |
| **M-17** | `scripts/optimize-images.sh:74`, `scripts/optimize-videos.sh:53-68` | **Broken `ffmpeg` `.tmp` output format & size regression** | Writing to `"$file.tmp"` makes `ffmpeg` fail (`Unable to choose an output format`). Missing tool checks (`optipng`, `cwebp`, `bc`, `ffmpeg`) kill script under `set -e`. `optimize-videos.sh` replaces originals even when output is up to **10% larger** (`* 110 / 100`). |
| **M-18** | `scripts/generate-tour-data.js:4`, `scripts/init-availability.js:30-33`, `scripts/scaffold-brand.sh:369-396` | **Wrong base directories & schema drift in helper scripts** | `generate-tour-data.js` and `init-availability.js` use `baseDir = __dirname` (`scripts/` instead of repo root or CLI brand path). `generate-tour-data.js` looks for `project/hotspot-media` instead of `project/hotspots` and computes `Math.min(...[])` (`Infinity`) if no priced units. `scaffold-brand.sh` uses incompatible `defaultCamera` object and `publicFacilities` dict, and GNU-only `sed \u`. |
| **M-19** | `electron/main.js`, `package.json:27-57`, `.github/workflows/build-windows.yml:26-29` | **Broken Electron runtime & Windows CI workflow** | `electron/main.js` loads `file://index.html` (CWD-relative), causing `fetch('brands.json')` & ES modules to fail CORS; missing `sandbox: true`; missing `electron/icon-512.png`. `build-windows.yml` checks nonexistent root `model/building.glb`, uses outdated `action-gh-release@v1`, and lacks `contents: write` permission for tag releases. |
| **M-20** | `.github/workflows/deploy-pages.yml:36-46` | **Leaks `package.json`/`README.md` & skips `sw-manifest.json` generation** | Copies `package.json` and `README.md` into deployed GitHub Pages root, hardcodes brand list, omits `.nojekyll`, and does not generate `sw-manifest.json` or validate JSON. |
| **M-21** | `download-media.js`, `scrape-brands.js`, `update-brands.sh`, `scripts/copy-www.js` | **Unbounded redirects, missing timeouts, insecure `/tmp` files, bloated `copy-www.js`** | Scraping scripts follow infinite 301/302 loops, fail on relative `Location` headers, lack timeouts, and `scrape-brands.js` writes error HTML pages as `.png`/`.jpg`. `update-brands.sh` uses predictable `/tmp/*.json` files (CWE-377) and silently downgrades newer `brand-config.json` v2.0.0 configs. `copy-www.js` copies `_shared`, `_brands`, docs, `.github`, and `firebase` into `www/`. |

---

### D. Low Findings

| ID | File & Line(s) | Finding | Details |
|---|---|---|---|
| **L-01** | `_shared/index.html:2753-2754` | Clicking `#login-hdr-btn` opens both modal AND admin panel | Overlaps `#auth-modal` and `#availability-admin-panel` simultaneously. Also `applyBrandLabels` strips emojis from header buttons. |
| **L-02** | `_shared/index.html:1966-1977` | `Escape` always resets camera even when closing a modal | Pressing Escape inside lightbox/floorplan/details unexpectedly calls `U.reset()` and flies away. |
| **L-03** | `_shared/index.html:1906-1907,1953-1962` | Identical fullscreen icon & duplicate `onclick` bindings | `isFs ? '⛶' : '⛶'` never changes icon. `fp-fs` and `pano-fs` handlers assigned twice. |
| **L-04** | `_shared/index.html:2050` | Double unit suffix `1,200m²m²` on Temer | Appends `'m²'` unconditionally even when `pd.lotSize` already contains `'m²'`. |
| **L-05** | `_shared/index.html:907` | Missing `Unavailable` option in status filter `#fS` | Admin panel allows setting `Unavailable`, but search filter only lists `Available`, `Reserved`, `Sold`. |
| **L-06** | `_shared/index.html:2729-2733` | Video URLs preloaded via `new Image()` | `AL.imgs()` fetches `mainsowreel.mp4` into an `<img>` element, failing with decode error. |
| **L-07** | `_shared/index.html:1779-1785` | Lightbox doesn't pause video on switch, wrong download name, `openCustom` clobbers `orig` | Switching slides leaves detached video playing briefly; download hardcodes `'image'`. |
| **L-08** | `_shared/index.html:423,526-527,592` + `_shared/contact-integration.js:569` | Hardcoded legacy Temer green box-shadows | `rgba(124,179,66,...)` / `rgba(132,164,65,.3)` clash with crimson, blue, and navy brands. |
| **L-09** | `_shared/index.html:4,17-22` + `index.html:8` | Viewport accessibility & favicon MIME type | `maximum-scale=1.0, user-scalable=no` blocks pinch-zoom for accessibility; `favicon.ico` declared as `image/png`. |
| **L-10** | `_shared/index.html:2225-2390,3296-3309` + `_shared/sw.js:29,582` | Dead code & duplicate inline scripts | 140-line unused `Gestures` touch code (using nonexistent `azimuthAngle`/`polarAngle` setters), duplicate `updateOnlineStatus()` script at bottom, unused `CONFIG.CACHE_TTL_CDN` & `cacheModelViaIndexedDB` in `sw.js`, dead `<script>` inside `innerHTML` in `availability-system.js:1212`. |
| **L-11** | `_shared/sw.js:315,509-515` + `_shared/offline.html:93-106` | Minor SW & offline page bugs | `.hdr` served with `model/gltf-binary` Content-Type; `206` partial responses increment `cached` counter without caching; `offline.html` lacks `'caches' in window` check and ignores brand theme colors. |
| **L-12** | `_shared/availability-system.js:29,88-92,198,1517` + `scripts/init-availability.js:112` | Deprecated `.substr()`, swallowed errors, wasted `_prevState`, unescaped CSS selector | `Utils.error` is a no-op hiding failures; `_prevState` double-clones state without ever being read; `querySelector('[data-unit=...]')` lacks escaping. |
| **L-13** | `MEDIA-FIX-GUIDE.md`, `_brands/demahope/2026-03-18_10-01.jpg`, `.gitignore` | Repository hygiene & contradictory `.gitignore` | Empty 0-byte `MEDIA-FIX-GUIDE.md`; duplicate 294 KB screenshot identical to `hero.jpg`; `.gitignore` ignores `/gift/` etc. *after* `!gift/model/*.glb` (negation never works once parent dir is ignored) while lacking `serviceAccountKey.json` and `temp-scrapes/`. |
| **L-14** | `MOBILE-GUIDE.md`, `BUILD.md`, `ARCHITECTURE.md`, `README.md`, `MULTI-BRAND.md`, `firebase/README.md` | Stale / inaccurate documentation | Personal path `/home/gh/Downloads/New folder` in `MOBILE-GUIDE.md:57`; single-brand `temerlogo.png`/`www/` references; `BUILD.md` `com.temer.virtour` vs `com.hosea.virtour`; `ARCHITECTURE.md:332` false claim `"works without JS"`; `README.md` lists only 2 of 6 brands. |

---

## 4. Phased Remediation Plan

| Phase | Scope | Key Deliverables | Verification |
|---|---|---|---|
| **Phase 1** | Security & Portal Foundation | Fix `firebase/firebase-rules.json`, `_shared/firebase-config.js`, root `index.html`, `brands.json` | JSON validation, rule checks, XSS tests |
| **Phase 2** | Shared Core Modules | Fix `_shared/availability-system.js`, `_shared/contact-integration.js`, `_shared/sw.js`, `_shared/offline.html` | `node --check`, unit tests for state/auth/contact/XSS |
| **Phase 3** | 3D Tour Viewer (`_shared/index.html`) | Fix `dCam`/`fpR` crashes, `/draco/` path, skybox `far`, shadows, cloud geometry, intro blocker, `BRAND_READY` sync, memory leaks, XSS, CSS media queries, contrast, PWA reload | JS syntax check on extracted `<script>` blocks, static audit |
| **Phase 4** | Brand Data, Icons & Output Sync | Fix broken `tour-data.json` refs (`ayat`, `temer`), populate `demahope`/`metropolitan` galleries & `temer` hotspots, align all `manifest.json` & missing `ui`/`seo`/`messages`, resize oversized `temer`/root icons, remove 0-byte `MEDIA-FIX-GUIDE.md` & duplicate jpg, sync `_shared` + configs into all 6 brand dirs, generate `sw-manifest.json` for all 6 brands (keeping `.glb`/`.mp4` untouched) | Asset integrity scanner across all 6 brands |
| **Phase 5** | Scripts, CI/CD, Electron & Docs | Harden `build-brand.sh` (preserve GLBs + validate name), fix `deploy-github-pages.sh`, `scaffold-brand.sh`, `generate-tour-data.js`, `init-availability.js`, `copy-www.js`, `optimize-*.sh`, `fix-brand-symlinks.sh`, `generate-sw-manifest.py`, `download-media.js`, `scrape-brands.js`, `generate-icons.py`, `update-brands.sh`, `electron/main.js`, `package.json`, `.github/workflows/*`, `.gitignore`, and markdown docs | `bash -n`, `py_compile`, `node --check`, dry-run checks |
| **Phase 6** | Verification Suite & Final Report | Add `scripts/validate-project.js` and `tests/core.test.js` (`node:test`), run full suite + HTTP smoke test across root & all 6 brands, update remediation tracker below | All tests passing, HTTP 200 across all brands |

### Explicitly Deferred / Architectural Notes (Binary Assets)
- **Identical `.glb` & `.mp4` deduplication across brands:** Replacing duplicate 25 MB GLBs or 1.8 MB MP4s across the 6 standalone brand folders would rewrite >200 MB of git history/diff and break standalone single-folder brand deployment (and requires real brand-specific 3D models from the design team). Documented for future CDN/LFS migration.
- **`_shared/draco/draco_wasm_wrapper.js`:** Not present in repo (current GLBs do not use Draco compression — `building.glb` is uncompressed and `3d-floor-plan/*.glb` use `meshopt`). Loader defaults to `type: 'js'` decoder config as an offline fallback alongside `draco_decoder.js` until `draco_wasm_wrapper.js` is vendored.
- **Unique per-brand 3D models, unit pricing & official `ayat` PNG logo:** Requires client-provided real estate assets (though `ayat-logo.png` WEBP renders in all modern browsers and is documented; `temer`/root oversized PNG icons are resized cleanly).

---

## 5. Remediation Status Tracker

*Updated automatically as each phase completes.*

- [ ] Phase 1: Security & Portal Foundation
- [ ] Phase 2: Shared Core Modules
- [ ] Phase 3: 3D Tour Viewer (`_shared/index.html`)
- [ ] Phase 4: Brand Data, Icons & Output Sync
- [ ] Phase 5: Scripts, CI/CD, Electron & Docs
- [ ] Phase 6: Automated Validation, Tests & HTTP Smoke Verification
