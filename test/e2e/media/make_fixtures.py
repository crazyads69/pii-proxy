"""Writes PII-bearing images and a PDF into argv[1]; prints the raw values as JSON."""
import json, sys, os
from PIL import Image, ImageDraw, ImageFont
import pymupdf

out = sys.argv[1]
SANS = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
MONO = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf"
RAW = {
    "name": "Trần Thị Bảo Ngọc", "cccd": "079198012345", "phone": "0912 345 678", "email": "bao.ngoc.tran@gmail.com",
    "card": "4111 1111 1111 1111", "name2": "Nguyễn Văn An", "phone2": "0987654321", "email2": "an.nguyen@acme.vn",
    "cccd2": "001203004567", "ghp": "ghp_Zq3Lm8Xk2Rt7Vn4Pw9Yb1Cd6Ef0Gh5Jk7Mn2Q", "acct": "190366551234",
    "name3": "Lê Hoàng Phúc", "phone3": "0903 111 222",
}

def draw(path, font, size, bg, fg, lines, scale=1):
    f = ImageFont.truetype(font, size * scale)
    w = max(int(f.getlength(l)) for l in lines) + 60 * scale
    h = len(lines) * int(size * scale * 1.7) + 40 * scale
    im = Image.new("RGB", (w, h), bg); d = ImageDraw.Draw(im)
    for i, l in enumerate(lines): d.text((30 * scale, 20 * scale + i * int(size * scale * 1.7)), l, font=f, fill=fg)
    im.save(path)

form = ["Thông tin khách hàng", f"Họ và tên: {RAW['name']}", f"Số CCCD: {RAW['cccd']}", f"Điện thoại: {RAW['phone']}",
        f"Email: {RAW['email']}", "Địa chỉ: 12 Lê Lợi, Phường Bến Thành, TP. Hồ Chí Minh", f"Số thẻ: {RAW['card']}   Trạng thái: FAILED"]
draw(f"{out}/form.png", SANS, 22, (255, 255, 255), (20, 20, 20), form)
term = ["$ curl -s localhost:3000/api/customers/42 | jq", "{", f'  "fullName": "{RAW["name2"]}",', f'  "phone": "{RAW["phone2"]}",',
        f'  "email": "{RAW["email2"]}",', f'  "cccd": "{RAW["cccd2"]}",', '  "status": "EKYC_FACE_MISMATCH"', "}", f"GITHUB_TOKEN={RAW['ghp']}"]
draw(f"{out}/terminal.png", MONO, 16, (30, 30, 30), (220, 220, 220), term)
# retina-style 2x screenshot saved as JPEG
draw(f"{out}/retina.jpg", SANS, 15, (246, 246, 246), (40, 40, 40), [f"Người nhận: {RAW['name3']}", f"STK: {RAW['acct']}  SĐT: {RAW['phone3']}", "Nội dung: hoàn tiền eKYC"], scale=2)
Image.open(f"{out}/retina.jpg").convert("RGB").save(f"{out}/retina.jpg", quality=90)

doc = pymupdf.open()
p = doc.new_page()
p.insert_font(fontname="dv", fontfile=SANS)
y = 72
for line in ["BIÊN BẢN ĐỐI SOÁT", f"Khách hàng: {RAW['name']}", f"CCCD: {RAW['cccd']}", f"Số tài khoản: {RAW['acct']}", f"Email: {RAW['email']}", "Kết luận: lỗi khớp khuôn mặt (EKYC_FACE_MISMATCH)."]:
    p.insert_text((72, y), line, fontname="dv", fontsize=12); y += 22
w = pymupdf.Widget(); w.field_name = "phone"; w.field_type = pymupdf.PDF_WIDGET_TYPE_TEXT; w.field_value = RAW["phone2"]; w.rect = pymupdf.Rect(72, y + 10, 300, y + 30)
p.add_widget(w)
p2 = doc.new_page()
p2.insert_image(pymupdf.Rect(36, 36, 36 + 654 * 0.75, 36 + 299 * 0.75), filename=f"{out}/form.png")  # scanned page
doc.set_metadata({"author": RAW["name"], "title": f"Đối soát {RAW['cccd']}"})
doc.save(f"{out}/doc.pdf")
print(json.dumps(RAW, ensure_ascii=False))
