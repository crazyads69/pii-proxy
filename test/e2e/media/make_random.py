"""argv: outdir n seed. Random screenshots with PII; prints JSON [{file, media_type, values, benign}]."""
import json, random, sys
from PIL import Image, ImageDraw, ImageFont

out, n, seed = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
R = random.Random(seed)
FONTS = ["/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf"]
SUR = ["Nguyễn", "Trần", "Lê", "Phạm", "Hoàng", "Huỳnh", "Võ", "Đặng", "Bùi", "Đỗ", "Ngô", "Dương"]
MID = ["Văn", "Thị", "Minh", "Ngọc", "Đức", "Thanh", "Hữu", "Quốc", "Thu", "Kim"]
GIV = ["An", "Bình", "Châu", "Dũng", "Hà", "Khoa", "Linh", "Nam", "Phúc", "Quân", "Tâm", "Vy", "Hưng", "Trang", "Yến", "Tuấn"]
BENIGN = ["FAILED", "ACTIVE", "PENDING", "EKYC_FACE_MISMATCH", "retail", "timeout", "verifyFace", "HCM-01"]
A62 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"
def d(k): return "".join(R.choice("0123456789") for _ in range(k))
def luhn(prefix):
    body = prefix + d(15 - len(prefix)); s = 0
    for i, ch in enumerate(reversed(body)):
        x = int(ch)
        if i % 2 == 0:
            x *= 2
            if x > 9: x -= 9
        s += x
    return body + str((10 - s % 10) % 10)
def name(): return f"{R.choice(SUR)} {R.choice(MID)} {R.choice(GIV)}"
def phone():
    p = R.choice(["09", "03", "07", "08"]) + d(8)
    return R.choice([p, f"{p[:4]} {p[4:7]} {p[7:]}", f"{p[:4]}.{p[4:7]}.{p[7:]}", f"+84 {p[1:4]} {p[4:7]} {p[7:]}"])
def cccd(): return R.choice(["001", "079", "048", "092"]) + R.choice("0123") + d(8)
def email(n): 
    base = "".join(ch for ch in n.split()[-1].lower() if ch.isascii()) or "kh"
    return f"{base}.{d(3)}@{R.choice(['gmail.com', 'acme.vn', 'yahoo.com'])}"
def card():
    c = luhn(R.choice(["411111", "520000", "970415"]))
    return R.choice([c, " ".join(c[i:i+4] for i in range(0, 16, 4)), "-".join(c[i:i+4] for i in range(0, 16, 4))])
def secret():
    return R.choice([("GITHUB_TOKEN", "ghp_" + "".join(R.choice(A62) for _ in range(36))), ("STRIPE_SECRET_KEY", "sk_live_" + "".join(R.choice(A62) for _ in range(24))),
                     ("AWS_ACCESS_KEY_ID", "AKIA" + "".join(R.choice("ABCDEFGHIJKLMNOPQRSTUVWXYZ234567") for _ in range(16))), ("INTERNAL_API_TOKEN", "".join(R.choice(A62) for _ in range(32)))])

items = []
for i in range(n):
    nm, ph, cc, em, cd, acct = name(), phone(), cccd(), None, card(), d(12)
    em = email(nm); sk_name, sk = secret(); ben = R.sample(BENIGN, 2)
    layout = R.choice(["form", "json", "log", "table", "prose"])
    if layout == "form":
        lines = ["Thông tin khách hàng", f"Họ và tên: {nm}", f"Số CCCD: {cc}", f"Điện thoại: {ph}", f"Email: {em}", f"Số thẻ: {cd}", f"Trạng thái: {ben[0]} / {ben[1]}"]
    elif layout == "json":
        lines = ["{", f'  "fullName": "{nm}",', f'  "phone": "{ph}",', f'  "idNumber": "{cc}",', f'  "email": "{em}",', f'  "status": "{ben[0]}",', f'  "reason": "{ben[1]}"', "}", f"{sk_name}={sk}"]
    elif layout == "log":
        lines = [f"2026-12-12T09:0{R.randint(0,9)}:11Z ERROR ekyc user={em} phone={ph} result={ben[0]}", f"    at verifyFace (src/ekyc/face.ts:88:13) code={ben[1]}", f"2026-12-12T09:1{R.randint(0,9)}:42Z INFO  payout account={acct} card={cd}", f"export {sk_name}={sk}"]
    elif layout == "table":
        lines = ["| Họ tên | SĐT | CCCD | Trạng thái |", "|---|---|---|---|", f"| {nm} | {ph} | {cc} | {ben[0]} |", f"| {name()} | {phone()} | {cccd()} | {ben[1]} |"]
    else:
        lines = [f"Khách hàng {nm} (SĐT {ph}, email {em})", f"đã đăng ký thẻ {cd} nhưng eKYC trả về {ben[0]}.", f"Số tài khoản nhận tiền: {acct}. Mã lỗi: {ben[1]}."]
    values = [v for v in [nm, ph, cc, em, cd, acct, sk] if any(v in l for l in lines)]
    if layout == "table": values += [l.split("|")[1].strip() for l in lines[3:4]] + [l.split("|")[2].strip() for l in lines[3:4]] + [l.split("|")[3].strip() for l in lines[3:4]]
    font = R.choice(FONTS); size = R.randint(11, 22); scale = R.choice([1, 1, 2])
    theme = R.choice([((255, 255, 255), (20, 20, 20)), ((30, 30, 30), (220, 220, 220)), ((40, 44, 52), (171, 178, 191)), ((253, 246, 227), (88, 110, 117)), ((0, 43, 54), (147, 161, 161))])
    f = ImageFont.truetype(font, size * scale)
    w = max(int(f.getlength(l)) for l in lines) + 40 * scale; h = len(lines) * int(size * scale * 1.6) + 30 * scale
    im = Image.new("RGB", (w, h), theme[0]); dr = ImageDraw.Draw(im)
    for k, l in enumerate(lines): dr.text((20 * scale, 15 * scale + k * int(size * scale * 1.6)), l, font=f, fill=theme[1])
    fmt = R.choice(["png", "png", "jpeg"])
    path = f"{out}/r{i}.{ 'jpg' if fmt == 'jpeg' else 'png'}"
    im.save(path, quality=R.randint(70, 95)) if fmt == "jpeg" else im.save(path)
    items.append({"file": path, "media_type": f"image/{fmt}", "values": sorted(set(values)), "benign": [b for b in ben if any(b in l for l in lines)], "layout": layout, "size": size, "scale": scale, "font": font.split("/")[-1], "dark": sum(theme[0]) < 300})
print(json.dumps(items, ensure_ascii=False))
