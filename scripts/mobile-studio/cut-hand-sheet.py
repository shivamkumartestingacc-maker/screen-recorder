"""Cuts the hand illustration sheet into the sprites Mobile Studio rigs.

    python3 scripts/mobile-studio/cut-hand-sheet.py

Input: scripts/mobile-studio/hand-sheet.webp (1254x1254, transparent background), laid out as:
the holding hand around a magenta phone (top left), and the pointing hand (bottom left).
Output: src/components/mobile-studio/sprites/*.png and rig.json, all coordinates in sheet pixels.
"""
import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage

ROOT = Path(__file__).resolve().parents[2]
SHEET = ROOT / "scripts/mobile-studio/hand-sheet.webp"
OUT = ROOT / "src/components/mobile-studio/sprites"

im = np.asarray(Image.open(SHEET).convert("RGBA")).astype(np.int32)
H, W = im.shape[:2]
r, g, b, a = im[..., 0], im[..., 1], im[..., 2], im[..., 3]
yy, xx = np.mgrid[0:H, 0:W]

# Skin is warm (red > green > blue); the phone frame and the magenta screen are not.
# Edge pixels blended with the magenta screen have more blue than green: drop them too.
skin = (a > 24) & (r - b > 35) & (r >= g) & (r > 90) & (b <= g + 4)
solid = ndimage.binary_opening(a > 128, iterations=1)
labels, _ = ndimage.label(solid)


def component_at(x, y):
    """Pixels of the sheet piece containing (x, y), grown by 2px to keep its soft edge."""
    piece = labels == labels[y, x]
    return ndimage.binary_dilation(piece, iterations=2)


# Holding hand: the top-left block of the sheet.
hero = skin & component_at(600, 700)
SCREEN = [139, 39, 401, 609]  # magenta rectangle = phone screen (x0, y0, x1, y1)

# Its thumb, removed from the static layers and rebuilt from two moving pieces.
thumb = hero & (yy < 402) & (xx > 392) & (xx < 560)
fingers = hero & (xx < 142)  # fingertips over the phone's left edge: pinned to the phone
back = hero & ~thumb & ~fingers  # palm and wrist: behind the phone
# Each moving piece reaches past its joint into the piece below, fading out, so a rotated joint
# blends instead of showing a cut.
column = hero & (xx > 392) & (xx < 560)
BASE = (464, 400)
JOINT = (441, 300)
distal = column & (yy < 334)
# The base piece is the thumb above the palm plus a small disc of palm round its pivot, so
# rotating it does not swing a slab of palm through the air.
near_base = (xx - BASE[0]) ** 2 + (yy - BASE[1]) ** 2 < 58**2
proximal = column & (yy >= 290) & ((yy < 402) | near_base)

# Pointing hand: the bottom-left block; its thumb is cut out to open and close for pinches.
pointer = skin & component_at(300, 1150)
poly = [(52, 905), (128, 890), (190, 1000), (188, 1080), (120, 1092), (60, 990)]
mask = Image.new("L", (W, H), 0)
ImageDraw.Draw(mask).polygon(poly, fill=255)
p_thumb = pointer & (np.asarray(mask) > 0)
p_body = pointer & ~p_thumb


def save(name, sel, pad=2, fade=None, radial=None):
    ys, xs = np.where(sel)
    x0, y0, x1, y1 = xs.min() - pad, ys.min() - pad, xs.max() + 1 + pad, ys.max() + 1 + pad
    rgba = im.copy()
    alpha = np.where(sel, a, 0).astype(np.float64)
    if fade:
        f0, f1 = fade
        alpha *= np.clip((f1 - yy) / (f1 - f0), 0, 1) ** 1.5
    if radial:
        (cx, cy), r0, r1, below = radial
        dist = np.hypot(xx - cx, yy - cy)
        alpha *= np.where(yy > below, np.clip((r1 - dist) / (r1 - r0), 0, 1), 1)
    rgba[..., 3] = alpha
    Image.fromarray(rgba[y0:y1, x0:x1].astype(np.uint8), "RGBA").save(OUT / f"{name}.png", optimize=True)
    return {"x": int(x0), "y": int(y0), "w": int(x1 - x0), "h": int(y1 - y0)}


def colour_at(x, y, rad=6):
    sel = skin[y - rad : y + rad, x - rad : x + rad]
    px = im[y - rad : y + rad, x - rad : x + rad][sel]
    return "#%02x%02x%02x" % tuple(int(v) for v in px[:, :3].mean(0))


rig = {
    "sheet": [W, H],
    "screen": SCREEN,
    "holder": {
        "back": save("holder-back", back),
        "fingers": save("holder-fingers", fingers),
        "proximal": save("thumb-proximal", proximal, radial=(BASE, 30, 58, 402)),
        "distal": save("thumb-distal", distal, fade=(302, 334)),
        # Joint centres and the fingertip contact point, in sheet pixels.
        "base": list(BASE),
        "joint": list(JOINT),
        "tip": [424, 243],
        "baseRadius": 52,
        "jointRadius": 36,
        "baseColour": colour_at(464, 412),
        "jointColour": colour_at(441, 300),
    },
    "pointer": {
        "body": save("pointer-body", p_body),
        "thumb": save("pointer-thumb", p_thumb),
        "tip": [158, 790],
        "thumbBase": [165, 1050],
        "thumbTip": [84, 935],
        "jointRadius": 34,
        "jointColour": colour_at(160, 1040),
    },
}
(OUT / "rig.json").write_text(json.dumps(rig, indent=2) + "\n")
print(json.dumps(rig, indent=1))
