/* ===== Thông tin chương trình: sửa ở đây. null = "Sẽ cập nhật". Có thể ghi chuỗi, hoặc { vi: "...", en: "..." } ===== */
export const COURSE = {
  period: { vi: "Tuần 13 · 30/11 – 04/12/2026", en: "Week 13 · 30 Nov – 4 Dec 2026" },
  days: { vi: "Thứ 2, 4, 6", en: "Mon, Wed, Fri" },
  time: "08:00 – 12:00, 13:00 – 17:00",
  room: null,        // mỗi lớp một phòng, xem CLASSES
  deadline: null,
  seats: null,
  resultDate: null
};

/* Hai lớp học song song trong tuần 13 (theo file lịch Excel của ban tổ chức).
 * Sinh viên thuộc lớp nào ghi ở students/{email}.classId (admin xếp ở tab Sinh viên); mỗi lớp học đủ các buổi của lớp đó.
 * date dạng YYYY-MM-DD (giờ Việt Nam). Đổi id lớp thì dữ liệu classId đã lưu sẽ không khớp nữa. */
export const CLASSES = {
  modern: {
    name: "Modern AI Software Developer",
    short: "Modern AI",
    sessions: [
      { date: "2026-11-30", from: "08:00", to: "12:00", room: "Seminar – Thư viện", topic: "Introduction to AI-Augmented Software Engineering" },
      { date: "2026-11-30", from: "13:00", to: "17:00", room: "Seminar – Thư viện", topic: "Prompt Engineering & Context Engineering" },
      { date: "2026-12-02", from: "08:00", to: "12:00", room: "Seminar – Thư viện", topic: "AI-Assisted Requirements & Software Design" },
      { date: "2026-12-02", from: "13:00", to: "17:00", room: "Seminar – Thư viện", topic: "AI Coding Agents & Software Implementation" },
      { date: "2026-12-04", from: "08:00", to: "12:00", room: "Seminar – Thư viện", topic: "AI-Assisted Testing, Debugging & Code Review" },
      { date: "2026-12-04", from: "13:00", to: "18:00", room: "LB24", topic: "Project Integration, Demo & Evaluation" }
    ]
  },
  harness: {
    name: "Harness Engineering",
    short: "Harness",
    sessions: [
      { date: "2026-11-30", from: "08:00", to: "12:00", room: "P313", topic: "Introduction to Harness Engineering & Agent Architecture" },
      { date: "2026-11-30", from: "13:00", to: "17:00", room: "P313", topic: "Context, Repository & Knowledge Engineering" },
      { date: "2026-12-02", from: "08:00", to: "12:00", room: "P310", topic: "Tool Engineering, Runtime & Guardrails" },
      { date: "2026-12-02", from: "13:00", to: "17:00", room: "P310", topic: "Agent Orchestration, State & Recovery" },
      { date: "2026-12-04", from: "08:00", to: "12:00", room: "P313", topic: "Verification, Observability & Continuous Improvement" },
      { date: "2026-12-04", from: "13:00", to: "18:00", room: "P313", topic: "Harness Integration, Benchmarking, Demo & Evaluation" }
    ]
  }
};

// Chỉ khi dev và bật VITE_DEMO_TODAY=1: dời Buổi 3 của mỗi lớp sang hôm nay, khung giờ quanh giờ hiện tại (giờ Việt Nam),
// để thử giao diện điểm danh. Build production không có biến này nên lịch giữ nguyên.
if (import.meta.env?.DEV && import.meta.env.VITE_DEMO_TODAY === "1") {
  const vn = new Date(Date.now() + 7 * 3600_000);
  const hh = h => `${String(Math.max(0, Math.min(23, h))).padStart(2, "0")}:00`;
  const hour = vn.getUTCHours();
  for (const cls of Object.values(CLASSES)) {
    Object.assign(cls.sessions[2], { date: vn.toISOString().slice(0, 10), from: hh(hour - 1), to: hour + 2 > 23 ? "23:59" : hh(hour + 2) });
  }
}

// Buổi học admin sửa ở tab Lớp: schedule/config.sessions = { classId: { "0": { topic, room, date, from, to }, … } }.
// Trường để trống (hoặc không hợp lệ) thì dùng giá trị mặc định ở trên. Các trang đọc schedule/config rồi gọi
// applySessionEdits để cập nhật CLASSES tại chỗ.
export const SESSION_FIELDS = ["topic", "room", "date", "from", "to"];
const SESSION_DEFAULTS = Object.fromEntries(Object.entries(CLASSES).map(([id, c]) => [id, c.sessions.map(s => ({ topic: s.topic, room: s.room, date: s.date, from: s.from, to: s.to }))]));
const VALID = { date: v => /^\d{4}-\d{2}-\d{2}$/.test(v), from: v => /^\d{2}:\d{2}$/.test(v), to: v => /^\d{2}:\d{2}$/.test(v) };
export const defaultSession = (classId, index) => SESSION_DEFAULTS[classId]?.[index] || null;
// Trả về true nếu có buổi nào đổi (để trang vẽ lại)
export function applySessionEdits(edits) {
  let changed = false;
  for (const [id, cls] of Object.entries(CLASSES)) {
    cls.sessions.forEach((s, i) => {
      const e = edits?.[id]?.[i] || {}, d = SESSION_DEFAULTS[id][i];
      const next = Object.fromEntries(SESSION_FIELDS.map(k => {
        const v = String(e[k] ?? "").trim();
        return [k, v && (!VALID[k] || VALID[k](v)) ? v : d[k]];
      }));
      if (next.from >= next.to) { next.from = d.from; next.to = d.to; } // giờ sai thứ tự: giữ giờ mặc định
      if (SESSION_FIELDS.some(k => s[k] !== next[k])) { Object.assign(s, next); changed = true; }
    });
  }
  return changed;
}
