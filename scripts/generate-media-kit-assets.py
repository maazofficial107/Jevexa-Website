#!/usr/bin/env python3
"""Generate JEVEXA AI media-kit raster assets from the official logo geometry.

The official mark is assets/logo.svg (genuine vector, 64x64 viewBox). This
script redraws that exact geometry with Pillow at export sizes so PNG/WebP
exports stay faithful to the SVG: dark rounded tile, gradient rim, hexagon
prism, white-gradient J and cyan node. It never stretches or redesigns the
mark. Outputs are written to the directory given as argv[1] (default
./media-kit-assets-out). The generated binaries are committed to the repo as
base64 text under media-kit-src/ because the GitHub connector used for this
repo accepts UTF-8 text only; scripts/build-media-kit.mjs decodes them into
dist/ at build time and verifies dimensions and sizes.

Requires: Python 3 + Pillow. Fonts: Noto Sans (system) for banner/lockup text.
"""
import math, os, sys
from PIL import Image, ImageDraw, ImageFilter, ImageFont

OUT = sys.argv[1] if len(sys.argv) > 1 else "media-kit-assets-out"
FONT_DIR = "/usr/share/fonts/truetype/noto"
PURPLE, BLUE, CYAN, MAGENTA = (139, 92, 246), (49, 91, 255), (34, 211, 238), (232, 121, 249)
BG, BG2, TILE = (7, 9, 22), (13, 16, 36), (7, 8, 21)
TEXT, MUTED = (248, 250, 252), (165, 176, 204)


def font(name, size):
    return ImageFont.truetype(os.path.join(FONT_DIR, name), size)


def lerp(a, b, t):
    return tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))


def gradient(size, stops, diagonal=True):
    """stops: [(pos0..1, rgb), ...] — rendered small, then upscaled smooth."""
    w, h = size
    sw, sh = min(w, 256), min(h, 256)
    img = Image.new("RGB", (sw, sh))
    px = img.load()
    w, h = sw, sh
    for y in range(h):
        for x in range(w):
            t = (x + y) / max(1, (w + h - 2)) if diagonal else y / max(1, h - 1)
            for i in range(len(stops) - 1):
                p0, c0 = stops[i]; p1, c1 = stops[i + 1]
                if p0 <= t <= p1:
                    px[x, y] = lerp(c0, c1, 0 if p1 == p0 else (t - p0) / (p1 - p0))
                    break
            else:
                px[x, y] = stops[-1][1]
    return img.resize(size, Image.BICUBIC) if img.size != size else img


def cubic(p0, p1, p2, p3, n=24):
    pts = []
    for i in range(n + 1):
        t = i / n; u = 1 - t
        pts.append((u**3*p0[0] + 3*u*u*t*p1[0] + 3*u*t*t*p2[0] + t**3*p3[0],
                    u**3*p0[1] + 3*u*u*t*p1[1] + 3*u*t*t*p2[1] + t**3*p3[1]))
    return pts


def j_polygon():
    pts = [(29.5, 18.5), (41.5, 18.5), (41.5, 36.8)]
    pts += cubic((41.5, 36.8), (41.5, 43.2), (37.1, 47), (30.6, 47))
    pts += cubic((30.6, 47), (26.1, 47), (22.6, 45), (21, 41.3))
    pts += [(25.7, 38.6)]
    pts += cubic((25.7, 38.6), (26.6, 40.6), (28.2, 41.7), (30.4, 41.7))
    pts += cubic((30.4, 41.7), (33.7, 41.7), (35.5, 39.9), (35.5, 36.4))
    pts += [(35.5, 23.6), (29.5, 23.6)]
    return pts


def draw_mark(size, variant="tile"):
    """variant: tile | transparent | mono-white | mono-black"""
    ss = 4 if size <= 1024 else 2
    S = size * ss
    k = S / 64.0
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    mono = {"mono-white": (255, 255, 255, 255), "mono-black": (10, 10, 20, 255)}.get(variant)

    def P(pts):
        return [(x * k, y * k) for x, y in pts]

    def stroke_mask(draw_fn):
        mask = Image.new("L", (S, S), 0)
        draw_fn(ImageDraw.Draw(mask))
        return mask

    rim = gradient((S, S), [(0, PURPLE), (0.5, CYAN), (1, MAGENTA)])
    if variant == "tile":
        d = ImageDraw.Draw(img)
        d.rounded_rectangle([2*k, 2*k, 62*k, 62*k], radius=16*k, fill=TILE + (255,))
        m = stroke_mask(lambda d: d.rounded_rectangle([2*k, 2*k, 62*k, 62*k], radius=16*k, outline=255, width=max(1, round(2.2*k))))
        img.paste(rim, (0, 0), m)
        # radial core glow
        glow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
        gd = ImageDraw.Draw(glow)
        gd.ellipse([8*k, 8*k, 56*k, 56*k], fill=PURPLE + (70,))
        glow = glow.filter(ImageFilter.GaussianBlur(radius=6*k))
        img.alpha_composite(glow)
    outer = [(32, 9), (52, 20.5), (52, 43.5), (32, 55), (12, 43.5), (12, 20.5)]
    inner = [(32, 15), (46.5, 23.5), (46.5, 40.5), (32, 49), (17.5, 40.5), (17.5, 23.5)]
    d = ImageDraw.Draw(img)
    if mono:
        d.polygon(P(outer), outline=mono, width=max(1, round(1.6*k)))
        d.polygon(P(inner), outline=mono, width=max(1, round(1.1*k)))
    else:
        d.polygon(P(outer), fill=(12, 14, 34, 175 if variant == "transparent" else 220))
        m = stroke_mask(lambda d: d.polygon(P(outer), outline=255, width=max(1, round(1.6*k))))
        m = m.point(lambda v: int(v * 0.85))
        img.paste(rim, (0, 0), m)
        overlay = Image.new("RGBA", (S, S), (0, 0, 0, 0))
        od = ImageDraw.Draw(overlay)
        od.polygon(P(inner), outline=CYAN + (82,), width=max(1, round(1.1*k)))
        for a, b in [((32, 9), (32, 15)), ((52, 20.5), (46.5, 23.5)), ((52, 43.5), (46.5, 40.5)),
                     ((32, 55), (32, 49)), ((12, 43.5), (17.5, 40.5)), ((12, 20.5), (17.5, 23.5))]:
            od.line(P([a, b]), fill=(196, 181, 253, 82), width=max(1, round(1.05*k)))
        img.alpha_composite(overlay)
    # J
    if mono:
        ImageDraw.Draw(img).polygon(P(j_polygon()), fill=mono)
    else:
        jgrad = gradient((S, S), [(0, (255, 255, 255)), (0.65, (224, 231, 255)), (1, (165, 243, 252))])
        m = stroke_mask(lambda d: d.polygon(P(j_polygon()), fill=255))
        img.paste(jgrad, (0, 0), m)
    d = ImageDraw.Draw(img)
    dot = mono if mono else CYAN + (255,)
    if not mono:
        overlay = Image.new("RGBA", (S, S), (0, 0, 0, 0))
        ImageDraw.Draw(overlay).ellipse([(44-6)*k, (18.2-6)*k, (44+6)*k, (18.2+6)*k], outline=CYAN + (90,), width=max(1, round(1.2*k)))
        img.alpha_composite(overlay)
        d = ImageDraw.Draw(img)
    d.ellipse([(44-3.6)*k, (18.2-3.6)*k, (44+3.6)*k, (18.2+3.6)*k], fill=dot)
    return img.resize((size, size), Image.LANCZOS)


def spaced_text(draw, xy, text, fnt, fill, tracking=0, anchor_left=True):
    x, y = xy
    widths = []
    for ch in text:
        bbox = draw.textbbox((0, 0), ch, font=fnt)
        widths.append(bbox[2] - bbox[0])
    total = sum(widths) + tracking * (len(text) - 1)
    if not anchor_left:
        x -= total / 2
    for ch, w in zip(text, widths):
        draw.text((x, y), ch, font=fnt, fill=fill)
        x += w + tracking
    return total


def text_w(draw, text, fnt, tracking=0):
    return sum(draw.textbbox((0, 0), c, font=fnt)[2] - draw.textbbox((0, 0), c, font=fnt)[0] for c in text) + tracking * (len(text) - 1)


def lockup(width, dark=True):
    """Horizontal logo: mark + JEVEXA / AI STUDIO. Height = width*0.30."""
    height = round(width * 0.30)
    img = Image.new("RGBA", (width, height), BG + (255,) if dark else (0, 0, 0, 0))
    mark_size = round(height * 0.92)
    img.alpha_composite(draw_mark(mark_size, "tile"), (round(height*0.04), round(height*0.04)))
    d = ImageDraw.Draw(img)
    tx = mark_size + round(width * 0.045)
    f1 = font("NotoSans-ExtraBold.ttf", round(height * 0.42))
    f2 = font("NotoSans-Bold.ttf", round(height * 0.17))
    spaced_text(d, (tx, round(height*0.14)), "JEVEXA", f1, TEXT + (255,), tracking=round(height*0.045))
    spaced_text(d, (tx + 2, round(height*0.64)), "AI STUDIO", f2, (167, 139, 250, 255), tracking=round(height*0.11))
    return img


def banner(w, h):
    img = gradient((w, h), [(0, BG), (0.55, BG2), (1, (16, 18, 44))]).convert("RGBA")
    glow = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    r = max(w, h) * 0.42
    gd.ellipse([-r*0.4, -r*0.55, r*0.9, r*0.75], fill=PURPLE + (66,))
    gd.ellipse([w-r*0.75, h-r*0.7, w+r*0.45, h+r*0.5], fill=CYAN + (52,))
    img.alpha_composite(glow.filter(ImageFilter.GaussianBlur(radius=max(30, w//18))))
    d = ImageDraw.Draw(img)
    # subtle dot grid bottom-right
    step = max(26, w // 46)
    for gx in range(w - step*9, w - step, step):
        for gy in range(h - step*5, h - step//2, step):
            d.ellipse([gx, gy, gx+3, gy+3], fill=(148, 163, 255, 70))
    landscape = w >= h * 1.25
    squareish = not landscape
    if landscape:
        mark = round(h * 0.62)
        img.alpha_composite(draw_mark(mark, "tile"), (w - mark - round(w*0.055), (h - mark)//2))
        x = round(w * 0.065); maxw = w - mark - round(w*0.16)
        f_brand = font("NotoSans-ExtraBold.ttf", round(h*0.135))
        f_tag = font("NotoSans-Bold.ttf", round(h*0.062))
        f_sub = font("NotoSans-Regular.ttf", round(h*0.045))
        f_url = font("NotoSans-Bold.ttf", round(h*0.048))
        y = round(h*0.20)
        small = draw_mark(round(h*0.11), "tile")
        img.alpha_composite(small, (x, y - round(h*0.02)))
        spaced_text(d, (x + round(h*0.15), y), "JEVEXA AI", f_brand, TEXT+(255,), tracking=round(h*0.012))
        y += round(h*0.21)
        for line in ["ONE WORKSPACE.", "TEN AI TOOLS. SMARTER WORK."]:
            d.text((x, y), line, font=f_tag, fill=(196, 181, 253, 255)); y += round(h*0.095)
        y += round(h*0.02)
        d.text((x, y), "Chat · Content · OCR · Analytics · Data · CRM", font=f_sub, fill=MUTED+(255,))
        y += round(h*0.085)
        d.text((x, y), "Six tools free to try — no sign-in", font=f_sub, fill=(165, 243, 252, 255))
        d.text((x, h - round(h*0.13)), "jevexaai.com", font=f_url, fill=TEXT+(255,))
    else:
        mark = round(min(w, h) * (0.30 if h > w * 1.2 else 0.25))
        cx = w // 2
        top = round(h * (0.09 if h > w * 1.2 else 0.055))
        img.alpha_composite(draw_mark(mark, "tile"), (cx - mark//2, top))
        f_brand = font("NotoSans-ExtraBold.ttf", round(w*0.092))
        f_tag = font("NotoSans-Bold.ttf", round(w*0.046))
        f_sub = font("NotoSans-Regular.ttf", round(w*0.036))
        f_url = font("NotoSans-Bold.ttf", round(w*0.040))
        y = top + mark + round(h*0.035)
        spaced_text(d, (cx, y), "JEVEXA AI", f_brand, TEXT+(255,), tracking=round(w*0.01), anchor_left=False)
        y += round(w*0.135)
        for line in ["ONE WORKSPACE.", "TEN AI TOOLS.", "SMARTER WORK."]:
            lw = d.textbbox((0, 0), line, font=f_tag)[2]
            d.text((cx - lw/2, y), line, font=f_tag, fill=(196, 181, 253, 255)); y += round(w*0.072)
        y += round(h*0.012)
        for line in ["Chat \u00b7 Content \u00b7 OCR \u00b7 Analytics", "Data \u00b7 CRM \u00b7 Outreach \u00b7 Workflows", "Six tools free to try \u2014 no sign-in"]:
            lw = d.textbbox((0, 0), line, font=f_sub)[2]
            d.text((cx - lw/2, y), line, font=f_sub, fill=MUTED+(255,)); y += round(w*0.058)
        url = "jevexaai.com"
        lw = d.textbbox((0, 0), url, font=f_url)[2]
        d.text((cx - lw/2, max(y + round(h*0.02), h - round(h*0.075))), url, font=f_url, fill=TEXT+(255,))
    return img.convert("RGB")


def save(img, rel, webp=False):
    path = os.path.join(OUT, rel)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    if webp:
        img.save(path, "WEBP", quality=86, method=6)
    else:
        img.save(path, "PNG", optimize=True)
    print(rel, img.size, os.path.getsize(path))


def main():
    os.makedirs(OUT, exist_ok=True)
    for size in (128, 256, 512, 1024, 2048):
        save(draw_mark(size, "tile"), f"logos/jevexa-logo-{size}.png")
    for size in (512, 1024):
        save(draw_mark(size, "transparent"), f"logos/jevexa-logo-transparent-{size}.png")
        save(draw_mark(size, "mono-white"), f"logos/jevexa-logo-mono-white-{size}.png")
        save(draw_mark(size, "mono-black"), f"logos/jevexa-logo-mono-black-{size}.png")
    save(draw_mark(1024, "tile"), "logos/jevexa-logo-1024.webp", webp=True)
    save(lockup(1600, dark=True), "logos/jevexa-logo-horizontal-dark.png")
    save(lockup(1600, dark=False), "logos/jevexa-logo-horizontal-transparent.png")
    # light-background presentation: official dark tile on white
    light = Image.new("RGBA", (1024, 1024), (255, 255, 255, 255))
    light.alpha_composite(draw_mark(820, "tile"), (102, 102))
    save(light, "logos/jevexa-logo-on-light-1024.png")
    darkp = Image.new("RGBA", (1024, 1024), BG + (255,))
    darkp.alpha_composite(draw_mark(820, "tile"), (102, 102))
    save(darkp, "logos/jevexa-logo-on-dark-1024.png")
    for size in (32, 48, 64, 128, 192, 256, 512, 1024):
        save(draw_mark(size, "tile"), f"icons/jevexa-icon-{size}.png")
    for size in (512, 1024):
        save(draw_mark(size, "transparent"), f"icons/jevexa-icon-transparent-{size}.png")
    for w, h in [(1200, 630), (1280, 720), (1920, 1080), (1080, 1080), (1080, 1350), (1080, 1920), (1500, 500)]:
        b = banner(w, h)
        save(b, f"banners/jevexa-banner-{w}x{h}.png")
        save(b, f"banners/jevexa-banner-{w}x{h}.webp", webp=True)


if __name__ == "__main__":
    main()
