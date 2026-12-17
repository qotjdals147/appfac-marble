"""앱팩마블 OG 이미지(1200×630) 생성 — og.png"""
from PIL import Image, ImageDraw, ImageFont

W, H = 1200, 630
F = "/workspace/fonts/"


def font(size, weight=700):
    return ImageFont.truetype(F + f"NotoSansKR-{weight}.ttf", size)


img = Image.new("RGB", (W, H), (230, 241, 255))
d = ImageDraw.Draw(img)
for y in range(H):
    t = y / H
    r = int(230 + (242 - 230) * t)
    g = int(241 + (244 - 241) * t)
    b = int(255 + (247 - 255) * t)
    d.line([(0, y), (W, y)], fill=(r, g, b))

# 로고 마크
d.rounded_rectangle([70, 58, 126, 114], radius=17, fill=(49, 130, 246))
d.text((98, 86), "🎲", font=font(30, 700), fill=(255, 255, 255), anchor="mm")
d.text((142, 60), "앱팩마블", font=font(34, 700), fill=(25, 31, 40))
d.text((143, 100), "한국 핫플 상권 창업 보드게임", font=font(18, 500), fill=(78, 89, 104))

d.text((68, 168), "주사위 한 번으로", font=font(66, 700), fill=(25, 31, 40))
d.text((68, 248), "내 상권을 키워라", font=font(66, 700), fill=(49, 130, 246))
d.text((72, 348), "9×9 32칸 · 상권 매입·3단계 건설·인수 · AI 대전 · 초대 링크·QR 온라인 멀티", font=font(24, 500), fill=(78, 89, 104))

# 보드 모티프: 8색 상권 칩
colors = ["#FF4D8D", "#F59E0B", "#E5484D", "#3B82F6", "#0D9488", "#65A30D", "#9333EA", "#8B5E34"]
names = ["성수·홍대", "을지로·종로", "명동·잠실", "강남·판교", "해운대·서면", "동성로·둔산", "제주", "전주·경주"]
x0, y0 = 70, 430
for i, (c, n) in enumerate(zip(colors, names)):
    cx = x0 + (i % 4) * 268
    cy = y0 + (i // 4) * 56
    d.rounded_rectangle([cx, cy, cx + 254, cy + 44], radius=12, fill=(255, 255, 255), outline=(229, 232, 235), width=1)
    d.rounded_rectangle([cx + 14, cy + 13, cx + 32, cy + 31], radius=5, fill=c)
    d.text((cx + 44, cy + 9), n, font=font(20, 700), fill=(25, 31, 40))

d.text((70, 572), "appfac-marble.pages.dev", font=font(22, 500), fill=(107, 118, 132))
badge = "무료 · 회원가입 없음"
bf = font(20, 700)
bw = d.textlength(badge, font=bf)
d.rounded_rectangle([W - 70 - bw - 34, 563, W - 70, 607], radius=22, fill=(232, 243, 255))
d.text((W - 70 - bw - 17, 572), badge, font=bf, fill=(27, 100, 218))

img.save("/workspace/apps/appfac-marble/og.png")
print("saved og.png")
