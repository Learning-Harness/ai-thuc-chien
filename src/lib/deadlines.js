// Khung thời gian sinh viên được tạo nhóm và gửi yêu cầu đổi lớp (giờ Việt Nam), admin cấu hình ở schedule/config:
// groupWindow / classChangeWindow = { start, end } (ms; null = không giới hạn phía đó). Chưa cấu hình thì chỉ có hạn chót mặc định
// STUDENT_DEADLINE. Giữ khớp windowOf / inWindow trong server/rules.js (server chặn thật; trình duyệt chỉ khoá nút và hiện đồng hồ).
export const STUDENT_DEADLINE = Date.parse("2026-12-02T17:00:00+07:00");
export const DEFAULT_WINDOW = { start: null, end: STUDENT_DEADLINE };
const msOrNull = v => (Number.isFinite(v) ? v : null);
export const windowOf = (cfg, key) => {
  const w = cfg?.[key];
  return w && typeof w === "object" ? { start: msOrNull(w.start), end: msOrNull(w.end) } : DEFAULT_WINDOW;
};
// "before" (chưa đến giờ mở) | "open" | "closed" (đã hết hạn)
export const windowState = (w, now = Date.now()) =>
  w.start !== null && now < w.start ? "before" : w.end !== null && now >= w.end ? "closed" : "open";

const VN = 7 * 3600_000;
const DOW = ["Chủ nhật", "Thứ Hai", "Thứ Ba", "Thứ Tư", "Thứ Năm", "Thứ Sáu", "Thứ Bảy"];
const vnDay = ms => new Date(ms + VN).toISOString().slice(0, 10);
const pad = n => String(n).padStart(2, "0");
// Ô datetime-local hiểu là giờ Việt Nam: "2026-12-02T17:00" ↔ ms
export const toLocalInput = ms => (ms === null || ms === undefined ? "" : new Date(ms + VN).toISOString().slice(0, 16));
export const fromLocalInput = v => (v ? Date.parse(`${v}:00+07:00`) : null);

// "17:00 hôm nay" / "17:00 ngày mai (Thứ Tư 02/12)" / "17:00 Thứ Tư 02/12"
export function timeLabel(ms) {
  const d = new Date(ms + VN);
  const hm = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
  const date = `${DOW[d.getUTCDay()]} ${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)}`;
  const days = Math.round((Date.parse(vnDay(ms)) - Date.parse(vnDay(Date.now()))) / 86_400_000);
  return days === 0 ? `${hm} hôm nay` : days === 1 ? `${hm} ngày mai (${date})` : `${hm} ${date}`;
}

// Thời gian còn lại dạng đồng hồ theo tổng số giờ: "16:37:12" (không ghi "1 ngày" để khỏi đọc nhầm sang ngày kia)
export function countdown(to) {
  const secs = Math.max(0, Math.floor((to - Date.now()) / 1000));
  return `${pad(Math.floor(secs / 3600))}:${pad(Math.floor((secs % 3600) / 60))}:${pad(secs % 60)}`;
}

// Câu báo khi ngoài khung giờ, vd. "Chưa đến giờ tạo nhóm (mở lúc 08:00 ngày mai (…))." / "Đã hết hạn tạo nhóm (17:00 hôm nay)."
export function windowMessage(what, w) {
  const s = windowState(w);
  return s === "before" ? `Chưa đến giờ ${what} (mở lúc ${timeLabel(w.start)}).` : s === "closed" ? `Đã hết hạn ${what} (${timeLabel(w.end)}).` : "";
}

// Tóm tắt cho admin: "đang mở đến 17:00 hôm nay" / "mở từ 08:00 ngày mai đến …" / "đã hết hạn lúc …" / "đang mở, không giới hạn thời gian"
export function windowSummary(w) {
  const s = windowState(w);
  if (s === "before") return `mở từ ${timeLabel(w.start)}${w.end !== null ? ` đến ${timeLabel(w.end)}` : ""}`;
  if (s === "closed") return `đã hết hạn lúc ${timeLabel(w.end)}`;
  return w.end !== null ? `đang mở đến ${timeLabel(w.end)}` : "đang mở, không giới hạn thời gian";
}

// Nhãn đếm ngược từng giây: chưa mở → "Mở tạo nhóm lúc 08:00 ngày mai · còn 10:00:00"; đang mở → "Hạn tạo nhóm: 17:00 hôm nay · còn …"
// (đỏ); hết hạn → "Đã hết hạn tạo nhóm (…)". Đang mở mà không có giờ kết thúc thì nhãn ẩn. Tự dừng khi bị gỡ khỏi trang (vẽ lại).
export function deadlineBadge(what, w) {
  const box = document.createElement("span");
  box.className = "deadline";
  box.setAttribute("role", "timer");
  const dot = document.createElement("i");
  dot.className = "deadline-dot";
  dot.setAttribute("aria-hidden", "true");
  const label = document.createElement("span");
  label.className = "deadline-label";
  const sep = document.createElement("span");
  sep.className = "deadline-sep"; // " · còn": ẩn trên điện thoại cho gọn
  const timer = document.createElement("b");
  timer.className = "deadline-timer";
  box.append(dot, label, sep, timer);
  let attached = false, interval = 0;
  const update = () => {
    if (box.isConnected) attached = true;
    else if (attached) { clearInterval(interval); return; }
    const s = windowState(w);
    const to = s === "before" ? w.start : s === "open" ? w.end : null;
    box.hidden = s === "open" && w.end === null;
    box.classList.toggle("is-over", s === "closed");
    box.classList.toggle("is-before", s === "before");
    label.textContent = s === "before" ? `Mở ${what} lúc ${timeLabel(w.start)}` : s === "closed" ? `Đã hết hạn ${what} (${timeLabel(w.end)})` : w.end !== null ? `Hạn ${what}: ${timeLabel(w.end)}` : "";
    sep.textContent = to !== null ? "· còn" : "";
    timer.textContent = to !== null ? countdown(to) : "";
    timer.hidden = to === null;
    if (s === "closed" || box.hidden) clearInterval(interval);
  };
  update();
  if (!box.hidden && !box.classList.contains("is-over")) interval = setInterval(update, 1000);
  return box;
}

// Gọi fn khi khung giờ đổi trạng thái (đúng lúc mở / hết hạn, để trang đang mở tự mở / khoá nút) và mỗi phút một lần.
// getWindow: hàm trả khung giờ hiện tại (admin có thể sửa cấu hình lúc trang đang mở).
export function onWindowTick(getWindow, fn) {
  let last = windowState(getWindow()), n = 0;
  const tick = setInterval(() => {
    const s = windowState(getWindow());
    if (s !== last || ++n % 60 === 0) { last = s; fn(); }
  }, 1000);
  return () => clearInterval(tick);
}
