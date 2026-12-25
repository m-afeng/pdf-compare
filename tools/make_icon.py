#!/usr/bin/env python3
# SPDX-License-Identifier: LicenseRef-MITNC-1.1
# Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
"""用 Pillow 画一个 App 图标，并生成 AppIcon.icns。"""
import os
import subprocess
from PIL import Image, ImageDraw, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, '..', 'src', 'AppIcon.icns')
S = 1024

strip = Image.new('RGB', (1, S))
top = (104, 166, 255)
bot = (33, 85, 206)
for y in range(S):
    t = y / (S - 1)
    strip.putpixel((0, y), (round(top[0] * (1 - t) + bot[0] * t),
                            round(top[1] * (1 - t) + bot[1] * t),
                            round(top[2] * (1 - t) + bot[2] * t)))
bg = strip.resize((S, S))

mask = Image.new('L', (S, S), 0)
ImageDraw.Draw(mask).rounded_rectangle([0, 0, S - 1, S - 1], radius=225, fill=255)

img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
img.paste(bg, (0, 0), mask)
d = ImageDraw.Draw(img)

# 后面的纸
shadow = Image.new('RGBA', (S, S), (0, 0, 0, 0))
ImageDraw.Draw(shadow).rounded_rectangle([420, 210, 830, 860], radius=34, fill=(8, 30, 80, 110))
img = Image.alpha_composite(img, shadow.filter(ImageFilter.GaussianBlur(26)))
d = ImageDraw.Draw(img)
d.rounded_rectangle([420, 190, 830, 830], radius=34, fill=(255, 255, 255, 235))
for i in range(7):
    y = 300 + i * 62
    w = 300 if i not in (2, 5) else 190
    d.rounded_rectangle([468, y, 468 + w, y + 16], radius=8, fill=(178, 195, 222, 255))

# 前面的纸
shadow2 = Image.new('RGBA', (S, S), (0, 0, 0, 0))
ImageDraw.Draw(shadow2).rounded_rectangle([190, 150, 610, 800], radius=34, fill=(8, 30, 80, 150))
img = Image.alpha_composite(img, shadow2.filter(ImageFilter.GaussianBlur(30)))
d = ImageDraw.Draw(img)
d.rounded_rectangle([190, 130, 610, 780], radius=34, fill=(255, 255, 255, 255))
for i in range(7):
    y = 250 + i * 62
    w = 320 if i not in (3, 6) else 210
    d.rounded_rectangle([240, y, 240 + w, y + 17], radius=8, fill=(180, 197, 224, 255))
# 差异高亮
d.rounded_rectangle([236, 300 - 6, 236 + 330, 300 + 26], radius=10, fill=(255, 214, 222, 255))
d.rounded_rectangle([236, 300 - 6, 236 + 330, 300 + 26], radius=10, outline=(240, 68, 98, 255), width=4)
d.rounded_rectangle([242, 302, 242 + 250, 302 + 17], radius=8, fill=(226, 90, 116, 255))

# 顶部柔光
from PIL import ImageChops
gstrip = Image.new('L', (1, S))
for y in range(S):
    gstrip.putpixel((0, y), int(40 * max(0.0, 1 - y / (S * 0.55))))
gloss = Image.new('RGBA', (S, S), (255, 255, 255, 255))
gloss.putalpha(ImageChops.multiply(gstrip.resize((S, S)), mask))
img = Image.alpha_composite(img, gloss)

iconset = os.path.join(HERE, 'AppIcon.iconset')
os.system('rm -rf "%s"' % iconset)
os.makedirs(iconset, exist_ok=True)
for size in (16, 32, 128, 256, 512):
    img.resize((size, size), Image.LANCZOS).save(os.path.join(iconset, 'icon_%dx%d.png' % (size, size)))
    img.resize((size * 2, size * 2), Image.LANCZOS).save(os.path.join(iconset, 'icon_%dx%d@2x.png' % (size, size)))
img.resize((512, 512), Image.LANCZOS).save(os.path.join(HERE, 'icon-preview.png'))

subprocess.run(['iconutil', '-c', 'icns', iconset, '-o', OUT], check=True)
print('icon ->', OUT, os.path.getsize(OUT))
