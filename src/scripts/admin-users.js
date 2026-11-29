// Mục Người dùng (chỉ admin): thêm/sửa/xoá admin và giảng viên.
// Dữ liệu: attendance/teachers = { byEmail: { email: [id lớp] }, admins: [email], names: { email: họ tên } }.
// firestore.rules đọc admins (isAdmin) và byEmail (isTeacherOf). Chủ hệ thống (ADMIN_EMAILS) cố định, không sửa ở đây.
import { saveDocument, watchDocument } from "../lib/firebase.js";
import { ADMIN_EMAILS } from "../lib/admins.js";
import { confirmDialog, wireDialog } from "../components/dialog.js";
import { CLASSES } from "./course.js";

const $ = id => document.getElementById(id);
const EMAIL_RE = /^[^@\s/]+@[^@\s/]+\.[^@\s/]+$/;
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
const ROLE_ORDER = { owner: 0, admin: 1, teacher: 2 };
const ROLE_LABEL = { owner: "Chủ hệ thống", admin: "Admin", teacher: "Giảng viên" };

let byEmail = {}, admins = [], names = {}, editing = null, ctx = {};
const me = () => String(ctx.email || "").toLowerCase();

function userList() {
  const list = new Map();
  for (const email of ADMIN_EMAILS) list.set(email, { email, role: "owner", classes: [] });
  for (const email of admins) if (!list.has(email)) list.set(email, { email, role: "admin", classes: [] });
  for (const [email, ids] of Object.entries(byEmail)) if (!list.has(email)) list.set(email, { email, role: "teacher", classes: (ids || []).filter(id => CLASSES[id]) });
  return [...list.values()]
    .map(u => ({ ...u, name: names[u.email] || "" }))
    .sort((a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role] || (a.name || a.email).localeCompare(b.name || b.email, "vi"));
}

function render() {
  const list = userList();
  $("userRows").replaceChildren(...list.map((u, i) => {
    const tr = document.createElement("tr");
    tr.append(el("td", "mono", String(i + 1)), el("td", null, u.name || "—"), el("td", null, u.email));
    const role = el("td");
    role.append(el("span", u.role === "teacher" ? "chip chip-muted" : "chip", ROLE_LABEL[u.role]));
    tr.append(role);
    const cls = el("td");
    if (u.role !== "teacher") cls.append(el("span", "muted", "Tất cả lớp"));
    else if (u.classes.length) u.classes.forEach(id => cls.append(el("span", "chip chip-muted", CLASSES[id].short), " "));
    else cls.append(el("span", "chip chip-warn", "Chưa gán lớp"));
    tr.append(cls);
    const act = el("td", "cell-act");
    if (u.role !== "owner") {
      const actions = [["edit", "Sửa"]];
      if (u.email !== me()) actions.push(["del", "Xoá"]); // không tự xoá mình
      actions.forEach(([kind, label]) => {
        const b = el("button", `btn btn-link ${kind}`, label);
        b.type = "button";
        b.setAttribute("aria-label", `${label} ${u.name || u.email}`);
        b.addEventListener("click", () => kind === "edit" ? openForm(u) : remove(u));
        act.append(b);
      });
    }
    tr.append(act);
    return tr;
  }));
  const n = role => list.filter(u => u.role === role).length;
  $("userSummary").textContent = `${n("owner") + n("admin")} admin · ${n("teacher")} giảng viên`;
  ctx.setBadge?.("nguoi-dung", String(list.length));
}

function syncClassBox() {
  $("userClassBox").hidden = $("userForm").role.value !== "teacher";
}

function openForm(u = null) {
  editing = u;
  const f = $("userForm");
  f.reset();
  $("userFormErr").textContent = "";
  $("userFormTitle").textContent = u ? "Sửa người dùng" : "Thêm người dùng";
  f.email.value = u?.email || "";
  f.email.readOnly = !!u; // email là khoá; đổi email thì xoá rồi thêm lại
  f.name.value = u?.name || "";
  f.role.value = u?.role === "admin" ? "admin" : "teacher";
  // Không tự hạ quyền mình xuống giảng viên (mất quyền quản trị ngay)
  f.querySelectorAll('input[name="role"]').forEach(r => { r.disabled = !!u && u.email === me(); });
  $("userClassChecks").replaceChildren(...Object.entries(CLASSES).map(([id, c]) => {
    const label = el("label");
    const box = el("input");
    Object.assign(box, { type: "checkbox", name: "classId", value: id, checked: !!u?.classes.includes(id) });
    label.append(box, ` ${c.name}`);
    return label;
  }));
  syncClassBox();
  $("userDialog").showModal();
  (u ? f.name : f.email).focus();
}

// Ghi đè cả document: người bị xoá/đổi vai trò mất quyền ngay
const save = (nextByEmail, nextAdmins, nextNames) =>
  saveDocument("attendance/teachers", { byEmail: nextByEmail, admins: nextAdmins, names: nextNames });

async function submit(e) {
  e.preventDefault();
  const f = $("userForm");
  const email = f.email.value.trim().toLowerCase();
  const name = f.name.value.trim();
  const role = f.role.value;
  const classes = [...f.querySelectorAll('input[name="classId"]:checked')].map(b => b.value);
  const fail = (msg, field) => { $("userFormErr").textContent = msg; field?.setAttribute("aria-invalid", "true"); field?.focus(); };
  if (!EMAIL_RE.test(email)) return fail("Email chưa đúng.", f.email);
  if (ADMIN_EMAILS.includes(email)) return fail("Email này là chủ hệ thống, đã có toàn quyền.", f.email);
  if (!editing && (admins.includes(email) || byEmail[email])) return fail("Email này đã có trong danh sách người dùng.", f.email);
  if (role === "teacher" && !classes.length) return fail("Chọn ít nhất một lớp cho giảng viên.");
  const nextByEmail = { ...byEmail }, nextNames = { ...names };
  let nextAdmins = admins.filter(a => a !== email);
  delete nextByEmail[email];
  if (role === "admin") nextAdmins = [...nextAdmins, email];
  else nextByEmail[email] = classes;
  if (name) nextNames[email] = name; else delete nextNames[email];
  $("userFormSave").disabled = true;
  try {
    await save(nextByEmail, nextAdmins, nextNames);
    $("userDialog").close();
  } catch (err) { fail(`Không lưu được: ${err.code || err.message}`); }
  finally { $("userFormSave").disabled = false; }
}

async function remove(u) {
  const ok = await confirmDialog({
    title: "Xoá người dùng",
    message: `${u.name || u.email} sẽ không vào được trang quản trị nữa.`,
    confirmLabel: "Xoá", danger: true
  });
  if (!ok) return;
  const nextByEmail = { ...byEmail }, nextNames = { ...names };
  delete nextByEmail[u.email];
  delete nextNames[u.email];
  try { await save(nextByEmail, admins.filter(a => a !== u.email), nextNames); $("userErr").textContent = ""; }
  catch (err) { $("userErr").textContent = `Không xoá được: ${err.code || err.message}`; }
}

$("userAdd").addEventListener("click", () => openForm());
$("userForm").addEventListener("submit", submit);
$("userForm").addEventListener("input", e => { e.target.removeAttribute?.("aria-invalid"); $("userFormErr").textContent = ""; });
$("userForm").addEventListener("change", e => { if (e.target.name === "role") syncClassBox(); });
wireDialog($("userDialog"));

// context: { setBadge, email } — email là người đang đăng nhập (không cho tự xoá/tự hạ quyền)
export function startUsers(context = {}) {
  ctx = context;
  return watchDocument("attendance/teachers", doc => {
    byEmail = doc?.byEmail || {};
    admins = (doc?.admins || []).map(a => String(a).toLowerCase());
    names = doc?.names || {};
    $("userErr").textContent = "";
    render();
  }, err => { $("userErr").textContent = `Không tải được danh sách người dùng: ${err.code || err.message}`; });
}
