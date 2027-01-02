#!/usr/bin/env python3
"""Gera a marca da Only Seller (JON-268): SVGs, ícones PNG/ICO e os caminhos do componente React.

Uso (a partir da raiz do repositório):

    python3 -m venv /tmp/marca-venv && /tmp/marca-venv/bin/pip install -r scripts/marca/requirements.txt
    /tmp/marca-venv/bin/python scripts/marca/gerar_marca.py --fonte caminho/para/Geist-Variable.ttf

A fonte é a Geist (SIL OFL), por exemplo `node_modules/geist/dist/fonts/geist-sans/Geist-Variable.ttf`
(pacote npm `geist`). Ela só é lida aqui: o nome sai em contornos, então nada depende da fonte carregada.

Construção (ver docs/marca.md):
- Monograma com 100 unidades de altura. O "O" é o anel do OnlyCard (duas elipses), recortado pela borda
  do "S" ampliada por um respiro (2,6 unidades; 4,2 na versão pequena). O "S" passa por cima.
  O recorte é um caminho único, sem máscara: a geometria é calculada aqui e a borda recortada
  é achatada com tolerância de 0,02 unidade (menos de 0,01 px na altura padrão de 28 px).
- Etiqueta vermelha com furo vazado (evenodd), girada 35° em torno de (140, 11); a rotação é aplicada
  às coordenadas do arquivo final (arcos circulares continuam arcos).
- Nome "OnlySeller" em contornos da Geist 650, espaçamento -0,03 em, maiúscula com 61% da altura do
  monograma e respiro de 11,6% da altura entre monograma e nome.
"""
from __future__ import annotations

import argparse
import math
import re
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import uharfbuzz as hb
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont
from PIL import Image, ImageDraw
from shapely import affinity
from shapely.geometry import Point, Polygon
from shapely.ops import unary_union
from svgelements import Path as SvgPath

# ---- Geometria aprovada (JON-268) -------------------------------------------------------------
S_PATH = (
    "M100 0 H130 V22.19 H100 A11.81 8.31 0 0 0 100 38.81 H126 A34 30.595 0 0 1 126 100 "
    "H80 V77.81 H126 A11.81 8.405 0 0 0 126 61 H100 A34 30.5 0 0 1 100 0 Z"
)
TAG_PATH = (
    "M140 -2 H166 A3 3 0 0 1 169 1 V21 A3 3 0 0 1 166 24 H140 L131 11 Z "
    "M141.6 11 A3.4 3.4 0 1 0 148.4 11 A3.4 3.4 0 1 0 141.6 11 Z"
)
TAG_ROTATION = (35.0, 140.0, 11.0)  # graus, cx, cy
RING_OUTER = dict(cx=48.67, cy=50.0, rx=46.85, ry=51.16, rot=39.8)
RING_INNER = dict(cx=49.41, cy=50.0, rx=25.66, ry=28.11, rot=34.5)
GAP_NORMAL = 2.6
GAP_SMALL = 4.2
MARK_HEIGHT = 100.0
CAP_RATIO = 0.61
NAME_GAP_RATIO = 0.116
LETTER_SPACING_EM = -0.03
FONT_WEIGHT = 650
NAME = "OnlySeller"

# ---- Cores ---------------------------------------------------------------------------------------
INK_LIGHT = "#0A0A0A"  # O, S e nome sobre fundo claro
INK_DARK = "#FAFAFA"  # O, S e nome sobre fundo escuro
ACCENT = "#DF2E22"  # etiqueta
WHITE = "#FFFFFF"  # tudo sobre o vermelho
APP_BG = "#000000"  # fundo dos ícones de aplicativo


# ---- Utilidades de caminho -----------------------------------------------------------------------
def fmt(value: float) -> str:
    text = f"{value:.2f}".rstrip("0").rstrip(".")
    return "0" if text in ("-0", "") else text


def flatten(d: str, per_segment: int = 96) -> list[list[tuple[float, float]]]:
    """Achata um caminho SVG em contornos (lista de pontos), um por subcaminho."""
    contours: list[list[tuple[float, float]]] = []
    for sub in SvgPath(d).as_subpaths():
        pts: list[tuple[float, float]] = []
        for seg in sub.segments():
            if seg.__class__.__name__ in ("Move", "Close"):
                continue
            ts = np.linspace(0, 1, per_segment if seg.__class__.__name__ == "Arc" else 2)
            for t in ts:
                p = seg.npoint([t])[0]
                pts.append((float(p[0]), float(p[1])))
        if pts:
            contours.append(pts)
    return contours


def polygon_from_path(d: str) -> Polygon:
    contours = flatten(d)
    shapes = [Polygon(c).buffer(0) for c in contours]
    if len(shapes) == 1:
        return shapes[0]
    shell = max(shapes, key=lambda s: s.area)
    for hole in shapes:
        if hole is not shell:
            shell = shell.difference(hole)
    return shell


def ellipse(cx: float, cy: float, rx: float, ry: float, rot: float) -> Polygon:
    circle = Point(0, 0).buffer(1.0, quad_segs=512)
    shape = affinity.scale(circle, rx, ry, origin=(0, 0))
    shape = affinity.rotate(shape, rot, origin=(0, 0))
    return affinity.translate(shape, cx, cy)


def polygons(geom) -> list[Polygon]:
    if geom.is_empty:
        return []
    return list(geom.geoms) if hasattr(geom, "geoms") else [geom]


def polygon_to_d(geom, tolerance: float = 0.02) -> str:
    parts: list[str] = []
    for poly in polygons(geom.simplify(tolerance, preserve_topology=True)):
        for ring in [poly.exterior, *poly.interiors]:
            coords = list(ring.coords)[:-1]
            parts.append("M" + " ".join(f"{fmt(x)} {fmt(y)}" for x, y in coords) + "Z")
    return "".join(parts)


def rotate_point(x: float, y: float, angle: float, cx: float, cy: float) -> tuple[float, float]:
    a = math.radians(angle)
    dx, dy = x - cx, y - cy
    return cx + dx * math.cos(a) - dy * math.sin(a), cy + dx * math.sin(a) + dy * math.cos(a)


def rotated_tag_path() -> str:
    """Aplica a rotação de 35° às coordenadas da etiqueta (retas e arcos circulares)."""
    angle, cx, cy = TAG_ROTATION
    tokens = re.findall(r"[MHVALZ]|-?\d+(?:\.\d+)?", TAG_PATH)
    out: list[str] = []
    x = y = 0.0
    i = 0

    def pt(px: float, py: float) -> str:
        rx, ry = rotate_point(px, py, angle, cx, cy)
        return f"{fmt(rx)} {fmt(ry)}"

    while i < len(tokens):
        cmd = tokens[i]
        i += 1
        if cmd == "M":
            x, y = float(tokens[i]), float(tokens[i + 1]); i += 2
            out.append("M" + pt(x, y))
        elif cmd == "L":
            x, y = float(tokens[i]), float(tokens[i + 1]); i += 2
            out.append("L" + pt(x, y))
        elif cmd == "H":
            x = float(tokens[i]); i += 1
            out.append("L" + pt(x, y))
        elif cmd == "V":
            y = float(tokens[i]); i += 1
            out.append("L" + pt(x, y))
        elif cmd == "A":
            rx, ry, xrot, large, sweep = (float(t) for t in tokens[i : i + 5])
            x, y = float(tokens[i + 5]), float(tokens[i + 6]); i += 7
            # Arcos da etiqueta são circulares (rx == ry): a rotação só move o ponto final.
            out.append(f"A{fmt(rx)} {fmt(ry)} {fmt(xrot)} {int(large)} {int(sweep)} " + pt(x, y))
        elif cmd == "Z":
            out.append("Z")
    return "".join(out)


def tag_polygon() -> Polygon:
    angle, cx, cy = TAG_ROTATION
    return affinity.rotate(polygon_from_path(TAG_PATH), angle, origin=(cx, cy))


# ---- Monograma ---------------------------------------------------------------------------------
@dataclass
class Mark:
    ring: object  # geometria do O já recortado
    s: Polygon
    tag: Polygon
    ring_d: str
    tag_d: str

    @property
    def bounds(self) -> tuple[float, float, float, float]:
        return unary_union([self.ring, self.s, self.tag]).bounds


def build_mark(gap: float) -> Mark:
    s = polygon_from_path(S_PATH)
    outer = ellipse(**{k: v for k, v in RING_OUTER.items()})
    inner = ellipse(**{k: v for k, v in RING_INNER.items()})
    ring = outer.difference(inner).difference(s.buffer(gap, quad_segs=64))
    # O recorte deixa um fragmento do anel preso dentro do vazio do S; ele não faz parte do desenho.
    pieces = polygons(ring)
    biggest = max(p.area for p in pieces)
    ring = unary_union([p for p in pieces if p.area >= biggest * 0.05])
    return Mark(ring=ring, s=s, tag=tag_polygon(), ring_d=polygon_to_d(ring), tag_d=rotated_tag_path())


# ---- Nome em contornos -----------------------------------------------------------------------------
@dataclass
class Name:
    d: str
    width: float
    cap_height: float


def build_name(font_path: Path, cap_units: float, origin_x: float, baseline_y: float) -> Name:
    data = font_path.read_bytes()
    face = hb.Face(data)
    hb_font = hb.Font(face)
    hb_font.set_variations({"wght": FONT_WEIGHT})
    upem = face.upem
    cap_height = TTFont(str(font_path))["OS/2"].sCapHeight
    scale = cap_units / cap_height

    buf = hb.Buffer()
    buf.add_str(NAME)
    buf.guess_segment_properties()
    hb.shape(hb_font, buf, {"kern": True, "liga": True})

    pen = SVGPathPen(None, ntos=fmt)
    cursor = 0.0
    for info, pos in zip(buf.glyph_infos, buf.glyph_positions):
        transform = (scale, 0, 0, -scale, origin_x + cursor * scale + pos.x_offset * scale, baseline_y - pos.y_offset * scale)
        hb_font.draw_glyph_with_pen(info.codepoint, TransformPen(pen, transform))
        cursor += pos.x_advance + LETTER_SPACING_EM * upem
    # O espaçamento negativo do último caractere não ocupa espaço visível.
    width = (cursor - LETTER_SPACING_EM * upem) * scale
    return Name(d=pen.getCommands(), width=width, cap_height=cap_units)


# ---- SVG ---------------------------------------------------------------------------------------
def svg_doc(view: tuple[float, float, float, float], body: str, style: str = "", title: str = "Only Seller") -> str:
    x, y, w, h = view
    style_tag = f"<style>{style}</style>" if style else ""
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{fmt(x)} {fmt(y)} {fmt(w)} {fmt(h)}" '
        f'width="{fmt(w)}" height="{fmt(h)}" role="img" aria-label="{title}">'
        f"<title>{title}</title>{style_tag}{body}</svg>\n"
    )


def paths(ring_d: str, s_d: str, tag_d: str, ink: str, accent: str, name_d: str | None = None) -> str:
    """Corpo SVG: O, S, etiqueta e (opcional) nome. ink/accent são classes ou cores diretas."""
    def attr(color: str) -> str:
        return f'class="{color[1:]}"' if color.startswith(".") else f'fill="{color}"'

    out = f'<path {attr(ink)} fill-rule="evenodd" d="{ring_d}"/>'
    out += f'<path {attr(ink)} d="{s_d}"/>'
    out += f'<path {attr(accent)} fill-rule="evenodd" d="{tag_d}"/>'
    if name_d:
        out += f'<path {attr(ink)} d="{name_d}"/>'
    return out


THEME_STYLE = f".i{{fill:{INK_LIGHT}}}.a{{fill:{ACCENT}}}@media (prefers-color-scheme:dark){{.i{{fill:{INK_DARK}}}}}"


def pad_view(bounds: tuple[float, float, float, float], extra_right: float = 0.0) -> tuple[float, float, float, float]:
    minx, miny, maxx, maxy = bounds
    minx, miny = math.floor(minx * 100) / 100, math.floor(miny * 100) / 100
    maxx, maxy = math.ceil((maxx + extra_right) * 100) / 100, math.ceil(maxy * 100) / 100
    return (minx, miny, maxx - minx, maxy - miny)


# ---- Raster (PNG/ICO) -----------------------------------------------------------------------------
def draw_geom(draw: ImageDraw.ImageDraw, geom, fill: str, background: str, matrix) -> None:
    sx, sy, ox, oy = matrix
    for poly in polygons(geom):
        draw.polygon([(x * sx + ox, y * sy + oy) for x, y in poly.exterior.coords], fill=fill)
        for hole in poly.interiors:
            draw.polygon([(x * sx + ox, y * sy + oy) for x, y in hole.coords], fill=background)


def render_icon(mark: Mark, size: int, fraction: float, rounded: bool, *, ink: str = INK_DARK, background: str = APP_BG) -> Image.Image:
    """Ícone quadrado: monograma centralizado ocupando `fraction` da largura útil, em fundo #000000."""
    ss = 8
    big = size * ss
    img = Image.new("RGBA", (big, big), background if not rounded else (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    if rounded:
        draw.rounded_rectangle([0, 0, big - 1, big - 1], radius=int(big * 0.2), fill=background)
    minx, miny, maxx, maxy = mark.bounds
    width, height = maxx - minx, maxy - miny
    scale = big * fraction / width
    ox = (big - width * scale) / 2 - minx * scale
    oy = (big - height * scale) / 2 - miny * scale
    matrix = (scale, scale, ox, oy)
    draw_geom(draw, mark.ring, ink, background, matrix)
    draw_geom(draw, mark.s, ink, background, matrix)
    draw_geom(draw, mark.tag, ACCENT, background, matrix)
    return img.resize((size, size), Image.LANCZOS)


# ---- Componente React -------------------------------------------------------------------------------
def react_module(data: dict) -> str:
    def lit(value: str) -> str:
        return '"' + value.replace("\\", "\\\\").replace('"', '\\"') + '"'

    lines = [
        "// GERADO por scripts/marca/gerar_marca.py (JON-268). Não edite à mão: rode o gerador.",
        "export const LOGO_GEOMETRY = {",
    ]
    for key, value in data.items():
        if isinstance(value, str):
            lines.append(f"  {key}: {lit(value)},")
        elif isinstance(value, (list, tuple)):
            lines.append(f"  {key}: [{', '.join(fmt(v) for v in value)}] as const,")
    lines.append("} as const;")
    return "\n".join(lines) + "\n"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--fonte", required=True, type=Path, help="Geist-Variable.ttf (SIL OFL)")
    parser.add_argument("--raiz", type=Path, default=Path.cwd(), help="raiz do repositório (padrão: pasta atual)")
    parser.add_argument("--previa", type=Path, default=None, help="pasta opcional para prévias de 16, 24, 32, 48 e 180 px")
    args = parser.parse_args()
    root: Path = args.raiz

    normal = build_mark(GAP_NORMAL)
    small = build_mark(GAP_SMALL)
    s_d = S_PATH  # o S sai exatamente como aprovado

    # --- logo completo (monograma + nome) ---
    minx, miny, maxx, maxy = normal.bounds
    cap = MARK_HEIGHT * CAP_RATIO
    gap = MARK_HEIGHT * NAME_GAP_RATIO
    name = build_name(args.fonte, cap, origin_x=maxx + gap, baseline_y=50.0 + cap / 2)
    full_view = pad_view((minx, miny, maxx + gap + name.width, maxy))
    mark_view = pad_view(normal.bounds)
    small_view = pad_view(small.bounds)

    out = root / "public" / "marca"
    out.mkdir(parents=True, exist_ok=True)

    def write(path: Path, text: str) -> None:
        path.write_text(text, encoding="utf-8")

    cls_ink, cls_acc = ".i", ".a"
    write(out / "onlyseller-logo.svg", svg_doc(full_view, paths(normal.ring_d, s_d, normal.tag_d, cls_ink, cls_acc, name.d), THEME_STYLE))
    write(out / "onlyseller-logo-fundo-claro.svg", svg_doc(full_view, paths(normal.ring_d, s_d, normal.tag_d, INK_LIGHT, ACCENT, name.d)))
    write(out / "onlyseller-logo-fundo-escuro.svg", svg_doc(full_view, paths(normal.ring_d, s_d, normal.tag_d, INK_DARK, ACCENT, name.d)))
    write(out / "onlyseller-logo-sobre-vermelho.svg", svg_doc(full_view, paths(normal.ring_d, s_d, normal.tag_d, WHITE, WHITE, name.d)))
    write(out / "onlyseller-monograma.svg", svg_doc(mark_view, paths(normal.ring_d, s_d, normal.tag_d, cls_ink, cls_acc), THEME_STYLE))
    write(out / "onlyseller-monograma-pequeno.svg", svg_doc(small_view, paths(small.ring_d, s_d, small.tag_d, cls_ink, cls_acc), THEME_STYLE))
    # Ícone da aba: monograma pequeno, preto na aba clara e branco na escura.
    write(root / "app" / "icon.svg", svg_doc(small_view, paths(small.ring_d, s_d, small.tag_d, cls_ink, cls_acc), THEME_STYLE))

    # --- PNG e ICO (monograma pequeno nos tamanhos pequenos) ---
    render_icon(normal, 180, 0.66, rounded=False).convert("RGB").save(root / "app" / "apple-icon.png", optimize=True)
    for size in (192, 512):
        # Área segura de ícone "maskable": o monograma fica dentro dos 80% centrais.
        render_icon(normal, size, 0.58, rounded=False).convert("RGB").save(out / f"onlyseller-icone-{size}.png", optimize=True)
    ico_sizes = (16, 32, 48)
    ico = [render_icon(small, s, 0.80, rounded=True) for s in ico_sizes]
    ico[-1].save(root / "app" / "favicon.ico", format="ICO", sizes=[(s, s) for s in ico_sizes], append_images=ico[:-1])
    # Prévias para conferir a olho em 16, 24, 32 e 48 px (não são entregues no app).
    preview = args.previa
    if preview:
        preview.mkdir(parents=True, exist_ok=True)
        for size in (16, 24, 32, 48, 180):
            render_icon(small if size <= 48 else normal, size, 0.80 if size <= 48 else 0.66, rounded=size <= 48).save(preview / f"icone-{size}.png")

    # --- caminhos para o componente React ---
    module = react_module(
        {
            "ringPath": normal.ring_d,
            "ringPathSmall": small.ring_d,
            "sPath": s_d,
            "tagPath": normal.tag_d,
            "namePath": name.d,
            "markViewBox": [mark_view[0], mark_view[1], mark_view[2], mark_view[3]],
            "smallViewBox": [small_view[0], small_view[1], small_view[2], small_view[3]],
            "fullViewBox": [full_view[0], full_view[1], full_view[2], full_view[3]],
        }
    )
    (root / "components" / "brand").mkdir(parents=True, exist_ok=True)
    write(root / "components" / "brand" / "logo-geometry.ts", module)

    print("viewBox monograma:", [fmt(v) for v in mark_view])
    print("viewBox pequeno  :", [fmt(v) for v in small_view])
    print("viewBox completo :", [fmt(v) for v in full_view])
    print("largura do nome  :", fmt(name.width), "altura da maiúscula:", fmt(name.cap_height))
    for f in sorted(out.glob("*")):
        print(f.relative_to(root), f.stat().st_size, "bytes")


if __name__ == "__main__":
    main()
