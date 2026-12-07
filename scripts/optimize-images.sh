#!/usr/bin/env bash
# Media Optimization Script for GitHub Pages
# Optimizes PNG, JPG, and WEBP images for web delivery without risking format errors or size regressions.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"

TOTAL_SAVED=0
TOTAL_ORIGINAL=0
PROCESSED=0

echo "=========================================="
echo "  Image Optimization for GitHub Pages"
echo "=========================================="
echo "Project directory: $PROJECT_DIR"
echo ""

get_size() {
  stat -c%s "$1" 2>/dev/null || stat -f%z "$1" 2>/dev/null || echo 0
}

format_size() {
  awk -v s="$1" 'BEGIN {
    if (s >= 1048576) printf "%.2fMB", s/1048576;
    else if (s >= 1024) printf "%.2fKB", s/1024;
    else printf "%dB", s;
  }'
}

TMP_FILES=()
cleanup() {
  for tf in "${TMP_FILES[@]:-}"; do
    [ -n "$tf" ] && rm -f "$tf"
  done
}
trap cleanup EXIT

# Optimize PNG files
if command -v optipng &>/dev/null || command -v pngquant &>/dev/null; then
  echo "Optimizing PNG files..."
  while IFS= read -r -d '' file; do
    original=$(get_size "$file")
    if command -v optipng &>/dev/null; then
      optipng -quiet -o2 "$file" 2>/dev/null || true
    fi
    if command -v pngquant &>/dev/null; then
      pngquant --quality=65-80 --skip-if-larger --force --ext .png "$file" 2>/dev/null || true
    fi
    optimized=$(get_size "$file")
    saved=$((original - optimized))
    [ "$saved" -gt 0 ] && TOTAL_SAVED=$((TOTAL_SAVED + saved))
    TOTAL_ORIGINAL=$((TOTAL_ORIGINAL + original))
    PROCESSED=$((PROCESSED + 1))
  done < <(find "$PROJECT_DIR" \( -path "*/.git" -o -path "*/node_modules" -o -path "*/android" -o -path "*/ios" \) -prune -o -type f -name "*.png" -print0)
else
  echo "Skipping PNG optimization (neither optipng nor pngquant installed)."
fi

# Optimize JPG/JPEG files (use proper .jpg extension for ffmpeg)
if command -v ffmpeg &>/dev/null; then
  echo "Optimizing JPG/JPEG files..."
  while IFS= read -r -d '' file; do
    original=$(get_size "$file")
    tmp_file="${file%.*}.opt-tmp.jpg"
    TMP_FILES+=("$tmp_file")
    if ffmpeg -y -loglevel error -i "$file" -q:v 4 "$tmp_file"; then
      optimized=$(get_size "$tmp_file")
      if [ "$optimized" -gt 0 ] && [ "$optimized" -lt "$original" ]; then
        mv "$tmp_file" "$file"
        TOTAL_SAVED=$((TOTAL_SAVED + original - optimized))
      else
        rm -f "$tmp_file"
      fi
    else
      rm -f "$tmp_file"
    fi
    TOTAL_ORIGINAL=$((TOTAL_ORIGINAL + original))
    PROCESSED=$((PROCESSED + 1))
  done < <(find "$PROJECT_DIR" \( -path "*/.git" -o -path "*/node_modules" -o -path "*/android" -o -path "*/ios" \) -prune -o -type f \( -name "*.jpg" -o -name "*.jpeg" \) -print0)
else
  echo "Skipping JPG optimization (ffmpeg not installed)."
fi

# Optimize WEBP files
if command -v cwebp &>/dev/null; then
  echo "Optimizing WEBP files..."
  while IFS= read -r -d '' file; do
    original=$(get_size "$file")
    tmp_file="${file%.*}.opt-tmp.webp"
    TMP_FILES+=("$tmp_file")
    if cwebp -quiet -q 75 -m 4 -mt "$file" -o "$tmp_file"; then
      optimized=$(get_size "$tmp_file")
      if [ "$optimized" -gt 0 ] && [ "$optimized" -lt "$original" ]; then
        mv "$tmp_file" "$file"
        TOTAL_SAVED=$((TOTAL_SAVED + original - optimized))
      else
        rm -f "$tmp_file"
      fi
    else
      rm -f "$tmp_file"
    fi
    TOTAL_ORIGINAL=$((TOTAL_ORIGINAL + original))
    PROCESSED=$((PROCESSED + 1))
  done < <(find "$PROJECT_DIR" \( -path "*/.git" -o -path "*/node_modules" -o -path "*/android" -o -path "*/ios" \) -prune -o -type f -name "*.webp" -print0)
else
  echo "Skipping WEBP optimization (cwebp not installed)."
fi

echo ""
echo "=========================================="
echo "  Optimization Complete!"
echo "  Files processed: $PROCESSED"
echo "  Original size:   $(format_size "$TOTAL_ORIGINAL")"
echo "  Space saved:     $(format_size "$TOTAL_SAVED")"
if [ "$TOTAL_ORIGINAL" -gt 0 ]; then
  PERCENT=$(awk -v saved="$TOTAL_SAVED" -v orig="$TOTAL_ORIGINAL" 'BEGIN { printf "%.1f", (saved * 100) / orig }')
  echo "  Reduction:       ${PERCENT}%"
fi
echo "=========================================="
