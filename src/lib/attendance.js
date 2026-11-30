export function distanceMeters(a, b) {
  const rad = value => value * Math.PI / 180;
  const dLat = rad(b.latitude - a.latitude);
  const dLng = rad(b.longitude - a.longitude);
  const lat1 = rad(a.latitude), lat2 = rad(b.latitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

// QR là link tới /lich: quét bằng camera điện thoại là mở trang, chưa đăng nhập thì trang nhắc đăng nhập rồi tự gửi điểm danh.
export function attendanceQrPayload(sessionId, token, origin = location.origin) {
  return `${origin}/lich/?s=${encodeURIComponent(sessionId)}&t=${encodeURIComponent(token)}`;
}

const SESSION_RE = /^[a-zA-Z0-9_-]{8,80}$/;
const TOKEN_RE = /^[a-zA-Z0-9_-]{16,100}$/;

// Mã 4 ký tự cho sinh viên không dùng được camera: 4 ký tự đầu của token QR (hex, viết hoa), nên đổi cùng lúc với QR.
// Sinh viên gõ mã, trang /lich so với token đang mở rồi gửi token đầy đủ như khi quét QR (rules kiểm tra token như cũ).
export const attendanceCode = token => String(token || "").slice(0, 4).toUpperCase();

// Nhận cả link QR mới (…/lich/?s=…&t=…) lẫn dạng cũ "ai-attendance:<sessionId>:<token>".
export function parseAttendanceQr(value) {
  const text = String(value || "").trim();
  const legacy = /^ai-attendance:([^:]+):([^:]+)$/.exec(text);
  let sessionId = legacy?.[1], token = legacy?.[2];
  if (!legacy) {
    try {
      const url = new URL(text);
      sessionId = url.searchParams.get("s");
      token = url.searchParams.get("t");
    } catch { return null; }
  }
  return SESSION_RE.test(sessionId || "") && TOKEN_RE.test(token || "") ? { sessionId, token } : null;
}

export const passedAttendance = record => record?.status === "present" || record?.status === "excused";

const lastActivityMs = record => Math.max(...["submittedAt", "reviewedAt", "retryAllowedAt"].map(key => record[key]?.toMillis?.() ?? 0));

// Một buổi có thể được mở nhiều lần (vd. lỡ bấm Kết thúc rồi mở lại), mỗi lần là một sessionId riêng.
// Gộp bản ghi của mọi lần mở: mỗi sinh viên lấy kết quả tốt nhất (có mặt / ngoại lệ hơn bị từ chối),
// cùng mức thì lấy bản ghi có thao tác sau cùng (gửi, duyệt hoặc cho điểm danh lại). Trả về Map email → bản ghi.
export function bestRecordByStudent(records) {
  const best = new Map();
  for (const record of records) {
    const key = String(record.studentEmail || "").trim().toLowerCase();
    const old = best.get(key);
    const better = !old
      || passedAttendance(record) && !passedAttendance(old)
      || passedAttendance(record) === passedAttendance(old) && lastActivityMs(record) >= lastActivityMs(old);
    if (better) best.set(key, record);
  }
  return best;
}

export function formatAttendanceTime(timestamp) {
  const date = timestamp?.toDate?.();
  return date ? date.toLocaleString("vi-VN", { dateStyle: "short", timeStyle: "short" }) : "—";
}
