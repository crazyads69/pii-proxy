# Danh mục dữ liệu cá nhân (Việt Nam) và cách pii-proxy xử lý

**Căn cứ pháp lý:** Luật Bảo vệ dữ liệu cá nhân số 91/2025/QH15 (hiệu lực từ 01/01/2026) và Nghị định 356/2025/NĐ-CP (hiệu lực từ 01/01/2026, thay thế Nghị định 13/2023/NĐ-CP). Danh mục *dữ liệu cá nhân cơ bản* nằm ở Điều 3, danh mục *dữ liệu cá nhân nhạy cảm* nằm ở Điều 4 khoản 1.

Định dạng của các loại số định danh được lấy từ văn bản chuyên ngành tương ứng (xem cột “Định dạng / nguồn”). Những mục nào luật **không** quy định định dạng thì ghi rõ là không có pattern, và proxy chỉ nhận diện chúng qua tên field, nhãn hoặc NER, không đoán format.

## Điều 3 — Dữ liệu cá nhân cơ bản

| # | Mục trong Nghị định | Định dạng / nguồn | Proxy nhận diện bằng | Nhãn token |
|---|---|---|---|---|
| 1 | Họ, chữ đệm, tên khai sinh, tên gọi khác | Không có định dạng cố định | Họ Việt (có hoặc không dấu, NFC/NFD, chữ HOA) + 1–3 tên; field `fullName`, `hoTen`…; nhãn “Họ và tên:”; NER (tùy chọn) | `NAME` |
| 2 | Ngày sinh; ngày chết, mất tích | `dd/mm/yyyy`, `yyyy-mm-dd` | Ngày có nhãn “ngày sinh / DOB” trong 48 ký tự phía trước; field `dob`, `ngaySinh` | `DOB` |
| 3 | Giới tính | Enum | Field `gender` / `gioiTinh` — **tắt mặc định** (`detectors.basicAttributes`) | `PERSONAL` |
| 4 | Nơi sinh, nơi đăng ký khai sinh, thường trú, tạm trú, nơi ở hiện tại, quê quán, địa chỉ liên hệ | Không có định dạng cố định | Field `address`, `placeOfBirth`, `queQuan`…; nhãn “Địa chỉ: / Thường trú: / Quê quán:”…; NER | `ADDRESS`, `PLACE` |
| 5 | Quốc tịch | Enum | Field `nationality` — tắt mặc định | `PERSONAL` |
| 6 | Hình ảnh của cá nhân | Ảnh | **Không xử lý được bằng text**: block `image` được chuyển nguyên trạng | — |
| 7 | Số điện thoại | Đầu `0/84/+84`; di động 03x/05x/07x/08x/09x + 7 số; cố định 02x + 8 số | Regex (cho phép phân cách bằng dấu cách, `.` hoặc `-`) | `PHONE` |
| 7 | Số định danh cá nhân (CCCD) | 12 số, 3 số đầu là mã tỉnh 001–096, đủ 63 mã (Thông tư 07/2016/TT-BCA). Từ 01/7/2025 cũng là **mã số thuế cá nhân** (Thông tư 86/2024/TT-BTC) | Regex + kiểm tra mã tỉnh | `CCCD` |
| 7 | CMND cũ | 9 số | Chỉ khi có nhãn “CMND/CMT/chứng minh” gần đó | `ID` |
| 7 | Số hộ chiếu | 1 chữ cái + 7 chữ số | Chỉ khi có nhãn “hộ chiếu/passport” gần đó; field `passportNumber` | `ID` |
| 7 | Số giấy phép lái xe | 12 chữ số (2 số mã tỉnh, 1 số giới tính/thế kỷ, 2 số năm trúng tuyển, 7 số ngẫu nhiên) | Chỉ khi có nhãn “GPLX/giấy phép lái xe/bằng lái” gần đó; field `gplx`, `driverLicense` | `ID`, `LICENSE` |
| 7 | Số biển số xe | Theo Thông tư 79/2024/TT-BCA, ví dụ `51F-123.45`, `59-X1 123.45` | Dạng có dấu chấm: không cần nhãn. Dạng không có dấu chấm: cần nhãn “biển số/BKS”. Field `licensePlate`, `bienSo` | `PLATE` |
| 8 | Tình trạng hôn nhân | Enum | Field `maritalStatus` — tắt mặc định | `PERSONAL` |
| 9 | Quan hệ gia đình (cha, mẹ, con, vợ, chồng) | Tên người | Field `fatherName`, `motherName`… (tắt mặc định); tên người vẫn bị bắt bởi detector họ tên | `PERSONAL`, `NAME` |
| 10 | Thông tin tài khoản số của cá nhân | Không có định dạng cố định | Email, field `username` / `tenDangNhap` | `EMAIL`, `USERNAME` |
| 11 | Thông tin khác giúp xác định một người cụ thể | — | `customPatterns`, `extraKeys`, NER | tuỳ cấu hình |

## Điều 4 khoản 1 — Dữ liệu cá nhân nhạy cảm

| Điểm | Mục | Proxy nhận diện bằng | Nhãn token |
|---|---|---|---|
| a | Nguồn gốc chủng tộc, dân tộc | Nhãn “Dân tộc:”; field `ethnicity`, `danToc` | `SENSITIVE` |
| b | Quan điểm chính trị, tôn giáo, tín ngưỡng | Nhãn “Tôn giáo:/Tín ngưỡng:”; field `religion`, `tonGiao` | `SENSITIVE` |
| c | Đời sống riêng tư, bí mật cá nhân, bí mật gia đình | Không có pattern; dùng NER/`extraKeys` | — |
| d | Tình trạng sức khỏe | Nhãn “Tình trạng sức khỏe:/Chẩn đoán:”; field `healthStatus`, `diagnosis`. Số thẻ BHYT 15 ký tự (2 chữ + mức hưởng 1–5 + 2 số tỉnh + 10 số BHXH); mã số BHXH 10 số khi có nhãn | `SENSITIVE`, `INSURANCE` |
| đ | Sinh trắc học, di truyền | Không có trong text; ảnh và file nhị phân không được quét | — |
| e | Đời sống tình dục, xu hướng tình dục | Field `sexualOrientation` | `SENSITIVE` |
| g | Tội phạm, vi phạm pháp luật | Nhãn “Tiền án:/Tiền sự:”; field `criminalRecord` | `SENSITIVE` |
| h | Vị trí xác định qua dịch vụ định vị | Cặp `lat, lng` nằm trong lãnh thổ Việt Nam, ≥4 chữ số thập phân; field `lat`, `lng`, `gps` | `LOCATION` |
| i | Tên đăng nhập, mật khẩu tài khoản định danh điện tử; ảnh thẻ căn cước / CMND | Field `username`, `password`, `otp`, `pin`…; rule secret chung (`*_PASSWORD=`, `*_TOKEN=`); mật khẩu trong URL; header `Bearer/Basic`. Ảnh thẻ là ảnh nên không xử lý được | `USERNAME`, `SECRET` |
| k | Tên đăng nhập, mật khẩu tài khoản ngân hàng; thông tin thẻ; tài chính, tín dụng, lịch sử giao dịch | Thẻ (IIN + Luhn, Napas 9704); số tài khoản khi có nhãn “STK/số tài khoản” hoặc field `accountNumber`, `stk`; số dư, thu nhập, hạn mức qua field (**tắt mặc định**, `detectors.financial`) | `CARD`, `ACCOUNT`, `FINANCIAL`, `SECRET` |
| l | Dữ liệu theo dõi hành vi trên viễn thông, mạng xã hội, dịch vụ trực tuyến | IPv4, MAC (**tắt mặc định**, `detectors.network`) | `NETWORK` |
| m | Dữ liệu khác luật yêu cầu bảo mật | `customPatterns`, `extraKeys` | tuỳ cấu hình |

## Vì sao một số nhóm tắt mặc định

- **Giới tính, quốc tịch, hôn nhân, số dư, thu nhập:** giá trị là enum hoặc số tiền mà code thường rẽ nhánh theo (`gender === "MALE"`, `balance >= 0`). Thay chúng bằng token làm model hiểu dữ liệu kém đi, trong khi DLP dạng pattern hầu như không bắt các giá trị này. Bật lại bằng `detectors.basicAttributes` / `detectors.financial`.
- **IP/MAC:** traffic dev có rất nhiều IP nội bộ (10.x, 172.x). Bật bằng `detectors.network`. Địa chỉ loopback không bao giờ bị che.

## Giới hạn không vượt qua được bằng text

Ảnh (ảnh chân dung, ảnh thẻ CCCD), PDF/ảnh dạng base64 và dữ liệu sinh trắc học được chuyển đi nguyên trạng, vì proxy không OCR. Nếu đây là rủi ro thì nên dùng `actions` hoặc chính sách DLP để chặn upload ảnh, hoặc không cho Claude Code đọc các file đó.

## Ngoài phạm vi Nghị định, nhưng DLP vẫn chặn: credential kỹ thuật

API key, token và private key không phải "dữ liệu cá nhân" theo Nghị định 356, nhưng Cloudflare DLP có detection entry cho chúng: AWS, GitHub PAT, GCP API key, Azure client secret, NPM, OpenAI `sk-proj-`, PyPI, Slack, Stripe live, SSH private key, Cloudflare token, Discord/Slack webhook. Vì vậy proxy che cả nhóm này (nhãn `SECRET`), xem mục *Secret* trong README.
