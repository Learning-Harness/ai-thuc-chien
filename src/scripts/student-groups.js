// Thẻ Nhóm trên /lich: xem nhóm của mình, tạo nhóm, vào nhóm còn chỗ (hoặc nhóm giữ chỗ theo MSSV), rời nhóm, đổi tên/đề tài.
// Mỗi thao tác chỉ gửi phần thay đổi của chính sinh viên; server/rules.js kiểm tra sĩ số và một người một nhóm.
import { watchCollection, mergeGroup, createGroup, deleteDocument, readDocument } from "../lib/firebase.js";
import { confirmDialog } from "../components/dialog.js";
import { GROUP_MAX, GROUP_MIN, memberKey, groupMembers, groupPending, groupSize, normalize, cleanStudentId, topicLabel, sortTopics } from "../lib/groups.js";

const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
const btn = (label, cls, onClick) => { const b = el("button", `btn ${cls}`, label); b.type = "button"; b.addEventListener("click", onClick); return b; };

let me = null, myKey = "", groups = [], topics = [], mode = "view", busy = false;

const topicOf = id => topics.find(t => t.id === id);
// Giá trị thành viên phải trùng đúng doc students của mình (rules so sánh), nên đọc lại doc ngay trước khi ghi
const myMember = async () => {
  const s = await readDocument(`students/${me.email}`);
  return { name: s?.name, studentId: s?.studentId || null };
};
const mySid = () => cleanStudentId(me.studentId);

function showErr(e) {
  console.error(e);
  $("groupCardErr").textContent = e.code === "permission-denied"
    ? "Không thực hiện được: nhóm có thể đã đủ người hoặc bạn đã ở nhóm khác. Tải lại trang để xem mới nhất."
    : `Có lỗi: ${e.code || e.message}`;
}

async function run(task) {
  if (busy) return;
  busy = true;
  $("groupCardErr").textContent = "";
  try { await task(); mode = "view"; } catch (e) { showErr(e); } finally { busy = false; render(); }
}

function topicSelect(value) {
  const select = el("select");
  select.name = "topicId";
  select.append(new Option("Chưa chọn đề tài", ""), ...sortTopics(topics).map(t => new Option(topicLabel(t), t.id)));
  select.value = value || "";
  return select;
}

// Form tạo nhóm hoặc sửa nhóm của mình
function groupForm(group) {
  const form = el("form");
  form.noValidate = true;
  const nameLabel = el("label", "fld", "Tên nhóm");
  const name = Object.assign(el("input"), { name: "name", maxLength: 60, autocomplete: "off", value: group?.name || "" });
  nameLabel.append(name);
  const topicLabelEl = el("label", "fld", "Đề tài");
  topicLabelEl.append(topicSelect(group?.topicId));
  const actions = el("div", "group-actions");
  const save = el("button", "btn btn-primary", group ? "Lưu" : "Tạo nhóm");
  save.type = "submit";
  actions.append(save, btn("Huỷ", "btn-ghost", () => { mode = "view"; render(); }));
  form.append(nameLabel, topicLabelEl, actions);
  form.addEventListener("submit", e => {
    e.preventDefault();
    const value = name.value.trim().replace(/\s+/g, " ");
    if (!value) { $("groupCardErr").textContent = "Nhập tên nhóm."; name.focus(); return; }
    if (groups.some(g => g.id !== group?.id && normalize(g.name) === normalize(value))) { $("groupCardErr").textContent = "Đã có nhóm trùng tên."; name.focus(); return; }
    const topicId = form.topicId.value || null;
    run(() => group
      ? mergeGroup(group.id, { name: value, topicId })
      : myMember().then(m => createGroup(crypto.randomUUID(), { name: value, topicId, members: { [myKey]: m } })));
  });
  queueMicrotask(() => name.focus());
  return form;
}

function join(g) {
  const sid = mySid();
  const reserved = sid && g.pending?.[sid];
  run(async () => mergeGroup(g.id, { members: { [myKey]: await myMember() }, ...(reserved ? { pending: { [sid]: null } } : {}) }));
}

async function leave(g) {
  const last = groupMembers(g).length === 1 && !groupPending(g).length;
  const ok = await confirmDialog({
    title: "Rời nhóm",
    message: last ? `Bạn là thành viên cuối cùng, nhóm ${g.name} sẽ bị xoá.` : `Rời nhóm ${g.name}?`,
    confirmLabel: "Rời nhóm", danger: true
  });
  if (ok) run(() => last ? deleteDocument(`groups/${g.id}`) : mergeGroup(g.id, { members: { [myKey]: null } }));
}

function groupLine(g, extra) {
  const div = el("div"), title = el("p");
  const topic = topicOf(g.topicId);
  title.append(el("b", null, g.name), ` · ${groupSize(g)}/${GROUP_MAX}`);
  div.append(title, el("p", "muted", topic ? topicLabel(topic) : "Chưa chọn đề tài"));
  if (extra) div.append(extra);
  return div;
}

// Dữ liệu mới về khi đang gõ trong form: giữ nguyên form, vẽ lại khi đóng form
const refresh = () => { if (mode === "view") render(); };

function render() {
  const card = $("groupCard");
  if (!me || !myKey) { card.hidden = true; return; }
  card.hidden = false;
  const body = $("groupBody");
  const mine = groups.find(g => g.members?.[myKey]);
  if (mine) {
    $("groupCardTitle").textContent = mine.name;
    if (mode === "edit") return body.replaceChildren(groupForm(mine));
    const topic = topicOf(mine.topicId);
    const list = el("ul", "group-list");
    groupMembers(mine).forEach(m => list.append(el("li", null, m.key === myKey ? `${m.name} (bạn)` : m.name)));
    groupPending(mine).forEach(p => list.append(el("li", "muted", `${p.name} · chưa đăng nhập`)));
    const actions = el("div", "group-actions");
    actions.append(btn("Đổi tên / đề tài", "btn-ghost btn-sm", () => { mode = "edit"; render(); }), btn("Rời nhóm", "btn-ghost btn-sm", () => leave(mine)));
    body.replaceChildren(el("p", null, topic ? topicLabel(topic) : "Nhóm chưa chọn đề tài."), list, actions);
    return;
  }
  $("groupCardTitle").textContent = "Bạn chưa có nhóm";
  if (mode === "create") return body.replaceChildren(groupForm(null));
  const sid = mySid();
  const sorted = [...groups].sort((a, b) => a.name.localeCompare(b.name, "vi", { numeric: true }));
  const reservedFor = sorted.filter(g => sid && g.pending?.[sid]);
  const nodes = [];
  reservedFor.forEach(g => {
    const box = el("div", "group-mine");
    box.append(el("p", null, `Bạn có tên trong nhóm ${g.name} (đăng ký trên Sheet).`), btn("Vào nhóm này", "btn-primary btn-sm", () => join(g)));
    nodes.push(box);
  });
  nodes.push(el("p", "muted", `Mỗi nhóm ${GROUP_MIN}–${GROUP_MAX} người. Vào một nhóm còn chỗ hoặc tạo nhóm mới.`));
  const list = el("ul", "group-list");
  sorted.forEach(g => {
    const li = el("li");
    const names = [...groupMembers(g).map(m => m.name), ...groupPending(g).map(p => p.name)].join(", ");
    li.append(groupLine(g, el("p", "muted", names)));
    const reserved = sid && g.pending?.[sid];
    if (reserved || groupSize(g) < GROUP_MAX) li.append(btn("Vào nhóm", "btn-ghost btn-sm", () => join(g)));
    else li.append(el("span", "chip chip-muted", "Đủ người"));
    list.append(li);
  });
  if (sorted.length) nodes.push(list);
  const actions = el("div", "group-actions");
  actions.append(btn("Tạo nhóm mới", "btn-primary btn-sm", () => { mode = "create"; render(); }));
  nodes.push(actions);
  body.replaceChildren(...nodes);
}

// student: { email, name, studentId } của sinh viên đang đăng nhập (đã có trong danh sách)
export function startStudentGroups(student) {
  me = student;
  myKey = "";
  mode = "view";
  groups = [];
  topics = [];
  let stopped = false;
  memberKey(me.email).then(key => { if (!stopped) { myKey = key; render(); } }, showErr);
  const stops = [
    watchCollection("groups", list => { groups = list; refresh(); }, showErr),
    watchCollection("topics", list => { topics = list.map(t => ({ ...t, order: t.order ?? null })); refresh(); }, showErr),
  ];
  return () => { stopped = true; stops.forEach(stop => stop()); me = null; $("groupCard").hidden = true; };
}
