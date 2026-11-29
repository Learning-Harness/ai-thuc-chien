import { signInWithGoogle, signInWithDemoRole, signOutUser, onUserChange, readDocument, watchRegistrations } from "./lib/firebase.js";
import { CLASSES } from "./scripts/course.js";
import { isAdminEmail } from "./lib/admins.js";
import { enhanceSelects } from "./components/dropdown.js";
import { createSidebar } from "./components/sidebar.js";
import { createPageHeader } from "./components/page-header.js";
import { downloadCsv } from "./lib/csv.js";
import { startSchedule } from "./scripts/admin-schedule.js";
import { startTeachers } from "./scripts/admin-teachers.js";
import { MAJORS } from "./lib/majors.js";

const $ = id => document.getElementById(id);
const views = ["vLoading", "vLogin", "vDenied", "vList"];
const showView = id => views.forEach(v => { $(v).hidden = v !== id; });

let all = [], stopWatch = null, stopSchedule = null, stopTeachers = null, stopAttendance = null, stopAttendanceReport = null;
let adminUser = null, attendanceLoad = 0, attendanceReportLoad = 0;
// null = admin (mọi lớp); mảng id lớp = giảng viên, chỉ thấy Điểm danh và Báo cáo của các lớp đó (gán ở mục Lớp)
let staffClasses = null, userGen = 0;
const ADMIN_ONLY = ["dang-ky", "sinh-vien", "lop", "giang-vien"];

const toDate = ts => (ts && typeof ts.toDate === "function" ? ts.toDate() : null);
const fmtDate = ts => { const d = toDate(ts); return d ? d.toLocaleString("vi-VN", { dateStyle: "short", timeStyle: "short" }) : "—"; };
const majorName = code => MAJORS[code] || code || "—";

Object.entries(MAJORS).forEach(([code, name]) => ["fMajor", "stuMajor"].forEach(id => $(id).append(new Option(name, code))));
enhanceSelects();

// Icon nét 24×24 cho từng mục của sidebar
const ICONS = {
  list: '<rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2M9 12h6M9 16h6"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
  layers: '<path d="m12 2 10 5-10 5L2 7l10-5z"/><path d="m2 17 10 5 10-5M2 12l10 5 10-5"/>',
  teacher: '<path d="M22 10 12 5 2 10l10 5 10-5z"/><path d="M6 12v5c3 2 9 2 12 0v-5"/>',
  check: '<path d="M20 6 9 17l-5-5"/><circle cx="12" cy="12" r="10"/>'
};
const NAV_ITEMS = [
  { id: "dang-ky", label: "Đăng ký", panel: "pDangKy", icon: ICONS.list },
  { id: "sinh-vien", label: "Sinh viên", panel: "pSinhVien", icon: ICONS.users },
  { id: "lop", label: "Lớp", panel: "pLop", icon: ICONS.layers },
  { id: "giang-vien", label: "Giảng viên", panel: "pGiangVien", icon: ICONS.teacher },
  { id: "diem-danh", label: "Điểm danh", panel: "pDiemDanh", icon: ICONS.check }
];
// Mục Điểm danh có hai tab: Mở phiên và Báo cáo (báo cáo chỉ tải khi mở tab). Link cũ #bao-cao-diem-danh mở thẳng tab Báo cáo
let attendanceTab = "run";
function mapOldReportHash() {
  if (location.hash !== "#bao-cao-diem-danh") return false;
  attendanceTab = "report";
  history.replaceState(null, "", location.pathname + location.search + "#diem-danh");
  return true;
}
mapOldReportHash();
// Đăng ký trước sidebar để hash đã được đổi sang #diem-danh khi sidebar xử lý hashchange
addEventListener("hashchange", () => { if (mapOldReportHash()) showAttendanceTab("report"); });
const nav = createSidebar({
  label: "Mục quản trị",
  items: NAV_ITEMS,
  onChange: id => {
    if (id === "diem-danh") loadAttendancePanel();
    if (id === "diem-danh" && attendanceTab === "report") loadAttendanceReport();
  }
});
$("sidebarSlot").replaceWith(nav.el);

function showAttendanceTab(tab) {
  attendanceTab = tab;
  document.querySelectorAll("[data-attendance-tab]").forEach(button => {
    const on = button.dataset.attendanceTab === tab;
    button.setAttribute("aria-selected", String(on));
    button.setAttribute("aria-pressed", String(on));
  });
  $("attendanceRunView").hidden = tab !== "run";
  $("attendanceReportView").hidden = tab !== "report";
  $("attendanceConfigView").hidden = tab !== "config";
  if (tab === "report" && nav.current === "diem-danh") loadAttendanceReport();
}
document.querySelectorAll("[data-attendance-tab]").forEach(button =>
  button.addEventListener("click", () => showAttendanceTab(button.dataset.attendanceTab)));
showAttendanceTab(attendanceTab);

// Đầu trang của từng mục: breadcrumb Quản trị / khoá / mục, tiêu đề (data-title), dòng tóm tắt [data-meta] và nút [data-actions]
for (const item of NAV_ITEMS) {
  const panel = $(item.panel);
  panel.prepend(createPageHeader({
    crumbs: [{ label: "Quản trị", href: "/admin/" + location.search }, { label: "AI Thực Chiến FA26" }, { label: item.label }],
    title: panel.dataset.title || item.label,
    meta: panel.querySelector(":scope > [data-meta]"),
    actions: panel.querySelector(":scope > [data-actions]")
  }));
}

function filtered() {
  const q = $("q").value.trim().toLowerCase(), m = $("fMajor").value;
  return all.filter(r => (!m || r.major === m) &&
    (!q || [r.name, r.email, r.studentId].some(v => String(v || "").toLowerCase().includes(q))));
}

function render() {
  const list = filtered(), body = $("rows");
  body.replaceChildren(...list.map((r, i) => {
    const tr = document.createElement("tr");
    [String(i + 1), r.name, r.email, r.studentId, majorName(r.major), r.term ? "Kỳ " + r.term : "—", fmtDate(r.createdAt)].forEach((v, k) => {
      const td = document.createElement("td"); td.textContent = v || "—";
      if (k === 0 || k === 3 || k === 5) td.className = "mono";
      tr.appendChild(td);
    });
    return tr;
  }));
  $("empty").hidden = list.length > 0;
  $("empty").textContent = all.length ? "Không có kết quả phù hợp." : "Chưa có sinh viên nào đăng ký.";
  $("summary").textContent = list.length === all.length ? `${all.length} sinh viên đã đăng ký` : `${list.length} / ${all.length} sinh viên`;
  const counts = {};
  all.forEach(r => { counts[r.major] = (counts[r.major] || 0) + 1; });
  $("chips").replaceChildren(...Object.keys(MAJORS).filter(c => counts[c]).map(c => {
    const s = document.createElement("span"); s.className = "chip"; s.textContent = `${MAJORS[c]} · ${counts[c]}`; return s;
  }));
}

function exportCsv() {
  const head = ["STT", "Họ tên", "Email", "MSSV", "Ngành", "Kỳ", "Đăng ký lúc", "Cập nhật lúc"];
  const lines = filtered().map((r, i) => [i + 1, r.name, r.email, r.studentId || "", majorName(r.major), r.term, fmtDate(r.createdAt), r.updatedAt ? fmtDate(r.updatedAt) : ""]);
  downloadCsv("dang-ky-ai-thuc-chien", head, lines);
}

function startWatch(user) {
  adminUser = user;
  $("listErr").textContent = "";
  stopWatch = watchRegistrations(rows => { all = rows; render(); nav.setBadge("dang-ky", String(rows.length)); }, err => {
    console.error(err);
    $("listErr").textContent = err.code === "permission-denied"
      ? "Firestore từ chối quyền đọc. Kiểm tra email này đã có trong firestore.rules chưa."
      : "Không tải được dữ liệu: " + err.message;
  });
  stopSchedule = startSchedule({ majors: MAJORS, registrations: () => all, setBadge: nav.setBadge, select: nav.select });
  stopTeachers = startTeachers({ setBadge: nav.setBadge });
  if (nav.current === "diem-danh") loadAttendancePanel();
  if (nav.current === "diem-danh" && attendanceTab === "report") loadAttendanceReport();
}

function loadAttendancePanel() {
  if (!adminUser || stopAttendance) return;
  const load = ++attendanceLoad;
  import("./scripts/admin-attendance.js").then(({ startAttendanceAdmin }) => {
    if (load === attendanceLoad && adminUser && !stopAttendance) stopAttendance = startAttendanceAdmin(adminUser, staffClasses);
  }).catch(e => { $("attendanceErr").textContent = `Không mở được chức năng điểm danh: ${e.message}`; });
}

function loadAttendanceReport() {
  if (!adminUser || stopAttendanceReport) return;
  const load = ++attendanceReportLoad;
  import("./scripts/admin-attendance-report.js").then(({ startAttendanceReport }) => {
    if (load === attendanceReportLoad && adminUser && !stopAttendanceReport) stopAttendanceReport = startAttendanceReport(staffClasses);
  }).catch(e => { $("attendanceReportErr").textContent = `Không mở được báo cáo: ${e.message}`; });
}

// Lớp được gán cho email này ở attendance/teachers; người không phải giảng viên bị rules từ chối đọc → không có lớp nào
async function teacherClassesOf(email) {
  try {
    const teachers = await readDocument("attendance/teachers");
    return (teachers?.byEmail?.[String(email || "").toLowerCase()] || []).filter(id => CLASSES[id]);
  } catch { return []; }
}

onUserChange(async user => {
  const my = ++userGen;
  if (stopWatch) { stopWatch(); stopWatch = null; }
  if (stopSchedule) { stopSchedule(); stopSchedule = null; }
  if (stopTeachers) { stopTeachers(); stopTeachers = null; }
  adminUser = null;
  staffClasses = null;
  attendanceLoad++;
  attendanceReportLoad++;
  if (stopAttendance) { stopAttendance(); stopAttendance = null; }
  if (stopAttendanceReport) { stopAttendanceReport(); stopAttendanceReport = null; }
  $("who").hidden = !user;
  if (!user) { showView("vLogin"); return; }
  $("whoMail").textContent = user.email;
  if (isAdminEmail(user.email)) {
    nav.setHidden(ADMIN_ONLY, false);
    // Admin có đủ quyền của giảng viên (mở phiên, điểm danh tay) cộng thêm Cấu hình
    $("attendanceTabRun").hidden = false;
    $("attendanceTabConfig").hidden = false;
    adminUser = user;
    showView("vList");
    startWatch(user);
    return;
  }
  showView("vLoading");
  const classes = await teacherClassesOf(user.email);
  if (my !== userGen) return;
  if (!classes.length) { $("deniedMail").textContent = user.email; showView("vDenied"); return; }
  // Giảng viên: chỉ mục Điểm danh và Báo cáo, dữ liệu giới hạn ở lớp được gán (firestore.rules chặn phần còn lại)
  staffClasses = classes;
  adminUser = user;
  showView("vList");
  nav.setHidden(ADMIN_ONLY, true); // đang ở mục bị ẩn thì tự chuyển sang Điểm danh
  $("attendanceTabRun").hidden = false;
  $("attendanceTabConfig").hidden = true; // cấu hình GPS/QR chỉ admin
  if (attendanceTab === "config") showAttendanceTab("run");
  if (nav.current === "diem-danh") loadAttendancePanel();
  if (nav.current === "diem-danh" && attendanceTab === "report") loadAttendanceReport();
});

$("signInBtn").addEventListener("click", async () => {
  $("loginErr").textContent = "";
  try { await signInWithGoogle(); }
  catch (e) { if (e.code !== "auth/popup-closed-by-user" && e.code !== "auth/cancelled-popup-request") $("loginErr").textContent = "Đăng nhập chưa thành công: " + (e.code || e.message); }
});
if (import.meta.env.DEV) {
  $("demoLoginButtons").hidden = false;
  [["demoAdminBtn", "admin"], ["demoStudentBtn", "student"]].forEach(([id, role]) => {
    $(id).addEventListener("click", async () => {
      $("loginErr").textContent = "";
      try { await signInWithDemoRole(role); }
      catch (e) { $("loginErr").textContent = "Đăng nhập demo chưa thành công: " + (e.code || e.message); }
    });
  });
}
// Open the popup straight from the click (an await before it would trip popup blockers); select_account lets them pick another account
$("switchBtn").addEventListener("click", () => signInWithGoogle().catch(e => console.warn(e.code || e)));
$("signOutBtn").addEventListener("click", () => signOutUser());
$("q").addEventListener("input", render);
$("fMajor").addEventListener("change", render);
$("csvBtn").addEventListener("click", exportCsv);
