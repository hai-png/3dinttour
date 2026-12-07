#!/usr/bin/env bash
# Video Optimization Script for GitHub Pages
# Optimizes MP4 videos for web delivery; keeps originals unless output is strictly smaller.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"

if ! command -v ffmpeg &>/dev/null; then
  echo "Error: ffmpeg is required for video optimization." >&2
  exit 1
fi

TOTAL_SAVED=0
TOTAL_ORIGINAL=0
PROCESSED=0

echo "=========================================="
echo "  Video Optimization for GitHub Pages"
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

CURRENT_TMP=""
trap '[ -n "$CURRENT_TMP" ] && rm -f "$CURRENT_TMP"' EXIT

echo "Optimizing MP4 video files..."
while IFS= read -r -d '' file; do
  original=$(get_size "$file")
  filename=$(basename "$file")
  echo -n "  Processing: $filename... "

  # Keep .mp4 extension so ffmpeg chooses the MP4 muxer cleanly
  tmp_file="${file%.*}.opt-tmp.mp4"
  CURRENT_TMP="$tmp_file"

  if ffmpeg -y -loglevel error \
      -i "$file" \
      -c:v libx264 \
      -crf 23 \
      -preset medium \
      -vf "scale='min(1280,iw)':'min(720,ih)':force_original_aspect_ratio=decrease" \
      -c:a aac -b:a 128k \
      -movflags +faststart \
      "$tmp_file"; then
    optimized=$(get_size "$tmp_file")
    if [ "$optimized" -gt 0 ] && [ "$optimized" -lt "$original" ]; then
      mv "$tmp_file" "$file"
      TOTAL_SAVED=$((TOTAL_SAVED + original - optimized))
      echo "saved $(format_size $((original - optimized))) (now $(format_size "$optimized"))"
    else
      rm -f "$tmp_file"
      echo "kept original ($(format_size "$original"))"
    fi
  else
    rm -f "$tmp_file"
    echo "failed (kept original)"
  fi
  CURRENT_TMP=""

  TOTAL_ORIGINAL=$((TOTAL_ORIGINAL + original))
  PROCESSED=$((PROCESSED + 1))
done < <(find "$PROJECT_DIR" \( -path "*/.git" -o -path "*/node_modules" -o -path "*/android" -o -path "*/ios" \) -prune -o -type f -name "*.mp4" -print0)

echo ""
echo "=========================================="
echo "  Video Optimization Complete!"
echo "  Files processed: $PROCESSED"
echo "  Original size:   $(format_size "$TOTAL_ORIGINAL")"
echo "  Space saved:     $(format_size "$TOTAL_SAVED")"
if [ "$TOTAL_ORIGINAL" -gt 0 ]; then
  PERCENT=$(awk -v saved="$TOTAL_SAVED" -v orig="$TOTAL_ORIGINAL" 'BEGIN { printf "%.1f", (saved * 100) / orig }')
  echo "  Reduction:       ${PERCENT}%"
fi
echo "=========================================="
