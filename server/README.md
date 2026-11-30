# Backend dữ liệu (thay Firestore)

Dữ liệu (đăng ký, sinh viên, lịch, điểm danh) nằm trong SQLite trên `anuni-server`. Đăng nhập vẫn dùng Firebase Auth (Google): trình duyệt gửi ID token, server xác minh bằng khoá công khai của Google.

## Cấu trúc

| File | Vai trò |
|---|---|
| `store.js` | SQLite (`node:sqlite`, WAL) + bản sao trong RAM; sao lưu bằng `VACUUM INTO` |
| `rules.js` | Phân quyền, dịch 1:1 từ `firestore.rules` (giữ tên hàm để đối chiếu) |
| `core.js` | Đọc, truy vấn (`==`, `orderBy`), ghi theo lô, transaction mở phiên và xoay QR |
| `index.js` | HTTP JSON + SSE realtime, xác minh ID token, CORS, sao lưu mỗi giờ |
| `rules.test.mjs` | Test phân quyền (`npm test`) |

Phía trình duyệt: `src/lib/backend.js` (gọi API, luồng SSE tự nối lại); `src/lib/firebase.js` giữ nguyên tên và chữ ký các hàm cũ.

- Thời gian lưu dạng `{ "__ts": milliseconds }`; client đổi thành object có `toMillis()` / `toDate()`.
- `{ "__serverTime": true }` là giờ server, thay cho `serverTimestamp()`.

## API

Tất cả là `POST` JSON, kèm `Authorization: Bearer <Firebase ID token>`:

- `/api/get`, `/api/query`, `/api/write`;
- `/api/rotate-qr`, `/api/create-session`;
- `/api/subscribe`, `/api/unsubscribe`.

Ngoài ra:

- `GET /api/stream`: luồng SSE realtime.
- `GET /api/health`: kiểm tra server còn chạy.

Lỗi trả `{ error: { code } }`, dùng cùng mã lỗi với Firestore (`permission-denied`, `not-found`, `invalid-argument`, `unauthenticated`).

## Chạy local

```bash
npm run emulators   # Auth emulator (9099)
npm run seed:dev    # dữ liệu giả vào server/data/dev.db + tài khoản demo
npm run server:dev  # backend dev ở cổng 8790, nhận token của Auth emulator
npm run dev         # Vite; ở dev, client gọi http://<host>:8790
```

## Production (`anuni-server`, 100.64.186.43)

- **Mã nguồn:** `~/apps/ai-thuc-chien-backend`
- **Node:** `~/.local/node`
- **Dữ liệu:** `data/data.db`; bản sao lưu mỗi giờ ở `backups/` (giữ 72 bản)
- **Service:** `systemctl --user {status,restart} ai-thuc-chien-backend`, log xem bằng `journalctl --user -u ai-thuc-chien-backend`
- **URL công khai:** `https://aithucchien.recafe.site` qua Cloudflare Tunnel (service `cloudflared` của user, cấu hình `~/.cloudflared/config.yml`) → `127.0.0.1:8787`
- **Client:** `.env.production` đặt `VITE_API_URL=https://aithucchien.recafe.site`; `npm run dev:prod-api` dùng Vite local + đăng nhập Google thật + backend này (ghi vào dữ liệu thật)

Biến môi trường của server:

| Biến | Ý nghĩa |
|---|---|
| `PORT` | Cổng lắng nghe |
| `HOST` | Địa chỉ lắng nghe |
| `DB_FILE` | Đường dẫn file SQLite |
| `BACKUP_DIR` | Thư mục sao lưu |
| `PROJECT_ID` | Project Firebase dùng để xác minh token |
| `ALLOWED_ORIGINS` | Các origin được CORS cho phép |
| `AUTH_EMULATOR=1` | Chỉ dùng khi dev |

Cập nhật code server:

```bash
cd server && tar --exclude=node_modules --exclude=data --exclude=backups -czf - . \
  | ssh anuni@100.64.186.43 'cd ~/apps/ai-thuc-chien-backend && tar -xzf - && PATH=$HOME/.local/node/bin:$PATH npm ci --omit=dev && systemctl --user restart ai-thuc-chien-backend'
```

Chép dữ liệu từ Firestore (chỉ đọc Firestore, cần `firebase login` với quyền trên project):

```bash
node tools/firestore-import.mjs server/data/import.db [--replace]
```

Sau đó dừng service, chép file lên `~/apps/ai-thuc-chien-backend/data/data.db`, rồi khởi động lại.

Quay lại Firestore: deploy lại commit trước khi chuyển. `firestore.rules` và dữ liệu cũ trên Firestore vẫn còn nguyên.
