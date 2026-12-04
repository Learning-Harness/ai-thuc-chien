// Trang /lich: sinh viên trong danh sách đăng nhập Google, kiểm tra lại thông tin, rồi xem lịch học chính thức
// của lớp mình (admin xếp lớp vào students/{email}.classId, lịch từng lớp nằm trong course.js). Quyền do firestore.rules kiểm soát.
import { signInWithGoogle, signInWithDemoRole, signOutUser, onUserChange, readDocument, watchDocument, updateStudentInfo, joinClass, refreshCurrentUserToken, demoSignInAvailable } from "./lib/firebase.js";
import { MAJORS } from "./lib/majors.js";
import { enhanceSelects } from "./components/dropdown.js";
import { wireDialog } from "./components/dialog.js";
import { createClawdWalker } from "./components/clawd-walker.js";
import { SID_RE, cleanSid, safeUrl } from "./lib/schedule.js";
import { CLASSES, applySessionEdits } from "./scripts/course.js";
import { startStudentGroups } from "./scripts/student-groups.js";
import { startStudentVoting } from "./scripts/student-voting.js";
import { startClassChange } from "./scripts/student-class-change.js";
import { isAdminEmail } from "./lib/admins.js";
import "./styles/attendance.css";
import { attendanceCode, bestRecordByStudent, distanceMeters, parseAttendanceQr, passedAttendance } from "./lib/attendance.js";
import {
  retryAttendanceRecord, saveAttendanceRecord, watchAttendanceCurrent, watchAttendanceRecord,
  watchClassAttendanceSessions, watchStudentAttendanceRecords
} from "./lib/firebase.js";

const $ = id => document.getElementById(id);
const views = ["vLoading", "vLogin", "vMissing", "vSid", "vMain"];
const showView = id => {
  views.forEach(v => { $(v).hidden = v !== id; });
  $("mainTabs").hidden = id !== "vMain";
  $("infoEdit").hidden = id !== "vMain"; // Sửa thông tin chỉ có nghĩa khi đã vào trang chính
  if (id !== "vMain" && $("attendanceDialog").open) $("attendanceDialog").close();
};

// Menu tài khoản ở góc phải header: bấm avatar mở / đóng; Esc, bấm ra ngoài hoặc chọn mục thì đóng
function setMenu(open) {
  $("meMenu").hidden = !open;
  $("meBtn").setAttribute("aria-expanded", String(open));
  if (open) $("meMenu").querySelector(".me-item:not([hidden])")?.focus();
}
$("meBtn").addEventListener("click", () => setMenu($("meMenu").hidden));
document.addEventListener("click", e => { if (!$("meMenu").hidden && !e.target.closest("#who")) setMenu(false); });
$("who").addEventListener("keydown", e => {
  if (e.key === "Escape" && !$("meMenu").hidden) { setMenu(false); $("meBtn").focus(); }
  if ((e.key === "ArrowDown" || e.key === "ArrowUp") && !$("meMenu").hidden) {
    e.preventDefault();
    const items = [...$("meMenu").querySelectorAll(".me-item:not([hidden])")];
    const i = items.indexOf(document.activeElement);
    items[(i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
  }
});
$("meMenu").addEventListener("click", e => { if (e.target.closest(".me-item")) setMenu(false); });
// Chữ cái đầu của tên (chữ cuối trong họ tên tiếng Việt) cho ô avatar
const initialOf = name => (String(name || "").trim().split(/\s+/).pop() || "?").charAt(0).toUpperCase();
function setIdentity(name, sid, email) {
  $("meName").textContent = name || email;
  $("meSid").textContent = sid ? sid : "";
  $("meSid").hidden = !sid;
  $("whoMail").textContent = email;
  $("meAvatar").textContent = initialOf(name || email);
  $("menuName").textContent = [name || email, sid].filter(Boolean).join(" – ");
  $("menuMail").textContent = email;
}

// Hai tab trên header: Lịch học (lịch + điểm danh) và Nhóm. Tab đang mở giữ ở #lich / #nhom.
const TABS = ["lich", "nhom", "binh-chon", "xep-hang"];
let leaderboardEnabled = null;
const panelOf = tab => $(({ nhom: "tabNhom", "binh-chon": "tabBinhChon", "xep-hang": "tabXepHang" })[tab] || "tabLich");
function showTab(tab, focus = false) {
  if (!TABS.includes(tab)) tab = "lich";
  if (tab === "xep-hang" && leaderboardEnabled === false) tab = "binh-chon";
  document.querySelectorAll("#mainTabs [role=tab]").forEach(b => {
    const on = b.dataset.tab === tab;
    b.setAttribute("aria-selected", String(on));
    b.tabIndex = on ? 0 : -1;
    if (on && focus) b.focus();
  });
  TABS.forEach(t => { panelOf(t).hidden = t !== tab; });
  if (location.hash !== `#${tab}`) history.replaceState(null, "", `${location.pathname}${location.search}#${tab}`);
}
window.addEventListener("student-leaderboard-availability", event => {
  leaderboardEnabled = event.detail?.enabled === true;
  $("tabBtnXepHang").hidden = !leaderboardEnabled;
  $("mainTabs").classList.toggle("has-leaderboard", leaderboardEnabled);
  if (!leaderboardEnabled && location.hash === "#xep-hang") showTab("binh-chon");
});
document.querySelectorAll("#mainTabs [role=tab]").forEach(b => {
  b.addEventListener("click", () => { showTab(b.dataset.tab); scrollTo({ top: 0 }); });
  // Mũi tên trái/phải chuyển tab (mẫu tablist)
  b.addEventListener("keydown", e => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const availableTabs = TABS.filter(tab => tab !== "xep-hang" || leaderboardEnabled !== false);
    const i = availableTabs.indexOf(b.dataset.tab);
    if (i < 0) return;
    showTab(availableTabs[(i + (e.key === "ArrowRight" ? 1 : availableTabs.length - 1)) % availableTabs.length], true);
  });
});
addEventListener("hashchange", () => showTab(location.hash.slice(1)));

let gen = 0;   // tăng mỗi lần đổi tài khoản, để bỏ kết quả của lần tải cũ
let stopGroups = null; // thẻ Nhóm thực hành
let stopVoting = null;
let stopClassChange = null; // xin đổi lớp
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
  if (stopVoting) { stopVoting(); stopVoting = null; }
  if (stopClassChange) { stopClassChange(); stopClassChange = null; }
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
  setIdentity(user.displayName, "", user.email);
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
  if (!stopVoting) stopVoting = startStudentVoting(me);
  if (!stopClassChange) stopClassChange = startClassChange(me);
  setIdentity(me.name, me.studentId, me.email);
  $("meClass").textContent = CLASSES[me.classId]?.short || "Chưa xếp lớp";
  $("calLegend").hidden = !CLASSES[me.classId];
  setMenu(false);
  $("meClass").classList.toggle("is-none", !CLASSES[me.classId]);
  showTab(pendingQr ? "lich" : location.hash.slice(1));
  $("mainErr").textContent = "";
  renderSessions(CLASSES[me.classId]);
  $("studentAttendance").hidden = !CLASSES[me.classId];
  showView("vMain");
  if (!CLASSES[me.classId] && pendingQr) {
    pendingQr = null;
    history.replaceState(null, "", location.pathname + location.hash);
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
    stopZalo = watchDocument("schedule/config", cfg => {
      if (my !== gen) return;
      setZalo(cfg?.zalo?.[me.classId]);
      if (applySessionEdits(cfg?.sessions)) renderSessions(CLASSES[me.classId]); // phòng / tên buổi admin vừa sửa
    },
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

// Thẻ kết quả điểm danh: thành công / chưa được (quét lại) / được điểm danh lại / vắng; có nút hành động
const RESULT_ICON = {
  ok: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  fail: '<path d="M12 8v5M12 16.5v.5"/><circle cx="12" cy="12" r="9"/>',
  retry: '<path d="M4 12a8 8 0 0 1 14-5.3M20 12a8 8 0 0 1-14 5.3M18 3v4h-4M6 21v-4h4"/>',
  absent: '<path d="M7 7l10 10M17 7L7 17"/>',
};
const timeOf = value => { const d = value?.toDate?.() || (value instanceof Date ? value : null); return d ? d.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" }) : ""; };
function resultCard(live, many) {
  const shown = shownFor(live);
  if (!shown) return null;
  const kind = recordFor(live)?.retryAllowed ? "retry" : canSelfRetry(shown) ? "fail" : passedAttendance(shown) ? "ok" : "absent";
  const prefix = many || live.classId !== me?.classId ? `${CLASSES[live.classId]?.short || live.classId} · ` : "";
  const text = {
    ok: ["Điểm danh thành công", `${prefix}Buổi ${Number(live.sessionIndex) + 1}${timeOf(shown.submittedAt) ? ` · ghi nhận lúc ${timeOf(shown.submittedAt)}` : ""}`],
    fail: ["Chưa điểm danh được", `${prefix}Hãy đứng trong phòng học, bật định vị (GPS) rồi quét lại.`],
    retry: ["Bạn được điểm danh lại", `${prefix}Quét mã mới trên màn hình lớp.`],
    absent: ["Bạn được ghi nhận vắng", `${prefix}Nếu chưa đúng, hãy liên hệ giảng viên.`],
  }[kind];
  const card = el("div", `att-res att-res-${kind}`);
  const icon = el("span", "att-res-ic");
  icon.append(svgIcon(RESULT_ICON[kind]));
  const words = el("div", "att-res-text");
  words.append(el("b", null, text[0]), el("span", null, text[1]));
  card.append(icon, words);
  if (kind === "fail" || kind === "retry") {
    const again = el("button", "btn btn-primary btn-sm", "Quét lại");
    again.type = "button";
    again.addEventListener("click", () => $("scanAttendanceBtn").click());
    card.append(again);
  }
  return card;
}
function renderResult(lives, many) {
  // Dialog gắn với một buổi thì chỉ hiện kết quả buổi đó
  const target = attIndex === null ? lives : lives.filter(live => live.classId !== me?.classId || Number(live.sessionIndex) === attIndex);
  const cards = target.map(live => resultCard(live, many)).filter(Boolean);
  $("studentAttendanceResult").replaceChildren(...cards);
  $("attendanceDialog").classList.toggle("has-ok", cards.length > 0 && cards.every(c => c.classList.contains("att-res-ok")));
}

// Tiến trình sau khi đọc được mã: read → locate → send (null = ẩn)
const STEPS = ["read", "locate", "send"];
function setProgress(step) {
  $("attProgress").hidden = !step;
  const at = STEPS.indexOf(step);
  $("attProgress").querySelectorAll("li").forEach(li => {
    const i = STEPS.indexOf(li.dataset.step);
    li.className = i < at ? "is-done" : i === at ? "is-active" : "";
  });
}

// Vị trí: xin sẵn khi sinh viên bắt đầu quét / gõ mã (hộp hỏi quyền hiện sớm, lúc gửi khỏi chờ GPS),
// dùng lại nếu lấy trong 60 giây. Toạ độ chỉ nằm trong bộ nhớ để tính khoảng cách, không gửi đi.
let warm = null; // { at, promise }
const askPosition = () => new Promise(resolve => {
  if (!navigator.geolocation) return resolve(null);
  navigator.geolocation.getCurrentPosition(resolve, () => resolve(null), { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
});
function warmLocation() {
  if (warm && Date.now() - warm.at < 45_000) return;
  warm = { at: Date.now(), promise: askPosition() };
}
async function currentPosition() {
  if (warm && Date.now() - warm.at < 60_000) {
    const position = await warm.promise;
    if (position) return position;
  }
  warm = null;
  return askPosition();
}

function renderStudentAttendance() {
  const lives = liveSessions();
  const open = lives.filter(needsAttendance);
  const many = lives.length > 1;
  $("studentAttendanceTitle").textContent = lives.length ? "Đang mở điểm danh" : "Chưa có phiên điểm danh";
  $("studentAttendance").classList.toggle("is-live", lives.length > 0);
  $("scanAttendanceBtn").className = `btn checkin-scan ${lives.length ? "btn-primary" : "btn-ghost"}`;
  $("studentAttendanceInfo").textContent = lives.length
    ? lives.map(live => sessionLine(live, many)).join("\n")
    : "Khi giảng viên bắt đầu phiên, nút quét QR sẽ xuất hiện ở đây.";
  // Lớp mình chưa mở phiên vẫn cho quét / nhập mã: sinh viên học xen kẽ có thể đang ở lớp kia
  const canScan = open.length > 0 || !lives.some(live => live.classId === me?.classId);
  $("scanAttendanceBtn").hidden = !canScan || cameraOpen;
  $("scanAttendanceBtn").querySelector("span").textContent = open.some(live => recordFor(live)) ? "Quét lại QR" : "Quét QR điểm danh";
  $("attendanceCodeForm").hidden = !canScan || submitting;
  $("scanAttendanceBtn").disabled = !canScan;
  renderResult(lives, many);
  // Phiên của lớp mình đang mở mà chưa điểm danh: nút "Điểm danh ngay" trên thanh lịch, ô buổi đó nhấp nháy
  const mineOpen = open.find(live => live.classId === me?.classId);
  $("liveBtn").hidden = !mineOpen;
  if (mineOpen) $("liveBtn").querySelector("span").textContent = `Điểm danh ngay · Buổi ${Number(mineOpen.sessionIndex) + 1}`;
  renderAttendanceDialog();
}

// Mở trang bằng link QR: đợi biết phiên đang mở của mọi lớp rồi gửi điểm danh một lần, sau đó bỏ tham số khỏi URL
async function processPendingQr() {
  if (!pendingQr || !me || !loadedCurrents.has(me.classId)) return;
  const decoded = pendingQr;
  pendingQr = null;
  history.replaceState(null, "", location.pathname + location.hash);
  showTab("lich");
  openAttendance(null);
  if (!liveSessions().some(live => live.sessionId === decoded.sessionId)) await loadOtherCurrents();
  const sameSession = liveSessions().find(live => live.sessionId === decoded.sessionId);
  if (!sameSession) { $("studentAttendanceErr").textContent = "Phiên điểm danh của mã QR này đã kết thúc."; return; }
  if (sameSession.classId === me.classId) openAttendance(Number(sameSession.sessionIndex));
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
  $("attendanceCamera").classList.remove("is-starting");
  $("attendanceDialog").classList.remove("is-camera");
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
  navigator.vibrate?.(40);
  stopCamera();
  if (!needsAttendance(live)) { $("studentAttendanceErr").textContent = "Bạn đã điểm danh buổi này."; return; }
  await submitAttendance(decoded, live);
}

// Gửi điểm danh cho QR đã quét hoặc mã 4 ký tự (cả hai đều mang token đang hiệu lực); chặn gửi trùng
async function submitAttendance(decoded, live) {
  if (submitting) return;
  submitting = true;
  setProgress("read"); // quét QR, nhập mã hay mở từ link đều hiện đủ các bước
  try { await sendAttendance(decoded, live); }
  finally { submitting = false; renderStudentAttendance(); }
}

async function sendAttendance(decoded, live) {
  const attendanceRecord = recordFor(live);
  $("scanAttendanceBtn").hidden = true;
  $("scanAttendanceBtn").disabled = true;
  $("attendanceCodeForm").hidden = true;
  $("studentAttendanceErr").textContent = "";
  $("studentAttendanceResult").replaceChildren();
  setProgress("locate");
  try {
    const [config, position] = await Promise.all([readDocument("attendance/config"), currentPosition()]);
    if (!config?.center || !Number.isFinite(config.radiusMeters) || !Number.isFinite(config.accuracyThresholdMeters)) throw new Error("Phiên điểm danh chưa sẵn sàng. Hãy báo giảng viên.");
    let gpsResult = "unavailable", accuracyMeters = null;
    if (position) {
      // Tọa độ chỉ tồn tại trong bộ nhớ cho phép tính khoảng cách và không được gửi/lưu.
      const point = { latitude: position.coords.latitude, longitude: position.coords.longitude };
      accuracyMeters = position.coords.accuracy;
      gpsResult = accuracyMeters > config.accuracyThresholdMeters
        ? "poor_accuracy"
        : distanceMeters(point, config.center) <= config.radiusMeters ? "inside" : "outside";
    }
    setProgress("send");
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
    warm = null; // lần sau lấy vị trí mới
    setProgress(null);
    renderStudentAttendance();
    $("studentAttendanceErr").textContent = "";
  } catch (e) {
    setProgress(null);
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
$("attendanceCodeInput").addEventListener("input", e => {
  e.target.value = e.target.value.toUpperCase().replace(/[^0-9A-F]/g, "");
  if (e.target.value) warmLocation();
  if (e.target.value.length === 4 && !submitting) $("attendanceCodeForm").requestSubmit(); // đủ 4 ký tự là gửi luôn
});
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
  warmLocation();
  $("scanAttendanceBtn").hidden = true;
  $("attendanceCamera").hidden = false;
  $("attendanceCamera").classList.add("is-starting");
  $("attendanceDialog").classList.add("is-camera");
  $("scanAttendanceBtn").disabled = true;
  try {
    const { BrowserQRCodeReader } = await import("@zxing/browser");
    const reader = new BrowserQRCodeReader();
    cameraControls = await reader.decodeFromConstraints({ video: { facingMode: { ideal: "environment" } } }, $("attendanceVideo"), result => {
      if (result) handleAttendanceQr(result.getText());
    });
    $("attendanceCamera").classList.remove("is-starting");
  } catch (e) {
    stopCamera();
    $("studentAttendanceErr").textContent = e?.name === "NotAllowedError"
      ? "Bạn chưa cho phép trang dùng camera. Bật quyền camera trong cài đặt trình duyệt, hoặc nhập mã 4 ký tự bên dưới."
      : e?.name === "NotFoundError" || e?.name === "OverconstrainedError"
        ? "Không tìm thấy camera trên máy. Hãy nhập mã 4 ký tự bên dưới."
        : `Không mở được camera: ${e.message || e}`;
  }
});
$("stopAttendanceScan").addEventListener("click", stopCamera);

// --- Dialog điểm danh của một buổi ---
// attIndex: buổi (trong lịch lớp mình) đang mở dialog; null = mở từ mã QR / nút chung (không gắn buổi nào).
// Chỉ quét / nhập mã được ở buổi diễn ra hôm nay (giờ Việt Nam); buổi khác chỉ xem trạng thái.
let attIndex = null;
wireDialog($("attendanceDialog"));
$("attendanceDialog").addEventListener("close", () => { if (cameraOpen) stopCamera(); attIndex = null; });

function openAttendance(index) {
  attIndex = Number.isInteger(index) ? index : null;
  $("studentAttendanceErr").textContent = "";
  renderStudentAttendance();
  if (!$("attendanceDialog").open) $("attendanceDialog").showModal();
}

function renderAttendanceDialog() {
  const cls = CLASSES[me?.classId];
  const s = attIndex !== null ? cls?.sessions[attIndex] : null;
  const today = todayVn();
  // Buổi đang mở phiên (kể cả buổi đã qua được mở lại để điểm danh bù) thì luôn quét được
  const liveNow = attIndex !== null && liveSessions().some(live => live.classId === me?.classId && Number(live.sessionIndex) === attIndex);
  const readonly = !!s && s.date !== today && !liveNow;
  $("attendanceDialog").classList.toggle("is-readonly", readonly);
  // Khung buổi học đã ghi chủ đề / giờ / phòng: không lặp lại dòng mô tả phiên của lớp mình
  $("attendanceDialog").classList.toggle("has-session", !!s && !liveSessions().some(live => live.classId !== me?.classId));
  $("attDlgTitle").textContent = s ? `Điểm danh · Buổi ${attIndex + 1}` : "Điểm danh";
  $("attDlgNote").hidden = !readonly;
  if (readonly) $("attDlgNote").textContent = s.date > today
    ? `Buổi này diễn ra ${dowName(s.date)} ${fmtDate(s.date, true)}. Bạn điểm danh khi giảng viên mở phiên trong buổi học.`
    : "Buổi học đã qua. Nếu kết quả chưa đúng, hãy liên hệ giảng viên.";
  if (!s) { $("attDlgSession").replaceChildren(); return; }
  const status = attendanceStatusForSession(attIndex);
  const box = el("div", `att-card ev-${status.kind}`);
  const top = el("div", "att-card-top");
  top.append(el("span", "ev-no", `${dowName(s.date)} ${fmtDate(s.date)} · ${s.from < "12:00" ? "Sáng" : "Chiều"}`), el("span", `pill pill-${status.kind}`, status.label));
  const meta = el("p", "att-card-meta");
  const time = el("span", null, `${s.from} – ${s.to}`), room = el("span", null, s.room);
  time.prepend(svgIcon(ICON_CLOCK));
  room.prepend(svgIcon(ICON_PIN));
  meta.append(time, room);
  box.append(top, el("p", "att-card-title", s.topic), meta);
  $("attDlgSession").replaceChildren(box);
}

$("liveBtn").addEventListener("click", () => {
  const live = liveSessions().find(item => item.classId === me?.classId && needsAttendance(item));
  openAttendance(live ? Number(live.sessionIndex) : null);
});

// Có link (https) thì Clawd giơ icon Zalo bò quanh màn hình (bấm vào là mở nhóm). Không có link thì không hiện gì.
function setZalo(raw) {
  const url = safeUrl(raw);
  if (url) walker.show(url); else walker.hide();
}

// Ngày hôm nay theo giờ Việt Nam (YYYY-MM-DD), để tô ngày hôm nay và làm mờ ngày đã qua
const todayVn = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
const addDays = (iso, n) => { const [y, m, d] = iso.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); };
// Thứ Hai của tuần chứa ngày iso
const mondayOf = iso => { const [y, m, d] = iso.split("-").map(Number); return addDays(iso, -((new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7)); };
const DOW_SHORT = ["CN", "T2", "T3", "T4", "T5", "T6", "T7"];
const dowIndex = iso => { const [y, m, d] = iso.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); };
const HALVES = [{ id: "sang", label: "Sáng", morning: true }, { id: "chieu", label: "Chiều", morning: false }];
const svgIcon = paths => {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.innerHTML = paths;
  return svg;
};
const ICON_CLOCK = '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>';
const ICON_PIN = '<path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/>';

// Một buổi học trong lịch: giờ, chủ đề, phòng, trạng thái điểm danh (màu theo trạng thái)
// Thời lượng buổi học: "08:00"–"12:00" → "4 giờ", "13:00"–"17:30" → "4 giờ 30 phút"
function duration(from, to) {
  const mins = (([h1, m1], [h2, m2]) => (h2 * 60 + m2) - (h1 * 60 + m1))(from.split(":").map(Number), to.split(":").map(Number));
  const h = Math.floor(mins / 60), m = mins % 60;
  return [h && `${h} giờ`, m && `${m} phút`].filter(Boolean).join(" ");
}

const ICON_STATE = {
  pending: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  open: '<path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16M4 12h16"/>',
  present: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  excused: '<path d="M12 3.5l7 3v5c0 4.3-3 7.6-7 9-4-1.4-7-4.7-7-9v-5z"/><path d="M9 12l2.2 2.2L15.5 10"/>',
  rejected: '<path d="M7 7l10 10M17 7L7 17"/>',
};
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
// Dòng phụ dưới trạng thái: còn mấy ngày, bấm để quét mã, đã ghi nhận…
function stateNote(s, status) {
  const today = todayVn();
  if (status.kind === "open" || status.kind === "retry") return "Bấm để quét mã hoặc nhập mã";
  if (status.kind === "present") return "Đã ghi nhận có mặt";
  if (status.kind === "excused") return "Ban tổ chức đã duyệt";
  if (status.kind === "rejected") return "Liên hệ giảng viên nếu chưa đúng";
  if (s.date === today) return "Hôm nay · chờ giảng viên mở";
  if (s.date < today) return "Buổi học đã qua";
  const n = daysBetween(today, s.date);
  return n === 1 ? "Ngày mai" : `Còn ${n} ngày`;
}

// Ô một buổi học: trên là số buổi, giữa là chủ đề và khối trạng thái điểm danh, dưới là giờ / phòng / gợi ý bấm.
// Ô thấp (hoặc danh sách trên điện thoại) thì khối trạng thái thu lại thành nhãn nhỏ cạnh số buổi.
function eventCard(s, i, status) {
  const today = s.date === todayVn();
  const card = el("button", `ev ev-${status.kind}`);
  card.type = "button";
  card.setAttribute("aria-label", `Buổi ${i + 1}: ${s.topic}, ${s.from}–${s.to}, phòng ${s.room}, điểm danh: ${status.label}`);
  card.addEventListener("click", () => openAttendance(i));
  const head = el("span", "ev-head");
  head.append(el("span", "ev-no", `Buổi ${i + 1} · ${s.from < "12:00" ? "Sáng" : "Chiều"}`), el("span", `pill pill-${status.kind}`, status.label));
  const meta = el("span", "ev-meta");
  const time = el("span", "ev-line");
  time.append(svgIcon(ICON_CLOCK), el("b", null, `${s.from} – ${s.to}`), el("small", null, duration(s.from, s.to)));
  const room = el("span", "ev-line");
  room.append(svgIcon(ICON_PIN), el("b", null, s.room));
  const live = status.kind === "open" || status.kind === "retry";
  const cta = el("span", "ev-cta", live ? "Điểm danh ngay →" : today ? "Mở điểm danh →" : "Xem điểm danh →");
  meta.append(time, room, cta);
  const state = el("span", "ev-state");
  const icon = el("span", "ev-state-ic");
  icon.append(svgIcon(ICON_STATE[status.kind === "retry" ? "open" : status.kind] || ICON_STATE.pending));
  const words = el("span", "ev-state-text");
  words.append(el("b", null, status.label), el("small", null, stateNote(s, status)));
  state.append(icon, words);
  card.append(head, el("span", "ev-title", s.topic), state, meta);
  return card;
}

// Khung giờ của buổi sáng / chiều (lấy từ lịch của lớp) để ghi ở cột bên trái
function halfRange(list, morning) {
  const items = list.filter(s => (s.from < "12:00") === morning);
  if (!items.length) return morning ? "07:00 – 12:00" : "13:00 – 18:00";
  return `${items.map(s => s.from).sort()[0]} – ${items.map(s => s.to).sort().at(-1)}`;
}

// Lịch tuần kiểu Google Calendar: 7 cột Thứ Hai → Chủ nhật, 2 hàng Sáng / Chiều; điện thoại xem dạng danh sách theo ngày.
// Chưa được xếp lớp thì báo, không đoán lớp.
function renderSessions(cls) {
  $("mainTitle").textContent = cls ? cls.name : "Bạn chưa được xếp lớp";
  $("schedWrap").hidden = !cls;
  $("mainSub").hidden = !!cls; // dòng phụ chỉ dùng để báo chưa xếp lớp
  $("calRange").hidden = !cls;
  $("calStats").hidden = !cls;
  if (!cls) {
    $("mainSub").textContent = "Ban tổ chức đang xếp lớp. Trang này sẽ hiện lịch học của bạn khi xếp xong, hãy quay lại sau hoặc liên hệ ban tổ chức.";
    $("sessionList").replaceChildren();
    $("agendaList").replaceChildren();
    return;
  }
  const list = cls.sessions;
  const today = todayVn();
  const monday = mondayOf([...list.map(s => s.date)].sort()[0]);
  const week = Array.from({ length: 7 }, (_, i) => addDays(monday, i));
  $("calRange").textContent = `Tuần ${fmtDate(week[0])} – ${fmtDate(week[6], true)} · ${list.length} buổi học`;
  const statuses = list.map((_, i) => attendanceStatusForSession(i));
  const opened = statuses.filter(st => !["Chưa mở", "Đang tải"].includes(st.label)).length;
  const done = statuses.filter(st => st.kind === "present" || st.kind === "excused").length;
  $("calStats").textContent = opened ? `Đã điểm danh ${done}/${opened} buổi đã mở` : "Chưa có buổi nào mở điểm danh";
  const sessionAt = (date, morning) => list.findIndex(s => s.date === date && (s.from < "12:00") === morning);
  const dayClass = (base, date) => [base, date === today && "is-today", date < today && "is-past", dowIndex(date) % 6 === 0 && "is-weekend"].filter(Boolean).join(" ");

  // Lưới tuần: ngày có buổi học rộng hơn, ngày trống và cuối tuần hẹp lại để chữ trong ô không bị dồn
  const hasClass = date => list.some(s => s.date === date);
  $("sessionList").style.gridTemplateColumns = `84px ${week.map(date => (hasClass(date) ? "minmax(0, 2.4fr)" : "minmax(0, 1fr)")).join(" ")}`;
  const cells = [el("div", "wk-corner")];
  week.forEach(date => {
    const head = el("div", dayClass("wk-dh", date));
    head.setAttribute("role", "columnheader");
    head.setAttribute("aria-label", `${dowName(date)} ${fmtDate(date, true)}`);
    head.append(el("span", "wk-dow", DOW_SHORT[dowIndex(date)]), el("span", "wk-dnum", String(Number(date.slice(8, 10)))));
    cells.push(head);
  });
  HALVES.forEach(half => {
    const gutter = el("div", `wk-gutter wk-${half.id}`);
    gutter.append(el("b", null, half.label), el("span", null, halfRange(list, half.morning)));
    cells.push(gutter);
    week.forEach(date => {
      const cell = el("div", dayClass(`wk-cell wk-${half.id}`, date));
      cell.setAttribute("role", "gridcell");
      const i = sessionAt(date, half.morning);
      if (i >= 0) cell.append(eventCard(list[i], i, statuses[i]));
      cells.push(cell);
    });
  });
  $("sessionList").replaceChildren(...cells);
  if ($("attendanceDialog").open) renderAttendanceDialog();

  // Danh sách theo ngày (điện thoại): đủ 7 ngày, ngày không có buổi học thu gọn
  $("agendaList").replaceChildren(...week.map(date => {
    const li = el("li", dayClass("ag-day", date));
    const tile = el("div", "ag-date");
    tile.append(el("span", "wk-dow", DOW_SHORT[dowIndex(date)]), el("span", "wk-dnum", String(Number(date.slice(8, 10)))));
    const body = el("div", "ag-body");
    const items = HALVES.map(half => ({ half, i: sessionAt(date, half.morning) })).filter(x => x.i >= 0);
    if (!items.length) body.append(el("p", "ag-empty", "Không có buổi học"));
    items.forEach(({ half, i }) => {
      const row = el("div", "ag-row");
      row.append(el("span", `ag-half ag-${half.id}`, half.label), eventCard(list[i], i, statuses[i]));
      body.append(row);
    });
    li.append(tile, body);
    return li;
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
