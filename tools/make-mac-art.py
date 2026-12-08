"""Draw the app icon and the Mac installer background from the site's design.

The icon is the website's room mark (two overlapping rounded squares, lilac
and amber) on the ink background. The installer background is what the Mac
disk image window shows behind the app and the Applications folder.

The outputs are committed, so builds do not need this script. Rerun it after
changing the design (needs Pillow):

    python3 tools/make-mac-art.py
"""

import json
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parents[1]
ICONSET = ROOT / "apple/Resources/Assets.xcassets/AppIcon.appiconset"
PACKAGING = ROOT / "apple/Packaging"
FONTS = ROOT / "apple/Resources"

INK = (23, 24, 39)
SLATE = (43, 45, 75)
CREAM = (248, 240, 232)
LILAC = (220, 198, 255)
AMBER = (245, 190, 120)

# Installer window content size in points; icon centers match dmg-settings.py.
WINDOW = (660, 420)
APP_AT = (170, 200)
APPLICATIONS_AT = (490, 200)

SUPER = 4  # draw large, then downsample for smooth edges


def vertical_gradient(size, top, bottom):
    width, height = size
    column = Image.new("RGB", (1, height))
    for y in range(height):
        t = y / max(1, height - 1)
        column.putpixel((0, y), tuple(round(a + (b - a) * t) for a, b in zip(top, bottom)))
    return column.resize(size)


def room_mark(draw, center, square, stroke, fill_alpha):
    """The site's .room-mark: squares offset by 0.8125 and 0.5625 of a side."""
    cx, cy = center
    dx, dy = 0.8125 * square, 0.5625 * square
    left, top = cx - (square + dx) / 2, cy - (square + dy) / 2
    radius = 0.35 * square
    boxes = [
        ((left, top, left + square, top + square), LILAC),
        ((left + dx, top + dy, left + dx + square, top + dy + square), AMBER),
    ]
    for box, color in boxes:
        draw.rounded_rectangle(box, radius=radius, fill=color + (fill_alpha,))
    for box, color in boxes:
        draw.rounded_rectangle(box, radius=radius, outline=color + (255,), width=round(stroke))


def mark_layer(size, center, square, stroke):
    layer = Image.new("RGBA", size, (0, 0, 0, 0))
    room_mark(ImageDraw.Draw(layer), center, square, stroke, fill_alpha=26)
    glow = layer.filter(ImageFilter.GaussianBlur(stroke * 0.9))
    glow.putalpha(glow.getchannel("A").point(lambda a: a * 0.55))
    return Image.alpha_composite(glow, layer)


def stroke_for(pixels):
    # Thicker lines at small sizes so the mark survives at 16 and 32 pixels.
    if pixels <= 32:
        return 80
    if pixels <= 64:
        return 60
    if pixels <= 128:
        return 44
    return 32


def mac_icon(pixels):
    """macOS shape: rounded square inset 100/1024 with a soft shadow."""
    size = 1024 * SUPER
    s = SUPER
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    plate = (100 * s, 100 * s, 924 * s, 924 * s)

    shadow = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    ImageDraw.Draw(shadow).rounded_rectangle(
        (plate[0], plate[1] + 12 * s, plate[2], plate[3] + 12 * s), radius=185 * s, fill=(0, 0, 0, 90))
    canvas = Image.alpha_composite(canvas, shadow.filter(ImageFilter.GaussianBlur(14 * s)))

    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle(plate, radius=185 * s, fill=255)
    fill = vertical_gradient((size, size), SLATE, INK).convert("RGBA")
    fill = Image.alpha_composite(fill, mark_layer((size, size), (512 * s, 512 * s), 300 * s, stroke_for(pixels) * s))
    canvas.paste(fill, (0, 0), mask)
    return canvas.resize((pixels, pixels), Image.LANCZOS)


def ios_icon():
    """iOS masks the corners itself: opaque, full bleed, no alpha."""
    size = 1024 * SUPER
    s = SUPER
    scale = 1024 / 824
    base = vertical_gradient((size, size), SLATE, INK).convert("RGBA")
    base = Image.alpha_composite(base, mark_layer((size, size), (512 * s, 512 * s), 300 * scale * s, 32 * scale * s))
    return base.convert("RGB").resize((1024, 1024), Image.LANCZOS)


def font(name, size, weight=None):
    face = ImageFont.truetype(str(FONTS / name), size)
    if weight is not None:
        try:
            axes = face.get_variation_axes()
            face.set_variation_by_axes([weight if a["name"] in (b"Weight", "Weight") else a["default"] for a in axes])
        except OSError:
            pass  # not a variable font
    return face


def centered(draw, y, text, face, color):
    width = draw.textlength(text, font=face)
    draw.text(((draw.im.size[0] - width) / 2, y), text, font=face, fill=color)


def background(scale):
    s = scale * SUPER
    size = (WINDOW[0] * s, WINDOW[1] * s)
    image = vertical_gradient(size, CREAM, (241, 229, 217)).convert("RGBA")
    draw = ImageDraw.Draw(image)

    centered(draw, 44 * s, "Drag Couple Room to Applications", font("BricolageGrotesque.ttf", 27 * s, 640), INK + (255,))

    # Arrow between the two icons, in the mark's lilac deepened for contrast.
    arrow = (124, 104, 186, 255)
    y = APP_AT[1] * s
    start, end = (APP_AT[0] + 92) * s, (APPLICATIONS_AT[0] - 92) * s
    width = 5 * s
    dash, gap = 14 * s, 10 * s
    x = start
    while x < end - 26 * s:
        draw.rounded_rectangle((x, y - width / 2, min(x + dash, end - 26 * s), y + width / 2), radius=width / 2, fill=arrow)
        x += dash + gap
    head = 22 * s
    draw.polygon([(end, y), (end - head, y - head * 0.75), (end - head, y + head * 0.75)], fill=arrow)

    hint = font("AtkinsonHyperlegibleNext.ttf", 13 * s, 420)
    muted = INK + (170,)
    centered(draw, 338 * s, "The first time you open it, macOS may say it can’t check the app.", hint, muted)
    centered(draw, 358 * s, "Open System Settings › Privacy & Security and choose Open Anyway.", hint, muted)
    return image.convert("RGB").resize((WINDOW[0] * scale, WINDOW[1] * scale), Image.LANCZOS)


MAC_SIZES = [(16, 1), (16, 2), (32, 1), (32, 2), (128, 1), (128, 2), (256, 1), (256, 2), (512, 1), (512, 2)]


def main():
    ICONSET.mkdir(parents=True, exist_ok=True)
    PACKAGING.mkdir(parents=True, exist_ok=True)
    images = []
    for points, scale in MAC_SIZES:
        name = f"icon_{points}x{points}{'@2x' if scale == 2 else ''}.png"
        mac_icon(points * scale).save(ICONSET / name, optimize=True)
        images.append({"idiom": "mac", "size": f"{points}x{points}", "scale": f"{scale}x", "filename": name})
    ios_icon().save(ICONSET / "icon_ios_1024.png", optimize=True)
    images.append({"idiom": "universal", "platform": "ios", "size": "1024x1024", "filename": "icon_ios_1024.png"})
    info = {"author": "xcode", "version": 1}
    (ICONSET / "Contents.json").write_text(json.dumps({"images": images, "info": info}, indent=2) + "\n")
    (ICONSET.parent / "Contents.json").write_text(json.dumps({"info": info}, indent=2) + "\n")

    background(1).save(PACKAGING / "dmg-background.png", optimize=True)
    background(2).save(PACKAGING / "dmg-background@2x.png", optimize=True)
    print("Wrote", ICONSET.relative_to(ROOT), "and", PACKAGING.relative_to(ROOT))


if __name__ == "__main__":
    main()
