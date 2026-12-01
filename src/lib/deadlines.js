// Hạn chót sinh viên tạo nhóm và gửi yêu cầu đổi lớp (giờ Việt Nam). Giữ khớp STUDENT_DEADLINE trong server/rules.js
// (server chặn thật; phía trình duyệt chỉ để khoá nút và hiện đồng hồ đếm ngược).
export const STUDENT_DEADLINE = Date.parse("2026-12-02T17:00:00+07:00");
const DEADLINE_DATE = "Thứ Tư 02/12";
const vnDay = ms => new Date(ms + 7 * 3600_000).toISOString().slice(0, 10);
// Nhãn hạn chót theo ngày hiện tại (giờ Việt Nam): "17:00 hôm nay" / "17:00 ngày mai (Thứ Tư 02/12)" / "17:00 Thứ Tư 02/12"
export function deadlineLabel() {
  const days = Math.round((Date.parse(vnDay(STUDENT_DEADLINE)) - Date.parse(vnDay(Date.now()))) / 86_400_000);
  return days === 0 ? "17:00 hôm nay" : days === 1 ? `17:00 ngày mai (${DEADLINE_DATE})` : `17:00 ${DEADLINE_DATE}`;
}
export const deadlinePassed = () => Date.now() >= STUDENT_DEADLINE;

const pad = n => String(n).padStart(2, "0");
// Thời gian còn lại dạng đồng hồ theo tổng số giờ: "16:37:12" / "02:05:09" (không ghi "1 ngày" để khỏi đọc nhầm sang ngày kia)
export function countdown() {
  const secs = Math.max(0, Math.floor((STUDENT_DEADLINE - Date.now()) / 1000));
  const h = Math.floor(secs / 3600), m = Math.floor((secs % 3600) / 60), s = secs % 60;
  return `${pad(h)}:${pad(m)}:${pad(s)}`;
}

// Nhãn đỏ "Hạn …: 17:00 hôm nay · còn 16:37:12", đếm từng giây; hết hạn thì thành "Đã hết hạn".
// Tự dừng khi nhãn bị gỡ khỏi trang (vẽ lại).
export function deadlineBadge(what) {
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
    const over = deadlinePassed();
    box.classList.toggle("is-over", over);
    label.textContent = over ? `Đã hết hạn ${what} (${deadlineLabel()})` : `Hạn ${what}: ${deadlineLabel()}`;
    sep.textContent = over ? "" : "· còn";
    timer.textContent = over ? "" : countdown();
    timer.hidden = over;
    if (over) clearInterval(interval);
  };
  update();
  if (!deadlinePassed()) interval = setInterval(update, 1000);
  return box;
}

// Gọi fn đúng lúc hết hạn (để trang đang mở tự khoá nút) và mỗi phút một lần trước đó
export function onDeadlineTick(fn) {
  if (deadlinePassed()) return () => {};
  const tick = setInterval(() => { fn(); if (deadlinePassed()) clearInterval(tick); }, 60_000);
  const end = setTimeout(fn, Math.min(STUDENT_DEADLINE - Date.now() + 500, 2 ** 31 - 1));
  return () => { clearInterval(tick); clearTimeout(end); };
}
