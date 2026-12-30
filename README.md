# PixPress — Nén · Đổi định dạng · Resize · Cắt ảnh · Xóa metadata AI

Tính năng của **ClearShot** nằm trong mục **Metadata** của PixPress, mở trực tiếp bằng đường dẫn `/#metadata`.

Mọi công cụ nằm trên **một trang**: cắt, che vùng, ảnh thẻ, nén, đổi kích thước, thêm nhiễu và xóa metadata cộng dồn vào một lần xuất. Liên kết `/#visa` và `/#che-vung` mở sẵn công cụ tương ứng.

> UI nền tảng: **PhongDang UI (PDUI) v1.6.0** · profile `tool` · triển khai trên **Cloudflare Workers (Static Assets)**.

**PixPress** làm cho ảnh "vừa khít" mọi nơi: nhẹ hơn, đúng kích thước, vẫn nét. Mọi xử lý diễn ra 100% trong trình duyệt, ảnh không bao giờ được tải lên máy chủ.

## ✨ Tính năng

| Tên tính năng | Chức năng |
|---|---|
| 🗜️ **SlimMode** — Nén | Giảm dung lượng, báo **% giảm** cho từng ảnh và tổng cả lô |
| 🔁 **SwapMode** — Đổi định dạng | JPG ⇄ PNG ⇄ WebP ⇄ AVIF (AVIF khi trình duyệt hỗ trợ), hoặc giữ định dạng gốc |
| 📐 **FitMode** — Resize | Cạnh dài tối đa, theo %, hoặc Rộng × Cao chính xác (có khóa tỷ lệ) |
| 📘 **FB-HD 2048** | Một chạm: cạnh dài ≤ 2048 px, JPG 92% — cỡ Facebook giữ nét, không nén lại |
| ✂️ **CropMode** — Cắt ảnh | Kéo thả khung cắt, tỷ lệ Tự do / Gốc / 1:1 / 4:5 / 16:9 / 9:16 / 3:2 / 3:4 / 1.91:1, xoay 90°, lật ngang |
| 🛡️ **Xóa metadata** | Báo cáo EXIF, GPS, thiết bị, C2PA, prompt AI, XMP, IPTC, hồ sơ màu ICC và các khối phụ trước và sau khi xuất. Bật *Giữ chất lượng gốc* để chỉ xóa trên JPEG, PNG và WebP; tắt để đổi định dạng/chất lượng; *Thêm nhiễu* áp dụng nhiễu Gauss. |
| 📱 **Ảnh iPhone** | Nhận HEIC/HEIF; Safari giải mã sẵn, Chrome/Firefox dùng libheif (WASM, `heic-to`) chỉ tải khi gặp ảnh HEIC |
| 🙈 **Che vùng nhạy cảm** | Vẽ hình chữ nhật, elip hoặc tô cọ; hiệu ứng làm mờ, pixel hóa hoặc tô đen; áp trên ảnh gốc độ phân giải đầy đủ, xoay/lật theo ảnh (phím `B`) |
| 🪪 **Ảnh thẻ Việt Nam** | JPG/JPEG, ≤ 2 MB, nhìn thẳng, không mũ, không kính. Hai khổ: **3×4 cm** cho hồ sơ giấy (CCCD, hộ chiếu, bằng lái, hồ sơ xin việc) → xuất 600×800 px; **4×6 cm** cho visa điện tử evisa.gov.vn → xuất 600×900 px. Chọn **nền ảnh** theo loại hồ sơ: *Trắng* (bắt buộc cho hộ chiếu, CCCD, evisa), *Xanh dương* / *Xanh đậm* (hồ sơ nội địa: xin việc, học sinh – sinh viên, bằng lái, bảo hiểm), hoặc giữ nguyên nền gốc. Khung cắt có hướng dẫn vị trí mặt, tự kiểm tra nền có đúng màu đã chọn |
| 🧩 **Ghép ảnh** | 12 bố cục sẵn (lưới, 1 lớn + nhỏ, dải dọc) hoặc tự do; kéo để căn/đổi chỗ, cuộn để phóng; tỷ lệ khung, khoảng cách, lề, bo góc, màu nền; ảnh ghép quay lại hàng đợi để nén như ảnh thường |
| ✨ **AI trên máy** | MediaPipe Tasks Vision (Apache-2.0), chạy trong trình duyệt, ảnh không rời máy: *Tự căn mặt* ảnh thẻ (mắt đúng vạch 2/3, mặt giữa khung), *kiểm tra* một khuôn mặt / nhìn thẳng / mắt mở, *thay nền* (tách người rồi đặt lên nền trắng hoặc xanh), *tìm & che mọi khuôn mặt* một chạm. Bộ chạy WASM và mô hình được phục vụ từ chính PixPress (`/mediapipe/wasm`, `/models`), chỉ tải ở lần đầu dùng AI (~4–8 MB nén) |
| 🎚️ **Màu và ánh sáng** | Độ sáng, tương phản, bão hòa, nhiệt màu, độ nét; *Tự cân bằng* một chạm; áp cùng mức chỉnh cho mọi ảnh |
| 📏 **Xoay nghiêng** | Chỉnh ảnh lệch từ −15° đến 15° trong công cụ Cắt, tự phóng để không hở góc |
| ↩️ **Hoàn tác / làm lại** | 100 bước cho mọi chỉnh sửa ảnh (không gồm thiết lập xuất), và *Khôi phục gốc* |
| 🔍 **Thu phóng** | Lăn chuột, chụm hai ngón, kéo để di chuyển, giữ `\` để xem ảnh trước khi chỉnh |
| 🎯 **Nén theo dung lượng** | Đặt mức tối đa (KB): giữ chất lượng cao nhất có thể, chỉ thu nhỏ khi cần (JPG, WebP, AVIF) |
| ©️ **Đóng dấu** | Chữ hoặc logo, 9 vị trí, chỉnh cỡ và độ đậm; logo chỉ lưu trên máy |
| 💾 **Mẫu xuất & tên file** | Lưu mẫu riêng; đặt tên theo `{ten}` `{so}` `{rong}` `{cao}` `{ngay}` `{loai}` |
| 🔬 **QualityScore** | Đo **SSIM** (thang 0–100) và **PSNR** (dB) giữa ảnh trước và sau nén, kèm nhận xét dễ hiểu |

Ngoài ra: xử lý hàng loạt (≤ 30 ảnh, ≤ 50 MB/ảnh), dán ảnh bằng `Ctrl+V`, so sánh Trước/Sau bằng thanh trượt, tải từng ảnh hoặc cả lô `.zip`, sáng/tối đồng bộ `pd_theme`.

Phím tắt: bấm `?` trong ứng dụng để xem danh sách đầy đủ.

## Xóa metadata

1. Thêm một hoặc nhiều ảnh. Metadata luôn được xóa khi xuất.
2. **Giữ chất lượng gốc** gỡ các khối metadata của JPEG, PNG và WebP mà không nén lại dữ liệu ảnh. PixPress giữ ICC theo mặc định và có công tắc để bỏ hồ sơ màu. Với ảnh dựa vào hướng EXIF, có chỉnh sửa, đổi kích thước hoặc thêm nhiễu, hoặc dùng định dạng khác, PixPress chuyển sang mã hóa lại để giữ hướng và áp dụng chỉnh sửa. Khi mã hóa lại, ảnh động có thể chỉ còn một khung hình.
3. Khi tắt **Giữ chất lượng gốc**, ảnh dùng định dạng và chất lượng đã chọn. **Thêm nhiễu** áp dụng nhiễu Gauss nhẹ, vừa hoặc mạnh trước khi mã hóa.

Bộ quét đọc bốn trường AI mới của [IPTC 2025.1](https://www.iptc.org/std/photometadata/specification/IPTC-PhotoMetadata-2025.1.html) và nhãn loại nguồn ảnh trong XMP của JPEG, PNG, WebP. PixPress phát hiện khối [C2PA / Content Credentials](https://spec.c2pa.org/specifications/specifications/2.5/specs/ContentCredentials.html) trong JPEG, PNG, WebP, HEIF/HEIC và AVIF. Với HEIF/HEIC và AVIF, báo cáo metadata vẫn là kiểm tra một phần. PixPress xử lý ảnh trên thiết bị. Xác minh chữ ký C2PA, tham chiếu nguồn gốc bên ngoài và dấu nhúng trong điểm ảnh như SynthID cần công cụ riêng.
4. Mở mục **Metadata** dưới ảnh để xem **Ảnh gốc** và **Ảnh xuất**, rồi tải từng ảnh hoặc cả lô ZIP.

Ảnh thường và ảnh thẻ dùng chung hàng đợi và vùng đã che, nhưng có khung cắt riêng.

## 🧠 Cách hoạt động

```
File → createImageBitmap (tự xoay theo EXIF) → xoay/lật → cắt → thu nhỏ từng nấc ×0.5 (chống răng cưa)
     → canvas.toBlob(JPG/WebP/AVIF/PNG, quality) → giải mã lại → so SSIM/PSNR với ảnh chưa nén
```

- Không bao giờ phóng to ảnh ở các chế độ "cạnh dài tối đa" / FB-HD.
- JPG được lót nền trắng cho vùng trong suốt.
- Metadata (EXIF/GPS) bị loại bỏ tự nhiên khi mã hóa lại qua canvas.
- Chất lượng đo trên tối đa 4 megapixel để giữ tốc độ.

## 🚀 Chạy & triển khai

```bash
cd PixPress
pnpm install
pnpm dev        # http://localhost:5173
pnpm test       # kiểm tra xử lý metadata và chuyển hướng
pnpm build      # xuất ra dist/
pnpm run deploy     # build + wrangler deploy lên Cloudflare Workers
```

Lần đầu deploy cần `pnpm exec wrangler login`. Để gắn tên miền (ví dụ `pixpress.phongdang.io.vn`), thêm vào `wrangler.jsonc`:

```jsonc
"routes": [{ "pattern": "pixpress.phongdang.io.vn", "custom_domain": true }]
```

Header bảo mật và cache cho `/assets/*` nằm trong `public/_headers`.

## 📁 Cấu trúc

```
PixPress/
├── index.html          # Giao diện
├── css/app.css         # Style riêng (trên nền PDUI)
├── src/
│   ├── main.js         # Điều khiển UI, hàng đợi, tải về, so sánh
│   ├── engine.js       # Giải mã, xoay/lật, cắt, resize, mã hóa
│   ├── view.js         # Thu phóng và kéo ảnh
│   ├── history.js      # Hoàn tác / làm lại
│   ├── adjust.js       # Màu, ánh sáng, độ nét, xoay nghiêng
│   ├── watermark.js    # Đóng dấu chữ / logo
│   ├── output.js       # Tên file, nén theo dung lượng
│   ├── quality.js      # SSIM / PSNR + nhãn chất lượng
│   ├── crop.js         # Khung cắt kéo-thả
│   ├── metadata/      # Đọc cấu trúc ảnh, kiểm tra, gỡ metadata và thêm nhiễu
│   ├── ui/metadata-report.js # Hiển thị báo cáo trước và sau khi xuất
│   ├── redact.js       # Che vùng nhạy cảm (vẽ + áp hiệu ứng)
│   ├── collage.js      # Ghép ảnh
│   ├── ai.js           # AI trên máy: tìm mặt, phân tích mặt, tách nền (MediaPipe)
│   └── heic.js         # Giải mã HEIC iPhone (tải khi cần)
├── public/_headers     # Header cho Cloudflare static assets
├── public/models/      # Mô hình AI (.tflite/.task) của MediaPipe
├── vite.config.js      # Đưa bộ chạy MediaPipe WASM vào bản build
├── vendor/pdui/        # PhongDang UI
├── worker/            # HTTP PixPress
└── wrangler.jsonc
```

## 👨‍🏫 Tác giả

ThS. Đặng Quốc Phong — [phongdang.io.vn](https://phongdang.io.vn) · Giấy phép [MIT](LICENSE).


## Hono trên Cloudflare Workers

Worker HTTP dùng Hono tại `worker/index.mjs`. File tĩnh được Cloudflare phục vụ
trực tiếp; chỉ đường dẫn động mới chạy Worker. Mỗi project deploy độc lập.

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm dev:worker     # thử Worker và assets trên máy
pnpm check:worker   # bundle thử, không publish
pnpm run deploy         # Wrangler tự build một lần trước khi deploy
```

Health của Worker: `/api/health`. Giữ `pnpm dev` cho workflow frontend hiện có.
Cấu hình domains và bindings nằm trong `wrangler.jsonc`; secrets dùng
`pnpm exec wrangler secret put TEN_SECRET`, không đưa vào file assets.
