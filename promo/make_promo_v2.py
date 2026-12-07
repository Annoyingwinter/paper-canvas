# 论文白板宣传片 v2：动态排版 + 卡片化录屏，约 55 秒
# 用法：python make_promo_v2.py  -> paper-canvas-promo-v2.mp4
import os, subprocess, math
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageFilter

os.chdir(os.path.dirname(os.path.abspath(__file__)))
FF = r"D:\msys64\ucrt64\bin\ffmpeg.exe"
SRC = "raw/rec2f.mkv"
OUT = "paper-canvas-promo-v2.mp4"
W, H, FPS = 1920, 1080, 30
FB = r"C:\Windows\Fonts\HarmonyOS_Sans_SC_Bold.ttf"
FR = r"C:\Windows\Fonts\HarmonyOS_Sans_SC_Regular.ttf"
ACC = (255, 92, 77)      # 和白板里推导连线同色的珊瑚红
INK = (236, 240, 247)
SUB = (150, 162, 180)


def font(p, s):
    return ImageFont.truetype(p, s)


def ease(t):  # easeOutCubic
    t = min(max(t, 0.0), 1.0)
    return 1 - (1 - t) ** 3


def ease_io(t):
    t = min(max(t, 0.0), 1.0)
    return t * t * (3 - 2 * t)


# ---------- 背景：深色 + 点阵（呼应无限画布） ----------
def make_bg():
    y = np.linspace(0, 1, H)[:, None]
    x = np.linspace(0, 1, W)[None, :]
    r = 14 + 10 * x * (1 - y)
    g = 17 + 12 * x * (1 - y)
    b = 24 + 22 * x * (1 - y)
    img = np.stack([r + 0 * y, g + 0 * y, b + 0 * y], -1)
    img = Image.fromarray(np.clip(img, 0, 255).astype(np.uint8)).convert("RGBA")
    d = ImageDraw.Draw(img)
    for gx in range(24, W, 48):
        for gy in range(24, H, 48):
            d.point((gx, gy), fill=(70, 80, 98, 255))
    return img


BG = make_bg()


def text_layer(txt, fnt, color, maxw=None, spacing=14):
    lines = []
    if maxw:
        cur = ""
        for ch in txt:
            if fnt.getlength(cur + ch) > maxw and cur:
                lines.append(cur); cur = ch
            else:
                cur += ch
        lines.append(cur)
    else:
        lines = txt.split("\n")
    asc, desc = fnt.getmetrics()
    lh = asc + desc + spacing
    w = int(max(fnt.getlength(l) for l in lines)) + 4
    img = Image.new("RGBA", (w, lh * len(lines)), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    for i, l in enumerate(lines):
        d.text((0, i * lh), l, font=fnt, fill=color + (255,))
    return img


def paste(base, layer, x, y, alpha=1.0):
    if alpha <= 0:
        return
    if alpha < 1:
        a = layer.getchannel("A").point(lambda v: int(v * alpha))
        layer = layer.copy(); layer.putalpha(a)
    base.alpha_composite(layer, (int(x), int(y)))


def rounded_mask(w, h, r):
    m = Image.new("L", (w, h), 0)
    ImageDraw.Draw(m).rounded_rectangle((0, 0, w - 1, h - 1), r, fill=255)
    return m


_shadow_cache = {}


def shadow(w, h):
    k = (w, h)
    if k not in _shadow_cache:
        pad = 60
        s = Image.new("RGBA", (w + 2 * pad, h + 2 * pad), (0, 0, 0, 0))
        ImageDraw.Draw(s).rounded_rectangle((pad, pad + 18, pad + w, pad + h + 18), 22, fill=(0, 0, 0, 170))
        _shadow_cache[k] = s.filter(ImageFilter.GaussianBlur(28))
    return _shadow_cache[k]


# ---------- 录屏读取 ----------
class Clip:
    """依次播放若干 (起, 止, 倍速) 片段，裁剪到 crop=(x,y,w,h)，缩放到 size。"""

    def __init__(self, parts, crop, size):
        self.parts, self.crop, self.size = parts, crop, size
        self.idx, self.proc, self.last = -1, None, None
        self.frames_left = 0
        self._next()

    def _next(self):
        if self.proc:
            self.proc.stdout.close(); self.proc.wait()
        self.idx += 1
        if self.idx >= len(self.parts):
            self.proc = None; return
        a, b, sp = self.parts[self.idx]
        x, y, w, h = self.crop
        vf = f"setpts=(PTS-STARTPTS)/{sp},fps={FPS},crop={w}:{h}:{x}:{y},scale={self.size[0]}:{self.size[1]}:flags=lanczos"
        self.proc = subprocess.Popen([FF, "-loglevel", "error", "-ss", str(a), "-t", str(b - a), "-i", SRC,
                                      "-vf", vf, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
                                     stdout=subprocess.PIPE, bufsize=10 ** 8)
        self.frames_left = int(round((b - a) / sp * FPS))

    def read(self):
        while self.proc and self.frames_left <= 0:
            self._next()
        if self.proc:
            n = self.size[0] * self.size[1] * 3
            buf = self.proc.stdout.read(n)
            self.frames_left -= 1
            if len(buf) == n:
                self.last = Image.frombuffer("RGB", self.size, buf, "raw", "RGB", 0, 1)
        return self.last

    @property
    def duration(self):
        return sum((b - a) / sp for a, b, sp in self.parts)


def grab(t, crop, size):
    x, y, w, h = crop
    raw = subprocess.run([FF, "-loglevel", "error", "-ss", str(t), "-i", SRC, "-frames:v", "1",
                          "-vf", f"crop={w}:{h}:{x}:{y},scale={size[0]}:{size[1]}",
                          "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], capture_output=True).stdout
    return Image.frombuffer("RGB", size, raw, "raw", "RGB", 0, 1)


def fit(crop, maxw, maxh):
    _, _, w, h = crop
    s = min(maxw / w, maxh / h)
    return int(w * s) // 2 * 2, int(h * s) // 2 * 2


# ---------- 素材区域（源视频 1920x1136） ----------
FULL = (0, 0, 1920, 1136)
APP = (360, 40, 1200, 1000)          # 对话 + 白板上的提问卡
PAPER = (1040, 280, 580, 480)        # 公式 (1) 附近的两段正文
CHAIN = (760, 60, 1160, 1076)        # 论文 + 推导链
TOY = (1010, 250, 700, 720)          # “拿苹果”小实验
INKR = (980, 190, 800, 720)          # 公式附近的批注
CHAT = (360, 40, 820, 1000)          # 对话区

BEATS = [
    dict(no="01", head="点一下公式，\n推导一步步摊开",
         sub="原文里难懂的公式都连着一条预生成的推导链：每步只做一件事，配大白话和代入数字。",
         parts=[(30, 62, 5.0)], crop=CHAIN),
    dict(no="02", head="拖一下滑块，\n公式就动起来",
         sub="每条推导配一个玩具实验：改概率、点「梯度下降一步」，看损失怎么变。",
         parts=[(62, 84, 3.4)], crop=TOY),
    dict(no="03", head="按 T，\n中英原地互换",
         sub="译文就在原文的位置上，不用左右对照找行。没翻的段落交给对话 AI 实时补。",
         parts=[(121, 132, 1.4)], crop=PAPER),
    dict(no="04", head="直接在论文上\n圈、画、写",
         sub="细笔、荧光笔、按笔画擦除、文字批注，都锚在原文对应的位置。",
         parts=[(184, 236, 8.0)], crop=INKR),
    dict(no="05", head="框一段，\n让 AI 讲清楚",
         sub="框选任意内容，一键发给 Antigravity 对话里的 Gemini，逐个符号讲给你听。",
         parts=[(240, 250, 2.5), (283, 343, 15.0)], crop=APP),
    dict(no="06", head="Agent 也能\n读你的白板",
         sub="自带 MCP 工具：在对话里让 Agent 读笔记、取推导链、载入新论文。",
         parts=[(365, 373, 2.5), (395, 418, 6.0)], crop=CHAT),
]

CARD_BOX = (1080, 900)   # 录屏卡片最大尺寸
CARD_CX, CARD_CY = 1300, 540
TEXT_X = 110

encoder = subprocess.Popen([FF, "-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24",
                            "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-",
                            "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p",
                            "-movflags", "+faststart", OUT], stdin=subprocess.PIPE)
nframes = 0


def emit(img):
    global nframes
    encoder.stdin.write(img.convert("RGB").tobytes())
    nframes += 1


def draw_card(frame, img, cx, cy, alpha, scale=1.0, zoom=1.0):
    w, h = img.size
    if zoom != 1.0:   # 慢推镜：从中心裁一小块再放回原尺寸
        zw, zh = int(w / zoom), int(h / zoom)
        img = img.crop(((w - zw) // 2, (h - zh) // 2, (w - zw) // 2 + zw, (h - zh) // 2 + zh)).resize((w, h), Image.BILINEAR)
    if scale != 1.0:
        w2, h2 = int(w * scale), int(h * scale)
        img = img.resize((w2, h2), Image.BILINEAR); w, h = w2, h2
    sh = shadow(w, h)
    paste(frame, sh, cx - w / 2 - 60, cy - h / 2 - 60, alpha)
    card = img.convert("RGBA")
    card.putalpha(rounded_mask(w, h, 18).point(lambda v: int(v * alpha)))
    frame.alpha_composite(card, (int(cx - w / 2), int(cy - h / 2)))
    # 细描边
    o = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    ImageDraw.Draw(o).rounded_rectangle((0, 0, w - 1, h - 1), 18, outline=(255, 255, 255, int(40 * alpha)), width=2)
    frame.alpha_composite(o, (int(cx - w / 2), int(cy - h / 2)))


# ---------- 1. 开场 ----------
q1 = text_layer("读论文，", font(FB, 96), INK)
q2 = text_layer("卡在公式上？", font(FB, 96), ACC)
t_big = text_layer("论文白板", font(FB, 150), INK)
t_en = text_layer("PAPER  CANVAS", font(FB, 40), ACC)
t_tag = text_layer("把一篇论文摊成一张能推导、能提问、能记笔记的画布", font(FR, 40), SUB)
formula = grab(121, (1140, 405, 340, 110), (1020, 330))  # 原文里的公式 (1) 局部，做开场背景

T = 4.6
for i in range(int(T * FPS)):
    t = i / FPS
    f = BG.copy()
    if t < 2.4:
        a_out = 1 - ease((t - 2.0) / 0.4)
        fa = ease(t / 0.8) * 0.55 * a_out
        fl = formula.convert("RGBA"); fl.putalpha(int(255 * fa))
        sc = 1 + 0.06 * t
        fl = fl.resize((int(1020 * sc), int(330 * sc)), Image.BILINEAR)
        f.alpha_composite(fl, (int(W / 2 - fl.width / 2), 120))
        y = 600 - 30 * ease(t / 0.6)
        paste(f, q1, W / 2 - (q1.width + q2.width) / 2, y, ease(t / 0.6) * a_out)
        y2 = 600 - 30 * ease((t - 0.45) / 0.6)
        paste(f, q2, W / 2 - (q1.width + q2.width) / 2 + q1.width, y2, ease((t - 0.45) / 0.6) * a_out)
    else:
        u = t - 2.4
        s = 0.92 + 0.08 * ease(u / 0.6)
        tb = t_big.resize((int(t_big.width * s), int(t_big.height * s)), Image.BILINEAR)
        paste(f, tb, W / 2 - tb.width / 2, 360 - tb.height / 2 + 40, ease(u / 0.5))
        paste(f, t_en, W / 2 - t_en.width / 2, 520, ease((u - 0.25) / 0.5))
        lw = int(420 * ease((u - 0.2) / 0.7))
        ImageDraw.Draw(f).rectangle((W / 2 - lw / 2, 590, W / 2 + lw / 2, 594), fill=ACC + (255,))
        paste(f, t_tag, W / 2 - t_tag.width / 2, 630 + 20 * (1 - ease((u - 0.45) / 0.6)), ease((u - 0.45) / 0.6))
    emit(f)

# ---------- 2. 在 Antigravity 里打开（整窗口） ----------
c0 = Clip([(8, 14, 1.6)], FULL, fit(FULL, 1500, 860))
h0 = text_layer("就在 Antigravity 里打开", font(FB, 52), INK)
d0 = c0.duration
for i in range(int(d0 * FPS)):
    t = i / FPS
    f = BG.copy()
    img = c0.read()
    a = ease(t / 0.5) * (1 - ease((t - (d0 - 0.35)) / 0.35))
    draw_card(f, img, W / 2, 600, a, 0.94 + 0.06 * ease(t / 0.6), 1 + 0.05 * t / d0)
    paste(f, h0, W / 2 - h0.width / 2, 80 + 20 * (1 - ease(t / 0.5)), a)
    emit(f)

# ---------- 3. 六个功能 ----------
fh, fs, fn = font(FB, 76), font(FR, 34), font(FB, 30)
for bi, b in enumerate(BEATS):
    size = fit(b["crop"], *CARD_BOX)
    clip = Clip(b["parts"], b["crop"], size)
    d = clip.duration
    head = text_layer(b["head"], fh, INK, spacing=18)
    sub = text_layer(b["sub"], fs, SUB, maxw=560, spacing=16)
    num = text_layer(b["no"] + " / 06", fn, ACC)
    ty = 540 - (head.height + 40 + sub.height) / 2
    for i in range(int(d * FPS)):
        t = i / FPS
        f = BG.copy()
        img = clip.read()
        out = 1 - ease_io((t - (d - 0.3)) / 0.3)
        ain = ease(t / 0.55)
        draw_card(f, img, CARD_CX + 90 * (1 - ain), CARD_CY, ain * out, 0.95 + 0.05 * ain, 1 + 0.07 * ease_io(t / d))
        paste(f, num, TEXT_X, ty - 70 + 16 * (1 - ease(t / 0.4)), ease(t / 0.4) * out)
        bar = int(120 * ease((t - 0.1) / 0.5))
        ImageDraw.Draw(f).rectangle((TEXT_X, ty - 22, TEXT_X + bar, ty - 18), fill=ACC + (int(255 * out),))
        paste(f, head, TEXT_X, ty + 24 * (1 - ease((t - 0.12) / 0.5)), ease((t - 0.12) / 0.5) * out)
        paste(f, sub, TEXT_X, ty + head.height + 40 + 24 * (1 - ease((t - 0.3) / 0.5)), ease((t - 0.3) / 0.5) * out)
        # 底部进度点
        dd = ImageDraw.Draw(f)
        for k in range(6):
            x0 = TEXT_X + k * 34
            dd.rounded_rectangle((x0, 980, x0 + 24, 986), 3,
                                 fill=(ACC + (255,)) if k == bi else (60, 68, 84, 255))
        emit(f)

# ---------- 4. 结尾 ----------
tiles = [grab(t, c, (600, 380)) for t, c in [(45, CHAIN), (80, TOY), (215, INKR), (330, APP)]]
e_big = text_layer("论文白板", font(FB, 120), INK)
e_en = text_layer("PAPER  CANVAS", font(FB, 36), ACC)
e_tag = text_layer("推导链 · 玩具实验 · 中英互换 · 手写批注 · 框选问 AI · MCP", font(FR, 34), SUB)
T = 4.8
for i in range(int(T * FPS)):
    t = i / FPS
    f = BG.copy()
    for k, tile in enumerate(tiles):
        cx = W / 2 + (-330 if k % 2 == 0 else 330)
        cy = H / 2 + (-210 if k < 2 else 210)
        a = ease((t - 0.08 * k) / 0.5) * 0.28
        draw_card(f, tile, cx, cy, a, 0.9 + 0.1 * ease((t - 0.08 * k) / 0.6))
    veil = Image.new("RGBA", (W, H), (12, 14, 20, int(110 * ease(t / 0.6))))
    f.alpha_composite(veil)
    u = t - 0.5
    paste(f, e_big, W / 2 - e_big.width / 2, 380 + 20 * (1 - ease(u / 0.6)), ease(u / 0.6))
    paste(f, e_en, W / 2 - e_en.width / 2, 530, ease((u - 0.2) / 0.5))
    paste(f, e_tag, W / 2 - e_tag.width / 2, 610, ease((u - 0.4) / 0.6))
    fade = 1 - ease_io((t - (T - 0.6)) / 0.6)
    if fade < 1:
        f.alpha_composite(Image.new("RGBA", (W, H), (0, 0, 0, int(255 * (1 - fade)))))
    emit(f)

encoder.stdin.close(); encoder.wait()
print(f"{OUT}: {nframes / FPS:.1f}s")
