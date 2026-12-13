# Hướng dẫn tiếng Việt

pii-proxy là proxy cục bộ đứng giữa Claude Code và Anthropic API. Nó thay dữ liệu cá nhân và secret trong request bằng token dạng `PII_NAME_ernlpcua` **trước khi** request đi qua DLP/Cloudflare WARP, rồi trả lại giá trị thật trong response. Model không bao giờ thấy giá trị thật; DLP vẫn kiểm tra mọi request như cũ.

> Trước khi dùng trên máy công ty, hãy báo cho đội bảo mật. Bản tóm tắt để gửi có ở [Claude Code Integration](Claude-Code-Integration#telling-your-security-team).

## Cài đặt (macOS / Linux)

```bash
curl -fsSL https://github.com/crazyads69/pii-proxy/releases/latest/download/install.sh | sh
```

Script sẽ: tải binary đúng hệ điều hành/CPU → kiểm tra SHA-256 → kiểm tra attestation nếu có `gh` → ký ad-hoc trên macOS → cài vào `~/.local/bin` → chạy `pii-proxy setup`.

`setup` làm các việc:

1. tạo `~/.pii-proxy/` (quyền 700), file cấu hình và khóa HMAC (quyền 600);
2. cài sidecar OCR/NER nếu máy có Python 3.10+ và Tesseract (`brew install tesseract tesseract-lang` / `apt install tesseract-ocr tesseract-ocr-vie`);
3. cài service chạy nền (launchd trên macOS, systemd user trên Linux);
4. ghi `env.ANTHROPIC_BASE_URL=http://127.0.0.1:8788` vào `~/.claude/settings.json` (có backup).

Sau đó chạy `claude` như bình thường. Trong Claude Code gõ `/status`, phải thấy `Anthropic base URL: http://127.0.0.1:8788`.

### Máy có Cloudflare WARP (TLS inspection)

`pii-proxy doctor` sẽ báo nếu thiếu chứng chỉ. Thêm vào `~/.pii-proxy/config.json`:

```json
{ "caFile": "/Library/Application Support/Cloudflare/installed_cert.pem" }
```

rồi `pii-proxy service restart`. Nếu `pip` lỗi chứng chỉ khi cài sidecar: `PIP_CERT=/đường/dẫn/root.pem pii-proxy sidecar setup`.

## Kiểm tra

```bash
pii-proxy doctor                      # kiểm tra toàn bộ, mỗi lỗi có hướng sửa
echo "Khách hàng Trần Thị Bảo Ngọc, CCCD 079203001234, SĐT 0912345678" | pii-proxy scan -
```

## Lệnh hay dùng

| Lệnh | Việc |
|---|---|
| `pii-proxy status` | proxy, sidecar, service có chạy không |
| `pii-proxy service restart` | khởi động lại sau khi sửa config |
| `pii-proxy service logs -f` | xem log (chỉ có số lượng, không có nội dung) |
| `pii-proxy upgrade` | cập nhật bản mới (kiểm tra checksum + attestation, giữ bản cũ) |
| `pii-proxy upgrade --rollback` | quay về bản trước |
| `pii-proxy claude …` | chạy Claude Code qua proxy mà không sửa settings |
| `pii-proxy uninstall [--purge]` | gỡ service và settings (`--purge` xóa cả `~/.pii-proxy`) |

## Phát hiện được gì

- **Dữ liệu cá nhân Việt Nam**: họ tên (có/không dấu, IN HOA), CCCD/CMND, hộ chiếu, SĐT, email, địa chỉ, số tài khoản, thẻ (Luhn, NAPAS), MST, BHXH/BHYT, GPLX, biển số xe, ngày sinh, tọa độ… Danh mục đầy đủ theo Nghị định 356/2025: [Vietnam PII Catalog](Vietnam-PII-Catalog).
- **Secret**: API key của các nhà cung cấp lớn, JWT, private key, mật khẩu trong URL, biến `*_SECRET`/`*_TOKEN`/`PASSWORD`… Xem [Secrets and API Keys](Secrets-and-API-Keys).
- **Ảnh và PDF**: OCR rồi che giá trị (`media: "redact"`). Xem [Images and PDFs](Images-and-PDFs).
- **Tên không có ngữ cảnh** (ví dụ "nhờ anh Trí kiểm tra"): NER cục bộ. Xem [NER](NER).

Dữ liệu riêng của công ty (mã nhân viên, mã hợp đồng…): thêm `customPatterns` — nên chép đúng regex trong DLP profile vào đây.

## Giới hạn cần biết

- Phát hiện dựa trên quy tắc + OCR + NER nên **có thể sót**; khi sót, DLP vẫn chặn như trước (không tệ hơn khi không dùng proxy).
- Secret ngẫu nhiên không có tiền tố, không có tên biến gợi ý thì không bắt được (bật lên sẽ phá hỏng code thường — số liệu ở trang Secrets).
- Tên viết thường toàn bộ, chữ viết tay, ảnh chân dung trên CCCD không được che.
- Desktop app, cloud session và Remote Control không đi qua proxy.

Gặp lỗi: [Troubleshooting](Troubleshooting). Báo lỗi phát hiện: chỉ dùng **dữ liệu giả**, không dán dữ liệu thật vào issue.
