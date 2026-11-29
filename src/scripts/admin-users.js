// Mục Giảng viên (chỉ admin): thêm/sửa/xoá giảng viên và gán lớp điểm danh.
// Dữ liệu: attendance/teachers = { byEmail: { email: [id lớp] }, names: { email: họ tên } }.
// firestore.rules chỉ đọc byEmail (isTeacherOf); giảng viên đăng nhập /admin chỉ điểm danh được các lớp trong đó.
import { saveDocument, watchDocument } from "../lib/firebase.js";
import { confirmDialog, wireDialog } from "../components/dialog.js";
import { CLASSES } from "./course.js";

const $ = id => document.getElementById(id);
const EMAIL_RE = /^[^@\s/]+@[^@\s/]+\.[^@\s/]+$/;
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };

let byEmail = {}, names = {}, editing = null, ctx = {};

const teacherList = () => Object.keys(byEmail)
  .map(email => ({ email, name: names[email] || "", classes: (byEmail[email] || []).filter(id => CLASSES[id]) }))
  .sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email, "vi"));

function render() {
  const list = teacherList();
  $("teacherRows").replaceChildren(...list.map((t, i) => {
    const tr = document.createElement("tr");
    tr.append(el("td", "mono", String(i + 1)), el("td", null, t.name || "—"), el("td", null, t.email));
    const cls = el("td");
    if (t.classes.length) t.classes.forEach(id => cls.append(el("span", "chip", CLASSES[id].short)));
    else cls.append(el("span", "chip chip-muted", "Chưa gán lớp"));
    tr.append(cls);
    const act = el("td", "cell-act");
    [["edit", "Sửa"], ["del", "Xoá"]].forEach(([kind, label]) => {
      const b = el("button", `btn btn-link ${kind}`, label);
      b.type = "button";
      b.setAttribute("aria-label", `${label} ${t.name || t.email}`);
      b.addEventListener("click", () => kind === "edit" ? openForm(t) : remove(t));
      act.append(b);
    });
    tr.append(act);
    return tr;
  }));
  $("teacherEmpty").hidden = list.length > 0;
  const perClass = Object.entries(CLASSES).map(([id, c]) => `${c.short}: ${list.filter(t => t.classes.includes(id)).length}`).join(" · ");
  $("teacherSummary").textContent = list.length ? `${list.length} giảng viên · ${perClass}` : "";
  ctx.setBadge?.("giang-vien", list.length ? String(list.length) : "");
}

function openForm(t = null) {
  editing = t;
  const f = $("teacherForm");
  f.reset();
  $("teacherFormErr").textContent = "";
  $("teacherFormTitle").textContent = t ? "Sửa giảng viên" : "Thêm giảng viên";
  f.email.value = t?.email || "";
  f.email.readOnly = !!t; // email là khoá; đổi email thì xoá rồi thêm lại
  f.name.value = t?.name || "";
  $("teacherClassChecks").replaceChildren(...Object.entries(CLASSES).map(([id, c]) => {
    const label = el("label", "teacher-class");
    const box = el("input");
    Object.assign(box, { type: "checkbox", name: "classId", value: id, checked: !!t?.classes.includes(id) });
    label.append(box, document.createTextNode(` ${c.name}`));
    return label;
  }));
  $("teacherDialog").showModal();
  (t ? f.name : f.email).focus();
}

// Ghi đè cả document: email bị xoá/đổi lớp mất quyền ngay
async function save(nextByEmail, nextNames) {
  await saveDocument("attendance/teachers", { byEmail: nextByEmail, names: nextNames });
}

async function submit(e) {
  e.preventDefault();
  const f = $("teacherForm");
  const email = f.email.value.trim().toLowerCase();
  const name = f.name.value.trim();
  const classes = [...f.querySelectorAll('input[name="classId"]:checked')].map(b => b.value);
  const fail = (msg, field) => { $("teacherFormErr").textContent = msg; field?.setAttribute("aria-invalid", "true"); field?.focus(); };
  if (!EMAIL_RE.test(email)) return fail("Email chưa đúng.", f.email);
  if (!editing && byEmail[email]) return fail("Email này đã có trong danh sách giảng viên.", f.email);
  if (!classes.length) return fail("Chọn ít nhất một lớp.");
  $("teacherFormSave").disabled = true;
  try {
    const nextNames = { ...names };
    if (name) nextNames[email] = name; else delete nextNames[email];
    await save({ ...byEmail, [email]: classes }, nextNames);
    $("teacherDialog").close();
  } catch (err) { fail(`Không lưu được: ${err.code || err.message}`); }
  finally { $("teacherFormSave").disabled = false; }
}

async function remove(t) {
  const ok = await confirmDialog({
    title: "Xoá giảng viên",
    message: `${t.name || t.email} sẽ không đăng nhập trang quản trị để điểm danh được nữa.`,
    confirmLabel: "Xoá", danger: true
  });
  if (!ok) return;
  const nextByEmail = { ...byEmail }, nextNames = { ...names };
  delete nextByEmail[t.email];
  delete nextNames[t.email];
  try { await save(nextByEmail, nextNames); $("teacherErr").textContent = ""; }
  catch (err) { $("teacherErr").textContent = `Không xoá được: ${err.code || err.message}`; }
}

$("teacherAdd").addEventListener("click", () => openForm());
$("teacherForm").addEventListener("submit", submit);
$("teacherForm").addEventListener("input", e => { e.target.removeAttribute?.("aria-invalid"); $("teacherFormErr").textContent = ""; });
wireDialog($("teacherDialog"));

export function startTeachers(context = {}) {
  ctx = context;
  return watchDocument("attendance/teachers", doc => {
    byEmail = doc?.byEmail || {};
    names = doc?.names || {};
    $("teacherErr").textContent = "";
    render();
  }, err => { $("teacherErr").textContent = `Không tải được danh sách giảng viên: ${err.code || err.message}`; });
}
