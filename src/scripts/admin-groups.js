// Mục Nhóm (chỉ admin): danh sách nhóm thực hành, đề tài cố định, nhập nhóm từ Google Sheet.
// Dữ liệu và quyền: xem src/lib/groups.js và server/rules.js (groups, topics).
// Admin ghi đè cả document nhóm (replaceDocuments) để bỏ được thành viên; sinh viên chỉ gộp phần của mình.
import { watchCollection, replaceDocuments, deleteDocument } from "../lib/firebase.js";
import { confirmDialog, wireDialog } from "../components/dialog.js";
import { CLASSES } from "./course.js";
import {
  GROUP_MAX, GROUP_MIN, memberKey, groupMembers, groupPending, groupSize, normalize, cleanStudentId,
  topicLabel, sortTopics, groupData, planGroupImport
} from "../lib/groups.js";

const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
const newId = () => crypto.randomUUID();

let groups = [], topics = [], students = [];
let byKey = new Map(); // memberKey → sinh viên
const keyCache = new Map(); // email → memberKey
let ctx = {}, editing = null, draft = null, importPlan = null;

const topicOf = id => topics.find(t => t.id === id);
const classShort = s => CLASSES[s?.classId]?.short || "";
const sortedGroups = () => [...groups].sort((a, b) => a.name.localeCompare(b.name, "vi", { numeric: true }));
// Nhóm đang chứa sinh viên (theo khoá), trừ nhóm `exceptId`
const groupOfKey = (key, exceptId) => groups.find(g => g.id !== exceptId && g.members?.[key]);

async function refreshKeys() {
  await Promise.all(students.map(async s => { if (!keyCache.has(s.id)) keyCache.set(s.id, await memberKey(s.id)); }));
  byKey = new Map(students.map(s => [keyCache.get(s.id), s]));
}

// Ô tìm trên bảng nhóm: theo tên nhóm, đề tài, tên thành viên hoặc MSSV
const groupText = g => normalize([g.name, topicLabel(topicOf(g.topicId)), ...groupMembers(g).flatMap(m => [m.name, m.studentId]), ...groupPending(g).flatMap(p => [p.name, p.studentId])].join(" "));

function render() {
  const query = normalize($("groupSearch").value);
  const list = sortedGroups().filter(g => !query || groupText(g).includes(query));
  $("groupRows").replaceChildren(...list.map((g, i) => {
    const tr = document.createElement("tr");
    tr.append(el("td", "mono", String(i + 1)), el("td", "group-name", g.name));
    const topic = topicOf(g.topicId);
    tr.append(topic ? el("td", null, topicLabel(topic)) : el("td", "muted", "Chưa chọn"));
    const who = el("td", "group-members");
    groupMembers(g).forEach(m => {
      const s = byKey.get(m.key);
      const chip = el("span", "chip chip-muted", m.name);
      if (classShort(s)) chip.append(el("small", null, ` · ${classShort(s)}`));
      if (!s) chip.title = "Sinh viên này không còn trong danh sách";
      who.append(chip, " ");
    });
    groupPending(g).forEach(p => {
      const chip = el("span", "chip chip-wait", p.name);
      chip.title = `Chưa vào hệ thống${p.studentId.startsWith("_") ? "" : ` · MSSV ${p.studentId}`}`;
      who.append(chip, " ");
    });
    tr.append(who);
    const n = groupSize(g);
    const size = el("td");
    size.append(el("span", n < GROUP_MIN ? "chip chip-warn" : "chip", `${n}/${GROUP_MAX}`));
    tr.append(size);
    const act = el("td", "cell-act");
    [["edit", "Sửa"], ["del", "Xoá"]].forEach(([kind, label]) => {
      const b = el("button", `btn btn-link ${kind}`, label);
      b.type = "button";
      b.setAttribute("aria-label", `${label} nhóm ${g.name}`);
      b.addEventListener("click", () => kind === "edit" ? openForm(g) : removeGroup(g));
      act.append(b);
    });
    tr.append(act);
    return tr;
  }));
  if (!list.length) {
    const tr = document.createElement("tr");
    const td = el("td", "muted", query ? "Không có nhóm khớp tìm kiếm." : "Chưa có nhóm. Bấm “Nhập từ Sheet” hoặc “Thêm nhóm”.");
    td.colSpan = 6;
    tr.append(td);
    $("groupRows").replaceChildren(tr);
  }
  const grouped = new Set(groups.flatMap(g => groupMembers(g).map(m => m.key)));
  const free = students.filter(s => !grouped.has(keyCache.get(s.id))).sort((a, b) => (a.name || "").localeCompare(b.name || "", "vi"));
  const waiting = groups.reduce((n, g) => n + groupPending(g).length, 0);
  $("groupSummary").textContent = `${groups.length} nhóm · ${grouped.size} sinh viên có nhóm · ${free.length} chưa có nhóm` + (waiting ? ` · ${waiting} người chưa vào hệ thống` : "");
  $("groupFreeBox").hidden = !free.length;
  $("groupFreeTitle").textContent = `Sinh viên chưa có nhóm (${free.length})`;
  $("groupFreeList").replaceChildren(...free.map(s => el("li", null, [s.name || s.id, s.studentId, classShort(s)].filter(Boolean).join(" · "))));
  ctx.setBadge?.("nhom", String(groups.length));
  renderTopics();
}

// --- Thêm / sửa nhóm ---
function fillTopicSelect(select, value) {
  select.replaceChildren(new Option("Chưa chọn đề tài", ""), ...sortTopics(topics).map(t => new Option(topicLabel(t), t.id)));
  select.value = value || "";
}

function renderDraft() {
  const items = [
    ...Object.entries(draft.members).map(([key, m]) => ({ kind: "members", id: key, text: [m.name, m.studentId, classShort(byKey.get(key))].filter(Boolean).join(" · ") })),
    ...Object.entries(draft.pending).map(([sid, p]) => ({ kind: "pending", id: sid, text: `${p.name}${sid.startsWith("_") ? "" : ` · ${sid}`} · chưa vào hệ thống` })),
  ];
  $("groupMemberList").replaceChildren(...items.map(item => {
    const li = el("li", item.kind === "pending" ? "muted" : null);
    li.append(el("span", null, item.text));
    const b = el("button", "btn btn-link del", "Bỏ");
    b.type = "button";
    b.setAttribute("aria-label", `Bỏ ${item.text} khỏi nhóm`);
    b.addEventListener("click", () => { delete draft[item.kind][item.id]; renderDraft(); });
    li.append(b);
    return li;
  }));
  if (!items.length) $("groupMemberList").replaceChildren(el("li", "muted", "Chưa có thành viên."));
  $("groupMemberCount").textContent = `(${items.length}/${GROUP_MAX})`;
  renderPick();
}

// Ô tìm sinh viên để thêm: gõ tên, MSSV hoặc email; người đang ở nhóm khác thì "Chuyển vào" (lưu sẽ bỏ khỏi nhóm cũ)
function renderPick() {
  const query = normalize($("groupMemberSearch").value);
  const box = $("groupMemberResults");
  if (!query) { box.replaceChildren(); return; }
  const found = students
    .filter(s => { const k = keyCache.get(s.id); return k && !draft.members[k]; })
    .filter(s => normalize(`${s.name} ${s.studentId} ${s.id}`).includes(query))
    .sort((a, b) => Number(!!groupOfKey(keyCache.get(a.id), editing?.id)) - Number(!!groupOfKey(keyCache.get(b.id), editing?.id)) || (a.name || "").localeCompare(b.name || "", "vi"))
    .slice(0, 8);
  box.replaceChildren(...found.map(s => {
    const other = groupOfKey(keyCache.get(s.id), editing?.id);
    const li = el("li");
    const text = el("span", null, [s.name || s.id, s.studentId, classShort(s)].filter(Boolean).join(" · "));
    if (other) text.append(el("small", "muted", ` · đang ở nhóm ${other.name}`));
    const b = el("button", other ? "btn btn-ghost btn-sm" : "btn btn-primary btn-sm", other ? "Chuyển vào" : "Thêm");
    b.type = "button";
    b.addEventListener("click", () => addMember(s));
    li.append(text, b);
    return li;
  }));
  if (!found.length) box.replaceChildren(el("li", "muted", "Không thấy sinh viên khớp."));
}

function addMember(s) {
  draft.members[keyCache.get(s.id)] = { name: s.name || s.id, studentId: s.studentId || null };
  // Người này đang được giữ chỗ theo MSSV thì bỏ chỗ giữ
  if (s.studentId) delete draft.pending[cleanStudentId(s.studentId)];
  $("groupMemberSearch").value = "";
  renderDraft();
  $("groupMemberSearch").focus();
}

function openForm(g = null) {
  editing = g;
  draft = {
    members: Object.fromEntries(g ? groupMembers(g).map(({ key, name, studentId }) => [key, { name, studentId }]) : []),
    pending: Object.fromEntries(g ? groupPending(g).map(({ studentId, name }) => [studentId, { name }]) : []),
  };
  const f = $("groupForm");
  f.reset();
  $("groupFormErr").textContent = "";
  $("groupFormTitle").textContent = g ? "Sửa nhóm" : "Thêm nhóm";
  f.name.value = g?.name || "";
  fillTopicSelect($("groupTopicSelect"), g?.topicId);
  renderDraft();
  $("groupDialog").showModal();
  f.name.focus();
}

$("groupMemberSearch").addEventListener("input", renderPick);
// Enter trong ô tìm: thêm người đầu danh sách, không gửi form
$("groupMemberSearch").addEventListener("keydown", e => {
  if (e.key !== "Enter") return;
  e.preventDefault();
  $("groupMemberResults").querySelector("button")?.click();
});

const groupDoc = (base, fields) => ({ name: fields.name, topicId: fields.topicId || null, members: fields.members, pending: fields.pending, createdAt: base?.createdAt || new Date() });

async function submitGroup(e) {
  e.preventDefault();
  const f = $("groupForm");
  const name = f.name.value.trim().replace(/\s+/g, " ");
  const fail = msg => { $("groupFormErr").textContent = msg; };
  if (!name) { f.name.focus(); return fail("Nhập tên nhóm."); }
  if (groups.some(g => g.id !== editing?.id && normalize(g.name) === normalize(name))) return fail("Đã có nhóm trùng tên.");
  $("groupFormSave").disabled = true;
  try {
    // Thành viên chuyển từ nhóm khác: bỏ khỏi nhóm cũ trong cùng một lượt ghi
    const keys = Object.keys(draft.members);
    const moved = groups.filter(g => g.id !== editing?.id && keys.some(k => g.members?.[k]))
      .map(g => { const data = groupData(g); keys.forEach(k => delete data.members[k]); return { path: `groups/${g.id}`, data: groupDoc(g, data) }; });
    await replaceDocuments([...moved, { path: `groups/${editing?.id || newId()}`, data: groupDoc(editing, { name, topicId: f.topicId.value, members: draft.members, pending: draft.pending }) }]);
    $("groupDialog").close();
  } catch (err) { fail(`Không lưu được: ${err.code || err.message}`); }
  finally { $("groupFormSave").disabled = false; }
}

async function removeGroup(g) {
  const ok = await confirmDialog({ title: "Xoá nhóm", message: `Xoá nhóm ${g.name}? Thành viên sẽ thành chưa có nhóm.`, confirmLabel: "Xoá", danger: true });
  if (!ok) return;
  try { await deleteDocument(`groups/${g.id}`); $("groupErr").textContent = ""; }
  catch (err) { $("groupErr").textContent = `Không xoá được: ${err.code || err.message}`; }
}

// --- Đề tài ---
let editingTopic = null;
function renderTopics() {
  const list = sortTopics(topics);
  $("topicList").replaceChildren(...list.map(t => {
    const li = el("li");
    const used = groups.filter(g => g.topicId === t.id).length;
    li.append(el("span", null, topicLabel(t)), el("small", "muted", used ? ` · ${used} nhóm` : ""));
    [["edit", "Sửa"], ["del", "Xoá"]].forEach(([kind, label]) => {
      const b = el("button", `btn btn-link ${kind}`, label);
      b.type = "button";
      b.setAttribute("aria-label", `${label} ${topicLabel(t)}`);
      b.addEventListener("click", () => kind === "edit" ? editTopic(t) : removeTopic(t, used));
      li.append(b);
    });
    return li;
  }));
  if (!list.length) $("topicList").replaceChildren(el("li", "muted", "Chưa có đề tài."));
}

function editTopic(t = null) {
  editingTopic = t;
  const f = $("topicForm");
  f.order.value = t?.order ?? "";
  f.name.value = t?.name || "";
  $("topicSave").textContent = t ? "Lưu" : "Thêm";
  $("topicCancel").hidden = !t;
  $("topicErr").textContent = "";
  f.name.focus();
}

async function submitTopic(e) {
  e.preventDefault();
  const f = $("topicForm");
  const name = f.name.value.trim().replace(/\s+/g, " ");
  const orderText = f.order.value.trim();
  const order = orderText ? Number(orderText) : null;
  if (!name) return ($("topicErr").textContent = "Nhập tên đề tài.");
  if (order !== null && !(Number.isInteger(order) && order >= 0 && order <= 999)) return ($("topicErr").textContent = "Số đề tài là số nguyên 0–999.");
  if (order !== null && topics.some(t => t.id !== editingTopic?.id && t.order === order)) return ($("topicErr").textContent = `Đã có đề tài số ${order}.`);
  try {
    await replaceDocuments([{ path: `topics/${editingTopic?.id || newId()}`, data: { name, order } }]);
    editTopic(null);
  } catch (err) { $("topicErr").textContent = `Không lưu được: ${err.code || err.message}`; }
}

async function removeTopic(t, used) {
  const ok = await confirmDialog({
    title: "Xoá đề tài",
    message: used ? `${used} nhóm đang chọn “${t.name}” sẽ thành chưa chọn đề tài.` : `Xoá “${t.name}”?`,
    confirmLabel: "Xoá", danger: true
  });
  if (!ok) return;
  try {
    // Bỏ đề tài khỏi các nhóm đang chọn trong cùng một lượt ghi
    await replaceDocuments([
      { path: `topics/${t.id}`, data: null },
      ...groups.filter(g => g.topicId === t.id).map(g => ({ path: `groups/${g.id}`, data: groupDoc(g, { ...groupData(g), topicId: null }) })),
    ]);
  } catch (err) { $("topicErr").textContent = `Không xoá được: ${err.code || err.message}`; }
}

// --- Nhập từ Sheet ---
function buildImport(text) {
  if (!students.length || students.some(x => !keyCache.has(x.id))) throw new Error("Đang tải danh sách sinh viên, thử lại sau giây lát.");
  return planGroupImport({ text, students, keyOf: email => keyCache.get(email), groups, topics, newId });
}

function renderImport() {
  const { plan, newTopics, moved } = importPlan;
  const box = $("groupImportResult");
  const items = plan.map(p => {
    const div = el("div", "group-import-item");
    const head = el("p");
    head.append(el("b", null, p.name), " ", el("span", p.existing ? "chip chip-muted" : "chip", p.existing ? "cập nhật" : "mới"));
    const t = newTopics.find(x => x.id === p.topicId) || topicOf(p.topicId);
    div.append(head, el("p", "muted", t ? topicLabel(t) + (newTopics.includes(t) ? " (đề tài mới)" : "") : "Chưa có đề tài"));
    const names = [...Object.values(p.members).map(m => m.name), ...Object.values(p.pending).map(x => `${x.name} (chờ)`)];
    div.append(el("p", null, `${names.length} người: ${names.join(", ")}`));
    p.notes.forEach(n => div.append(el("p", "group-import-note", n)));
    return div;
  });
  const waiting = plan.reduce((n, p) => n + Object.keys(p.pending).length, 0);
  const matched = plan.reduce((n, p) => n + Object.keys(p.members).length, 0);
  const summary = el("p", "group-import-sum",
    `${plan.length} nhóm · ${matched} sinh viên khớp · ${waiting} người chưa vào hệ thống (giữ chỗ)` +
    (newTopics.length ? ` · ${newTopics.length} đề tài mới` : "") + (moved.length ? ` · sửa ${moved.length} nhóm cũ` : ""));
  box.replaceChildren(summary, ...items);
  $("groupImportApply").disabled = false;
  $("groupImportApply").textContent = `Nhập ${plan.length} nhóm`;
}

$("groupImportPreview").addEventListener("click", () => {
  $("groupImportErr").textContent = "";
  $("groupImportApply").disabled = true;
  try { importPlan = buildImport($("groupImportText").value); renderImport(); }
  catch (err) { importPlan = null; $("groupImportResult").replaceChildren(); $("groupImportErr").textContent = err.message; }
});
$("groupImportText").addEventListener("input", () => { importPlan = null; $("groupImportApply").disabled = true; });

$("groupImportApply").addEventListener("click", async () => {
  if (!importPlan) return;
  const { plan, newTopics, moved } = importPlan;
  $("groupImportApply").disabled = true;
  try {
    await replaceDocuments([
      ...newTopics.map(t => ({ path: `topics/${t.id}`, data: { name: t.name, order: t.order } })),
      ...moved.map(m => ({ path: `groups/${m.group.id}`, data: groupDoc(m.group, m.data) })),
      ...plan.map(p => ({ path: `groups/${p.id}`, data: groupDoc(p.existing, p) })),
    ]);
    importPlan = null;
    $("groupImportText").value = "";
    $("groupImportResult").replaceChildren();
    $("groupImportDialog").close();
  } catch (err) {
    $("groupImportErr").textContent = `Không nhập được: ${err.code || err.message}`;
    $("groupImportApply").disabled = false;
  }
});

$("groupAdd").addEventListener("click", () => openForm());
$("groupSearch").addEventListener("input", render);
$("groupForm").addEventListener("submit", submitGroup);
$("groupForm").addEventListener("input", () => { $("groupFormErr").textContent = ""; });
$("groupTopicsBtn").addEventListener("click", () => { editTopic(null); renderTopics(); $("topicDialog").showModal(); });
$("topicForm").addEventListener("submit", submitTopic);
$("topicCancel").addEventListener("click", () => editTopic(null));
$("groupImportBtn").addEventListener("click", () => { $("groupImportErr").textContent = ""; $("groupImportDialog").showModal(); $("groupImportText").focus(); });
["groupDialog", "topicDialog", "groupImportDialog"].forEach(id => wireDialog($(id)));

// context: { setBadge }
export function startGroups(context = {}) {
  ctx = context;
  let gen = 0;
  const fail = err => { $("groupErr").textContent = `Không tải được nhóm: ${err.code || err.message}`; };
  const stops = [
    watchCollection("groups", list => { groups = list; render(); }, fail),
    watchCollection("topics", list => { topics = list.map(t => ({ ...t, order: t.order ?? null })); render(); }, fail),
    watchCollection("students", list => {
      students = list;
      const my = ++gen;
      refreshKeys().then(() => { if (my === gen) render(); }, fail);
    }, fail),
  ];
  return () => stops.forEach(stop => stop());
}
