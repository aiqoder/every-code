#!/usr/bin/env python3
"""生成应用图标：橙色渐变底 + 白色老山羊侧脸（羊角穿出画面）。

build/icon.svg 是唯一的美术源文件，本脚本负责：
  1. 渲染 SVG -> build/icon.png（1024）
  2. 生成 Windows build/icon.ico 与 Linux 的 resources/icon.png（512）
  3. 调 make-mac-icon.py 生成 macOS 的 icon-mac.png 与 icon.icns

所有部件都画在同一个「山羊局部坐标」里：
    +x = 吻部朝向，-y = 头顶朝向，+y = 下颌朝向
构建时整体做一次 translate / rotate / scale 摆进 1024 画面，所以改构图只要
动 ANGLE、SCALE、OFFSET 三个常数，头、角、耳、颈、须会一起动，不会错位。

局部坐标 -> 画面（ANGLE = -20°）之后：
    吻部朝画面的右上方，脖子朝右下方伸进画面，羊角向后上方冲出画面顶边。
    整只羊是一条「右下 -> 右上」的对角线。

调试时只渲染山羊本身（浅灰底），方便看造型：
    python3 scripts/make-icon.py --preview     # -> /tmp/every-code-preview.png

渲染依赖本机 Chrome（headless 截图），缩放依赖 macOS 的 sips。
"""

from __future__ import annotations

import math
import struct
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SVG = ROOT / "build" / "icon.svg"
MASTER = ROOT / "build" / "icon.png"
LINUX_PNG = ROOT / "resources" / "icon.png"
ICO = ROOT / "build" / "icon.ico"

CANVAS = 1024
RADIUS = 232  # 圆角半径，跟系统程序坞里的其它图标保持接近

CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"

# 局部坐标 -> 画面：逆时针抬 20°，让吻部朝向右上方。
ANGLE = -20.0
SCALE = 1.3
OFFSET = (444.0, 495.0)


# ---------- 曲线工具 ----------


def fmt(value: float) -> str:
    return f"{value:.2f}".rstrip("0").rstrip(".")


def p_str(point: tuple[float, float]) -> str:
    return f"{fmt(point[0])} {fmt(point[1])}"


def smooth_path(points: list[tuple[float, float]]) -> str:
    """闭合的 Catmull-Rom 曲线转三次贝塞尔，轮廓顺滑、没有硬角。"""
    n = len(points)
    seq = [points[-1]] + list(points) + [points[0], points[1]]
    out = [f"M {p_str(points[0])}"]
    for i in range(n):
        p0, p1, p2, p3 = seq[i], seq[i + 1], seq[i + 2], seq[i + 3]
        c1 = (p1[0] + (p2[0] - p0[0]) / 6.0, p1[1] + (p2[1] - p0[1]) / 6.0)
        c2 = (p2[0] - (p3[0] - p1[0]) / 6.0, p2[1] - (p3[1] - p1[1]) / 6.0)
        out.append(f"C {p_str(c1)} {p_str(c2)} {p_str(p2)}")
    out.append("Z")
    return " ".join(out)


def bezier(ctrl: list[tuple[float, float]], t: float):
    """de Casteljau：二次、三次、任意次都支持。"""
    cur = list(ctrl)
    while len(cur) > 1:
        cur = [
            (
                cur[i][0] + (cur[i + 1][0] - cur[i][0]) * t,
                cur[i][1] + (cur[i + 1][1] - cur[i][1]) * t,
            )
            for i in range(len(cur) - 1)
        ]
    return cur[0]


def bezier_tangent(ctrl: list[tuple[float, float]], t: float):
    derived = [
        (
            (ctrl[i + 1][0] - ctrl[i][0]) * (len(ctrl) - 1),
            (ctrl[i + 1][1] - ctrl[i][1]) * (len(ctrl) - 1),
        )
        for i in range(len(ctrl) - 1)
    ]
    return bezier(derived, t)


def taper(ctrl, w0: float, w1: float, steps: int = 72, expo: float = 1.0) -> str:
    """沿曲线由半宽 w0 收到 w1 的实心带：羊角、胡须、毛簇都用它。"""
    left = []
    right = []
    for i in range(steps + 1):
        t = i / steps
        x, y = bezier(ctrl, t)
        dx, dy = bezier_tangent(ctrl, t)
        length = math.hypot(dx, dy) or 1.0
        nx, ny = -dy / length, dx / length
        w = w0 + (w1 - w0) * (t**expo)
        left.append((x + nx * w, y + ny * w))
        right.append((x - nx * w, y - ny * w))

    d = [f"M {p_str(left[0])}"]
    d += [f"L {p_str(point)}" for point in left[1:]]
    d.append(f"L {p_str(right[-1])}")
    d += [f"L {p_str(point)}" for point in reversed(right[:-1])]
    d.append(f"A {fmt(w0)} {fmt(w0)} 0 0 1 {p_str(left[0])}")
    d.append("Z")
    return " ".join(d)


def ribs(ctrl, w0: float, w1: float, count: int, expo: float, bulge: float,
         start: float = 0.1, end: float = 0.84) -> str:
    """羊角上的生长节：沿轴线排一列横弧，朝角尖方向鼓起。"""
    d = []
    for i in range(count):
        t = start + (end - start) * (i / max(1, count - 1)) ** 0.92
        x, y = bezier(ctrl, t)
        dx, dy = bezier_tangent(ctrl, t)
        length = math.hypot(dx, dy) or 1.0
        nx, ny = -dy / length, dx / length
        w = (w0 + (w1 - w0) * (t**expo)) * 0.92
        bx, by = x + dx / length * bulge, y + dy / length * bulge
        d.append(
            f"M {p_str((x + nx * w, y + ny * w))} "
            f"Q {p_str((bx, by))} {p_str((x - nx * w, y - ny * w))}"
        )
    return " ".join(d)


def frame_path() -> str:
    r = RADIUS
    s = CANVAS
    return (
        f"M {r} 0 H {s - r} "
        f"C {s - r * 0.45} 0 {s} {r * 0.45} {s} {r} "
        f"V {s - r} "
        f"C {s} {s - r * 0.45} {s - r * 0.45} {s} {s - r} {s} "
        f"H {r} "
        f"C {r * 0.45} {s} 0 {s - r * 0.45} 0 {s - r} "
        f"V {r} "
        f"C 0 {r * 0.45} {r * 0.45} 0 {r} 0 Z"
    )


# ---------- 头 ----------
# 长 374（x -52 .. 322），深 186（y -116 .. +70），长宽比 2:1，是山羊的楔形长脸。
# 顺序：鼻背 -> 鼻镜 -> 上唇 -> 嘴角 -> 下唇 -> 下巴 -> 下颌 -> 腮 -> 下颌角
# -> 喉 -> 枕后 -> 颅顶 -> 额 -> 眉骨 -> 眼窝（碟形微凹）-> 鼻梁。

HEAD = [
    (250, -84),    # 鼻梁前段
    (272, -76),    # 鼻背
    (290, -68),    # 鼻镜上缘
    (302, -50),    # 鼻尖上角
    (306, -26),    # 鼻尖（钝圆，不尖）
    (300, 0),      # 鼻尖下角
    (286, 18),     # 上唇前段
    (266, 34),     # 上唇
    (244, 46),     # 嘴角（老羊嘴角往下挂）
    (220, 60),     # 下唇
    (196, 76),     # 下巴（长须从这里出来）
    (166, 86),     # 下颌前段
    (128, 90),     # 下颌（老羊这里厚）
    (88, 84),      # 腮
    (50, 70),      # 下颌角（松垂）
    (14, 50),      # 喉
    (-14, 20),     # 喉后
    (-34, -16),    # 枕下
    (-46, -56),    # 枕后
    (-40, -92),    # 枕上
    (-12, -114),   # 两角之间
    (32, -124),    # 颅顶
    (80, -122),    # 额
    (124, -116),   # 额前段
    (162, -106),   # 眉骨（额面在这里转折）
    (196, -94),    # 眼窝前
    (224, -88),    # 碟形微凹（山羊脸特有的浅凹）
]

# 眼：杏仁形，半闭（上眼睑压下来只留一条缝），压在眉骨下方，不越出头轮廓。
EYE = "M 143 -70 C 150 -92, 186 -96, 206 -80 C 196 -56, 158 -52, 143 -70 Z"
IRIS = "M 152 -70 C 160 -88, 184 -90, 197 -78 C 187 -62, 162 -60, 152 -70 Z"

# 额前的一撮鬃毛，从两角之间探出来。
FORELOCK = [
    ([(20, -122), (12, -164), (-2, -190)], 12, 2),
    ([(54, -122), (52, -162), (42, -188)], 10, 2),
    ([(86, -118), (90, -154), (86, -180)], 8, 2),
]


# ---------- 羊角 ----------
# 五次贝塞尔：根部埋在颅顶，先向后（局部 -x）拱起、再向上冲出画面顶边。
# 老山羊的角厚而短，越往上略收细，末端被画面裁掉。
HORN_NEAR = [(18, -108), (-56, -152), (-118, -244), (-150, -368), (-140, -472), (-98, -566)]
HORN_FAR = [(68, -116), (-4, -166), (-62, -256), (-92, -376), (-82, -474), (-42, -560)]
HORN_NEAR_W = (46.0, 12.0)
HORN_FAR_W = (36.0, 10.0)


# ---------- 耳朵 ----------
# 山羊的长耳：从角根后方、后脑上面伸出来，往后下方张开，末端略塌。
EAR = [
    (-24, -78),
    (-70, -82),
    (-118, -70),
    (-156, -48),
    (-178, -22),
    (-170, 2),
    (-146, 6),
    (-112, -8),
    (-74, -30),
    (-38, -54),
    (-10, -66),
]


# ---------- 脖子 ----------
# 前端贴着喉咙往下，后端贴着枕后往下，往局部 +y（画面右下）铺成脖颈与肩胸。
# 只画到画面外就够，拉太长会显得像柱子。
NECK = [
    (206, 52),     # 颌下（压在头后面）
    (238, 146),
    (264, 258),
    (286, 380),
    (302, 510),
    (312, 650),
    (318, 800),
    (322, 960),
    (324, 1120),   # 底边（画面外）
    (60, 1120),
    (52, 960),
    (44, 800),
    (30, 650),
    (6, 512),
    (-26, 386),
    (-62, 268),
    (-96, 160),
    (-118, 76),
    (-116, 16),
    (-88, -22),    # 枕后（压在头后面）
]


# ---------- 胡须 ----------
# 老山羊的标志：下颌一绺长须，从下巴垂下来、末端收细。局部重力方向约 (-0.34, 0.94)。
BEARD = [
    ([(186, 56), (162, 146), (142, 214)], 24, 4),
    ([(168, 64), (142, 150), (120, 206)], 17, 3),
    ([(198, 44), (184, 128), (172, 190)], 12, 3),
]

# 脖子上的鬃毛：从颌后顺着颈线往下，把一大片白色打散。
MANE = [
    ([(-52, 6), (-66, 96), (-70, 176)], 16, 3),
    ([(-30, 20), (-34, 112), (-32, 190)], 14, 3),
    ([(0, 34), (6, 124), (14, 196)], 12, 3),
]

# 胸前的毛丝，顺着脖子往下走，打断身躯的大色块。
CHEST_FUR = [
    ([(246, 300), (240, 420), (232, 500)], 13, 3),
    ([(160, 330), (150, 440), (142, 520)], 12, 3),
    ([(76, 370), (62, 470), (52, 540)], 11, 3),
]


def build_svg(preview: bool = False) -> str:
    head = smooth_path(HEAD)
    neck = smooth_path(NECK)
    ear = smooth_path(EAR)

    horn_near = taper(HORN_NEAR, *HORN_NEAR_W, expo=0.5)
    horn_far = taper(HORN_FAR, *HORN_FAR_W, expo=0.5)
    ribs_near = ribs(HORN_NEAR, *HORN_NEAR_W, 18, 0.5, 12)
    ribs_far = ribs(HORN_FAR, *HORN_FAR_W, 15, 0.5, 10, end=0.8)

    beard = " ".join(taper(ctrl, w0, w1, expo=0.8) for ctrl, w0, w1 in BEARD)
    beard_shadow = " ".join(
        taper(ctrl, w0 * 0.9, w1, expo=0.8) for ctrl, w0, w1 in BEARD
    )
    mane = " ".join(taper(ctrl, w0, w1, expo=0.85) for ctrl, w0, w1 in MANE)
    chest_fur = " ".join(taper(ctrl, w0, w1, expo=0.9) for ctrl, w0, w1 in CHEST_FUR)
    forelock = " ".join(taper(ctrl, w0, w1) for ctrl, w0, w1 in FORELOCK)

    background = (
        f'<rect width="{CANVAS}" height="{CANVAS}" fill="#EFEAE3"/>'
        if preview
        else f"""<rect width="{CANVAS}" height="{CANVAS}" fill="url(#bg)"/>
    <rect width="{CANVAS}" height="{CANVAS}" fill="url(#glow)"/>
    <rect width="{CANVAS}" height="{CANVAS}" fill="url(#depth)"/>"""
    )
    transform = (
        f"translate({fmt(OFFSET[0])} {fmt(OFFSET[1])}) "
        f"rotate({fmt(ANGLE)}) scale({fmt(SCALE)})"
    )

    return f"""<svg xmlns="http://www.w3.org/2000/svg" width="{CANVAS}" height="{CANVAS}" viewBox="0 0 {CANVAS} {CANVAS}">
  <defs>
    <linearGradient id="bg" x1="0.04" y1="0" x2="0.94" y2="1">
      <stop offset="0" stop-color="#FFDD99"/>
      <stop offset="0.26" stop-color="#FFB050"/>
      <stop offset="0.58" stop-color="#FB831E"/>
      <stop offset="0.84" stop-color="#E7610C"/>
      <stop offset="1" stop-color="#C54206"/>
    </linearGradient>
    <radialGradient id="glow" cx="0.16" cy="0.05" r="0.86">
      <stop offset="0" stop-color="#FFF9EB" stop-opacity="0.72"/>
      <stop offset="0.5" stop-color="#FFD99F" stop-opacity="0.2"/>
      <stop offset="1" stop-color="#FFC97F" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="depth" cx="0.97" cy="0.98" r="0.72">
      <stop offset="0" stop-color="#8A2400" stop-opacity="0.46"/>
      <stop offset="1" stop-color="#8A2400" stop-opacity="0"/>
    </radialGradient>

    <linearGradient id="hornFill" x1="0.05" y1="0" x2="0.95" y2="1">
      <stop offset="0" stop-color="#FFFFFF"/>
      <stop offset="0.45" stop-color="#FFF8F1"/>
      <stop offset="1" stop-color="#EFC29E"/>
    </linearGradient>
    <linearGradient id="hornFarFill" x1="0.05" y1="0" x2="0.95" y2="1">
      <stop offset="0" stop-color="#FFD3B0"/>
      <stop offset="1" stop-color="#D2854F"/>
    </linearGradient>
    <linearGradient id="neckFill" x1="0.05" y1="0" x2="0.95" y2="0.9">
      <stop offset="0" stop-color="#FFFBF6"/>
      <stop offset="0.5" stop-color="#FFE9D5"/>
      <stop offset="1" stop-color="#E8A177"/>
    </linearGradient>
    <linearGradient id="earFill" x1="0" y1="0.1" x2="0.9" y2="0.9">
      <stop offset="0" stop-color="#FFFCF8"/>
      <stop offset="0.55" stop-color="#FAD7BC"/>
      <stop offset="1" stop-color="#DE9265"/>
    </linearGradient>
    <linearGradient id="headFill" x1="0.15" y1="0.05" x2="0.9" y2="1">
      <stop offset="0" stop-color="#FFFFFF"/>
      <stop offset="0.5" stop-color="#FFFCF8"/>
      <stop offset="0.82" stop-color="#FFF0E2"/>
      <stop offset="1" stop-color="#F7D2B6"/>
    </linearGradient>
    <linearGradient id="jawShade" x1="0.2" y1="0.2" x2="0.75" y2="1">
      <stop offset="0.3" stop-color="#EFA977" stop-opacity="0"/>
      <stop offset="0.72" stop-color="#EDA678" stop-opacity="0.18"/>
      <stop offset="1" stop-color="#C36839" stop-opacity="0.45"/>
    </linearGradient>
    <radialGradient id="skullShade" cx="0.3" cy="0.18" r="0.85">
      <stop offset="0" stop-color="#FFFFFF" stop-opacity="0"/>
      <stop offset="0.6" stop-color="#F7CBAB" stop-opacity="0"/>
      <stop offset="1" stop-color="#E29A6B" stop-opacity="0.28"/>
    </radialGradient>
    <clipPath id="clip"><path d="{frame_path()}"/></clipPath>
    <clipPath id="headClip"><path d="{head}"/></clipPath>
  </defs>

  <g clip-path="url(#clip)">
    {background}

    <g transform="{transform}">

      <!-- 身躯：从画面右下角斜伸进来 -->
      <path d="{neck}" fill="url(#neckFill)"/>
      <g fill="#DA9569" opacity="0.16">{mane}</g>
      <g fill="#FFFBF6" opacity="0.5">{chest_fur}</g>

      <!-- 远侧羊角 -->
      <path d="{horn_far}" fill="url(#hornFarFill)"/>
      <path d="{horn_far}" fill="none" stroke="#C97B48" stroke-width="2.5" opacity="0.5"/>
      <path d="{ribs_far}" stroke="#C97B48" stroke-width="3" fill="none" opacity="0.34" stroke-linecap="round"/>

      <!-- 耳朵 -->
      <path d="{ear}" fill="url(#earFill)"/>
      <path d="M -30 -68 C -76 -60, -126 -38, -166 -6"
            stroke="#DB8F62" stroke-width="9" fill="none" opacity="0.24" stroke-linecap="round"/>
      <path d="{ear}" fill="none" stroke="#D5854F" stroke-width="3" opacity="0.18"/>

      <!-- 近侧羊角：冲出画面顶边 -->
      <path d="{horn_near}" fill="url(#hornFill)"/>
      <path d="{horn_near}" fill="none" stroke="#F0C3A0" stroke-width="2.5" opacity="0.4"/>
      <path d="{ribs_near}" stroke="#D89765" stroke-width="4" fill="none" opacity="0.5" stroke-linecap="round"/>

      <!-- 头：投在脖子上的影子，把头和身躯分开 -->
      <path d="{head}" fill="#A84B12" opacity="0.22" transform="translate(10 14)"/>

      <path d="{head}" fill="url(#headFill)"/>
      <g clip-path="url(#headClip)">
        <path d="{head}" fill="url(#skullShade)"/>
        <path d="{head}" fill="url(#jawShade)"/>
        <!-- 老年松弛线条：颧骨、下颌各一道浅影 -->
        <path d="M 64 14 C 102 42, 148 44, 178 28"
              stroke="#E3A074" stroke-width="7" fill="none" opacity="0.16" stroke-linecap="round"/>
        <path d="M 48 46 C 90 72, 140 74, 172 56"
              stroke="#E3A074" stroke-width="6" fill="none" opacity="0.12" stroke-linecap="round"/>
        <!-- 额面与鼻梁高光 -->
        <path d="M 6 -112 C 48 -130, 96 -126, 126 -108"
              stroke="#FFFFFF" stroke-width="22" fill="none" opacity="0.42" stroke-linecap="round"/>
        <path d="M 214 -94 C 234 -90, 256 -84, 272 -76"
              stroke="#FFFFFF" stroke-width="11" fill="none" opacity="0.28" stroke-linecap="round"/>
      </g>

      <!-- 眼：半闭的横瞳，眼尾两道皱纹 -->
      <g>
        <path d="{EYE}" fill="#FFFDF9"/>
        <path d="{IRIS}" fill="#C79040"/>
        <path d="M 150 -72 C 162 -86, 188 -88, 200 -79"
              stroke="#2B1509" stroke-width="8" fill="none" stroke-linecap="round"/>
        <path d="M 158 -82 C 168 -87, 184 -87, 194 -82"
              stroke="#FFFFFF" stroke-width="3" fill="none" stroke-linecap="round" opacity="0.7"/>
        <path d="M 134 -88 C 144 -116, 190 -120, 218 -102"
              stroke="#8A4118" stroke-width="9" fill="none" stroke-linecap="round"/>
        <path d="M 218 -102 L 234 -112 M 218 -88 L 234 -84"
              stroke="#8A4118" stroke-width="4" fill="none" stroke-linecap="round" opacity="0.45"/>
        <path d="M 140 -56 C 160 -46, 184 -50, 200 -62"
              stroke="#E3A074" stroke-width="6" fill="none" stroke-linecap="round" opacity="0.26"/>
        <path d="M 132 -32 C 154 -22, 178 -26, 194 -38"
              stroke="#E3A074" stroke-width="5" fill="none" stroke-linecap="round" opacity="0.13"/>
        <path d="M 152 -110 C 176 -122, 202 -118, 216 -106"
              stroke="#EBBE97" stroke-width="6" fill="none" stroke-linecap="round" opacity="0.2"/>
      </g>

      <!-- 鼻孔与嘴 -->
      <path d="M 276 -46 C 286 -54, 296 -48, 294 -34 C 284 -26, 274 -34, 276 -46 Z"
            fill="#C4723F" opacity="0.4"/>
      <path d="M 254 48 C 268 46, 282 40, 292 30"
            stroke="#B65F2D" stroke-width="6" fill="none" stroke-linecap="round" opacity="0.2"/>
      <path d="M 250 60 C 254 66, 258 70, 262 72"
            stroke="#B65F2D" stroke-width="4.5" fill="none" stroke-linecap="round" opacity="0.12"/>

      <!-- 长须（先垫柔影，再压上白须） -->
      <path d="{beard_shadow}" fill="#D98F5F" opacity="0.2"/>
      <path d="{beard}" fill="url(#headFill)"/>
    </g>
  </g>
</svg>
"""


# ---------- 输出 ----------


def render(source: Path, target: Path) -> None:
    if not Path(CHROME).exists():
        raise SystemExit(f"找不到 Chrome: {CHROME}")
    subprocess.check_call(
        [
            CHROME,
            "--headless=new",
            "--disable-gpu",
            "--hide-scrollbars",
            "--force-device-scale-factor=1",
            "--default-background-color=00000000",
            f"--screenshot={target}",
            f"--window-size={CANVAS},{CANVAS}",
            source.as_uri(),
        ],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )


def resize(source: Path, target: Path, size: int) -> None:
    subprocess.check_call(
        ["sips", "-z", str(size), str(size), str(source), "--out", str(target)],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )


def build_ico() -> None:
    sizes = [16, 24, 32, 48, 64, 128, 256]
    tmp = Path("/tmp/every-code-ico")
    tmp.mkdir(exist_ok=True)
    payloads = []
    for size in sizes:
        out = tmp / f"{size}.png"
        resize(MASTER, out, size)
        payloads.append((size, out.read_bytes()))

    header = struct.pack("<HHH", 0, 1, len(payloads))
    offset = 6 + 16 * len(payloads)
    entries = b""
    body = b""
    for size, data in payloads:
        entries += struct.pack(
            "<BBBBHHII", size % 256, size % 256, 0, 0, 1, 32, len(data), offset
        )
        body += data
        offset += len(data)
    ICO.write_bytes(header + entries + body)


def png_info(path: Path):
    data = path.read_bytes()
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        raise SystemExit(f"不是 PNG: {path}")
    return struct.unpack(">IIBB", data[16:26])


def preview() -> None:
    tmp = Path("/tmp/every-code-preview.svg")
    tmp.write_text(build_svg(preview=True))
    out = Path("/tmp/every-code-preview.png")
    render(tmp, out)
    print(f"wrote {out}")


def main() -> None:
    if "--preview" in sys.argv:
        preview()
        return

    SVG.write_text(build_svg())
    render(SVG, MASTER)
    if png_info(MASTER) != (CANVAS, CANVAS, 8, 6):
        raise SystemExit(f"渲染结果异常: {png_info(MASTER)}")
    resize(MASTER, LINUX_PNG, 512)
    build_ico()
    subprocess.check_call(["python3", str(ROOT / "scripts" / "make-mac-icon.py")])
    print(f"wrote {SVG.relative_to(ROOT)}")
    print(f"wrote {MASTER.relative_to(ROOT)}")
    print(f"wrote {ICO.relative_to(ROOT)}")
    print(f"wrote {LINUX_PNG.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
