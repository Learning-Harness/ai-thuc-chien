// Trang /lich: sinh viên trong danh sách đăng nhập Google, kiểm tra lại thông tin, rồi xem lịch học chính thức
// của lớp mình (admin xếp lớp vào students/{email}.classId, lịch từng lớp nằm trong course.js). Quyền do firestore.rules kiểm soát.
import { signInWithGoogle, signInWithDemoRole, signOutUser, onUserChange, readDocument, watchDocument, updateStudentInfo, joinClass, refreshCurrentUserToken, demoSignInAvailable } from "./lib/firebase.js";
import { MAJORS } from "./lib/majors.js";
import { enhanceSelects } from "./components/dropdown.js";
import { createClawdWalker } from "./components/clawd-walker.js";
import { SID_RE, cleanSid, safeUrl } from "./lib/schedule.js";
import { CLASSES } from "./scripts/course.js";
import { startStudentGroups } from "./scripts/student-groups.js";
import { isAdminEmail } from "./lib/admins.js";
import "./styles/attendance.css";
import { attendanceCode, bestRecordByStudent, distanceMeters, parseAttendanceQr, passedAttendance } from "./lib/attendance.js";
import {
  retryAttendanceRecord, saveAttendanceRecord, watchAttendanceCurrent, watchAttendanceRecord,
  watchClassAttendanceSessions, watchStudentAttendanceRecords
} from "./lib/firebase.js";

const $ = id => document.getElementById(id);
const views = ["vLoading", "vLogin", "vMissing", "vSid", "vMain"];
const showView = id => views.forEach(v => { $(v).hidden = v !== id; });

let gen = 0;   // tăng mỗi lần đổi tài khoản, để bỏ kết quả của lần tải cũ
let stopGroups = null; // thẻ Nhóm thực hành
let me = null; // { email, name, studentId, major, term, classId }
let stopZalo = null;                // ngừng theo dõi schedule/config khi đổi tài khoản
// Phiên đang mở: lớp mình theo dõi trực tiếp; lớp kia (sinh viên học xen kẽ, mỗi lớp một mã riêng) chỉ đọc
// đúng lúc quét QR / nhập mã, vì mỗi lần mã QR đổi thì mỗi người đang theo dõi tốn thêm một lượt đọc Firestore.
let stopCurrents = [];
const currents = {};                 // classId → phiên đang mở (null nếu không mở)
const otherFetchedAt = {};           // classId lớp khác → lúc đọc (bỏ hiển thị sau OTHER_CLASS_TTL_MS)
const OTHER_CLASS_TTL_MS = 10 * 60 * 1000;
const loadedCurrents = new Set();    // lớp đã nhận dữ liệu lần đầu
const liveRecords = new Map();       // sessionId → bản ghi của mình trong phiên đang mở
const recordStops = new Map();       // sessionId → ngừng theo dõi bản ghi đó
// Mở trang từ QR (camera điện thoại): …/lich/?s=<phiên>&t=<mã>. Đăng nhập xong thì tự gửi điểm danh.
let pendingQr = parseAttendanceQr(location.href);
let cameraControls = null;
let cameraOpen = false;
let classAttendanceSessions = [];
let studentAttendanceRecords = [];
let attendanceSessionsLoaded = false;
let studentAttendanceRecordsLoaded = false;
let stopClassAttendanceSessions = null;
let stopStudentAttendanceRecords = null;
const walker = createClawdWalker(); // Clawd đội biển Zalo bò quanh màn hình khi lớp có link

const DOW = ["Chủ nhật", "Thứ Hai", "Thứ Ba", "Thứ Tư", "Thứ Năm", "Thứ Sáu", "Thứ Bảy"];
const dowName = iso => { const [y, m, d] = iso.split("-").map(Number); return DOW[new Date(y, m - 1, d).getDay()]; };
// "2026-11-23" → "23/11", kèm năm khi cần
const fmtDate = (iso, year) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}${year ? "/" + iso.slice(0, 4) : ""}`;
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

function fail(e, target = "mainErr") {
  console.error(e);
  $(target).textContent = e.code === "permission-denied"
    ? "Bạn không có quyền thực hiện thao tác này. Tải lại trang để xem trạng thái mới nhất."
    : "Có lỗi khi kết nối: " + (e.code || e.message);
}

onUserChange(async user => {
  const my = ++gen;
  me = null;
  setZalo("");
  if (stopZalo) { stopZalo(); stopZalo = null; }
  if (stopGroups) { stopGroups(); stopGroups = null; }
  stopCurrents.forEach(stop => stop());
  stopCurrents = [];
  Object.keys(currents).forEach(key => { delete currents[key]; delete otherFetchedAt[key]; });
  loadedCurrents.clear();
  recordStops.forEach(stop => stop());
  recordStops.clear();
  liveRecords.clear();
  if (stopClassAttendanceSessions) { stopClassAttendanceSessions(); stopClassAttendanceSessions = null; }
  if (stopStudentAttendanceRecords) { stopStudentAttendanceRecords(); stopStudentAttendanceRecords = null; }
  stopCamera();
  classAttendanceSessions = [];
  studentAttendanceRecords = [];
  attendanceSessionsLoaded = false;
  studentAttendanceRecordsLoaded = false;
  $("who").hidden = !user;
  if (!user) {
    $("loginQrNotice").hidden = !pendingQr;
    $("loginTitle").textContent = pendingQr ? "Điểm danh" : "Lịch học";
    showView("vLogin");
    return;
  }
  if (isAdminEmail(user.email) || await isStaffAdmin(user.email)) {
    location.replace("/admin/");
    return;
  }
  if (my !== gen) return;
  $("whoMail").textContent = user.email;
  showView("vLoading");
  const email = String(user.email || "").toLowerCase();
  try {
    const stu = await readDocument(`students/${email}`);
    if (my !== gen) return;
    if (!stu) {
      // Chưa đăng ký nhưng đi học: cho tự điền thông tin và chọn lớp (nút Tham gia lớp)
      me = { email, name: user.displayName || "", studentId: "", major: "", term: "", classId: "" };
      $("missingMail").textContent = user.email;
      showView("vMissing");
      return;
    }
    me = { email, name: stu.name || user.displayName || "", studentId: stu.studentId || "", major: stu.major || "", term: stu.term || "", classId: stu.classId || "" };
    // Lần đầu vào: kiểm tra lại thông tin đăng ký trước khi xem lịch
    if (stu.infoConfirmedAt && me.studentId) enterMain(); else askInfo(false);
  } catch (e) {
    if (my !== gen) return;
    showView("vLogin");
    fail(e, "loginErr");
  }
});

// Ngành và kỳ: lựa chọn cố định, kỳ 1–9 như form đăng ký
Object.entries(MAJORS).forEach(([code, name]) => $("infoMajor").append(new Option(name, code)));
for (let t = 1; t <= 9; t++) $("infoTerm").append(new Option("Kỳ " + t, String(t)));
enhanceSelects($("vSid"));

// joining: sinh viên chưa có trong danh sách tự vào lớp (thêm bước chọn lớp, tạo doc students của mình)
let joining = false;
$("joinClassChoices").replaceChildren(...Object.entries(CLASSES).map(([id, c]) => {
  const label = document.createElement("label");
  const radio = Object.assign(document.createElement("input"), { type: "radio", name: "joinClass", value: id });
  const first = c.sessions[0];
  label.append(radio, " ", Object.assign(document.createElement("b"), { textContent: c.name }),
    Object.assign(document.createElement("small"), { className: "muted", textContent: first ? ` · Buổi 1 tại ${first.room}` : "" }));
  return label;
}));

function askInfo(canGoBack, join = false) {
  joining = join;
  $("infoTitle").textContent = join ? "Tham gia lớp" : "Kiểm tra thông tin";
  $("infoLead").textContent = join
    ? "Điền thông tin và chọn đúng lớp bạn đang ngồi học. Sau khi vào lớp bạn điểm danh như các bạn khác; lớp đã chọn chỉ ban tổ chức đổi được."
    : "Xem lại thông tin bạn đã đăng ký, sửa nếu chưa đúng rồi bấm Lưu.";
  $("joinClassBox").hidden = !join;
  $("sidBtn").textContent = join ? "Vào lớp" : "Lưu thông tin";
  document.querySelectorAll("input[name=joinClass]").forEach(r => { r.checked = false; });
  $("infoEmail").value = me.email;
  $("infoName").value = me.name;
  $("sidInput").value = me.studentId;
  $("infoMajor").value = MAJORS[me.major] ? me.major : "";
  $("infoTerm").value = /^[1-9]$/.test(me.term) ? me.term : "";
  $("infoBack").hidden = !canGoBack;
  $("sidErr").textContent = "";
  $("sidForm").querySelectorAll("[aria-invalid]").forEach(x => x.removeAttribute("aria-invalid"));
  showView("vSid");
  $("infoName").focus();
}

function infoProblem(v) {
  if (!v.name) return ["infoName", "Nhập họ tên."];
  if (!SID_RE.test(v.studentId)) return ["sidInput", "MSSV gồm 2 chữ cái và 6 chữ số, ví dụ SE123456."];
  if (!MAJORS[v.major]) return ["infoMajor", "Chọn ngành."];
  if (!/^[1-9]$/.test(v.term)) return ["infoTerm", "Chọn kỳ."];
  if (joining && !CLASSES[v.classId]) return ["joinClassBox", "Chọn lớp bạn đang học."];
  return null;
}

$("sidForm").addEventListener("submit", async e => {
  e.preventDefault();
  const v = { name: $("infoName").value.trim().replace(/\s+/g, " "), studentId: cleanSid($("sidInput").value), major: $("infoMajor").value, term: $("infoTerm").value };
  if (joining) v.classId = document.querySelector("input[name=joinClass]:checked")?.value || "";
  const problem = infoProblem(v);
  $("sidForm").querySelectorAll("[aria-invalid]").forEach(x => x.removeAttribute("aria-invalid"));
  if (problem) {
    const [id, msg] = problem;
    $("sidErr").textContent = msg;
    $(id).setAttribute("aria-invalid", "true");
    (id === "joinClassBox" ? document.querySelector("input[name=joinClass]") : $(id)).focus();
    return;
  }
  $("sidBtn").disabled = true;
  const my = gen;
  try {
    if (joining) await joinClass(me.email, v); else await updateStudentInfo(me.email, v);
    if (my !== gen) return;
    Object.assign(me, v);
    joining = false;
    enterMain();
  } catch (err) {
    fail(err, "sidErr");
  } finally {
    $("sidBtn").disabled = false;
  }
});
$("infoBack").addEventListener("click", () => showView(joining ? "vMissing" : "vMain"));
$("joinBtn").addEventListener("click", () => askInfo(true, true));
$("infoEdit").addEventListener("click", () => askInfo(true));

function enterMain() {
  if (!stopGroups) stopGroups = startStudentGroups(me);
  $("meName").textContent = me.name;
  $("meSid").textContent = me.studentId;
  $("mainErr").textContent = "";
  renderSessions(CLASSES[me.classId]);
  $("studentAttendance").hidden = !CLASSES[me.classId];
  showView("vMain");
  if (!CLASSES[me.classId] && pendingQr) {
    pendingQr = null;
    history.replaceState(null, "", location.pathname);
  }
  if (!stopCurrents.length && CLASSES[me.classId]) {
    const my = gen;
    stopCurrents = [me.classId].map(classId => watchAttendanceCurrent(classId, current => {
      if (my !== gen) return;
      currents[classId] = current?.active && current.sessionId ? current : null;
      loadedCurrents.add(classId);
      syncLiveRecords(my);
      renderStudentAttendance();
      processPendingQr();
    }, e => {
      if (my !== gen) return;
      if (classId === me.classId) fail(e, "studentAttendanceErr");
      loadedCurrents.add(classId);
      processPendingQr();
    }));
  }
  if (!stopClassAttendanceSessions && CLASSES[me.classId]) {
    const my = gen;
    stopClassAttendanceSessions = watchClassAttendanceSessions(me.classId, sessions => {
      if (my !== gen) return;
      classAttendanceSessions = sessions;
      attendanceSessionsLoaded = true;
      renderSessions(CLASSES[me.classId]);
      renderStudentAttendance();
    }, e => fail(e, "studentAttendanceErr"));
    stopStudentAttendanceRecords = watchStudentAttendanceRecords(me.classId, me.email, records => {
      if (my !== gen) return;
      studentAttendanceRecords = records;
      studentAttendanceRecordsLoaded = true;
      renderSessions(CLASSES[me.classId]);
      renderStudentAttendance();
    }, e => fail(e, "studentAttendanceErr"));
  }
  // Link nhóm Zalo của lớp mình ở schedule/config.zalo[classId]: theo dõi trực tiếp, admin lưu là sinh viên thấy ngay
  if (!stopZalo && CLASSES[me.classId]) {
    const my = gen;
    stopZalo = watchDocument("schedule/config", cfg => { if (my === gen) setZalo(cfg?.zalo?.[me.classId]); },
      e => console.warn(e.code || e)); // không đọc được thì chỉ ẩn nút, lịch vẫn hiện
  }
}

// Kết quả của sinh viên cho một buổi, gộp mọi lần mở buổi đó (lỡ kết thúc rồi mở lại vẫn giữ lượt đã quét)
function slotRecord(sessionIndex) {
  const runIds = new Set(classAttendanceSessions
    .filter(session => session.classId === me?.classId && Number(session.sessionIndex) === Number(sessionIndex))
    .map(session => session.sessionId));
  return [...bestRecordByStudent(studentAttendanceRecords.filter(record => runIds.has(record.sessionId))).values()][0] || null;
}

// Bị từ chối do GPS và giảng viên chưa đánh dấu vắng: tự quét lại trong phiên (không nói lý do GPS với sinh viên)
const canSelfRetry = record => record?.status === "rejected" && !record.reviewReason && !record.retryAllowed;
let submitting = false;

// Phiên đang mở, lớp của mình đứng trước (phiên lớp khác chỉ giữ một lúc sau khi đọc)
const liveSessions = () => Object.values(currents)
  .filter(live => live && (live.classId === me?.classId || Date.now() - (otherFetchedAt[live.classId] || 0) < OTHER_CLASS_TTL_MS))
  .sort((a, b) => Number(b.classId === me?.classId) - Number(a.classId === me?.classId));

// Đọc một lần phiên đang mở của các lớp khác (khi mã quét/nhập không khớp lớp mình)
async function loadOtherCurrents() {
  const my = gen;
  // Vừa đọc trong 5 giây thì dùng lại (camera quét mã hết hạn sẽ gọi liên tục)
  const others = Object.keys(CLASSES).filter(id => id !== me?.classId && Date.now() - (otherFetchedAt[id] || 0) > 5000);
  await Promise.all(others.map(async id => {
    let current = null;
    try { current = await readDocument(`attendanceCurrent/${id}`); } catch (e) { console.warn(e.code || e); }
    if (my !== gen) return;
    currents[id] = current?.active && current.sessionId ? current : null;
    otherFetchedAt[id] = Date.now();
  }));
  if (my !== gen) return;
  syncLiveRecords(my);
  renderStudentAttendance();
}
const expiryOf = live => live?.tokenExpiresAt?.toMillis?.() || 0;
const recordFor = live => liveRecords.get(live.sessionId) || null;
// Chưa có bản ghi ở lần mở này nhưng đã có mặt ở lần mở trước của cùng buổi (lớp mình): coi như đã điểm danh
function shownFor(live) {
  const record = recordFor(live);
  const earlier = !record && live.classId === me?.classId ? slotRecord(live.sessionIndex) : null;
  return record || (passedAttendance(earlier) ? earlier : null);
}
const canRetry = live => recordFor(live)?.retryAllowed === true || canSelfRetry(recordFor(live));
const needsAttendance = live => !shownFor(live) || canRetry(live);
// Phiên khớp đúng mã QR / token đang hiệu lực
const matchLive = decoded => liveSessions().find(live => live.sessionId === decoded.sessionId
  && live.currentToken === decoded.token && expiryOf(live) > Date.now());

function syncLiveRecords(my) {
  const ids = new Set(liveSessions().map(live => live.sessionId));
  for (const [id, stop] of recordStops) {
    if (!ids.has(id)) { stop(); recordStops.delete(id); liveRecords.delete(id); }
  }
  for (const id of ids) {
    if (recordStops.has(id)) continue;
    recordStops.set(id, watchAttendanceRecord(`${id}_${me.email}`, record => {
      if (my !== gen || !recordStops.has(id)) return;
      if (record) liveRecords.set(id, record); else liveRecords.delete(id);
      renderStudentAttendance();
    }, e => { if (my === gen) fail(e, "studentAttendanceErr"); }));
  }
}

function sessionLine(live, many) {
  const cls = CLASSES[live.classId];
  const prefix = many || live.classId !== me?.classId ? `Lớp ${cls?.short || live.classId}${live.classId !== me?.classId ? " (lớp khác)" : ""} · ` : "";
  return `${prefix}${live.topic || "Buổi học"} · ${live.date || ""} · ${live.from || ""}–${live.to || ""} · ${live.room || ""}`;
}

function outcomeFor(live) {
  const shown = shownFor(live);
  if (!shown) return "";
  return recordFor(live)?.retryAllowed
    ? "Giảng viên đã cho phép điểm danh lại. Hãy quét QR mới trong lớp."
    : canSelfRetry(shown)
      ? "Điểm danh chưa thành công. Hãy quét lại."
      : passedAttendance(shown)
        ? "Điểm danh thành công."
        : "Bạn hiện không có mặt ở lớp.";
}

function renderStudentAttendance() {
  const lives = liveSessions();
  const open = lives.filter(needsAttendance);
  const many = lives.length > 1;
  $("studentAttendanceTitle").textContent = lives.length ? "Đang mở điểm danh" : "Chưa có phiên điểm danh";
  $("studentAttendanceInfo").textContent = lives.length
    ? lives.map(live => sessionLine(live, many)).join("\n")
    : "Khi giảng viên bắt đầu phiên, nút quét QR sẽ xuất hiện ở đây.";
  // Lớp mình chưa mở phiên vẫn cho quét / nhập mã: sinh viên học xen kẽ có thể đang ở lớp kia
  const canScan = open.length > 0 || !lives.some(live => live.classId === me?.classId);
  $("scanAttendanceBtn").hidden = !canScan || cameraOpen;
  $("scanAttendanceBtn").textContent = open.some(live => recordFor(live)) ? "Quét lại QR" : "Quét QR điểm danh";
  $("attendanceCodeForm").hidden = !canScan || submitting;
  $("scanAttendanceBtn").disabled = !canScan;
  $("studentAttendanceResult").textContent = lives
    .map(live => { const outcome = outcomeFor(live); return outcome && (many ? `${CLASSES[live.classId]?.short || live.classId}: ${outcome}` : outcome); })
    .filter(Boolean).join("\n");
}

// Mở trang bằng link QR: đợi biết phiên đang mở của mọi lớp rồi gửi điểm danh một lần, sau đó bỏ tham số khỏi URL
async function processPendingQr() {
  if (!pendingQr || !me || !loadedCurrents.has(me.classId)) return;
  const decoded = pendingQr;
  pendingQr = null;
  history.replaceState(null, "", location.pathname);
  $("studentAttendance").scrollIntoView({ block: "center" });
  if (!liveSessions().some(live => live.sessionId === decoded.sessionId)) await loadOtherCurrents();
  const sameSession = liveSessions().find(live => live.sessionId === decoded.sessionId);
  if (!sameSession) { $("studentAttendanceErr").textContent = "Phiên điểm danh của mã QR này đã kết thúc."; return; }
  if (!needsAttendance(sameSession)) return;
  const live = matchLive(decoded);
  if (!live) {
    $("studentAttendanceErr").textContent = "Mã QR vừa đổi trong lúc bạn đăng nhập. Hãy quét lại mã trên màn hình hoặc nhập mã 4 ký tự.";
    return;
  }
  submitAttendance(decoded, live);
}

function stopCamera() {
  cameraControls?.stop();
  cameraControls = null;
  cameraOpen = false;
  $("attendanceCamera").hidden = true;
  renderStudentAttendance();
}

let checkingOther = false;
async function handleAttendanceQr(raw) {
  // Trình quét gọi lại nhiều lần cho cùng một mã; camera đã dừng nghĩa là lượt này đang được gửi, bỏ các lần sau
  // (gửi trùng sẽ bị rules từ chối vì bản ghi đã có, và hiện lỗi đỏ dù đã điểm danh thành công)
  if (!cameraOpen) return;
  const decoded = parseAttendanceQr(raw);
  if (!decoded) { $("studentAttendanceErr").textContent = "Mã QR không hợp lệ. Quét mã đang hiển thị trong lớp."; return; }
  let live = matchLive(decoded);
  if (!live) {
    // Có thể là mã của lớp kia: đọc phiên lớp đó một lần (camera gọi lại liên tục, không đọc trùng)
    if (checkingOther) return;
    checkingOther = true;
    try { await loadOtherCurrents(); } finally { checkingOther = false; }
    if (!cameraOpen) return;
    live = matchLive(decoded);
  }
  if (!live) {
    $("studentAttendanceErr").textContent = "Mã đã hết hạn hoặc phiên điểm danh đã kết thúc. Hãy quét mã mới trên màn hình lớp.";
    return;
  }
  stopCamera();
  if (!needsAttendance(live)) { $("studentAttendanceErr").textContent = "Bạn đã điểm danh buổi này."; return; }
  await submitAttendance(decoded, live);
}

// Gửi điểm danh cho QR đã quét hoặc mã 4 ký tự (cả hai đều mang token đang hiệu lực); chặn gửi trùng
async function submitAttendance(decoded, live) {
  if (submitting) return;
  submitting = true;
  try { await sendAttendance(decoded, live); }
  finally { submitting = false; renderStudentAttendance(); }
}

async function sendAttendance(decoded, live) {
  const attendanceRecord = recordFor(live);
  $("scanAttendanceBtn").hidden = true;
  $("scanAttendanceBtn").disabled = true;
  $("attendanceCodeForm").hidden = true;
  $("studentAttendanceErr").textContent = "Đang gửi điểm danh…";
  try {
    const config = await readDocument("attendance/config");
    if (!config?.center || !Number.isFinite(config.radiusMeters) || !Number.isFinite(config.accuracyThresholdMeters)) throw new Error("Phiên điểm danh chưa sẵn sàng. Hãy báo giảng viên.");
    let gpsResult = "unavailable", accuracyMeters = null;
    if (navigator.geolocation) {
      try {
        const position = await new Promise((resolve, reject) => navigator.geolocation.getCurrentPosition(resolve, reject, { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }));
        // Tọa độ chỉ tồn tại trong bộ nhớ cho phép tính khoảng cách và không được gửi/lưu.
        const point = { latitude: position.coords.latitude, longitude: position.coords.longitude };
        accuracyMeters = position.coords.accuracy;
        gpsResult = accuracyMeters > config.accuracyThresholdMeters
          ? "poor_accuracy"
          : distanceMeters(point, config.center) <= config.radiusMeters ? "inside" : "outside";
      } catch { gpsResult = "unavailable"; }
    }
    const status = gpsResult === "inside" ? "present" : "rejected";
    const id = `${decoded.sessionId}_${me.email}`;
    const submission = {
      sessionId: decoded.sessionId,
      classId: live.classId,
      studentEmail: me.email,
      studentName: me.name,
      status,
      gpsResult,
      accuracyMeters,
      token: decoded.token
    };
    if (attendanceRecord?.retryAllowed || canSelfRetry(attendanceRecord)) {
      const attemptCount = (Number(attendanceRecord.attemptCount) || 1) + 1;
      await refreshCurrentUserToken();
      await retryAttendanceRecord(id, { ...submission, attemptCount, retryAllowed: false });
      liveRecords.set(live.sessionId, { ...attendanceRecord, ...submission, attemptCount, status, retryAllowed: false, submittedAt: new Date() });
    } else {
      await saveAttendanceRecord(id, submission);
      liveRecords.set(live.sessionId, { id, ...submission, attemptCount: 1, status, submittedAt: new Date() });
    }
    renderStudentAttendance();
    $("studentAttendanceErr").textContent = "";
  } catch (e) {
    if (import.meta.env.DEV && e.code === "auth/invalid-refresh-token") {
      await signOutUser();
      $("loginErr").textContent = "Phiên đăng nhập Auth Emulator đã hết hạn. Đăng nhập nhanh · Sinh viên rồi thử quét lại.";
      return;
    }
    $("studentAttendanceErr").textContent = e.code === "permission-denied"
      ? attendanceRecord?.retryAllowed || canSelfRetry(attendanceRecord)
        ? "Chưa gửi được lượt điểm danh lại. Hãy quét QR (hoặc nhập mã) đang còn hiệu lực trong phiên lớp."
        : "Điểm danh bị từ chối. Mã có thể đã hết hạn hoặc tài khoản đã có bản ghi cho buổi này."
      : `Không gửi được điểm danh: ${e.code || e.message}`;
    renderStudentAttendance();
  }
}

// Nhập mã 4 ký tự thay cho quét QR: so với token đang mở của lớp rồi gửi như một lượt quét
$("attendanceCodeInput").addEventListener("input", e => { e.target.value = e.target.value.toUpperCase().replace(/[^0-9A-F]/g, ""); });
$("attendanceCodeForm").addEventListener("submit", async e => {
  e.preventDefault();
  const code = $("attendanceCodeInput").value.trim().toUpperCase();
  if (code.length !== 4) { $("studentAttendanceErr").textContent = "Mã gồm 4 ký tự (chữ số 0–9 và chữ A–F)."; return; }
  // Mỗi lớp một mã riêng: mã khớp phiên đang mở của lớp nào thì điểm danh lớp đó
  const findByCode = () => liveSessions().find(item => item.currentToken && expiryOf(item) > Date.now() && attendanceCode(item.currentToken) === code);
  let live = findByCode();
  if (!live) { await loadOtherCurrents(); live = findByCode(); }
  if (!live) {
    $("studentAttendanceErr").textContent = "Mã không đúng hoặc đã đổi. Hãy nhập mã đang hiển thị trên màn hình lớp.";
    return;
  }
  $("attendanceCodeInput").value = "";
  if (cameraOpen) stopCamera();
  if (!needsAttendance(live)) { $("studentAttendanceErr").textContent = "Bạn đã điểm danh buổi này."; return; }
  await submitAttendance({ sessionId: live.sessionId, token: live.currentToken }, live);
});

$("scanAttendanceBtn").addEventListener("click", async () => {
  $("studentAttendanceErr").textContent = "";
  if (!window.isSecureContext && location.hostname !== "localhost" && location.hostname !== "127.0.0.1") {
    $("studentAttendanceErr").textContent = "Điểm danh cần mở trang bằng HTTPS trên điện thoại."; return;
  }
  if (!navigator.mediaDevices?.getUserMedia) { $("studentAttendanceErr").textContent = "Trình duyệt không hỗ trợ camera. Hãy mở trang này trên điện thoại bằng HTTPS."; return; }
  cameraOpen = true;
  $("scanAttendanceBtn").hidden = true;
  $("attendanceCamera").hidden = false;
  $("scanAttendanceBtn").disabled = true;
  try {
    const { BrowserQRCodeReader } = await import("@zxing/browser");
    const reader = new BrowserQRCodeReader();
    cameraControls = await reader.decodeFromConstraints({ video: { facingMode: { ideal: "environment" } } }, $("attendanceVideo"), result => {
      if (result) handleAttendanceQr(result.getText());
    });
  } catch (e) {
    stopCamera();
    $("studentAttendanceErr").textContent = `Không mở được camera: ${e.message || e}`;
  }
});
$("stopAttendanceScan").addEventListener("click", stopCamera);

// Có link (https) thì Clawd giơ icon Zalo bò quanh màn hình (bấm vào là mở nhóm), Clawd ló đầu sau khung lịch nhường chỗ.
// Không có link thì không hiện gì.
function setZalo(raw) {
  const url = safeUrl(raw);
  $("schedWrap").classList.toggle("has-walker", !!url);
  if (url) walker.show(url); else walker.hide();
}

// Lịch gom theo ngày: mỗi ngày một khối, mỗi buổi một dòng (giờ, chủ đề, phòng). Chưa được xếp lớp thì báo, không đoán lớp.
function renderSessions(cls) {
  $("mainTitle").textContent = cls ? cls.name : "Bạn chưa được xếp lớp";
  $("schedWrap").hidden = !cls;
  $("mainSub").hidden = !!cls; // dòng phụ chỉ dùng để báo chưa xếp lớp
  if (!cls) {
    $("mainSub").textContent = "Ban tổ chức đang xếp lớp. Trang này sẽ hiện lịch học của bạn khi xếp xong, hãy quay lại sau hoặc liên hệ ban tổ chức.";
    $("sessionList").replaceChildren();
    return;
  }
  const list = cls.sessions;
  const days = [...new Set(list.map(s => s.date))];
  $("sessionList").replaceChildren(...days.map(date => {
    const day = el("section", "sched-day");
    const head = el("h2", "sched-date");
    head.append(el("span", null, dowName(date)), el("span", "sched-dm", fmtDate(date, true)));
    day.append(head);
    list.forEach((s, i) => {
      if (s.date !== date) return;
      const row = el("div", "sched-row");
      const time = el("p", "sched-time");
      time.append(el("b", null, s.from), el("span", null, s.to));
      const body = el("div", "sched-body");
      body.append(el("p", "sched-no", `Buổi ${i + 1} · ${s.from < "12:00" ? "Sáng" : "Chiều"}`), el("p", "sched-topic", s.topic), el("p", "sched-room", s.room));
      const status = attendanceStatusForSession(i);
      const statusLine = el("p", "sched-attendance-line");
      statusLine.append(el("span", "sched-attendance-label", "Điểm danh"), el("span", `sched-attendance sched-attendance-${status.kind}`, status.label));
      body.append(statusLine);
      row.append(time, body);
      day.append(row);
    });
    return day;
  }));
}

// Admin thêm từ mục Người dùng (attendance/teachers.admins); sinh viên bị rules từ chối đọc → false
async function isStaffAdmin(email) {
  try { return ((await readDocument("attendance/teachers"))?.admins || []).includes(String(email || "").toLowerCase()); }
  catch { return false; }
}

function attendanceStatusForSession(sessionIndex) {
  if (!attendanceSessionsLoaded || !studentAttendanceRecordsLoaded) return { kind: "pending", label: "Đang tải" };
  const matches = classAttendanceSessions
    .filter(session => session.classId === me?.classId && Number(session.sessionIndex) === sessionIndex)
    .sort((a, b) => attendanceStartedAt(b) - attendanceStartedAt(a));
  const latest = matches[0];
  if (!latest) return { kind: "pending", label: "Chưa mở" };
  const record = slotRecord(sessionIndex);
  // Lần trước bị từ chối mà buổi đang được mở lại: sinh viên quét lại được trong phiên mới
  if (latest.active && record && record.sessionId !== latest.sessionId && !passedAttendance(record)) return { kind: "open", label: "Đang mở" };
  if (record?.retryAllowed) return { kind: "retry", label: "Được điểm danh lại" };
  if (record?.status === "present") return { kind: "present", label: "Có mặt" };
  if (record?.status === "excused") return { kind: "excused", label: "Ngoại lệ đã duyệt" };
  if (record?.status === "rejected") return { kind: "rejected", label: "Bị từ chối" };
  return latest.active
    ? { kind: "open", label: "Đang mở" }
    : { kind: "pending", label: "Chưa điểm danh" };
}

function attendanceStartedAt(session) {
  const value = session.startedAt;
  return value?.toMillis?.() ?? new Date(value || 0).getTime();
}

$("signInBtn").addEventListener("click", async () => {
  $("loginErr").textContent = "";
  try { await signInWithGoogle(); }
  catch (e) { if (e.code !== "auth/popup-closed-by-user" && e.code !== "auth/cancelled-popup-request") $("loginErr").textContent = "Đăng nhập chưa thành công: " + (e.code || e.message); }
});
if (demoSignInAvailable) {
  $("demoLoginButtons").hidden = false;
  [["demoAdminBtn", "admin"], ["demoStudentBtn", "student"]].forEach(([id, role]) => {
    $(id).addEventListener("click", async () => {
      $("loginErr").textContent = "";
      try { await signInWithDemoRole(role); }
      catch (e) { $("loginErr").textContent = "Đăng nhập demo chưa thành công: " + (e.code || e.message); }
    });
  });
}
// select_account cho chọn tài khoản khác
$("switchBtn").addEventListener("click", () => signInWithGoogle().catch(e => console.warn(e.code || e)));
$("signOutBtn").addEventListener("click", () => signOutUser());
$("sidForm").addEventListener("input", e => { $("sidErr").textContent = ""; e.target.removeAttribute("aria-invalid"); });
