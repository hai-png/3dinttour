#!/usr/bin/env python3
"""Generate favicons and PWA icons (192x192, 512x512, multi-size .ico) from brand logos.

Supports Pillow (PIL) with automatic fallback to ImageMagick `convert`.

Usage:
    python3 generate-icons.py [brand1 brand2 ...]
"""
import json
import os
import shutil
import subprocess
import sys

try:
    from PIL import Image
    HAS_PIL = True
except ImportError:
    HAS_PIL = False

CONVERT_BIN = shutil.which('convert') or shutil.which('magick')


def generate_with_pil(logo_path, out_dir):
    logo = Image.open(logo_path).convert('RGBA')
    bbox = logo.getbbox()
    trimmed = logo.crop(bbox) if bbox else logo
    side = max(trimmed.width, trimmed.height)
    canvas = Image.new('RGBA', (side, side), (0, 0, 0, 0))
    canvas.paste(trimmed, ((side - trimmed.width) // 2, (side - trimmed.height) // 2))

    for name, size in [('icon-192.png', 192), ('icon-512.png', 512)]:
        canvas.resize((size, size), Image.LANCZOS).save(os.path.join(out_dir, name), 'PNG')
        print(f"  + {name} ({size}x{size})")

    canvas.save(
        os.path.join(out_dir, 'favicon.ico'),
        'ICO',
        sizes=[(16, 16), (32, 32), (48, 48)],
    )
    print("  + favicon.ico (16/32/48)")


def generate_with_imagemagick(logo_path, out_dir):
    for name, size in [('icon-192.png', 192), ('icon-512.png', 512)]:
        out = os.path.join(out_dir, name)
        subprocess.run(
            [
                CONVERT_BIN, logo_path,
                '-background', 'none', '-gravity', 'center',
                '-resize', f'{size}x{size}', '-extent', f'{size}x{size}',
                '-strip', f'PNG32:{out}',
            ],
            check=True,
        )
        print(f"  + {name} ({size}x{size})")

    ico_out = os.path.join(out_dir, 'favicon.ico')
    subprocess.run(
        [
            CONVERT_BIN, logo_path,
            '-background', 'none', '-gravity', 'center',
            '-define', 'icon:auto-resize=48,32,16',
            '-strip', f'ICO:{ico_out}',
        ],
        check=True,
    )
    print("  + favicon.ico (16/32/48)")


def generate_from_logo(base, brand):
    brand_dir = os.path.join(base, '_brands', brand)
    cfg_path = os.path.join(brand_dir, 'brand-config.json')
    if not os.path.isfile(cfg_path):
        print(f"  ! Config not found: {cfg_path}")
        return
    with open(cfg_path, encoding='utf-8') as f:
        cfg = json.load(f)
    logo_rel = cfg.get('brand', {}).get('logo', '')
    logo_path = os.path.join(brand_dir, logo_rel)
    if not os.path.isfile(logo_path):
        print(f"  ! Logo not found: {logo_path}")
        return

    print(f"  Source: {logo_rel} ({os.path.getsize(logo_path) / 1024:.1f} KB)")
    if HAS_PIL:
        generate_with_pil(logo_path, brand_dir)
    elif CONVERT_BIN:
        generate_with_imagemagick(logo_path, brand_dir)
    else:
        print("  ! Neither Pillow (PIL) nor ImageMagick (convert) is installed.", file=sys.stderr)
        sys.exit(1)


def main():
    base = os.path.dirname(os.path.abspath(__file__))
    brands_root = os.path.join(base, '_brands')
    if len(sys.argv) > 1:
        brands = sys.argv[1:]
    else:
        brands = sorted(
            d for d in os.listdir(brands_root)
            if os.path.isdir(os.path.join(brands_root, d))
        )
    for brand in brands:
        print(f"=== {brand} ===")
        generate_from_logo(base, brand)


if __name__ == '__main__':
    main()
