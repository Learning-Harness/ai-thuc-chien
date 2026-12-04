import { signInWithGoogle, signInWithDemoRole, signOutUser, onUserChange, readDocument, watchRegistrations, demoSignInAvailable } from "./lib/firebase.js";
import { CLASSES } from "./scripts/course.js";
import { isAdminEmail } from "./lib/admins.js";
import { enhanceSelects } from "./components/dropdown.js";
import { createSidebar } from "./components/sidebar.js";
import { createPageHeader } from "./components/page-header.js";
import { downloadCsv } from "./lib/csv.js";
import { startSchedule } from "./scripts/admin-schedule.js";
import { startUsers } from "./scripts/admin-users.js";
import { startClassRequests } from "./scripts/admin-class-requests.js";
import { startGroups } from "./scripts/admin-groups.js";
import { MAJORS } from "./lib/majors.js";

const $ = id => document.getElementById(id);
const views = ["vLoading", "vLogin", "vDenied", "vList"];
const showView = id => views.forEach(v => { $(v).hidden = v !== id; });

let all = [], stopWatch = null, stopSchedule = null, stopTeachers = null, stopGroups = null, stopClassRequests = null, stopAttendance = null, stopAttendanceReport = null, stopVoting = null;
let adminUser = null, attendanceLoad = 0, attendanceReportLoad = 0, votingLoad = 0;
// null = admin (mọi lớp); mảng id lớp = giảng viên, chỉ thấy Điểm danh và Báo cáo của các lớp đó (gán ở mục Lớp)
let staffClasses = null, userGen = 0;
const ADMIN_ONLY = ["dang-ky", "sinh-vien", "lop", "doi-lop", "nhom", "binh-chon", "nguoi-dung"];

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
  teacher: '<circle cx="12" cy="8" r="4"/><path d="M4 21v-1a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v1"/><path d="m17 4 1.5 1.5L21 3"/>',
  group: '<circle cx="9" cy="8" r="3"/><circle cx="17" cy="9" r="2.5"/><path d="M3 20v-1a5 5 0 0 1 5-5h2a5 5 0 0 1 5 5v1M15 14.5a4 4 0 0 1 6 3.5v1"/>',
  vote: '<path d="M3 3v18h18M8 14l4-4 4 3 5-7"/><path d="M17 6h4v4"/>',
  check: '<path d="M20 6 9 17l-5-5"/><circle cx="12" cy="12" r="10"/>',
  swap: '<path d="M4 8h13l-3-3M20 16H7l3 3"/>'
};
const NAV_ITEMS = [
  { id: "dang-ky", label: "Đăng ký", panel: "pDangKy", icon: ICONS.list },
  { id: "sinh-vien", label: "Sinh viên", panel: "pSinhVien", icon: ICONS.users },
  { id: "lop", label: "Lớp", panel: "pLop", icon: ICONS.layers },
  { id: "doi-lop", label: "Đổi lớp", panel: "pDoiLop", icon: ICONS.swap },
  { id: "nhom", label: "Nhóm", panel: "pNhom", icon: ICONS.group },
  { id: "binh-chon", label: "Bình chọn", panel: "pBinhChon", icon: ICONS.vote },
  { id: "nguoi-dung", label: "Người dùng", panel: "pNguoiDung", icon: ICONS.teacher },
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
    if (id === "binh-chon") loadVotingPanel();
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
  stopTeachers = startUsers({ setBadge: nav.setBadge, email: user.email });
  stopGroups = startGroups({ setBadge: nav.setBadge, email: user.email });
  stopClassRequests = startClassRequests({ setBadge: nav.setBadge, email: user.email });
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

function loadVotingPanel() {
  if (!adminUser || stopVoting) return;
  const load = ++votingLoad;
  import("./scripts/admin-voting.js").then(({ startAdminVoting }) => {
    if (load === votingLoad && adminUser && !stopVoting) stopVoting = startAdminVoting();
  }).catch(e => { $("voteErr").textContent = `Không mở được bảng bình chọn: ${e.message}`; });
}

// Vai trò theo attendance/teachers: admin thêm từ mục Người dùng, hoặc giảng viên với các lớp được gán.
// Người không thuộc hai nhóm này bị rules từ chối đọc → không có quyền gì
async function staffRoleOf(email) {
  const key = String(email || "").toLowerCase();
  try {
    const doc = await readDocument("attendance/teachers");
    return {
      admin: (doc?.admins || []).map(a => String(a).toLowerCase()).includes(key),
      classes: (doc?.byEmail?.[key] || []).filter(id => CLASSES[id])
    };
  } catch { return { admin: false, classes: [] }; }
}

onUserChange(async user => {
  const my = ++userGen;
  if (stopWatch) { stopWatch(); stopWatch = null; }
  if (stopSchedule) { stopSchedule(); stopSchedule = null; }
  if (stopTeachers) { stopTeachers(); stopTeachers = null; }
  if (stopGroups) { stopGroups(); stopGroups = null; }
  if (stopClassRequests) { stopClassRequests(); stopClassRequests = null; }
  adminUser = null;
  staffClasses = null;
  attendanceLoad++;
  attendanceReportLoad++;
  if (stopAttendance) { stopAttendance(); stopAttendance = null; }
  if (stopAttendanceReport) { stopAttendanceReport(); stopAttendanceReport = null; }
  votingLoad++;
  if (stopVoting) { stopVoting(); stopVoting = null; }
  $("who").hidden = !user;
  if (!user) { showView("vLogin"); return; }
  $("whoMail").textContent = user.email;
  let role = null;
  if (!isAdminEmail(user.email)) {
    showView("vLoading");
    role = await staffRoleOf(user.email);
    if (my !== userGen) return;
  }
  if (!role || role.admin) {
    nav.setHidden(ADMIN_ONLY, false);
    // Admin có đủ quyền của giảng viên (mở phiên, điểm danh tay) cộng thêm Cấu hình
    $("attendanceTabRun").hidden = false;
    $("attendanceTabConfig").hidden = false;
    adminUser = user;
    showView("vList");
    startWatch(user);
    if (nav.current === "binh-chon") loadVotingPanel();
    return;
  }
  const { classes } = role;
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
// Open the popup straight from the click (an await before it would trip popup blockers); select_account lets them pick another account
$("switchBtn").addEventListener("click", () => signInWithGoogle().catch(e => console.warn(e.code || e)));
$("signOutBtn").addEventListener("click", () => signOutUser());
$("q").addEventListener("input", render);
$("fMajor").addEventListener("change", render);
$("csvBtn").addEventListener("click", exportCsv);
