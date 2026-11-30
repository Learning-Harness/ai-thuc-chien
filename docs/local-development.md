# Hướng dẫn chạy local (Auth Emulator + backend dev)

> Tài liệu này dành cho thành viên mới cần tự chạy dự án hoặc hướng dẫn lại cho người khác. Làm theo thứ tự; không cần đăng nhập Firebase CLI hay truy cập Firebase production để phát triển local.

## 1. Local gồm những gì?

Ứng dụng có ba trang chính:

| Đường dẫn | Dùng để |
|---|---|
| `/` | Trang giới thiệu chương trình |
| `/admin/` | Quản trị đăng ký, sinh viên, lớp và điểm danh |
| `/lich/` | Sinh viên xem lịch và điểm danh |

Khi chạy bằng `npm run dev`, đăng nhập Google chuyển sang Firebase Auth Emulator (`127.0.0.1:9099`). Dữ liệu đọc/ghi qua backend dev trên máy (`npm run server:dev`, cổng `8790`, file `server/data/dev.db`). Đây là dữ liệu riêng trên máy, không phải dữ liệu production (production nằm ở backend trên `anuni-server`, xem `server/README.md`).

`npm run dev` là lệnh dùng để phát triển an toàn. Không dùng `npm run preview`, không chạy deploy và không sửa cấu hình Firebase để trỏ app local vào cloud. Với Vite, preview chạy ở chế độ production nên không bật kết nối emulator và cần `VITE_API_URL`.

## 2. Chuẩn bị máy

1. Cài Node.js phiên bản 22.13 trở lên và npm (backend dùng `node:sqlite` có sẵn trong Node 22).
2. Cài **Java (JDK) 21 trở lên** cho Firebase Auth Emulator; thiếu Java thì `npm run emulators` dừng ngay với lỗi không tìm thấy `java`. Kiểm tra bằng:

   ```powershell
   java -version
   ```

   Không cần cài Firebase CLI riêng: `npm run emulators` gọi `npx -y firebase-tools`, lần chạy đầu tự tải Firebase CLI (cần mạng, mất khoảng một phút). Nếu đã cài sẵn `npm i -g firebase-tools` thì vẫn dùng được.
3. Clone repository rồi mở terminal tại thư mục gốc `ai-thuc-chien` (thư mục có `package.json`).
4. Cài dependencies cho website và backend:

   ```powershell
   npm ci
   npm ci --prefix server
   ```

5. Nếu cần bản đồ trong trang cấu hình điểm danh, sao chép `.env.example` thành `.env.local`, rồi thay giá trị mẫu bằng **Mapbox public access token** bắt đầu bằng `pk.`:

   ```powershell
   Copy-Item .env.example .env.local
   ```

   `.env.local` đã được Git bỏ qua. Không commit file này và không dùng secret token `sk.`. Nếu không cấu hình token, các trang khác vẫn chạy nhưng bản đồ không tải được. Nếu Vite đang chạy, dừng và khởi động lại sau khi sửa env.

## 3. Khởi động emulator, backend và nạp dữ liệu mẫu

Mở ba terminal ở thư mục gốc repository.

### Terminal 1 — chạy Auth Emulator

```powershell
npm run emulators
```

Để terminal này mở. Lần chạy local mặc định bind vào máy hiện tại. Các cổng được cấu hình trong `firebase.json`:

- Auth Emulator: `127.0.0.1:9099`

Auth Emulator không giữ tài khoản sau khi dừng; chạy lại seed để tạo lại hai tài khoản demo.

### Terminal 2 — seed dữ liệu giả lập và chạy backend dev

Chờ Terminal 1 báo emulator đã khởi động xong, sau đó chạy:

```powershell
npm run seed:dev
npm run server:dev
```

Seed dừng và báo lỗi nếu Auth Emulator chưa chạy, chỉ ghi vào Auth Emulator có host loopback hoặc địa chỉ IP cục bộ của máy, và từ chối file DB tên `data.db` (tên của DB production). Backend dev chạy ở cổng `8790` và chỉ nhận token của Auth Emulator. Seed tạo dữ liệu tổng hợp cho đăng ký, hồ sơ sinh viên, lớp, lịch, availability và hai danh tính đăng nhập demo trong Auth Emulator. Chạy seed lại sẽ cập nhật/tạo các tài liệu mẫu tương ứng; không dùng lệnh này để xóa dữ liệu.

> Seed hiện không tạo sẵn phiên hay bản ghi điểm danh. Muốn xem dữ liệu điểm danh, đăng nhập admin, mở một buổi, rồi điểm danh thử bằng tài khoản sinh viên.

## 4. Chạy website local

Ở terminal thứ ba:

```powershell
npm run dev
```

Mở các địa chỉ sau trên chính máy đang chạy server:

- Admin: `http://localhost:5173/admin/`
- Sinh viên: `http://localhost:5173/lich/`
- Trang giới thiệu: `http://localhost:5173/`

Không đóng terminal đang chạy Vite. Dừng server bằng `Ctrl+C`.

## 5. Đăng nhập demo

Trong môi trường development, trang đăng nhập có nút đăng nhập nhanh:

| Vai trò | Email demo | Thao tác |
|---|---|---|
| Quản trị | `phuonglhk@gmail.com` | Mở `/admin/` rồi chọn **Đăng nhập nhanh · Quản trị** |
| Sinh viên | `linh.nguyen@example.test` | Mở `/lich/` rồi chọn **Đăng nhập nhanh · Sinh viên** |

Đây là danh tính giả lập nằm trong Auth Emulator; không cần mật khẩu Google. Sinh viên demo đã có hồ sơ và được xếp lớp Modern AI. Những email `example.test` khác trong seed cũng là dữ liệu giả, không phải tài khoản Google thật.

## 6. Thử chức năng điểm danh

1. Đăng nhập admin tại `/admin/`.
2. Mở mục **Điểm danh**.
3. Kiểm tra bản đồ đã tải. Nếu thiếu token, thêm `VITE_MAPBOX_ACCESS_TOKEN` vào `.env.local` rồi khởi động lại `npm run dev`.
4. Xác nhận tâm, bán kính khuôn viên, sai số GPS tối đa và thời gian đổi QR; lưu cấu hình. Cấu hình chỉ ghi vào DB dev khi đang dùng `npm run dev`.
5. Chọn lớp và buổi học, bấm **Bắt đầu**. QR và trạng thái phiên sẽ hiện trong giao diện admin. Có thể kết thúc bằng **Kết thúc**.
6. Đăng nhập sinh viên demo tại `/lich/`, mở buổi đang điểm danh, cấp quyền camera/vị trí nếu trình duyệt yêu cầu và quét QR.
7. Trở lại admin để xem kết quả, cho phép điểm danh lại, duyệt ngoại lệ và mở tab **Báo cáo** trong mục Điểm danh để lọc/xuất Excel.

Camera và GPS trên `localhost` chỉ dùng vị trí/camera của chính máy đang mở trang. Nếu kiểm tra trên điện thoại, xem phần LAN bên dưới.

## 7. Mở website từ điện thoại cùng Wi-Fi

Repo có cấu hình LAN mẫu dùng IP `192.168.1.3`. IP này phải là IPv4 hiện tại của máy dev trên Wi-Fi. Trên Windows, dùng `ipconfig` và tìm IPv4 của adapter Wi-Fi. Nếu IP khác, cập nhật cùng IP ở:

- `package.json`, script `dev:lan` (`vite --host ...`)
- `firebase.lan.json`, giá trị `emulators.auth.host`
- biến `ALLOWED_ORIGINS` của backend dev nếu IP khác `192.168.1.3` (mặc định trong `tools/dev-server.mjs`)

Sau đó mở ba terminal:

**Terminal 1 — emulator bind vào IP LAN:**

```powershell
npm run emulators:lan
```

**Terminal 2 — seed và chạy backend dev:**

```powershell
npm run seed:dev:lan
npm run server:dev
```

**Terminal 3 — website:**

```powershell
npm run dev:lan
```

Trên điện thoại cùng Wi-Fi, mở `http://<IPv4-máy-dev>:5173/lich/`, ví dụ `http://192.168.1.3:5173/lich/`. Dùng IP thật tìm được bằng `ipconfig`, không nhất thiết là IP trong ví dụ. Để quản trị, mở đường dẫn tương tự với `/admin/`.

Nếu điện thoại không kết nối được, xác nhận cả hai thiết bị cùng mạng Wi-Fi và Windows Firewall cho phép kết nối TCP trong mạng tin cậy tới các cổng `5173`, `9099`, `8790`. Không mở các cổng này ra Internet công cộng.

**Giới hạn camera/GPS:** HTTP qua IP LAN thường không phải secure context, nên trình duyệt điện thoại có thể chặn camera hoặc định vị. Trang có thể mở được nhưng quét QR/GPS vẫn thất bại. Muốn thử trên điện thoại thật cần một cấu hình HTTPS được thiết bị tin cậy và HTTPS endpoint phù hợp cho cả website lẫn emulator; các script LAN hiện tại chỉ cấu hình HTTP, không tự tạo HTTPS.

## 8. Lỗi thường gặp

### `npm run emulators` báo thiếu Java hoặc `Could not spawn java`

Firebase Auth Emulator cần Java (JDK) 21 trở lên. Cài JDK, mở terminal mới rồi chạy `java -version` để chắc lệnh `java` đã có trong PATH, sau đó chạy lại `npm run emulators`.

### `Auth emulator is not reachable`

- Đảm bảo Terminal 1 vẫn đang chạy và Auth Emulator đã khởi động xong.
- Với chạy mặc định, dùng `npm run seed:dev`; với LAN, dùng `npm run seed:dev:lan`.

### Trang báo `unavailable` hoặc không tải được dữ liệu

Backend dev chưa chạy: mở terminal và chạy `npm run server:dev` (cổng `8790`).
- Không chạy seed khi emulator đã dừng.

### Nút đăng nhập nhanh không xuất hiện

Mở trang qua `npm run dev` và URL local/LAN tương ứng. Nút demo chỉ được bật trong development.

### Admin báo không có quyền hoặc mở nhầm trang

Dùng nút **Đăng nhập nhanh · Quản trị** với tài khoản demo ở trên. Nếu đang ở `/lich/`, đăng xuất rồi đăng nhập lại bằng đúng vai trò.

### Bản đồ báo thiếu Mapbox token

Kiểm tra `.env.local` có dòng `VITE_MAPBOX_ACCESS_TOKEN=pk...`, không còn giá trị mẫu; dừng rồi chạy lại Vite. Không chia sẻ hoặc commit `.env.local`.

### Điện thoại vào được web nhưng không quét QR/lấy GPS

Đây thường là giới hạn secure context của HTTP LAN. Xác nhận quyền camera/vị trí và thử bằng HTTPS được thiết bị tin cậy; `npm run dev:lan` không bật HTTPS.

### Báo cáo điểm danh chưa có bản ghi

Seed mẫu hiện chỉ tạo hồ sơ/lịch và danh tính demo, không tạo lịch sử attendance. Mở một phiên bằng admin và quét QR bằng tài khoản sinh viên để sinh dữ liệu.

## 9. Dừng local và kiểm tra build

- Nhấn `Ctrl+C` trong terminal Vite, terminal backend và terminal emulator.
- Dữ liệu dev nằm trong `server/data/dev.db` (Git bỏ qua); xoá file này rồi chạy lại seed để làm sạch.
- Kiểm tra build frontend bằng:

  ```powershell
  npm run build
  ```

- Kiểm tra phân quyền backend bằng `npm run test:server`.
- Không dùng `npm run preview` để thử luồng local: preview không bật emulator.
- Không chạy `npm run deploy:rules`, `firebase deploy`, hoặc các lệnh deploy khác trong quy trình local.

## Checklist hướng dẫn người khác

1. Đang ở thư mục gốc repo và `npm ci` đã xong.
2. Terminal emulator và terminal backend dev còn chạy, không có lỗi khởi động.
3. Seed chạy thành công sau khi emulator sẵn sàng.
4. Website được mở bằng `npm run dev`, không phải preview.
5. Đăng nhập đúng vai trò demo và thấy dữ liệu tổng hợp.
6. Nếu dùng điện thoại: IP đúng, cùng Wi-Fi, firewall cho phép LAN; camera/GPS yêu cầu HTTPS được tin cậy.
7. Dữ liệu thử nghiệm vẫn nằm trong `server/data/dev.db`; không thực hiện deploy.
