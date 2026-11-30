# AI Thực Chiến – FA26

Landing page cho chương trình **AI-Augmented Software Engineering: From Requirements to Working Software** (FPT University). Vite + JavaScript thuần, deploy trên Vercel. Dữ liệu nằm ở backend tự host (`server/`, Node + SQLite trên `anuni-server`, xem [server/README.md](server/README.md)); Firebase chỉ còn dùng để đăng nhập Google.

Bản đang chạy: https://ai-thuc-chien-ashen.vercel.app

## Chạy và build

Cần Node.js 20 trở lên.

```bash
npm install
npm run dev       # http://localhost:5173  (trang quản trị: /admin, đăng ký lịch: /lich)
npm run build     # ra dist/
npm run preview   # chạy thử bản build
```

Hướng dẫn đầy đủ để chạy local an toàn với Firebase Emulator, seed dữ liệu demo, đăng nhập vai trò và thử trên điện thoại: [docs/local-development.md](docs/local-development.md). Khi phát triển, dùng `npm run dev`; không dùng `npm run preview` cho luồng cần Emulator.

## Cấu trúc

| Đường dẫn | Nội dung |
|---|---|
| `index.html` | Trang landing: header, hero, chương trình, 6 chặng, nút đăng nhập xem lịch, FAQ |
| `admin/index.html` | Trang `/admin`: danh sách đăng ký, danh sách sinh viên, buổi học và lớp |
| `lich/index.html` | Trang `/lich`: sinh viên đăng nhập Google, bổ sung MSSV, chọn buổi rảnh, xem lớp |
| `src/main.js` | Điểm vào của landing, gọi các module theo đúng thứ tự |
| `src/admin.js` | Logic trang quản trị: đăng nhập, sidebar, danh sách đăng ký (realtime, lọc, xuất CSV) |
| `src/scripts/admin-schedule.js` | Các mục Sinh viên, Buổi học (kèm trạng thái đăng ký lịch), Lớp của trang quản trị |
| `src/schedule.js` | Logic trang `/lich` |
| `src/lib/schedule.js`, `csv.js` | Kiểm tra MSSV, xuất CSV |
| `src/components/` | Component dùng lại được, mỗi cái một cặp `.js` + `.css`: `dropdown` (thay mọi `<select>`), `session-grid` (lưới ngày × ca), `sidebar` (menu trái, thành thanh ngang trên điện thoại), `page-header` (breadcrumb, tiêu đề, nút của từng mục), `dialog` (khung hộp thoại, hộp xác nhận) |
| `src/scripts/i18n.js` | Từ điển VI/EN, `applyLang()`, nút đổi ngôn ngữ |
| `src/scripts/course.js` | Thông tin chương trình (thời gian, phòng, hạn đăng ký…) |
| `src/scripts/schedule-cta.js` | Đăng ký đã đóng: các nút "Xem lịch" mở đăng nhập Google ngay trên trang chủ rồi chuyển sang `/lich` |
| `src/scripts/showcase/` | Hero 3D (`hero3d.js`), "Soi code AI" (`quiz.js`), chữ 6 chặng (`copy.js`) |
| `src/scripts/glass.js`, `reveal.js` | Tinh chỉnh liquid glass, hiệu ứng hiện dần |
| `src/lib/firebase.js` | Đăng nhập Google (Firebase Auth) và các hàm đọc/ghi dữ liệu |
| `src/lib/backend.js` | Gọi API backend, luồng realtime SSE |
| `server/` | Backend dữ liệu: SQLite, phân quyền (`rules.js`), API + realtime |
| `src/lib/firebase-config.js` | Cấu hình web của project `ai-thuc-chien-fa26` |
| `src/lib/admins.js` | Email được vào `/admin` (phải khớp `OWNERS` trong `server/rules.js`) |
| `src/styles/` | CSS: `base.css`, `hero-stage.css`, `showcase.css`, `admin.css` |
| `firestore.rules`, `firebase.json`, `.firebaserc` | Luật Firestore cũ (bản gốc của `server/rules.js`, giữ để quay lại) và cấu hình Auth emulator |
| `tools/firestore-import.mjs` | Chép dữ liệu Firestore sang SQLite của backend |
| `tools/sheets-sync/` | Apps Script đồng bộ đăng ký từ Firestore sang Google Sheet |

## Firebase

Project: `ai-thuc-chien-fa26` (chỉ dùng Firebase Auth; dữ liệu Firestore cũ còn nguyên để quay lại nếu cần).

Mỗi email có một document `registrations/{email}` (email viết thường). Các trường: `name`, `email`, `studentId` (MSSV), `major`, `term`, `pledge`, `lang`, `createdAt`. Form đăng ký công khai đã đóng (gỡ khỏi trang chủ); dữ liệu cũ vẫn xem ở mục Đăng ký của trang admin. Các đăng ký cũ (thời còn đăng nhập Google) nằm ở `registrations/{uid}` và có thêm `uid`, `studentId`, `updatedAt`.

`server/rules.js` (dịch từ `firestore.rules`) bảo vệ dữ liệu:

- Form đăng ký đã đóng, backend không nhận đăng ký mới.
- Chỉ email trong danh sách admin mới đọc được toàn bộ danh sách.

Thêm admin:

1. Sửa `src/lib/admins.js` và `OWNERS` trong `server/rules.js`.
2. Cập nhật code server (xem `server/README.md`). Admin thường thì thêm ở mục Người dùng, không cần sửa code.

Cài đặt một lần trên Firebase Console (CLI không làm được):

1. **Authentication → Get started → Sign-in method → Google → Enable** (trang admin đăng nhập bằng Google).
2. **Authentication → Settings → Authorized domains**: thêm `ai-thuc-chien-ashen.vercel.app` (và tên miền riêng nếu có). `localhost` đã có sẵn.

Chạy thử đăng nhập và trang `/lich` không đụng dữ liệu thật: dùng Firebase Emulator (xem mục bên dưới).

## Đăng ký lịch học

Trang `/lich` dành cho sinh viên có trong danh sách. Khoá FA26 có hai lớp học song song trong tuần 13 (30/11 – 04/12/2026, thứ 2, 4, 6, mỗi ngày 2 buổi): **Modern AI Software Developer** và **Harness Engineering**. Lịch từng lớp (ngày, giờ, chủ đề, phòng) cố định trong `src/scripts/course.js` (`CLASSES`), lấy từ file lịch Excel của ban tổ chức; đổi lịch thì sửa ở đó rồi deploy.

1. **Sinh viên:** bấm **Nhập từ Google Sheet** và dán danh sách (copy cả dòng tiêu đề, cần cột Email). MSSV trống được lấy từ đơn đăng ký nếu có; sinh viên tự kiểm tra và bổ sung khi đăng nhập. Thêm, sửa (cả lớp) hoặc xoá từng sinh viên bằng nút **Thêm sinh viên** và các nút Sửa, Xoá trên mỗi dòng. Lọc theo kỳ bằng ô **Tất cả kỳ**; tick nhiều dòng (hoặc ô đầu bảng để chọn mọi dòng đang hiển thị) rồi bấm **Xoá N sinh viên** để xoá nhiều cùng lúc.
2. **Xếp lớp:** bấm **Chia lớp tự động**. Hai lớp chia đều sĩ số và chia đều từng kỳ: trong mỗi kỳ, sinh viên xếp theo tên rồi chia xen kẽ hai lớp. Kỳ 8 và 9 nghiêng về Modern AI (kỳ đó lẻ người thì Modern AI hơn 1); các kỳ khác bắt đầu từ lớp đang ít người hơn để tổng hai lớp cân lại. Hộp xác nhận cho biết sĩ số và số người từng kỳ ở mỗi lớp. Chia lại sẽ ghi đè lớp đã sửa tay. Chuyển từng người bằng nút Sửa, hoặc tick nhiều dòng rồi bấm **Chuyển sang Modern AI / Harness**. Các tab **Tất cả / Modern AI / Harness / Chưa xếp lớp** trên bảng lọc theo lớp, kèm sĩ số.
3. Gửi link `/lich` cho sinh viên. Sinh viên đăng nhập Google đúng email đã đăng ký; lần đầu vào thì kiểm tra lại họ tên, MSSV, ngành, kỳ (sửa lại được bằng nút Sửa thông tin), rồi thấy lịch 6 buổi của lớp mình. Ai chưa được xếp lớp thấy thông báo "Bạn chưa được xếp lớp".
4. Mục **Lớp** cho xem từng lớp: sĩ số theo kỳ và lịch 6 buổi; nút **Xem danh sách lớp** mở mục Sinh viên đã lọc theo lớp đó. Ô **Nhóm Zalo** của mỗi lớp nhận link `https://` (bấm **Lưu link Zalo**); trên `/lich`, sinh viên lớp đó thấy chú cua Claude giơ logo Zalo bò quanh mép màn hình, bấm vào là vào nhóm. Lớp nào để trống thì sinh viên không thấy.
5. **Xuất Excel tổng** tải một file: trang **Tổng sinh viên**, mỗi lớp một trang, rồi mỗi buổi của từng lớp một trang (thông tin buổi, danh sách lớp, cột Có mặt để điểm danh). Để gửi riêng từng lớp, bấm **Tải danh sách lớp (.xlsx)** trên thẻ lớp ở mục Lớp (hoặc **Xuất lớp …** ở mục Sinh viên khi đang chọn tab lớp đó): file tên `Danh sách lớp <tên lớp> - AI Thực Chiến FA26 (<ngày>).xlsx`, gồm danh sách lớp và các trang điểm danh từng buổi.

Cách làm cũ (chọn ca sáng/chiều, trạng thái mở/đóng/công bố, `schedule/config`, `schedule/classes`, `availability/{email}`) đã gỡ khỏi giao diện; dữ liệu và rules của nó vẫn còn trên Firestore, khi xoá sinh viên thì `availability` của người đó được xoá kèm.

Dữ liệu nằm ở `students/{email}` (`classId` là `modern` hoặc `harness`, chỉ admin ghi được). `server/rules.js` quyết định ai đọc ghi được gì.

Chạy thử không đụng dữ liệu thật: `npm run emulators` (Auth, cổng 9099), `npm run seed:dev`, `npm run server:dev` (backend dev, cổng 8790), rồi `npm run dev` và mở `/admin/` hoặc `/lich/`.

## Đồng bộ sang Google Sheet

> Script này đọc Firestore. Sau khi chuyển sang backend tự host, Firestore không còn nhận đăng ký mới nên script không còn gì để đồng bộ; có thể tắt tự đồng bộ.

`tools/sheets-sync/` là một Apps Script gắn vào file Sheet. Script đọc `registrations` rồi thêm dòng cho các email chưa có trong tab. Script không xoá và không sửa dòng đã có, kể cả dòng nhập tay.

Cài một lần:

1. Mở file Sheet, vào **Extensions → Apps Script**.
2. Bấm **Project Settings** (bánh răng) và tick **Show "appsscript.json" manifest file in editor**.
3. Quay lại **Editor**. Dán nội dung `Code.gs` vào file `Code.gs`, dán `appsscript.json` vào file cùng tên, rồi bấm Save.
4. Nếu tab nhận dữ liệu khác tab có `gid=1176171014` trên URL, sửa `SHEET_GID` ở đầu `Code.gs`.
5. Chọn hàm `syncNow` rồi bấm **Run**. Lần đầu Google hỏi cấp quyền, chọn tài khoản là Owner hoặc Editor của project Firebase `ai-thuc-chien-fa26`.
6. Tải lại Sheet. Menu **Firebase** sẽ xuất hiện; chọn **Bật tự đồng bộ (15 phút)**.

Yêu cầu với tab nhận dữ liệu:

- Dòng 1 là tiêu đề và có một cột chứa chữ "Email".
- Các cột họ tên, ngành, kỳ, MSSV, thời gian đăng ký được nhận theo tiêu đề và có thể có hoặc không.

Lưu ý:

- Mỗi lần đồng bộ đọc toàn bộ collection. Hạn mức miễn phí của Firestore là 50.000 lượt đọc mỗi ngày, vì vậy đừng đặt dưới 15 phút khi đã có vài trăm đăng ký.
- Bản ghi bị xoá trên Firebase không tự biến mất khỏi Sheet.

## Thư viện ngoài

- firebase (npm), three.js r128 (cdnjs), @real-human/liquid-glass 1.2.0 (jsdelivr)
- Logo công nghệ: Simple Icons 13.21.0 (CC0)

## Chạy local (dev)

`npm run dev` đăng nhập qua Auth emulator local và đọc/ghi backend dev (`npm run server:dev`, cổng 8790, file `server/data/dev.db`, đã Git ignore). `npm run seed:dev` cũng tạo sẵn hai danh tính Google giả trong Auth emulator.

Để phát triển mà không cần quyền đọc cloud, chạy `npm run seed:dev`. Lệnh này chỉ ghi dữ liệu giả vào DB dev và Auth emulator loopback; tên, MSSV và email `example.test` đều là dữ liệu tổng hợp. Seed gồm email-keyed và legacy registrations, sinh viên đã/chưa xác nhận hồ sơ, lớp Modern AI/Harness/chưa xếp, registrations chờ nhập, availability mẫu, cùng 6 buổi của mỗi lớp.

Trong dev, cả `/admin/` và `/lich/` có nút đăng nhập nhanh cho hai role: admin `phuonglhk@gmail.com` và sinh viên `linh.nguyen@example.test`. Tài khoản sinh viên mẫu khác gồm `an.pham@example.test` (cần xác nhận, chưa xếp lớp) và `mai.dinh@example.test` (thiếu MSSV, Modern AI). Hồ sơ của mỗi tài khoản nằm ở `students/{email}`; dự án hiện không có collection `accounts` riêng.

Tài khoản có email admin đăng nhập từ `/lich/` sẽ tự chuyển sang `/admin/`.
