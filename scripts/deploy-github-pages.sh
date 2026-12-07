#!/usr/bin/env bash
# GitHub Pages Build and Deploy Script
# Prepares and deploys the multi-brand portal and all brand PWAs to GitHub Pages.
#
# Usage:
#   ./scripts/deploy-github-pages.sh [--skip-optimize] [--dry-run]

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
BUILD_DIR="$PROJECT_DIR/build"
GITHUB_REPO="${GITHUB_REPO:-git@github.com:hai-png/3dinttour.git}"
BRANCH="${DEPLOY_BRANCH:-gh-pages}"
SKIP_OPTIMIZE=false
DRY_RUN=false

for arg in "$@"; do
  case "$arg" in
    --skip-optimize) SKIP_OPTIMIZE=true ;;
    --dry-run)       DRY_RUN=true ;;
    *)
      echo "Unknown option: $arg" >&2
      echo "Usage: $0 [--skip-optimize] [--dry-run]" >&2
      exit 1
      ;;
  esac
done

echo "=========================================="
echo "  GitHub Pages Build & Deploy"
echo "=========================================="
echo "  Project: $PROJECT_DIR"
echo "  Repo:    $GITHUB_REPO"
echo "  Branch:  $BRANCH"
echo "  Dry run: $DRY_RUN"
echo "=========================================="
echo ""

# Step 1: Optional media optimization
if [ "$SKIP_OPTIMIZE" = false ]; then
  echo "Step 1: Optimizing media files..."
  bash "$SCRIPT_DIR/optimize-images.sh" || echo "Warning: image optimization skipped or incomplete"
else
  echo "Step 1: Skipping media optimization (--skip-optimize)"
fi
echo ""

# Step 2: Validate project configs & assets if Node is available
if command -v node &>/dev/null && [ -f "$SCRIPT_DIR/validate-project.js" ]; then
  echo "Step 2: Running project validation..."
  node "$SCRIPT_DIR/validate-project.js"
  echo ""
fi

# Step 3: Create clean build directory (only public portal + brand PWAs)
echo "Step 3: Creating build directory..."
rm -rf "$BUILD_DIR"
mkdir -p "$BUILD_DIR"
touch "$BUILD_DIR/.nojekyll"

cp "$PROJECT_DIR/index.html" "$BUILD_DIR/"
cp "$PROJECT_DIR/brands.json" "$BUILD_DIR/"
[ -f "$PROJECT_DIR/favicon.ico" ] && cp "$PROJECT_DIR/favicon.ico" "$BUILD_DIR/"

# Dynamically read brand IDs from brands.json
echo "  Copying brand folders..."
BRAND_IDS=()
while IFS= read -r bid; do
  [ -n "$bid" ] && BRAND_IDS+=("$bid")
done < <(python3 -c 'import json, sys; print("\n".join(b["id"] for b in json.load(open(sys.argv[1], encoding="utf-8")).get("brands", [])))' "$PROJECT_DIR/brands.json")

for brand in "${BRAND_IDS[@]}"; do
  if [[ ! "$brand" =~ ^[a-z0-9][a-z0-9-]*$ ]]; then
    echo "  Skipping invalid brand id: $brand" >&2
    continue
  fi
  if [ -d "$PROJECT_DIR/$brand" ]; then
    cp -r "$PROJECT_DIR/$brand" "$BUILD_DIR/$brand"
    python3 "$SCRIPT_DIR/generate-sw-manifest.py" "$BUILD_DIR/$brand" >/dev/null
    echo "    - $brand (with sw-manifest.json)"
  fi
done

echo ""
if [ "$DRY_RUN" = true ]; then
  echo "Dry run complete. Build artifact staged at: $BUILD_DIR"
  exit 0
fi

# Step 4: Initialize git repo in build directory and push
echo "Step 4: Preparing git repository..."
cd "$BUILD_DIR"
git init
git config user.name "${GIT_AUTHOR_NAME:-GitHub Pages Deploy Bot}"
git config user.email "${GIT_AUTHOR_EMAIL:-actions@github.com}"
git add -A

if git diff --staged --quiet; then
  echo "  No changes to deploy."
  exit 0
fi

TIMESTAMP="$(date -u +"%Y-%m-%d %H:%M:%S UTC")"
git commit -m "Deploy to GitHub Pages - $TIMESTAMP"

echo ""
echo "Step 5: Deploying to GitHub ($GITHUB_REPO -> $BRANCH)..."
if git remote get-url origin &>/dev/null; then
  git remote set-url origin "$GITHUB_REPO"
else
  git remote add origin "$GITHUB_REPO"
fi

git push -f origin "HEAD:$BRANCH"

echo ""
echo "=========================================="
echo "  Deployment Complete!"
echo "  https://hai-png.github.io/3dinttour/"
echo "=========================================="
