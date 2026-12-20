#!/usr/bin/env python3
"""XRK brand art kit — one Plan A geometry → HD masters + full derived suite.

Portable folder: brand/master (vector + 4096 PNG) · brand/export (other projects).
Harness product sync (optional): apps/web/public · docs · sites · mobile mipmaps.

  python brand/generate.py
  python brand/generate.py --pack %USERPROFILE%/Downloads/xrk-harness-logo-refined
  python brand/generate.py --no-harness          # masters + export only
  python brand/generate.py --master-px 4096

Requires: Pillow · Node ≥26 · npm install in brand/tools (@resvg/resvg-js).
"""
from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from PIL import Image, ImageDraw

BRAND = Path(__file__).resolve().parent
REPO = BRAND.parent
TOOLS = BRAND / "tools"
RENDER_MJS = TOOLS / "render.mjs"
DEFAULT_PACK = Path(os.path.expandvars(r"%USERPROFILE%\Downloads\xrk-harness-logo-refined"))

MASTER_PX = 4096
CREAM_PETAL = (232, 232, 230, 255)  # #e8e8e6
BG_BLACK = (11, 11, 12, 255)
ACCENT_KEEP_MIN = 140
SAFE_SCALE = 0.58
CORNER = 0.22
VIEW = 348
PLATE_MARK_INSET = 0.08  # mark fraction inset on cream plate

DENSITIES = {
    "mdpi": (48, 108),
    "hdpi": (72, 162),
    "xhdpi": (96, 216),
    "xxhdpi": (144, 324),
    "xxxhdpi": (192, 432),
}

PETALS = (
    "M 170.31 196.42 C 143.77 155.79, 121.17 109.52, 86.44 85.2 C 66.08 70.94, 38.54 75.16, 24.91 94.61 C 11.29 114.06, 16.75 141.39, 37.11 155.64 C 71.84 179.96, 123.05 185.37, 170.31 196.42 Z",
    "M 177.69 196.42 C 224.95 185.37, 276.16 179.96, 310.89 155.64 C 331.25 141.39, 336.71 114.06, 323.09 94.61 C 309.46 75.16, 281.92 70.94, 261.56 85.2 C 226.83 109.52, 204.23 155.79, 177.69 196.42 Z",
    "M 170.6 201.95 C 128.92 215.93, 83.03 225.08, 54.17 250.16 C 36.25 265.74, 33.47 291.89, 47.96 308.56 C 62.46 325.23, 88.73 326.12, 106.66 310.54 C 135.52 285.45, 150.96 241.29, 170.6 201.95 Z",
    "M 177.4 201.95 C 197.04 241.29, 212.48 285.45, 241.34 310.54 C 259.27 326.12, 285.54 325.23, 300.04 308.56 C 314.53 291.89, 311.75 265.74, 293.83 250.16 C 264.97 225.08, 219.08 215.93, 177.4 201.95 Z",
)
ACCENT = (
    "M 174 172 C 188.49 133.92, 208.5 95.84, 208.5 60 C 208.5 40.67, 193.05 25, 174 25 "
    "C 154.95 25, 139.5 40.67, 139.5 60 C 139.5 95.84, 159.51 133.92, 174 172 Z"
)

# Hat group uses absolute fills (raster-safe; no CSS media queries).
HAT_INNER = """    <path fill="{shadow}" opacity="0.14" d="M -31 7 C -12 3, 12 3, 31 7 C 33 7.5, 32 10.5, 28 10.5 C 10 6.5, -10 6.5, -28 10.5 C -32 10.5, -33 7.5, -31 7 Z"/>
    <path fill="#d43c33" d="M -33 -2 C -31 -25, -12 -41, 11 -39 C 34 -37, 50 -21, 58 -1 C 52 1, 46 1, 41 0 C 35 -12, 26 -18, 14 -18 C 20 -12, 25 -6, 30 -1 Z"/>
    <path fill="#a8261f" d="M 14 -18 C 26 -18, 35 -12, 41 0 L 30 -1 C 25 -6, 20 -12, 14 -18 Z"/>
    <path fill="#e6554b" opacity="0.52" d="M -23 -9 C -20 -24, -6 -33, 11 -33 C 19 -33, 26 -30, 32 -25 C 24 -28, 16 -29, 9 -28 C -7 -26, -16 -18, -20 -7 Z"/>
    <path fill="#faf8f2" stroke="rgba(30, 33, 28, 0.15)" stroke-width="1.4" stroke-linejoin="round" d="M -38 -2.5 C -43 -1.5, -45.5 2.5, -43.5 6.8 C -41.5 10.8, -36.5 11.5, -31 9.8 C -23 8.2, -13 6.8, 0 6.8 C 13 6.8, 23 8.2, 31 9.8 C 36.5 11.5, 41.5 10.8, 43.5 6.8 C 45.5 2.5, 43 -1.5, 38 -2.5 C 25 -5.8, 13 -7.2, 0 -7.2 C -13 -7.2, -25 -5.8, -38 -2.5 Z"/>
    <path fill="#e3ded1" d="M -41.5 6.2 C -38 9.2, -33.5 9.2, -29 8.0 C -21 6.2, -11 5.0, 0 5.0 C 11 5.0, 21 6.2, 29 8.0 C 33.5 9.2, 38 9.2, 41.5 6.2 C 40.5 9.8, 36.2 10.8, 31 9.4 C 23 7.8, 13 6.4, 0 6.4 C -13 6.4, -23 7.8, -31 9.4 C -36.2 10.8, -40.5 9.8, -41.5 6.2 Z"/>
    <circle cx="57" cy="3.5" r="12" fill="#faf8f2" stroke="rgba(30, 33, 28, 0.15)" stroke-width="1.4"/>
    <path fill="#e3ded1" d="M 47.5 8 A 11 11 0 0 0 66.5 7 A 12 12 0 0 1 47.5 8 Z"/>"""

REDUNDANT_PUBLIC = (
    "santa-hat.png",
    "santa-hat.svg",
    "santa-hat-overlay.svg",
)


def _which_node() -> str:
    """Prefer system Node ≥26; skip Cursor helper."""
    if os.name == "nt":
        try:
            out = subprocess.check_output(["where.exe", "node"], text=True, stderr=subprocess.DEVNULL)
        except subprocess.CalledProcessError as e:
            raise SystemExit("node not on PATH") from e
        for line in out.splitlines():
            p = line.strip()
            if p and "cursor\\resources\\app\\resources\\helpers\\node.exe" not in p.lower():
                return p
        raise SystemExit("No system Node on PATH (Cursor helper only)")
    return shutil.which("node") or (_ for _ in ()).throw(SystemExit("node not on PATH"))


def ensure_resvg(_node: str) -> None:
    mod = TOOLS / "node_modules" / "@resvg" / "resvg-js"
    if mod.is_dir():
        return
    print("npm install @resvg/resvg-js in brand/tools …")
    npm = shutil.which("npm")
    if not npm:
        raise SystemExit("npm not on PATH")
    subprocess.check_call([npm, "install", "--no-fund", "--no-audit"], cwd=str(TOOLS))


def render_svg(node: str, svg_path: Path, size: int, out_png: Path) -> None:
    out_png.parent.mkdir(parents=True, exist_ok=True)
    if out_png.exists():
        out_png.unlink()
    cmd = [node, str(RENDER_MJS), str(svg_path), str(size), str(out_png)]
    subprocess.check_call(cmd)
    if not out_png.is_file() or out_png.stat().st_size < 64:
        raise SystemExit(f"render produced no PNG: {out_png}")


def save_png(im: Image.Image, dest: Path, *, optimize: bool = True) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    im.save(dest, optimize=optimize)


def downscale(im: Image.Image, size: int) -> Image.Image:
    if im.size == (size, size):
        return im
    return im.resize((size, size), Image.Resampling.LANCZOS)


def invert_petals(src: Image.Image) -> Image.Image:
    """Dark petals → cream; keep gold crown + hat reds/fur."""
    im = src.convert("RGBA").copy()
    px = im.load()
    w, h = im.size
    for y in range(h):
        for x in range(w):
            r, g, b, a = px[x, y]
            if a < 16:
                continue
            if r >= ACCENT_KEEP_MIN and (r - g > 30 or r - b > 30):
                continue  # gold / red accents
            if g >= 140 and r >= 140 and abs(r - g) < 40:
                continue  # fur cream already
            if max(r, g, b) < 80:
                px[x, y] = (*CREAM_PETAL[:3], a)
    return im


def rounded_black(mark: Image.Image, size: int) -> Image.Image:
    plate = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(plate)
    r = max(1, int(size * CORNER))
    draw.rounded_rectangle((0, 0, size - 1, size - 1), radius=r, fill=BG_BLACK)
    inset = max(2, int(size * 0.08))
    side = size - 2 * inset
    logo = downscale(mark, side)
    plate.paste(logo, (inset, inset), logo)
    return plate


def adaptive_fg(mark: Image.Image, size: int) -> Image.Image:
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    side = max(1, int(size * SAFE_SCALE))
    side -= side % 2
    logo = downscale(mark, side)
    off = ((size - side) // 2, (size - side) // 2)
    canvas.paste(logo, off, logo)
    return canvas


def mark_svg_product() -> str:
    """In-app / web mark with auto dark/light (product surface)."""
    petals = "\n".join(
        f'  <path class="petal" fill="#1e211c" d="{d}"/>' for d in PETALS
    )
    return f"""<svg xmlns="http://www.w3.org/2000/svg" width="{VIEW}" height="{VIEW}" viewBox="0 0 {VIEW} {VIEW}" fill="none">
  <style>
    .petal {{ fill: #1e211c; }}
    .accent {{ fill: #eab039; }}
    .hat-shadow {{ fill: #1e211c; opacity: 0.14; }}
    .hat-red {{ fill: #d43c33; }}
    .hat-deep {{ fill: #a8261f; }}
    .hat-hi {{ fill: #e6554b; opacity: 0.52; }}
    .hat-fur {{ fill: #faf8f2; stroke: rgba(30, 33, 28, 0.15); stroke-width: 1.4; stroke-linejoin: round; }}
    .hat-fur-shade {{ fill: #e3ded1; }}
    @media (prefers-color-scheme: dark) {{
      .petal {{ fill: #e8e8e6; }}
      .accent {{ fill: #f0b84d; }}
      .hat-shadow {{ opacity: 0.24; }}
      .hat-red {{ fill: #e24e42; }}
      .hat-deep {{ fill: #b42f26; }}
      .hat-hi {{ fill: #f06b60; }}
      .hat-fur {{ stroke: rgba(255, 255, 255, 0.12); }}
    }}
  </style>
  <!-- XRK Plan A + Velvet Santa Hat (auto dark/light) — brand master -->
{petals}
  <path class="accent" fill="#eab039" d="{ACCENT}"/>
  <g transform="translate(175, 46) rotate(18)">
{HAT_INNER.format(shadow="#1e211c")}
  </g>
</svg>
"""


def mark_svg_raster(*, petal: str, accent: str, shadow: str) -> str:
    """Fixed-fill mark for resvg (no media queries)."""
    petals = "\n".join(f'  <path fill="{petal}" d="{d}"/>' for d in PETALS)
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="{VIEW}" height="{VIEW}" viewBox="0 0 {VIEW} {VIEW}" fill="none">
{petals}
  <path fill="{accent}" d="{ACCENT}"/>
  <g transform="translate(175, 46) rotate(18)">
{HAT_INNER.format(shadow=shadow)}
  </g>
</svg>
"""


def plate_svg() -> str:
    """Cream plate + dark Plan A mark (Desktop / Web positive)."""
    inset = VIEW * PLATE_MARK_INSET
    scale = (VIEW - 2 * inset) / VIEW
    petals = "\n".join(f'    <path fill="#1e211c" d="{d}"/>' for d in PETALS)
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="{VIEW}" height="{VIEW}" viewBox="0 0 {VIEW} {VIEW}">
  <rect width="{VIEW}" height="{VIEW}" fill="#f6f5ef"/>
  <g transform="translate({inset},{inset}) scale({scale})">
{petals}
    <path fill="#eab039" d="{ACCENT}"/>
    <g transform="translate(175, 46) rotate(18)">
{HAT_INNER.format(shadow="#1e211c")}
    </g>
  </g>
</svg>
"""


def cursor_svg(*, petal: str, accent: str, shadow: str, comment: str, px: int = 26) -> str:
    petals = "\n".join(f'  <path fill="{petal}" d="{d}"/>' for d in PETALS)
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="{px}" height="{px}" viewBox="0 0 {VIEW} {VIEW}" fill="none">
  <!-- {comment} -->
{petals}
  <path fill="{accent}" d="{ACCENT}"/>
  <g transform="translate(175, 46) rotate(18)">
{HAT_INNER.format(shadow=shadow)}
  </g>
</svg>
"""


def favicon_svg() -> str:
    """Same geometry as product mark; 64 display size."""
    body = mark_svg_product()
    return body.replace(f'width="{VIEW}" height="{VIEW}"', 'width="64" height="64"', 1)


def write_ico(src: Image.Image, dest: Path, sizes: tuple[int, ...] = (16, 32, 48)) -> None:
    frames = [downscale(src, s) for s in sizes]
    dest.parent.mkdir(parents=True, exist_ok=True)
    frames[0].save(dest, format="ICO", sizes=[(s, s) for s in sizes], append_images=frames[1:])


def build_masters(node: str, master_px: int, pack: Path | None) -> dict[str, Path]:
    master = BRAND / "master"
    master.mkdir(parents=True, exist_ok=True)

    product_svg = master / "logo-mark.svg"
    product_svg.write_text(mark_svg_product(), encoding="utf-8")

    # Prefer pack christmas SVG if present (seasonal lockstep), else our Plan A.
    src_svg = None
    if pack:
        cand = pack / "christmas" / "logo-mark-christmas.svg"
        if cand.is_file():
            text = cand.read_text(encoding="utf-8")
            if "170.31" not in text:
                raise SystemExit(f"pack mark is not Plan A (missing 170.31): {cand}")
            if "163.35" in text:
                raise SystemExit(f"pack mark looks optical-small: {cand}")
            product_svg.write_text(text, encoding="utf-8")
            src_svg = cand

    with tempfile.TemporaryDirectory(prefix="xrk-brand-") as tmp:
        tmp_path = Path(tmp)
        raster_dark = tmp_path / "mark-dark.svg"
        raster_dark.write_text(
            mark_svg_raster(petal="#1e211c", accent="#eab039", shadow="#1e211c"),
            encoding="utf-8",
        )
        plate = tmp_path / "plate.svg"
        plate.write_text(plate_svg(), encoding="utf-8")

        mark_png = master / "logo-mark.png"
        plate_png = master / "logo-plate.png"
        invert_png = master / "logo-mark-invert.png"

        print(f"render master mark {master_px}px …")
        render_svg(node, raster_dark, master_px, mark_png)
        print(f"render master plate {master_px}px …")
        render_svg(node, plate, master_px, plate_png)

        print("derive invert (cream petals) …")
        inv = invert_petals(Image.open(mark_png))
        save_png(inv, invert_png)

    # Optional: if pack plate exists and user wants hash match — we prefer vector plate.
    _ = src_svg
    print("master OK", master)
    return {
        "svg": product_svg,
        "mark": master / "logo-mark.png",
        "invert": master / "logo-mark-invert.png",
        "plate": master / "logo-plate.png",
    }


def build_export(node: str, masters: dict[str, Path]) -> Path:
    export = BRAND / "export"
    if export.exists():
        shutil.rmtree(export)
    export.mkdir(parents=True)

    mark = Image.open(masters["mark"]).convert("RGBA")
    invert = Image.open(masters["invert"]).convert("RGBA")
    plate = Image.open(masters["plate"]).convert("RGBA")

    shutil.copy2(masters["svg"], export / "logo-mark.svg")
    save_png(downscale(mark, 1024), export / "logo-mark.png")
    save_png(downscale(invert, 1024), export / "logo-mark-invert.png")
    save_png(downscale(plate, 1024), export / "logo-plate.png")
    shutil.copy2(export / "logo-plate.png", export / "logo.png")

    # Favicon: vector SVG + resvg at target px (not 4096→tiny LANCZOS mush)
    (export / "favicon.svg").write_text(favicon_svg(), encoding="utf-8")
    with tempfile.TemporaryDirectory(prefix="xrk-favicon-") as tmp:
        tmp_path = Path(tmp)
        dark_svg = tmp_path / "mark-dark.svg"
        dark_svg.write_text(
            mark_svg_raster(petal="#1e211c", accent="#eab039", shadow="#1e211c"),
            encoding="utf-8",
        )
        render_svg(node, dark_svg, 32, export / "favicon.png")
        render_svg(node, dark_svg, 64, export / "favicon-mark.png")
        ico_src = tmp_path / "ico-64.png"
        render_svg(node, dark_svg, 64, ico_src)
        write_ico(Image.open(ico_src).convert("RGBA"), export / "favicon.ico")
    save_png(downscale(plate, 180), export / "apple-touch-icon.png")

    # Product cursors = hero BrandMark CSS size (EmptyHero size={26}).
    (export / "logo-cursor.svg").write_text(
        cursor_svg(
            petal="#1e211c",
            accent="#eab039",
            shadow="#1e211c",
            comment="Dark cursor Plan A (= BrandMark). Hotspot 13,13 @26px.",
            px=26,
        ),
        encoding="utf-8",
    )
    (export / "logo-cursor-light.svg").write_text(
        cursor_svg(
            petal="#e8e8e6",
            accent="#f0b84d",
            shadow="#e8e8e6",
            comment="Light cursor Plan A (= BrandMark). Hotspot 13,13 @26px.",
            px=26,
        ),
        encoding="utf-8",
    )
    with tempfile.TemporaryDirectory(prefix="xrk-cursor-") as tmp:
        tmp_path = Path(tmp)
        dark_path = tmp_path / "dark.svg"
        light_path = tmp_path / "light.svg"
        dark_path.write_text(
            mark_svg_raster(petal="#1e211c", accent="#eab039", shadow="#1e211c"),
            encoding="utf-8",
        )
        light_path.write_text(
            mark_svg_raster(petal="#e8e8e6", accent="#f0b84d", shadow="#e8e8e6"),
            encoding="utf-8",
        )
        # 1x = BrandMark CSS size; 2x for image-set HiDPI fallback (SVG is preferred).
        render_svg(node, dark_path, 26, export / "logo-cursor.png")
        shutil.copy2(export / "logo-cursor.png", export / "logo-cursor-dark.png")
        render_svg(node, light_path, 26, export / "logo-cursor-light.png")
        render_svg(node, dark_path, 52, export / "logo-cursor-dark-2x.png")
        shutil.copy2(export / "logo-cursor-dark-2x.png", export / "logo-cursor-2x.png")
        render_svg(node, light_path, 52, export / "logo-cursor-light-2x.png")
    print("cursors SVG@26 + PNG 1x/2x (Plan A = hero BrandMark; SVG preferred in CSS)")

    # Mobile preview plates (xxxhdpi samples) for other projects
    mobile = export / "android"
    mobile.mkdir()
    for name, (legacy, adaptive) in DENSITIES.items():
        folder = mobile / f"mipmap-{name}"
        folder.mkdir()
        save_png(rounded_black(invert, legacy), folder / "ic_launcher.png")
        save_png(rounded_black(invert, legacy), folder / "ic_launcher_round.png")
        save_png(adaptive_fg(invert, adaptive), folder / "ic_launcher_foreground.png")
    (mobile / "ic_launcher_colors.xml").write_text(
        """<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="ic_launcher_background">#FF0B0B0C</color>
</resources>
""",
        encoding="utf-8",
    )
    (mobile / "ic_launcher.xml").write_text(
        """<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ic_launcher_background" />
    <foreground android:drawable="@mipmap/ic_launcher_foreground" />
</adaptive-icon>
""",
        encoding="utf-8",
    )

    (export / "MANIFEST.txt").write_text(
        """XRK brand export (Plan A)
========================
Geometry: brand/master/logo-mark.svg (Plan A Bezier + seasonal hat)
Masters:  brand/master/*.png @ 4096 (vector-rasterized)

Do NOT use optical-small cursors from old refined packs (path starts M 163.35).
All files here share petal gap of logo-mark.svg (M 170.31 …).

Surfaces:
  logo-mark.svg/.png     transparent dark petals
  logo-mark-invert.png   transparent cream petals (phone / dark UI)
  logo-plate.png         cream board + dark mark (Desktop / light UI)
  favicon* · apple-touch · logo-cursor* · android/mipmap-*
""",
        encoding="utf-8",
    )
    print("export OK", export)
    return export


def sync_harness(masters: dict[str, Path], export: Path) -> None:
    public = REPO / "apps" / "web" / "public"
    docs = REPO / "docs" / "assets"
    public.mkdir(parents=True, exist_ok=True)
    docs.mkdir(parents=True, exist_ok=True)

    mark = Image.open(masters["mark"]).convert("RGBA")
    invert = Image.open(masters["invert"]).convert("RGBA")
    plate = Image.open(masters["plate"]).convert("RGBA")

    shutil.copy2(masters["svg"], public / "logo-mark.svg")
    save_png(downscale(mark, 1024), public / "logo-mark.png")
    save_png(downscale(plate, 1024), public / "logo-plate.png")
    shutil.copy2(public / "logo-plate.png", public / "logo.png")
    save_png(downscale(plate, 512), docs / "logo-plate.png")

    for name in (
        "favicon.svg",
        "favicon.png",
        "favicon-mark.png",
        "favicon.ico",
        "apple-touch-icon.png",
        "logo-cursor.svg",
        "logo-cursor-light.svg",
        "logo-cursor.png",
        "logo-cursor-2x.png",
        "logo-cursor-dark.png",
        "logo-cursor-dark-2x.png",
        "logo-cursor-light.png",
        "logo-cursor-light-2x.png",
    ):
        src = export / name
        if src.is_file():
            shutil.copy2(src, public / name)

    for name in REDUNDANT_PUBLIC:
        p = public / name
        if p.is_file():
            p.unlink()
            print("removed", name)

    for site_name in ("site", "operators-site"):
        dest = REPO / "apps" / site_name / "public" / "logo-mark.svg"
        if dest.parent.is_dir():
            shutil.copy2(masters["svg"], dest)
            # also drop a plate for site OG if useful
            plate_dest = dest.parent / "logo-plate.png"
            save_png(downscale(plate, 512), plate_dest)
            print("site", dest)

    # Mobile mipmaps from HD invert
    res = Path(r"C:\Users\xrkseek\Desktop\主仓库\XRK-harness-mobile\app\android\app\src\main\res")
    if res.is_dir():
        values = res / "values"
        values.mkdir(parents=True, exist_ok=True)
        (values / "ic_launcher_colors.xml").write_text(
            """<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="ic_launcher_background">#FF0B0B0C</color>
</resources>
""",
            encoding="utf-8",
        )
        for name, (legacy, adaptive) in DENSITIES.items():
            folder = res / f"mipmap-{name}"
            folder.mkdir(parents=True, exist_ok=True)
            save_png(rounded_black(invert, legacy), folder / "ic_launcher.png")
            save_png(rounded_black(invert, legacy), folder / "ic_launcher_round.png")
            fg = adaptive_fg(invert, adaptive)
            save_png(fg, folder / "ic_launcher_foreground.png")
            # Themed aliases share Plan A FG (backgrounds stay variant drawables).
            for variant in ("frost", "night", "ink"):
                save_png(fg, folder / f"ic_launcher_{variant}_foreground.png")
            print("mipmap", name)
        anydpi = res / "mipmap-anydpi-v26"
        anydpi.mkdir(parents=True, exist_ok=True)
        for xml_name in ("ic_launcher.xml", "ic_launcher_round.xml"):
            (anydpi / xml_name).write_text(
                """<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ic_launcher_background" />
    <foreground android:drawable="@mipmap/ic_launcher_foreground" />
    <monochrome android:drawable="@drawable/ic_launcher_monochrome" />
</adaptive-icon>
""",
                encoding="utf-8",
            )
        for variant in ("frost", "night", "ink"):
            body = f"""<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@drawable/ic_launcher_{variant}_background" />
    <foreground android:drawable="@mipmap/ic_launcher_{variant}_foreground" />
    <monochrome android:drawable="@drawable/ic_launcher_monochrome" />
</adaptive-icon>
"""
            for suffix in ("", "_round"):
                (anydpi / f"ic_launcher_{variant}{suffix}.xml").write_text(body, encoding="utf-8")
        # Flutter in-app BrandMark must be regenerated separately:
        #   python app/tool/make_brand_mark.py  (XRK-harness-mobile)
        print("mobile themed adaptive → Plan A FG (run make_brand_mark.py for Flutter glyph)")
    else:
        print("skip mobile (res missing)", res)

    print("harness sync OK", public)


def main() -> None:
    ap = argparse.ArgumentParser(description="Generate XRK Plan A brand art kit")
    ap.add_argument("--pack", type=Path, default=DEFAULT_PACK, help="optional refined pack (seasonal SVG)")
    ap.add_argument("--master-px", type=int, default=MASTER_PX)
    ap.add_argument("--no-harness", action="store_true", help="only brand/master + brand/export")
    ap.add_argument("--no-pack", action="store_true", help="ignore Downloads pack; use built-in Plan A")
    args = ap.parse_args()

    node = _which_node()
    ensure_resvg(node)

    pack = None if args.no_pack else args.pack
    if pack and not (pack / "christmas" / "logo-mark-christmas.svg").is_file():
        print("warn: pack missing, using built-in Plan A", pack)
        pack = None

    masters = build_masters(node, args.master_px, pack)
    export = build_export(node, masters)
    if not args.no_harness:
        sync_harness(masters, export)

    # sanity: no optical-small in product svg
    for p in (masters["svg"], export / "logo-cursor.svg", export / "favicon.svg"):
        text = p.read_text(encoding="utf-8")
        if "163.35" in text or "184.65" in text:
            raise SystemExit(f"optical-small leaked into {p}")
        if "170.31" not in text:
            raise SystemExit(f"Plan A petal missing in {p}")

    print("OK Plan A brand kit", BRAND)
    print("next: pnpm --filter @xrkseek/harness-desktop prepare:icons")
    print("      pnpm client:bundle && pnpm web:assemble")


if __name__ == "__main__":
    main()
