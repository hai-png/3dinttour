#!/usr/bin/env bash
#
# build-brand.sh — Build or sync a branded instance of the 3D tour app
#
# Usage:
#   ./scripts/build-brand.sh <brand-name> [--clean]
#
# Directory layout:
#   _shared/            ← Source of truth for app code
#   _brands/<brand>/    ← Brand-specific config + media
#   <brand>/            ← Output: complete standalone PWA
#
# Safety guarantees:
#   - Validates <brand-name> against ^[a-z0-9][a-z0-9-]*$ (prevents path traversal).
#   - Preserves existing 3D model folders (<brand>/model, <brand>/3d-floor-plan)
#     whenever _brands/<brand> symlinks back to them or omits them, so unbacked-up
#     .glb files are never deleted.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(dirname "$SCRIPT_DIR")"
SHARED_DIR="$ROOT_DIR/_shared"
BRANDS_DIR="$ROOT_DIR/_brands"
BRAND_NAME="${1:-}"
FLAG="${2:-}"

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; CYAN='\033[0;36m'; NC='\033[0m'
info()  { echo -e "${CYAN}[build-brand]${NC} $*"; }
ok()    { echo -e "${GREEN}[build-brand]${NC} ✓ $*"; }
warn()  { echo -e "${YELLOW}[build-brand]${NC} ⚠ $*"; }
err()   { echo -e "${RED}[build-brand]${NC} ✗ $*" >&2; exit 1; }

if [ -z "$BRAND_NAME" ]; then
  echo ""
  echo "  Build a branded instance of the 3D tour app"
  echo ""
  echo "  Usage:  ./scripts/build-brand.sh <brand-name> [--clean]"
  echo ""
  echo "  Available brands:"
  if [ -d "$BRANDS_DIR" ]; then
    for d in "$BRANDS_DIR"/*/; do
      [ -d "$d" ] && echo "    - $(basename "$d")"
    done
  else
    echo "    (none yet — create one in _brands/)"
  fi
  echo ""
  exit 1
fi

# Strict slug validation to prevent path traversal or accidental wipes of repo folders
if [[ ! "$BRAND_NAME" =~ ^[a-z0-9][a-z0-9-]*$ ]]; then
  err "Invalid brand name '$BRAND_NAME'. Must match ^[a-z0-9][a-z0-9-]*$ (lowercase letters, digits, hyphens)."
fi

case "$BRAND_NAME" in
  scripts|electron|firebase|tests|dist|build|www|deploy|node_modules)
    err "Refusing to use reserved directory name '$BRAND_NAME' as a brand output."
    ;;
esac

BRAND_SRC="$BRANDS_DIR/$BRAND_NAME"
BRAND_OUT="$ROOT_DIR/$BRAND_NAME"

[ -d "$SHARED_DIR" ] || err "Shared directory not found: $SHARED_DIR"
[ -d "$BRAND_SRC" ]  || err "Brand source not found: $BRAND_SRC (create it in _brands/$BRAND_NAME)"

resolve_real() {
  python3 -c 'import os, sys; print(os.path.realpath(sys.argv[1]))' "$1"
}

same_path() {
  [ -e "$1" ] && [ -e "$2" ] && [ "$(resolve_real "$1")" = "$(resolve_real "$2")" ]
}

# ─── Step 1: Prepare output directory (preserving unbacked-up GLBs) ─
mkdir -p "$BRAND_OUT"

if [ "$FLAG" = "--clean" ]; then
  info "Cleaning non-model files in: $BRAND_OUT (preserving model/ and 3d-floor-plan/)"
  for entry in "$BRAND_OUT"/*; do
    [ -e "$entry" ] || continue
    base="$(basename "$entry")"
    if [ "$base" = "model" ] || [ "$base" = "3d-floor-plan" ]; then
      continue
    fi
    rm -rf "$entry"
  done
fi

# ─── Step 2: Copy shared app files ─────────────────────────────────
info "Syncing shared app files…"
SHARED_FILES=(
  "index.html"
  "sw.js"
  "availability-system.js"
  "contact-integration.js"
  "firebase-config.js"
  "offline.html"
  "draco"
)

for f in "${SHARED_FILES[@]}"; do
  src="$SHARED_DIR/$f"
  dst="$BRAND_OUT/$f"
  if [ -e "$src" ]; then
    if [ -d "$src" ]; then
      mkdir -p "$dst"
      cp -Lr "$src"/. "$dst"/
    else
      cp -L "$src" "$dst"
    fi
    ok "  $f"
  else
    warn "  $f (not found in _shared/, skipping)"
  fi
done

# ─── Step 3: Copy brand-specific files (safe against self-copy) ────
info "Syncing brand assets from: $BRAND_SRC"
BRAND_FILES=(
  "brand-config.json"
  "manifest.json"
  "tour-data.json"
  "icon-192.png"
  "icon-512.png"
  "favicon.ico"
  "icon.svg"
  "project"
  "model"
  "unit-image-video"
  "panorama"
  "3d-floor-plan"
  "2d-floor-plan"
  "hdr"
)

for f in "${BRAND_FILES[@]}"; do
  src="$BRAND_SRC/$f"
  dst="$BRAND_OUT/$f"
  if [ ! -e "$src" ]; then
    if [ -e "$dst" ] && { [ "$f" = "model" ] || [ "$f" = "3d-floor-plan" ]; }; then
      ok "  $f (preserved existing output binaries)"
    else
      warn "  $f (not found in source, skipping)"
    fi
    continue
  fi

  if same_path "$src" "$dst"; then
    ok "  $f (already resolves to output path, preserved)"
    continue
  fi

  if [ -d "$src" ]; then
    mkdir -p "$dst"
    cp -Lr "$src"/. "$dst"/
  else
    cp -L "$src" "$dst"
  fi
  ok "  $f"
done

# ─── Step 4: Validate required files ──────────────────────────────
REQUIRED=(
  "$BRAND_OUT/brand-config.json"
  "$BRAND_OUT/manifest.json"
  "$BRAND_OUT/tour-data.json"
  "$BRAND_OUT/index.html"
  "$BRAND_OUT/sw.js"
  "$BRAND_OUT/firebase-config.js"
  "$BRAND_OUT/availability-system.js"
  "$BRAND_OUT/contact-integration.js"
  "$BRAND_OUT/offline.html"
)

for f in "${REQUIRED[@]}"; do
  [ -f "$f" ] || err "Required file missing: $f"
done

ok "All required files present"

# ─── Step 5: Verify JSON configs safely via sys.argv ───────────────
if command -v python3 &>/dev/null; then
  for jf in brand-config.json manifest.json tour-data.json; do
    python3 -c 'import json, sys; json.load(open(sys.argv[1], encoding="utf-8"))' "$BRAND_OUT/$jf" \
      || err "$jf is not valid JSON"
  done
  ok "JSON validation passed"
fi

# ─── Step 6: Generate sw-manifest.json (scan media folders) ────────
if command -v python3 &>/dev/null; then
  info "Generating sw-manifest.json…"
  python3 "$SCRIPT_DIR/generate-sw-manifest.py" "$BRAND_OUT"
  ok "sw-manifest.json generated"
else
  warn "python3 not found — skipping sw-manifest.json generation"
fi

# ─── Step 7: Report ────────────────────────────────────────────────
echo ""
info "Brand '$BRAND_NAME' built successfully!"
info "Output: $BRAND_OUT"
info "Serve locally:  cd \"$ROOT_DIR\" && python3 -m http.server 8080"
info "Open in browser: http://localhost:8080/$BRAND_NAME/"
echo ""
