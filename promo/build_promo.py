# 论文白板宣传片剪辑脚本：raw/rec2f.mkv -> paper-canvas-promo.mp4
import subprocess, os, shutil
os.chdir(os.path.dirname(os.path.abspath(__file__)))
FF = r"D:\msys64\ucrt64\bin\ffmpeg.exe"
SRC = "raw/rec2f.mkv"
os.makedirs("build", exist_ok=True)
if not os.path.exists("build/font.ttc"):
    shutil.copy(r"C:\Windows\Fonts\msyh.ttc", "build/font.ttc")

# (起, 止, 倍速, 字幕)
SEGS = [
    (8, 14, 1.0, "在 Antigravity 里打开「论文白板」：整篇 π0.5 铺在无限画布上"),
    (14, 30, 1.6, "引言、相关工作折成一句话摘要，想看再展开原文"),
    (30, 62, 1.8, "点原文里难懂的公式 → 连线跳到预生成的多步推导链"),
    (62, 84, 1.3, "推导配玩具数字实验：拖滑块、点「梯度下降一步」看损失变化"),
    (84, 100, 1.0, "缩小看全景：原文在左，推导卡片顺着连线排开"),
    (122, 132, 1.0, "T 键：中文和原文在同一位置互换"),
    (132, 176, 3.5, "没翻的段落交给对话里的 AI 实时补译，边翻边回填"),
    (184, 236, 1.8, "手写笔、荧光笔、按笔画擦除、文字批注，都锚在原文上"),
    (238, 252, 1.0, "框选任意一段 → 弹出提问卡"),
    (276, 292, 1.0, "一键「发给当前对话 AI」，Antigravity 里的 Gemini 直接接手"),
    (292, 350, 3.0, "Gemini 在对话里逐个符号讲清楚"),
    (352, 362, 1.0, "笔记面板：批注和问答汇总，一键复制 Markdown"),
    (365, 373, 1.0, "MCP 工具：在对话里让 Agent 读笔记、取推导链"),
    (373, 418, 3.0, "MCP 工具：在对话里让 Agent 读笔记、取推导链"),
    (418, 436, 1.0, "看不懂的公式，一步一步推给你看"),
]

W, H = 1920, 1080
BASE = f"scale=1824:1080:flags=lanczos,pad={W}:{H}:48:0:color=0x111111"
FONT = "fontfile=build/font.ttc"


def card(name, lines, dur=3.5):
    vf = []
    for i, (txt, size, color, dy) in enumerate(lines):
        tf = f"build/{name}_{i}.txt"
        open(tf, "w", encoding="utf-8").write(txt)
        vf.append(f"drawtext={FONT}:textfile={tf}:fontsize={size}:fontcolor={color}:x=(w-tw)/2:y=(h-th)/2+{dy}")
    vf.append(f"fade=in:0:12,fade=out:st={dur-0.5}:d=0.5")
    out = f"build/{name}.mp4"
    subprocess.run([FF, "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i",
                    f"color=c=0x0f1115:s={W}x{H}:r=30:d={dur}", "-vf", ",".join(vf),
                    "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p", out], check=True)
    return out


parts = [card("title", [("论文白板 · Paper Canvas", 96, "white", -70),
                        ("把读不懂的论文，摊在一张能推导、能提问、能记笔记的画布上", 40, "0xb8c4d6", 40),
                        ("演示论文：π0.5（arXiv 2504.16054）· 运行环境：Antigravity", 30, "0x7d8796", 110)])]

for i, (a, b, sp, cap) in enumerate(SEGS):
    tf = f"build/cap{i}.txt"
    open(tf, "w", encoding="utf-8").write(cap)
    dur = (b - a) / sp
    vf = (f"setpts=(PTS-STARTPTS)/{sp},fps=30,{BASE},"
          f"drawbox=x=0:y=ih-96:w=iw:h=96:color=black@0.62:t=fill,"
          f"drawtext={FONT}:textfile={tf}:fontsize=40:fontcolor=white:x=(w-tw)/2:y=h-72,"
          f"fade=in:0:6,fade=out:st={dur-0.2:.2f}:d=0.2")
    out = f"build/seg{i:02d}.mp4"
    subprocess.run([FF, "-hide_banner", "-loglevel", "error", "-y", "-ss", str(a), "-t", str(b - a), "-i", SRC,
                    "-vf", vf, "-an", "-c:v", "libx264", "-preset", "medium", "-crf", "20",
                    "-pix_fmt", "yuv420p", out], check=True)
    parts.append(out)
    print("seg", i, f"{dur:.1f}s")

parts.append(card("end", [("论文白板 · Paper Canvas", 80, "white", -60),
                          ("预生成推导链 · 原位中英互换 · 手写批注 · 框选问 AI · MCP 工具", 36, "0xb8c4d6", 40)], 4))

with open("build/list.txt", "w", encoding="utf-8") as f:
    for p in parts:
        f.write(f"file '{os.path.basename(p)}'\n")
subprocess.run([FF, "-hide_banner", "-loglevel", "error", "-y", "-f", "concat", "-safe", "0", "-i", "build/list.txt",
                "-c", "copy", "-movflags", "+faststart", "paper-canvas-promo.mp4"], check=True)
print("done")
