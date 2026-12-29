#!/usr/bin/env python3
# SPDX-FileCopyrightText: Copyright Logically Magic Inc. <hello@logicallymagic.com>
# SPDX-FileCopyrightText: Copyright Hamid Jahanzad <Hamid@Jahanzad.com>
# SPDX-FileCopyrightText: Copyright Contributors to the Sentin8:Site-Engine
# SPDX-License-Identifier: Apache-2.0

"""Render the 1200x630 light-theme social card from site.json + the logo.

The single generator for the whole site family. Every site ships a
committed `static/img/og-card.png` (the `og:image`/`twitter:image` target,
design/sentin8-websites-design.md §5); this script rebuilds it from the
site's own inventory:

  - `site.json` brand fields: `name`, `domain`, `accent`, `heroEyebrow`
  - `site.json` `ogCard`: `motif`, `descriptor` (two lines), `footer`
  - the logo PNG at `static/img/{vertical}-logo.png` (falling back to the
    vertical's `logo/{vertical}-logo.png`)

Pillow only: no `sharp`, no npm install - the card is rebuildable on any
clone with Python and Pillow (`pip install Pillow`).

Usage, from the site root:  python3 .../scripts/make-og-card.py .
"""

from __future__ import annotations

import json
import math
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont

CARD_W, CARD_H = 1200, 630
SS = 2  # supersampling factor (draw 2x, downscale LANCZOS)

INK = (11, 18, 34)
INK2 = (66, 80, 107)
INK3 = (107, 122, 148)
LINE = (211, 219, 232)
WHITE = (255, 255, 255)

FONT_BOLD_CANDIDATES = (
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
    "/Library/Fonts/Arial Bold.ttf",
)
FONT_REG_CANDIDATES = (
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
    "/Library/Fonts/Arial.ttf",
)

# Panel + motif geometry (card coordinates, before supersampling).
PANEL = (700, 90, 436, 452, 40)  # x, y, w, h, radius
MOTIF_OX, MOTIF_OY = 738, 136  # 360x360 motif box inside the panel


# --------------------------------------------------------------------------
# colour helpers
# --------------------------------------------------------------------------
def hex_rgb(value: str) -> tuple[int, int, int]:
    value = value.lstrip("#")
    return tuple(int(value[i : i + 2], 16) for i in (0, 2, 4))


def rgba(color: tuple[int, int, int], alpha: float = 1.0) -> tuple[int, int, int, int]:
    return (color[0], color[1], color[2], round(255 * max(0.0, min(1.0, alpha))))


def _luminance(color: tuple[int, int, int]) -> float:
    def channel(v: int) -> float:
        s = v / 255.0
        return s / 12.92 if s <= 0.03928 else ((s + 0.055) / 1.055) ** 2.4

    r, g, b = (channel(c) for c in color)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def contrast_on_white(color: tuple[int, int, int]) -> float:
    return 1.05 / (_luminance(color) + 0.05)


def text_accent(rgb: tuple[int, int, int]) -> tuple[int, int, int]:
    """Darken an accent until it reads as text on the light card (WCAG AA)."""
    c = rgb
    for _ in range(40):
        if contrast_on_white(c) >= 4.6:
            break
        c = tuple(max(0, round(v * 0.95)) for v in c)
    return c


def load_font(candidates: tuple[str, ...], size: int) -> ImageFont.FreeTypeFont:
    for path in candidates:
        if Path(path).exists():
            return ImageFont.truetype(path, size)
    raise SystemExit(f"make-og-card: no usable font in {candidates}")


# --------------------------------------------------------------------------
# drawing primitives (all take CARD coordinates; SS applied here)
# --------------------------------------------------------------------------
def rrect(d, x, y, w, h, r, fill=None, outline=None, width=1):
    d.rounded_rectangle(
        (x * SS, y * SS, (x + w) * SS, (y + h) * SS),
        radius=r * SS,
        fill=fill,
        outline=outline,
        width=round(width * SS),
    )


def ell(d, cx, cy, r, fill=None, outline=None, width=1):
    d.ellipse(
        ((cx - r) * SS, (cy - r) * SS, (cx + r) * SS, (cy + r) * SS),
        fill=fill,
        outline=outline,
        width=round(width * SS),
    )


def line(d, x1, y1, x2, y2, color, width, cap=True):
    d.line(
        (x1 * SS, y1 * SS, x2 * SS, y2 * SS),
        fill=color,
        width=round(width * SS),
    )
    if cap:
        for x, y in ((x1, y1), (x2, y2)):
            ell(d, x, y, width / 2, fill=color)


def polyline(d, points, color, width, cap=True):
    for (a, b), (c, e) in zip(points, points[1:]):
        line(d, a, b, c, e, color, width, cap=cap)
    if cap:
        for x, y in points:
            ell(d, x, y, width / 2, fill=color)


def poly(d, points, fill):
    d.polygon([(x * SS, y * SS) for x, y in points], fill=fill)


def arc(d, cx, cy, r, start, end, color, width):
    """Stroked arc. Angles in degrees, clockwise from 3 o'clock (Pillow's
    convention), so 180-360 is the upper half - the shape a shackle or a
    person's shoulders needs."""
    d.arc(
        ((cx - r) * SS, (cy - r) * SS, (cx + r) * SS, (cy + r) * SS),
        start=start,
        end=end,
        fill=color,
        width=round(width * SS),
    )


def drop_shadow(img, draw_fn, color, blur):
    """Paste a blurred, solid-colour mask onto an RGB image.

    Pillow does not alpha-blend when drawing RGBA onto an RGBA image; the
    whole card is therefore composed on an RGB base and every translucent
    fill goes through `ImageDraw.Draw(img, "RGBA")` (which blends into RGB),
    while soft shadows go through a blurred L mask + paste.
    """
    mask = Image.new("L", img.size, 0)
    md = ImageDraw.Draw(mask)
    draw_fn(md)
    img.paste(color, (0, 0), mask.filter(ImageFilter.GaussianBlur(blur)))


def dashed(d, x1, y1, x2, y2, color, width, dash=9, gap=10):
    total = math.hypot(x2 - x1, y2 - y1)
    if total == 0:
        return
    ux, uy = (x2 - x1) / total, (y2 - y1) / total
    pos = 0.0
    while pos < total:
        end = min(pos + dash, total)
        line(
            d,
            x1 + ux * pos,
            y1 + uy * pos,
            x1 + ux * end,
            y1 + uy * end,
            color,
            width,
            cap=True,
        )
        pos += dash + gap


# --------------------------------------------------------------------------
# motif library - each drawn in a 360x360 local box (offset applied)
# --------------------------------------------------------------------------
def _m(x, y):
    return MOTIF_OX + x, MOTIF_OY + y


def motif_hub(img, d, A, AT):
    """Sentin8: one core, every service plane attached."""
    cx, cy = _m(180, 180)
    ell(d, cx, cy, 164, fill=rgba(A, 0.13))
    for i in range(8):
        ang = math.radians(45 * i + 22.5)
        nx, ny = cx + math.cos(ang) * 126, cy + math.sin(ang) * 126
        line(d, cx, cy, nx, ny, rgba(A, 0.5), 4)
        ell(
            d,
            nx,
            ny,
            17,
            fill=A if i % 2 == 0 else WHITE,
            outline=A,
            width=6,
        )
    x, y = _m(124, 124)
    rrect(d, x, y, 112, 112, 32, fill=INK)
    ell(d, cx, cy, 27, fill=A)
    ell(d, cx, cy, 10, fill=WHITE)


def motif_ledger(img, d, A, AT):
    """Bank8: double-entry ledger - balanced debit / credit columns."""
    cx, cy = _m(180, 180)
    ell(d, cx, cy, 164, fill=rgba(A, 0.13))
    x, y = _m(96, 40)
    rrect(d, x, y, 168, 280, 24, fill=WHITE, outline=LINE, width=5)
    x, y = _m(120, 64)
    rrect(d, x, y, 120, 16, 8, fill=A)
    _, ly0 = _m(0, 104)
    _, ly1 = _m(0, 296)
    dashed(d, *_m(180, 104), *_m(180, 296), LINE, 4, dash=2, gap=10)
    widths = [34, 26, 38, 22, 32, 28]
    for i, w in enumerate(widths):
        rx, ry = _m(152 - w, 126 + i * 32)
        rrect(d, rx, ry, w, 12, 6, fill=rgba(INK, 0.78))
        rx, ry = _m(208, 126 + i * 32)
        rrect(d, rx, ry, w, 12, 6, fill=rgba(A, 0.95 - i * 0.06))
    bx, by = _m(266, 292)
    ell(d, bx, by, 30, fill=A)
    polyline(
        d,
        [_m(253, 292), _m(262, 302), _m(280, 282)],
        WHITE,
        7,
    )


def motif_recurring(img, d, A, AT):
    """Bill8: invoice + recurring billing loop + settled seal."""
    cx, cy = _m(180, 180)
    ell(d, cx, cy, 164, fill=rgba(A, 0.13))
    x, y = _m(44, 64)
    rrect(d, x, y, 150, 216, 20, fill=WHITE, outline=LINE, width=5)
    rrect(d, *_m(66, 88), 106, 16, 8, fill=A)
    rrect(d, *_m(66, 126), 106, 10, 5, fill=rgba(INK, 0.30))
    rrect(d, *_m(66, 152), 74, 10, 5, fill=rgba(INK, 0.30))
    rrect(d, *_m(66, 178), 94, 10, 5, fill=rgba(INK, 0.30))
    dashed(d, *_m(66, 208), *_m(172, 208), LINE, 3, dash=2, gap=9)
    rrect(d, *_m(66, 226), 62, 16, 8, fill=rgba(A, 0.9))
    rrect(d, *_m(140, 226), 32, 16, 8, fill=rgba(INK, 0.72))
    # recurring loop: ring with a gap and an arrowhead
    lcx, lcy = _m(276, 150)
    arc(d, lcx, lcy, 58, 120, 415, A, 13)
    ax, ay = _m(318, 78)
    poly(d, [(ax - 16, ay - 6), (ax + 8, ay + 10), (ax - 14, ay + 18)], A)
    # clock inside the ring
    ell(d, *_m(276, 150), 27, fill=WHITE, outline=A, width=8)
    polyline(d, [_m(276, 137), _m(276, 150), _m(287, 157)], A, 6)
    # settled
    ell(d, *_m(272, 278), 34, fill=A)
    polyline(d, [_m(257, 278), _m(267, 289), _m(288, 266)], WHITE, 8)


def motif_chain(img, d, A, AT):
    """Chain8: registered asset coin above a deterministic block chain."""
    cx, cy = _m(180, 180)
    ell(d, cx, cy, 164, fill=rgba(A, 0.13))

    def block(bx, filled):
        x, y = _m(bx, 214)
        rrect(d, x, y, 84, 84, 24, fill=A if filled else WHITE, outline=A if filled else INK, width=6)
        ell(d, *_m(bx + 42, 256), 13, fill=WHITE if filled else A)

    line(d, *_m(120, 256), *_m(142, 256), A, 8)
    line(d, *_m(220, 256), *_m(242, 256), A, 8)
    block(36, False)
    block(136, True)
    block(236, False)
    # registered asset token: rim, inner ring, centre pip
    ell(d, *_m(180, 112), 52, fill=WHITE, outline=A, width=9)
    ell(d, *_m(180, 112), 30, outline=rgba(A, 0.45), width=6)
    ell(d, *_m(180, 112), 12, fill=A)


def motif_envelope(img, d, A, AT):
    """Email8: signed envelope + signed-outbound seal."""
    cx, cy = _m(180, 180)
    ell(d, cx, cy, 164, fill=rgba(A, 0.13))
    x, y = _m(44, 126)
    rrect(d, x, y, 206, 146, 18, fill=WHITE, outline=INK, width=6)
    polyline(d, [_m(44, 148), _m(147, 224), _m(250, 148)], A, 8)
    line(d, *_m(44, 252), *_m(84, 214), rgba(INK, 0.55), 5)
    line(d, *_m(250, 252), *_m(210, 214), rgba(INK, 0.55), 5)
    line(d, *_m(48, 78), *_m(120, 78), A, 8)
    polyline(d, [_m(108, 62), _m(126, 78), _m(108, 94)], A, 8)
    ell(d, *_m(278, 96), 40, fill=A)
    polyline(d, [_m(261, 96), _m(273, 109), _m(295, 83)], WHITE, 9)


def motif_orderbook(img, d, A, AT):
    """Exchange8: order book - bid depth vs ask depth, one matched print."""
    cx, cy = _m(180, 180)
    ell(d, cx, cy, 164, fill=rgba(A, 0.13))
    bids = [62, 100, 48, 116, 78, 92]
    asks = [92, 56, 110, 68, 44, 86]
    for i in range(6):
        y = 56 + i * 44
        x, py = _m(172 - bids[i], y)
        rrect(d, x, py, bids[i], 24, 8, fill=rgba(A, 0.95 - i * 0.1))
        x, py = _m(188, y)
        rrect(d, x, py, asks[i], 24, 8, fill=rgba(INK, 0.6 - i * 0.07))
    line(d, *_m(180, 36), *_m(180, 306), LINE, 5)
    rrect(d, *_m(128, 140), 104, 30, 11, fill=A)
    polyline(d, [_m(148, 155), _m(158, 165), _m(174, 147)], WHITE, 7)
    rrect(d, *_m(176, 150), 44, 10, 5, fill=rgba(WHITE, 0.85))


def motif_keycard(img, d, A, AT):
    """Hotel8: reservation card - room key plus a three-night stay strip."""
    cx, cy = _m(180, 180)
    ell(d, cx, cy, 164, fill=rgba(A, 0.13))
    x, y = _m(52, 56)
    rrect(d, x, y, 256, 248, 28, fill=WHITE, outline=INK, width=6)
    rrect(d, *_m(52, 56), 256, 46, 28, fill=A)
    rrect(d, *_m(52, 80), 256, 22, 0, fill=A)
    ell(d, *_m(88, 79), 9, fill=rgba(WHITE, 0.9))
    rrect(d, *_m(108, 72), 96, 14, 7, fill=rgba(WHITE, 0.9))
    ell(d, *_m(144, 172), 30, outline=A, width=12)
    line(d, *_m(174, 172), *_m(268, 172), A, 12)
    line(d, *_m(224, 172), *_m(224, 198), A, 12)
    line(d, *_m(268, 172), *_m(268, 200), A, 12)
    for i in range(6):
        booked = i in (1, 2, 3)
        x, y = _m(96 + i * 30, 242)
        rrect(
            d,
            x,
            y,
            24,
            24,
            8,
            fill=A if booked else WHITE,
            outline=A if booked else LINE,
            width=5,
        )
    line(d, *_m(96, 288), *_m(264, 288), LINE, 5)


def motif_consent(img, d, A, AT):
    """OpenFin8: bank -> consent shield -> app, only the asked claims pass."""
    cx, cy = _m(180, 180)
    ell(d, cx, cy, 164, fill=rgba(A, 0.13))
    # bank
    rrect(d, *_m(34, 132), 80, 112, 22, fill=WHITE, outline=INK, width=6)
    polyline(d, [_m(54, 172), _m(74, 158), _m(94, 172)], INK, 5)
    line(d, *_m(52, 182), *_m(96, 182), INK, 5)
    for gx in (60, 74, 88):
        line(d, *_m(gx, 182), *_m(gx, 218), INK, 5, cap=False)
    # app
    rrect(d, *_m(246, 132), 80, 112, 22, fill=WHITE, outline=INK, width=6)
    rrect(d, *_m(269, 154), 34, 68, 9, outline=INK, width=5)
    ell(d, *_m(286, 206), 4, fill=INK)
    dashed(d, *_m(114, 188), *_m(132, 188), A, 6, dash=7, gap=9)
    line(d, *_m(228, 188), *_m(246, 188), A, 6)
    # shield
    shield = [
        (180, 100), (236, 120), (236, 164), (232, 190), (222, 212),
        (208, 228), (195, 238), (180, 246), (165, 238), (152, 228),
        (138, 212), (128, 190), (124, 164), (124, 120),
    ]
    poly(d, [_m(x, y) for x, y in shield], A)
    rrect(d, *_m(166, 164), 28, 25, 6, fill=WHITE)
    arc(d, *_m(180, 160), 9, 180, 360, WHITE, 6)
    line(d, *_m(171, 160), *_m(171, 164), WHITE, 6)
    line(d, *_m(189, 160), *_m(189, 164), WHITE, 6)
    # claims above the shield
    for x, alpha in ((180, 1.0), (212, 0.45), (244, 1.0)):
        ell(
            d,
            *_m(x, 64),
            9,
            fill=A if alpha == 1.0 else (LINE if x == 244 else rgba(A, alpha)),
        )


def motif_ticket(img, d, A, AT):
    """Serv8: ticket with SLA clock and the accountable named owner."""
    cx, cy = _m(180, 180)
    ell(d, cx, cy, 164, fill=rgba(A, 0.13))
    rrect(d, *_m(34, 96), 212, 146, 22, fill=WHITE, outline=INK, width=6)
    dashed(d, *_m(196, 96), *_m(196, 242), LINE, 4, dash=3, gap=11)
    rrect(d, *_m(58, 126), 106, 16, 8, fill=A)
    rrect(d, *_m(58, 158), 88, 11, 5.5, fill=rgba(INK, 0.32))
    rrect(d, *_m(58, 186), 110, 11, 5.5, fill=rgba(INK, 0.22))
    ell(d, *_m(264, 240), 46, fill=WHITE, outline=A, width=11)
    polyline(d, [_m(264, 214), _m(264, 240), _m(281, 251)], INK, 8)
    ell(d, *_m(276, 84), 34, fill=A)
    # accountable owner: shoulders (white upper half-disc) + head
    d.pieslice(
        (
            _m(258, 86)[0] * SS,
            _m(0, 86)[1] * SS,
            _m(294, 122)[0] * SS,
            _m(0, 122)[1] * SS,
        ),
        start=180,
        end=360,
        fill=WHITE,
    )
    ell(d, *_m(276, 74), 11, fill=WHITE)


def motif_simulators(img, d, A, AT):
    """Simul8: the platform hub and the simulated external parties around it."""
    cx, cy = _m(180, 180)
    ell(d, cx, cy, 164, fill=rgba(A, 0.13))
    links = [
        ((140, 142), (82, 84)),
        ((212, 130), (272, 80)),
        ((222, 180), (300, 180)),
        ((180, 224), (180, 286)),
        ((138, 218), (86, 276)),
    ]
    for (x1, y1), (x2, y2) in links:
        dashed(d, *_m(x1, y1), *_m(x2, y2), rgba(INK, 0.45), 5, dash=9, gap=10)
    rrect(d, *_m(124, 124), 112, 112, 30, fill=A)
    for x, y, a in ((158, 158, 1.0), (202, 158, 0.72), (158, 202, 0.72), (202, 202, 1.0)):
        ell(d, *_m(x, y), 9, fill=rgba(WHITE, a))

    def sat(sx, sy):
        ell(d, *_m(sx, sy), 38, fill=WHITE, outline=INK, width=6)

    sat(70, 68)
    rrect(d, *_m(58, 50), 24, 38, 7, outline=INK, width=5)
    ell(d, *_m(70, 80), 3, fill=INK)
    sat(288, 66)
    rrect(d, *_m(270, 54), 36, 24, 6, outline=INK, width=5)
    line(d, *_m(270, 62), *_m(306, 62), INK, 5)
    sat(320, 180)
    ell(d, *_m(320, 170), 8, outline=INK, width=5)
    arc(d, *_m(320, 193), 15, 180, 360, INK, 5)
    sat(180, 318)
    line(d, *_m(180, 300), *_m(180, 310), INK, 5)
    arc(d, *_m(180, 320), 14, 180, 360, INK, 5)
    ell(d, *_m(180, 329), 4, fill=INK)
    sat(72, 310)
    ell(d, *_m(72, 310), 15, outline=INK, width=5)
    polyline(d, [_m(72, 296), _m(72, 310), _m(82, 316)], INK, 5)


def motif_candles(img, d, A, AT):
    """Trade8: candlestick book with the smart-routed path."""
    cx, cy = _m(180, 180)
    ell(d, cx, cy, 164, fill=rgba(A, 0.13))
    line(d, *_m(34, 300), *_m(326, 300), LINE, 5)
    # cubic bezier M40 250 C 120 244, 168 258, 214 214 S 286 116, 314 68
    p0, p1, p2, p3 = (40, 250), (120, 244), (168, 258), (214, 214)
    q2_3 = (286, 116)
    q3 = (314, 68)
    # reflected first control of the second cubic
    q1 = (2 * p3[0] - p2[0], 2 * p3[1] - p2[1])
    pts = []
    for i in range(41):
        t = i / 40
        x = (1 - t) ** 3 * p0[0] + 3 * (1 - t) ** 2 * t * p1[0] + 3 * (1 - t) * t**2 * p2[0] + t**3 * p3[0]
        y = (1 - t) ** 3 * p0[1] + 3 * (1 - t) ** 2 * t * p1[1] + 3 * (1 - t) * t**2 * p2[1] + t**3 * p3[1]
        pts.append((x, y))
    for i in range(41):
        t = i / 40
        x = (1 - t) ** 3 * p3[0] + 3 * (1 - t) ** 2 * t * q1[0] + 3 * (1 - t) * t**2 * q2_3[0] + t**3 * q3[0]
        y = (1 - t) ** 3 * p3[1] + 3 * (1 - t) ** 2 * t * q1[1] + 3 * (1 - t) * t**2 * q2_3[1] + t**3 * q3[1]
        pts.append((x, y))
    for i in range(0, len(pts) - 4, 4):
        seg = pts[i : i + 4]
        for (a, b), (c, e) in zip(seg, seg[1:]):
            line(d, *_m(a, b), *_m(c, e), rgba(A, 0.9), 7, cap=True)
    poly(d, [_m(308, 58), _m(318, 64), _m(306, 76)], A)
    candles = [
        (72, 168, 268, 190, 50, False),
        (126, 140, 248, 162, 58, True),
        (180, 152, 236, 174, 36, False),
        (234, 88, 196, 114, 56, True),
        (290, 46, 146, 72, 46, True),
    ]
    for x, wick_top, wick_bot, body_top, body_h, up in candles:
        col = rgba(A, 1.0) if up else rgba(INK, 0.68)
        line(d, *_m(x, wick_top), *_m(x, wick_bot), col, 6)
        rrect(d, *_m(x - 17, body_top), 34, body_h, 8, fill=col)


def motif_credential(img, d, A, AT):
    """Wallet8: held credential + selective disclosure of claims."""
    cx, cy = _m(180, 180)
    ell(d, cx, cy, 164, fill=rgba(A, 0.13))
    rrect(d, *_m(26, 86), 180, 168, 24, fill=WHITE, outline=INK, width=6)
    rrect(d, *_m(26, 106), 180, 32, 0, fill=A)
    rrect(d, *_m(50, 158), 64, 64, 11, outline=INK, width=5)
    rrect(d, *_m(60, 168), 18, 18, 4, fill=INK)
    rrect(d, *_m(86, 168), 18, 18, 4, fill=A)
    rrect(d, *_m(60, 194), 18, 18, 4, fill=A)
    rrect(d, *_m(86, 194), 18, 18, 4, fill=INK)
    rrect(d, *_m(128, 166), 58, 11, 5.5, fill=rgba(INK, 0.42))
    rrect(d, *_m(128, 190), 40, 11, 5.5, fill=rgba(INK, 0.26))
    ell(d, *_m(182, 236), 32, fill=A)
    rrect(d, *_m(169, 232), 26, 22, 5, fill=WHITE)
    line(d, *_m(174, 224), *_m(174, 232), WHITE, 6)
    line(d, *_m(190, 224), *_m(190, 232), WHITE, 6)
    arc(d, *_m(182, 224), 8, 180, 360, WHITE, 6)
    claims = [(70, True), (136, True), (202, False)]
    for y, shown in claims:
        if shown:
            rrect(d, *_m(216, y), 122, 48, 15, fill=rgba(A, 0.16), outline=A, width=5)
            polyline(d, [_m(232, y + 24), _m(242, y + 35), _m(260, y + 13)], A, 7)
            rrect(d, *_m(274, y + 19), 46, 11, 5.5, fill=A)
        else:
            x, y0 = _m(216, y)
            w, h, r = 122, 48, 15
            for (a, b, c, e) in (
                (x + r, y0, x + w - r, y0),
                (x + r, y0 + h, x + w - r, y0 + h),
                (x, y0 + r, x, y0 + h - r),
                (x + w, y0 + r, x + w, y0 + h - r),
            ):
                dashed(d, a, b, c, e, LINE, 5, dash=7, gap=9)
            ell(d, *_m(238, y + 24), 6, fill=LINE)
            rrect(d, *_m(270, y + 19), 50, 11, 5.5, fill=LINE)


MOTIFS = {
    "hub": motif_hub,
    "ledger": motif_ledger,
    "recurring": motif_recurring,
    "chain": motif_chain,
    "envelope": motif_envelope,
    "orderbook": motif_orderbook,
    "keycard": motif_keycard,
    "consent": motif_consent,
    "ticket": motif_ticket,
    "simulators": motif_simulators,
    "candles": motif_candles,
    "credential": motif_credential,
}


# --------------------------------------------------------------------------
# card composition
# --------------------------------------------------------------------------
def diagonal_gradient(top, bottom, size):
    seed = Image.new("RGB", (2, 2))
    seed.putpixel((0, 0), top)
    seed.putpixel((1, 1), bottom)
    mid = tuple(round((a + b) / 2) for a, b in zip(top, bottom))
    seed.putpixel((0, 1), mid)
    seed.putpixel((1, 0), mid)
    return seed.resize(size, Image.BILINEAR)


def radial_glow(accent, size, strength=0.15):
    sw, sh = 300, 158
    cx, cy = 0.72 * sw, 0.48 * sh
    rx = ry = 0.58 * sw
    layer = Image.new("L", (sw, sh), 0)
    px = layer.load()
    for y in range(sh):
        for x in range(sw):
            dist = math.hypot((x - cx) / rx, (y - cy) / ry)
            if dist < 1.0:
                px[x, y] = round(255 * strength * (1.0 - dist))
    glow = Image.new("RGB", (sw, sh), accent)
    return glow.resize(size, Image.BILINEAR), layer.resize(size, Image.BILINEAR)


def draw_tracked(d, x, y, text, font, fill, tracking):
    """Draw text with per-character tracking (baseline anchored at x, y)."""
    cursor = x
    for ch in text:
        d.text((cursor * SS, y * SS), ch, font=font, fill=fill, anchor="ls")
        cursor += font.getlength(ch) / SS + tracking


def tracked_width(text, font, tracking):
    return sum(font.getlength(ch) / SS for ch in text) + tracking * max(0, len(text) - 1)


def resolve_logo(site_dir: Path, vertical: str) -> Path:
    for candidate in (
        site_dir / "static" / "img" / f"{vertical}-logo.png",
        site_dir.parent / "logo" / f"{vertical}-logo.png",
    ):
        if candidate.exists():
            return candidate
    raise SystemExit(f"make-og-card: no {vertical}-logo.png - card skipped")


def render(site_dir: Path) -> Path:
    site = json.loads((site_dir / "site.json").read_text())
    vertical = site["vertical"]
    name = site.get("name") or vertical
    domain = site.get("domain", "")
    eyebrow = (site.get("heroEyebrow") or "").upper()
    og = site.get("ogCard") or {}
    descriptor = og.get("descriptor") or []
    footer = og.get("footer") or site.get("tagline", "")
    motif_name = og.get("motif", "hub")
    motif = MOTIFS.get(motif_name)
    if motif is None:
        raise SystemExit(f"make-og-card: unknown motif {motif_name!r} in {site_dir/'site.json'}")

    A = hex_rgb(site.get("accent", "#D4AF37"))
    AT = text_accent(A)

    size = (CARD_W * SS, CARD_H * SS)
    img = diagonal_gradient((255, 255, 255), (237, 241, 247), size)

    d = ImageDraw.Draw(img, "RGBA")

    # dot grid
    for y in range(0, CARD_H + 30, 30):
        for x in range(0, CARD_W + 30, 30):
            ell(d, x, y, 1.5, fill=rgba(A, 0.13))

    glow_rgb, glow_mask = radial_glow(A, size)
    img.paste(glow_rgb, (0, 0), glow_mask)
    d = ImageDraw.Draw(img, "RGBA")

    # top accent rule
    d.rectangle((0, 0, CARD_W * SS, 8 * SS), fill=rgba(A, 1.0))

    # eyebrow chip (skipped when the inventory has no heroEyebrow)
    if eyebrow:
        font_eyebrow = load_font(FONT_BOLD_CANDIDATES, 15 * SS)
        text_w = tracked_width(eyebrow, font_eyebrow, 1.2)
        chip_w = 38 + text_w + 14
        chip_h = 40
        rrect(d, 64, 54, chip_w, chip_h, chip_h / 2, fill=rgba(AT, 0.10), outline=rgba(AT, 0.30), width=2)
        ell(d, 64 + 22, 54 + chip_h / 2, 5, fill=AT)
        draw_tracked(d, 64 + 38, 54 + chip_h / 2 + 5.5, eyebrow, font_eyebrow, AT, 1.2)

    # logo tile + shadow
    tile_cx, tile_cy = 64 + 80, 112 + 80
    drop_shadow(
        img,
        lambda md: md.ellipse(
            (
                (tile_cx - 70) * SS,
                (tile_cy + 10 - 70) * SS,
                (tile_cx + 70) * SS,
                (tile_cy + 10 + 70) * SS,
            ),
            fill=255,
        ),
        INK,
        18 * SS,
    )
    d = ImageDraw.Draw(img, "RGBA")
    ell(d, tile_cx, tile_cy, 80, fill=WHITE, outline=rgba(AT, 0.25), width=2)
    ell(d, tile_cx, tile_cy, 74, fill=rgba(A, 0.07))

    # name auto-fit into the 420px column
    name_size = 78
    font_name = load_font(FONT_BOLD_CANDIDATES, name_size * SS)
    while font_name.getlength(name) / SS > 420 and name_size > 40:
        name_size -= 2
        font_name = load_font(FONT_BOLD_CANDIDATES, name_size * SS)
    d.text((248 * SS, 196 * SS), name, font=font_name, fill=INK, anchor="ls")

    d.text(
        (250 * SS, 242 * SS),
        domain,
        font=load_font(FONT_BOLD_CANDIDATES, 26 * SS),
        fill=AT,
        anchor="ls",
    )

    # descriptor - shrink until every line clears the motif panel
    lines = descriptor[:2]
    if lines:
        rrect(d, 64, 286, 56, 5, 2.5, fill=A)
    desc_size = 29
    desc_budget = PANEL[0] - 32 - 64
    font_desc = load_font(FONT_REG_CANDIDATES, desc_size * SS)
    while desc_size > 16 and any(
        font_desc.getlength(t) / SS > desc_budget for t in lines
    ):
        desc_size -= 1
        font_desc = load_font(FONT_REG_CANDIDATES, desc_size * SS)
    line_height = round(desc_size * 1.4)
    for i, text in enumerate(lines):
        d.text(
            (64 * SS, (340 + i * line_height) * SS),
            text,
            font=font_desc,
            fill=INK2,
            anchor="ls",
        )

    # footer
    d.text(
        (64 * SS, 548 * SS),
        footer,
        font=load_font(FONT_REG_CANDIDATES, 19 * SS),
        fill=INK3,
        anchor="ls",
    )

    # motif panel + shadow
    px, py, pw, ph, pr = PANEL
    drop_shadow(
        img,
        lambda md: md.rounded_rectangle(
            (
                (px + 4) * SS,
                (py + 14) * SS,
                (px + 4 + pw) * SS,
                (py + 14 + ph) * SS,
            ),
            radius=pr * SS,
            fill=255,
        ),
        INK,
        18 * SS,
    )
    d = ImageDraw.Draw(img, "RGBA")
    rrect(d, px, py, pw, ph, pr, fill=WHITE)
    rrect(d, px, py, pw, ph, pr, fill=rgba(A, 0.045))
    rrect(d, px, py, pw, ph, pr, outline=rgba(AT, 0.22), width=2)

    motif(img, d, A, AT)
    d = ImageDraw.Draw(img, "RGBA")

    # logo composite (alpha mask paste, works on the RGB base)
    logo = Image.open(resolve_logo(site_dir, vertical)).convert("RGBA")
    logo.thumbnail((136 * SS, 136 * SS), Image.LANCZOS)
    img.paste(
        logo,
        (
            round(tile_cx * SS - logo.width / 2),
            round(tile_cy * SS - logo.height / 2),
        ),
        logo,
    )

    out = site_dir / "static" / "img" / "og-card.png"
    out.parent.mkdir(parents=True, exist_ok=True)
    final = img.resize((CARD_W, CARD_H), Image.LANCZOS)
    final.save(out, optimize=True)
    return out


def main() -> None:
    site_dir = Path(sys.argv[1] if len(sys.argv) > 1 else ".").resolve()
    out = render(site_dir)
    print(f"make-og-card: {out.relative_to(site_dir)} {CARD_W}x{CARD_H} {out.stat().st_size // 1024}KB")


if __name__ == "__main__":
    main()
