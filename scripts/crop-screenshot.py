#!/usr/bin/env python3
"""Crop the iCloud Mail Settings sheet out of a full-window capture.

The README screenshots are made this way, so nothing outside the Settings
sheet (inbox, folders, your account, browser chrome) can end up in the repo.

Usage: scripts/crop-screenshot.py [--box L,T,R,B] [--radius N] SRC DEST

  SRC    A full-window capture: ⌘⇧4, then Space, then ⌥-click the browser
         window (⌥ leaves out the window shadow). Keep it outside the repo.
  DEST   The cropped PNG, e.g. docs/images/filter-export-dark.png.

The crop includes the sheet's 2px border, repainted in one solid colour
because the real border lets the page behind it show through. The rounded
corners are made transparent. If pngquant is on PATH, DEST is then compressed with it, which
also strips metadata.

The default --box fits a 3680×2392 capture (the window size used for the
current screenshots). For another window size, measure the sheet's outer
border in pixels and pass --box. The script refuses to guess. To redo an
image that's already cropped, pass --box 0,0,WIDTH,HEIGHT.

Requires Pillow (pip install pillow).
"""
import argparse
import shutil
import subprocess
import sys

from PIL import Image, ImageDraw

DEFAULT_SIZE = (3680, 2392)
DEFAULT_BOX = (1028, 680, 2652, 1866)  # left, top, right, bottom (exclusive)
DEFAULT_RADIUS = 23  # outer corner radius in pixels, border included
BORDER = 2  # the sheet's border width in pixels
SUPERSAMPLE = 4  # for a smooth corner edge


def rounded_mask(w, h, radius, inset=0):
    """An antialiased w×h mask: 255 inside a rounded rectangle inset by `inset`."""
    s = SUPERSAMPLE
    mask = Image.new("L", (w * s, h * s), 0)
    ImageDraw.Draw(mask).rounded_rectangle(
        (inset * s, inset * s, (w - inset) * s - 1, (h - inset) * s - 1),
        radius=max(radius, 0) * s, fill=255)
    return mask.resize((w, h), Image.LANCZOS)


def border_color(im, radius):
    """The median colour of the top border's straight part."""
    pixels = [im.getpixel((x, y)) for y in range(BORDER)
              for x in range(radius + 4, im.size[0] - radius - 4)]
    return tuple(sorted(p[i] for p in pixels)[len(pixels) // 2] for i in range(3))


def parse_box(text):
    parts = [int(p) for p in text.split(",")]
    if len(parts) != 4:
        raise argparse.ArgumentTypeError("expected L,T,R,B")
    return tuple(parts)


def main():
    parser = argparse.ArgumentParser(
        description="Crop the iCloud Mail Settings sheet out of a full-window capture.")
    parser.add_argument("src")
    parser.add_argument("dest")
    parser.add_argument("--box", type=parse_box,
                        help="sheet's outer border as L,T,R,B pixels (R and B exclusive)")
    parser.add_argument("--radius", type=int, default=DEFAULT_RADIUS,
                        help=f"corner radius in pixels (default {DEFAULT_RADIUS})")
    args = parser.parse_args()

    im = Image.open(args.src).convert("RGBA").convert("RGB")
    box = args.box
    if box is None:
        if im.size != DEFAULT_SIZE:
            sys.exit(f"{args.src} is {im.size[0]}×{im.size[1]}, but the default box only fits "
                     f"{DEFAULT_SIZE[0]}×{DEFAULT_SIZE[1]} captures. Pass --box L,T,R,B.")
        box = DEFAULT_BOX

    im = im.crop(box)
    w, h = im.size
    outer = rounded_mask(w, h, args.radius)
    inner = rounded_mask(w, h, args.radius - BORDER, inset=BORDER)

    # The sheet's border is slightly see-through, so whatever was behind the
    # sheet shows in it. Repaint it in one solid colour, sampled from the
    # top edge, which has the least behind it.
    color = border_color(im, args.radius)
    solid = Image.new("RGB", (w, h), color)
    im = Image.composite(im, solid, inner)  # interior from the capture, ring solid
    out = im.convert("RGBA")
    out.putalpha(outer)  # corners outside the sheet: transparent, border colour
    # A fresh save keeps none of the capture's metadata. 144 DPI marks it as 2×.
    out.save(args.dest, dpi=(144, 144))
    print(f"{args.dest}: {w}×{h}")

    pngquant = shutil.which("pngquant")
    if pngquant:
        # Exit code 99 means the result wasn't smaller, so the file is left as is.
        result = subprocess.run([pngquant, "--quality=80-95", "--strip", "--skip-if-larger",
                                 "--force", "--ext", ".png", args.dest])
        if result.returncode not in (0, 99):
            sys.exit(f"pngquant failed with exit code {result.returncode}")
    else:
        print("pngquant not found; the PNG is uncompressed.", file=sys.stderr)


if __name__ == "__main__":
    main()
