// Mục Nhóm (chỉ admin): danh sách nhóm thực hành, đề tài cố định, nhập nhóm từ Google Sheet.
// Dữ liệu và quyền: xem src/lib/groups.js và server/rules.js (groups, topics).
// Admin ghi đè cả document nhóm (replaceDocuments) để bỏ được thành viên; sinh viên chỉ gộp phần của mình.
import { watchCollection, watchDocument, writeDocuments, replaceDocuments, deleteDocument, reviewClassRequest } from "../lib/firebase.js";
import { confirmDialog, wireDialog } from "../components/dialog.js";
import { CLASSES } from "./course.js";
import { timeWindowFields } from "../components/time-window.js";
import { DEFAULT_WINDOW, windowOf, windowSummary } from "../lib/deadlines.js";
import { downloadXlsx } from "../lib/xlsx.js";
import {
  GROUP_MAX, GROUP_MIN, memberKey, groupMembers, groupPending, groupSize, groupLeader, groupClass, DEFAULT_GROUP_CLASS, normalize, cleanStudentId,
  topicLabel, sortTopics, groupData, planGroupImport
} from "../lib/groups.js";

const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
const newId = () => crypto.randomUUID();

let groups = [], topics = [], students = [];
// Cấu hình nhóm ở schedule/config: groupCreation (false = khoá sinh viên tạo nhóm ngay), groupWindow (giờ mở / hết hạn),
// groupLimits[lớp] (số nhóm tối đa)
let creationOpen = true, groupLimits = {}, groupWindow = DEFAULT_WINDOW;
const groupWindowFields = timeWindowFields("group", $("groupConfigForm").creation);
$("groupWindowFields").replaceWith(groupWindowFields.node);
let classTab = ""; // lọc bảng nhóm theo lớp: "" = tất cả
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
  renderClassTabs();
  const list = sortedGroups().filter(g => (!classTab || groupClass(g) === classTab) && (!query || groupText(g).includes(query)));
  $("groupRows").replaceChildren(...list.map((g, i) => {
    const tr = document.createElement("tr");
    tr.append(el("td", "mono", String(i + 1)), el("td", "group-name", g.name));
    const clsCell = el("td");
    clsCell.append(el("span", `chip cls-chip cls-${groupClass(g)}`, CLASSES[groupClass(g)].short));
    tr.append(clsCell);
    const topic = topicOf(g.topicId);
    tr.append(topic ? el("td", null, topicLabel(topic)) : el("td", "muted", "Chưa chọn"));
    const lead = groupLeader(g);
    const leadCell = el("td", lead ? "group-lead" : "muted");
    if (lead) { leadCell.append(el("span", "lead-star", "★"), " ", g.members[lead].name); } else leadCell.textContent = "Chưa có";
    tr.append(leadCell);
    // Mỗi người một dòng: tên (trưởng nhóm có ★, đứng đầu), lớp của sinh viên (bấm để đổi lớp nhanh), MSSV thẳng cột
    const who = el("td", "group-members");
    const ul = el("ul", "gm-list");
    const row = (cls, name, sid, tag) => {
      const li = el("li", `gm-row ${cls}`.trim());
      const nameEl = el("span", "gm-name", name);
      li.append(nameEl, tag || el("span"), el("span", sid ? "gm-sid" : "gm-sid is-empty", sid || "—"));
      ul.append(li);
      return { li, nameEl };
    };
    groupMembers(g).sort((a, b) => (b.key === lead) - (a.key === lead)).forEach(m => {
      const s = byKey.get(m.key), isLead = m.key === lead;
      const { li, nameEl } = row(isLead ? "is-lead" : "", s?.name || m.name, s?.studentId || m.studentId, s ? classButton(s, g) : null);
      if (isLead) { nameEl.prepend(el("span", "lead-star", "★ ")); li.title = "Trưởng nhóm"; }
      if (!s) { li.classList.add("is-gone"); li.title = "Sinh viên này không còn trong danh sách"; }
    });
    groupPending(g).forEach(p => {
      const { li } = row("is-wait", p.name, p.studentId.startsWith("_") ? "" : p.studentId, el("span", "gm-tag gm-wait", "chưa vào hệ thống"));
      li.title = "Có trong Sheet đăng ký nhưng chưa có trong danh sách sinh viên";
    });
    who.append(ul);
    tr.append(who);
    const n = groupSize(g);
    const size = el("td");
    size.append(el("span", n < GROUP_MIN ? "chip chip-warn" : "chip", `${n}/${GROUP_MAX}`));
    tr.append(size);
    const act = el("td", "cell-act");
    [["edit", "Sửa"], ["cls", "Đổi lớp"], ["del", "Xoá"]].forEach(([kind, label]) => {
      const b = el("button", `btn btn-link ${kind}`, label);
      b.type = "button";
      b.setAttribute("aria-label", `${label} nhóm ${g.name}`);
      b.addEventListener("click", () => kind === "edit" ? openForm(g) : kind === "cls" ? moveGroupClass(g) : removeGroup(g));
      act.append(b);
    });
    tr.append(act);
    return tr;
  }));
  if (!list.length) {
    const tr = document.createElement("tr");
    const td = el("td", "muted", query ? "Không có nhóm khớp tìm kiếm." : "Chưa có nhóm. Bấm “Nhập từ Sheet” hoặc “Thêm nhóm”.");
    td.colSpan = 8;
    tr.append(td);
    $("groupRows").replaceChildren(tr);
  }
  const grouped = new Set(groups.flatMap(g => groupMembers(g).map(m => m.key)));
  const free = students.filter(s => !grouped.has(keyCache.get(s.id))).sort((a, b) => (a.name || "").localeCompare(b.name || "", "vi"));
  const waiting = groups.reduce((n, g) => n + groupPending(g).length, 0);
  const perClass = Object.entries(CLASSES).map(([id, c]) => {
    const n = groups.filter(g => groupClass(g) === id).length, limit = groupLimits[id];
    return `${c.short} ${n}${limit ? `/${limit}` : ""}`;
  }).join(" · ");
  $("groupSummary").textContent = `${groups.length} nhóm (${perClass}) · ${grouped.size} sinh viên có nhóm · ${free.length} chưa có nhóm` + (waiting ? ` · ${waiting} người chưa vào hệ thống` : "")
    + (creationOpen ? ` · tạo nhóm: ${windowSummary(groupWindow)}` : " · đang khoá sinh viên tạo nhóm");
  renderStudents();
  ctx.setBadge?.("nhom", String(groups.length));
  renderTopics();
}

// Tab lọc bảng nhóm theo lớp (kèm số nhóm, và giới hạn nếu có)
function renderClassTabs() {
  const tabs = [["", "Tất cả", groups.length], ...Object.entries(CLASSES).map(([id, c]) => [id, c.short, groups.filter(g => groupClass(g) === id).length, groupLimits[id]])];
  $("groupClassTabs").replaceChildren(...tabs.map(([id, label, n, limit]) => {
    const b = el("button", "seg-btn", label);
    b.type = "button";
    b.setAttribute("aria-pressed", String(id === classTab));
    b.append(" ", el("span", "seg-n", limit ? `${n}/${limit}` : String(n)));
    b.addEventListener("click", () => { classTab = id; render(); });
    return b;
  }));
}
// Lớp đa số của các thành viên (nhóm mới nhập từ Sheet); không xác định được thì lớp mặc định
function majorityClass(members) {
  const count = {};
  Object.keys(members || {}).forEach(k => { const c = byKey.get(k)?.classId; if (CLASSES[c]) count[c] = (count[c] || 0) + 1; });
  return Object.entries(count).sort((a, b) => b[1] - a[1])[0]?.[0] || DEFAULT_GROUP_CLASS;
}
$("groupClassSelect").replaceChildren(...Object.entries(CLASSES).map(([id, c]) => new Option(c.name, id)));
$("groupClassSelect").addEventListener("change", () => renderPick());

// --- Thêm / sửa nhóm ---
// Ô đề tài gõ tự do: khớp tên đề tài có sẵn (hoặc dạng "Đề tài 1: …") thì dùng lại, chưa có thì tạo mới khi lưu.
// Admin được để nhiều nhóm chung một đề tài (dữ liệu nhập từ Sheet vẫn vậy), chỉ hiện cảnh báo.
const cleanTopic = v => String(v || "").trim().replace(/\s+/g, " ");
const findTopic = text => { const q = normalize(text); return q ? topics.find(t => normalize(t.name) === q || normalize(topicLabel(t)) === q) || null : null; };

function renderTopicHint() {
  const text = cleanTopic($("groupTopicInput").value);
  const found = findTopic(text);
  const others = found ? groups.filter(g => g.id !== editing?.id && g.topicId === found.id) : [];
  const hint = $("groupTopicHint");
  hint.textContent = !text ? "Để trống nếu nhóm chưa chọn đề tài."
    : found ? `Dùng đề tài có sẵn: ${topicLabel(found)}${others.length ? ` · nhóm ${others.map(g => g.name).join(", ")} cũng đang dùng` : ""}`
    : "Đề tài mới, sẽ được thêm vào danh sách đề tài khi lưu.";
  hint.classList.toggle("warn", others.length > 0);
  // Gợi ý: các đề tài khớp chữ đang gõ (đề tài chưa nhóm nào dùng đứng trước)
  const q = normalize(text);
  const used = id => groups.some(g => g.id !== editing?.id && g.topicId === id);
  const shown = found ? [] : sortTopics(topics).filter(t => !q || normalize(topicLabel(t)).includes(q))
    .sort((a, b) => Number(used(a.id)) - Number(used(b.id))).slice(0, 6);
  $("groupTopicSuggest").replaceChildren(...shown.map(t => {
    const b = el("button", "topic-chip", topicLabel(t));
    b.type = "button";
    if (used(t.id)) b.classList.add("is-used");
    b.addEventListener("click", () => { $("groupTopicInput").value = t.name; renderTopicHint(); $("groupTopicInput").focus(); });
    return b;
  }));
}
function setTopicInput(topicId) {
  $("groupTopicInput").value = topicOf(topicId)?.name || "";
  renderTopicHint();
}
$("groupTopicInput").addEventListener("input", renderTopicHint);
$("groupTopicInput").addEventListener("keydown", e => { if (e.key === "Enter") e.preventDefault(); });

// Trưởng nhóm của bản nháp: giữ người đang chọn nếu còn trong nhóm, không thì người được thêm đầu tiên
const fixLeader = () => { if (!draft.members[draft.leader]) draft.leader = Object.keys(draft.members)[0] || null; };

function renderDraft() {
  fixLeader();
  const items = [
    ...Object.entries(draft.members).map(([key, m]) => ({ kind: "members", id: key, text: [m.name, m.studentId, classShort(byKey.get(key))].filter(Boolean).join(" · ") })),
    ...Object.entries(draft.pending).map(([sid, p]) => ({ kind: "pending", id: sid, text: `${p.name}${sid.startsWith("_") ? "" : ` · ${sid}`} · chưa vào hệ thống` })),
  ].sort((a, b) => Number(b.id === draft.leader) - Number(a.id === draft.leader));
  $("groupMemberList").replaceChildren(...items.map(item => {
    const lead = item.kind === "members" && item.id === draft.leader;
    const li = el("li", item.kind === "pending" ? "muted" : lead ? "is-lead" : null);
    li.append(el("span", null, item.text));
    if (lead) li.append(el("span", "chip lead-chip", "★ Trưởng nhóm"));
    else if (item.kind === "members") {
      const swap = el("button", "btn btn-link", "Làm trưởng nhóm");
      swap.type = "button";
      swap.setAttribute("aria-label", `Đặt ${item.text} làm trưởng nhóm`);
      swap.addEventListener("click", () => { draft.leader = item.id; renderDraft(); });
      li.append(swap);
    }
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
    if (s.classId !== $("groupClassSelect").value) text.append(el("small", "warn", ` · khác lớp với nhóm`));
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

// Nạp nhóm g (hoặc nhóm trống) vào bản nháp của dialog
function loadDraft(g) {
  editing = g;
  draft = {
    members: Object.fromEntries(g ? groupMembers(g).map(({ key, name, studentId }) => [key, { name, studentId }]) : []),
    pending: Object.fromEntries(g ? groupPending(g).map(({ studentId, name }) => [studentId, { name }]) : []),
    leader: g ? groupLeader(g) : null,
  };
  const f = $("groupForm");
  f.name.value = g?.name || "";
  $("groupClassSelect").value = g ? groupClass(g) : classTab || DEFAULT_GROUP_CLASS;
  setTopicInput(g?.topicId);
  $("groupMemberSearch").value = "";
  renderDraft();
}

// mode: "new" (tạo nhóm), "existing" (thêm sinh viên vào nhóm có sẵn), "edit" (nút Sửa trên một dòng)
let formMode = "new";
function setMode(mode, g = null) {
  formMode = mode;
  $("groupMode").hidden = mode === "edit";
  $("groupMode").querySelectorAll(".seg-btn").forEach(b => b.setAttribute("aria-checked", String(b.dataset.mode === mode)));
  $("groupPickField").hidden = mode !== "existing";
  $("groupNameField").hidden = mode === "existing";
  $("groupClassField").hidden = mode === "existing";
  $("groupTopicField").hidden = mode === "existing";
  $("groupFormTitle").textContent = mode === "edit" ? "Sửa nhóm" : "Thêm nhóm";
  $("groupFormSave").textContent = mode === "existing" ? "Thêm vào nhóm" : mode === "new" ? "Tạo nhóm" : "Lưu";
  $("groupFormErr").textContent = "";
  if (mode === "existing") {
    const list = sortedGroups();
    $("groupPickSelect").replaceChildren(new Option(list.length ? "Chọn nhóm" : "Chưa có nhóm nào", ""),
      ...list.map(x => new Option(`${x.name} · ${CLASSES[groupClass(x)].short} · ${groupSize(x)}/${GROUP_MAX}${groupLeader(x) ? ` · trưởng nhóm ${x.members[groupLeader(x)].name}` : ""}`, x.id)));
    $("groupPickSelect").value = g?.id || "";
    loadDraft(g);
  } else loadDraft(mode === "edit" ? g : null);
}

function openForm(g = null) {
  $("groupForm").reset();
  setMode(g ? "edit" : "new", g);
  $("groupDialog").showModal();
  (g ? $("groupForm").name : $("groupForm").name).focus();
}

$("groupMode").addEventListener("click", e => {
  const b = e.target.closest(".seg-btn");
  if (b && b.dataset.mode !== formMode) setMode(b.dataset.mode);
});
$("groupPickSelect").addEventListener("change", () => { loadDraft(groups.find(g => g.id === $("groupPickSelect").value) || null); $("groupFormErr").textContent = ""; });

$("groupMemberSearch").addEventListener("input", renderPick);
// Enter trong ô tìm: thêm người đầu danh sách, không gửi form
$("groupMemberSearch").addEventListener("keydown", e => {
  if (e.key !== "Enter") return;
  e.preventDefault();
  $("groupMemberResults").querySelector("button")?.click();
});

// Trưởng nhóm: lấy theo fields.leader nếu có; không có thì giữ của nhóm cũ, nhóm mới thì người đầu tiên.
// Trưởng nhóm không còn trong nhóm thì chuyển cho thành viên đầu tiên còn lại.
const groupDoc = (base, fields) => {
  const wanted = "leader" in fields && fields.leader !== undefined ? fields.leader : base ? base.leader : null;
  const leader = wanted && fields.members[wanted] ? wanted : Object.keys(fields.members)[0] || null;
  // Yêu cầu xin vào nhóm còn chờ duyệt: giữ lại, trừ người đã là thành viên
  const requests = Object.fromEntries(Object.entries(fields.requests ?? base?.requests ?? {}).filter(([k, v]) => v && !fields.members[k]));
  const classId = CLASSES[fields.classId] ? fields.classId : base ? groupClass(base) : DEFAULT_GROUP_CLASS;
  return { name: fields.name, topicId: fields.topicId || null, classId, members: fields.members, pending: fields.pending, leader, requests, createdAt: base?.createdAt || new Date() };
};

async function submitGroup(e) {
  e.preventDefault();
  const f = $("groupForm");
  const name = f.name.value.trim().replace(/\s+/g, " ");
  const fail = msg => { $("groupFormErr").textContent = msg; };
  if (formMode === "existing" && !editing) { $("groupPickSelect").focus(); return fail("Chọn nhóm để thêm sinh viên."); }
  if (!name) { f.name.focus(); return fail("Nhập tên nhóm."); }
  if (Object.keys(draft.members).length + Object.keys(draft.pending).length > GROUP_MAX) return fail(`Nhóm tối đa ${GROUP_MAX} người.`);
  if (groups.some(g => g.id !== editing?.id && normalize(g.name) === normalize(name))) return fail("Đã có nhóm trùng tên.");
  $("groupFormSave").disabled = true;
  try {
    // Thành viên chuyển từ nhóm khác: bỏ khỏi nhóm cũ trong cùng một lượt ghi
    const keys = Object.keys(draft.members);
    const moved = groups.filter(g => g.id !== editing?.id && keys.some(k => g.members?.[k]))
      .map(g => { const data = groupData(g); keys.forEach(k => delete data.members[k]); return { path: `groups/${g.id}`, data: groupDoc(g, data) }; });
    // Đề tài: dùng lại đề tài khớp tên, chưa có thì tạo mới trong cùng lượt ghi
    const topicText = cleanTopic(f.topic.value);
    const found = findTopic(topicText);
    const newTopic = topicText && !found ? { id: newId(), name: topicText } : null;
    const topicId = found?.id || newTopic?.id || null;
    await replaceDocuments([
      ...(newTopic ? [{ path: `topics/${newTopic.id}`, data: { name: newTopic.name, order: null } }] : []),
      ...moved,
      { path: `groups/${editing?.id || newId()}`, data: groupDoc(editing, { name, topicId, classId: formMode === "existing" ? groupClass(editing) : $("groupClassSelect").value, members: draft.members, pending: draft.pending, leader: draft.leader }) },
    ]);
    $("groupDialog").close();
  } catch (err) { fail(`Không lưu được: ${err.code || err.message}`); }
  finally { $("groupFormSave").disabled = false; }
}

// Chuyển nhóm sang lớp kia (hai lớp), có xác nhận; báo số thành viên đang thuộc lớp khác với lớp mới
async function moveGroupClass(g) {
  const from = groupClass(g);
  const to = Object.keys(CLASSES).find(id => id !== from);
  if (!to) return;
  const members = groupMembers(g);
  const otherClass = members.filter(m => byKey.get(m.key)?.classId !== to).length;
  const ok = await confirmDialog({
    title: "Đổi lớp cho nhóm",
    message: `Chuyển nhóm ${g.name} từ lớp ${CLASSES[from].short} sang lớp ${CLASSES[to].short}?`
      + (otherClass ? ` Nhóm có ${otherClass}/${members.length} thành viên không học lớp ${CLASSES[to].short}; họ vẫn ở trong nhóm.` : ""),
    confirmLabel: `Chuyển sang ${CLASSES[to].short}`,
  });
  if (!ok) return;
  try { await replaceDocuments([{ path: `groups/${g.id}`, data: groupDoc(g, { ...groupData(g), classId: to }) }]); $("groupErr").textContent = ""; }
  catch (err) { $("groupErr").textContent = `Không đổi lớp được: ${err.code || err.message}`; }
}

// Xếp mọi nhóm vào lớp mà đa số thành viên đang học (vd. sau khi chia lại lớp theo kỳ; nhóm cũ chưa ghi lớp đều tính là Modern AI).
// Hoà hoặc chưa có thành viên trong hệ thống thì giữ lớp đang có. Chỉ ghi các nhóm đổi lớp.
function planGroupClasses() {
  return groups.map(g => {
    const count = {};
    groupMembers(g).forEach(m => { const c = byKey.get(m.key)?.classId; if (CLASSES[c]) count[c] = (count[c] || 0) + 1; });
    const ranked = Object.entries(count).sort((a, b) => b[1] - a[1]);
    const from = groupClass(g);
    const to = !ranked.length || (ranked[1] && ranked[1][1] === ranked[0][1]) ? from : ranked[0][0];
    const off = groupMembers(g).filter(m => byKey.get(m.key)?.classId !== to).length;
    return { g, from, to, off };
  }).filter(p => p.to !== p.from);
}

async function arrangeGroupClasses() {
  const plan = planGroupClasses();
  const mixed = plan.filter(p => p.off);
  const ok = await confirmDialog({
    title: "Xếp nhóm theo lớp?",
    message: plan.length
      ? `Mỗi nhóm vào lớp mà đa số thành viên đang học. ${plan.length} nhóm sẽ đổi lớp: `
        + plan.map(p => `${p.g.name} (${CLASSES[p.from].short} → ${CLASSES[p.to].short})`).join("; ") + "."
        + (mixed.length ? ` ${mixed.length} nhóm trong số đó còn thành viên học lớp kia; họ vẫn ở trong nhóm.` : "")
      : "Mọi nhóm đã ở đúng lớp của đa số thành viên.",
    confirmLabel: plan.length ? `Xếp lại ${plan.length} nhóm` : "Đóng",
  });
  if (!ok || !plan.length) return;
  $("groupArrange").disabled = true;
  try {
    await replaceDocuments(plan.map(p => ({ path: `groups/${p.g.id}`, data: groupDoc(p.g, { ...groupData(p.g), classId: p.to }) })));
    $("groupErr").textContent = "";
  } catch (err) { $("groupErr").textContent = `Không xếp lớp được: ${err.code || err.message}`; }
  finally { $("groupArrange").disabled = false; }
}
$("groupArrange").addEventListener("click", arrangeGroupClasses);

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
      ...plan.map(p => ({ path: `groups/${p.id}`, data: groupDoc(p.existing, p.existing ? p : { ...p, classId: majorityClass(p.members) }) })),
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
// --- Sinh viên theo tình trạng nhóm ---
let gsTab = "free", atgStudent = null;
const groupOfStudent = s => groupOfKey(keyCache.get(s.id));

function renderStudents() {
  const withGroup = students.map(s => ({ s, g: groupOfStudent(s) }));
  const free = withGroup.filter(x => !x.g), grouped = withGroup.filter(x => x.g);
  $("gsFreeN").textContent = free.length;
  $("gsGroupedN").textContent = grouped.length;
  $("gsAllN").textContent = withGroup.length;
  $("gsFreeN").parentElement.classList.toggle("is-warn", free.length > 0);
  document.querySelectorAll("#gsTabs .seg-btn").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.tab === gsTab)));
  const q = normalize($("gsSearch").value);
  const list = (gsTab === "free" ? free : gsTab === "grouped" ? grouped : withGroup)
    .filter(({ s }) => !q || normalize(`${s.name} ${s.studentId} ${s.id}`).includes(q))
    .sort((a, b) => (a.s.name || "").localeCompare(b.s.name || "", "vi"));
  $("gsRows").replaceChildren(...list.map(({ s, g }, i) => {
    const tr = el("tr");
    const who = el("td");
    who.append(el("b", null, s.name || s.id), el("div", "muted gs-mail", s.id));
    const groupCell = el("td");
    if (g) {
      const lead = groupLeader(g) === keyCache.get(s.id);
      groupCell.append(el("span", "chip chip-muted", lead ? `★ ${g.name}` : g.name));
      if (lead) groupCell.firstChild.title = "Trưởng nhóm";
      // Lớp của sinh viên khác lớp của nhóm (vd. vừa được duyệt đổi lớp): nhắc admin chuyển nhóm
      if (CLASSES[s.classId] && groupClass(g) !== s.classId) groupCell.append(" ", el("span", "chip chip-warn", `nhóm lớp ${CLASSES[groupClass(g)].short}`));
    } else groupCell.append(el("span", "chip chip-warn", "Chưa có nhóm"));
    const act = el("td", "cell-act");
    const b = el("button", g ? "btn btn-ghost btn-sm" : "btn btn-primary btn-sm", g ? "Chuyển nhóm" : "Thêm vào nhóm");
    b.type = "button";
    b.setAttribute("aria-label", `${g ? "Chuyển nhóm cho" : "Thêm vào nhóm:"} ${s.name || s.id}`);
    b.addEventListener("click", () => openAddToGroup(s));
    act.append(b);
    tr.append(el("td", "mono", String(i + 1)), who, el("td", "mono", s.studentId || "—"), el("td", null, classShort(s) || "—"), groupCell, act);
    return tr;
  }));
  if (!list.length) {
    const tr = el("tr"), td = el("td", "muted", q ? "Không có sinh viên khớp tìm kiếm." : gsTab === "free" ? "Mọi sinh viên đều đã có nhóm." : "Chưa có sinh viên.");
    td.colSpan = 6;
    tr.append(td);
    $("gsRows").replaceChildren(tr);
  }
}

// Dialog: chọn nhóm cho một sinh viên. Nhóm đầy không chọn được; nhóm hiện tại của bạn đó không có trong danh sách.
function openAddToGroup(s) {
  atgStudent = s;
  const current = groupOfStudent(s);
  $("atgTitle").textContent = current ? "Chuyển nhóm" : "Thêm vào nhóm";
  $("atgSave").textContent = current ? "Chuyển sang nhóm này" : "Thêm vào nhóm";
  const who = $("atgWho");
  who.replaceChildren(el("b", null, s.name || s.id), el("span", "muted", [s.studentId, classShort(s), s.id].filter(Boolean).join(" · ")));
  $("atgNote").textContent = current ? `Đang ở “${current.name}”. Chuyển nhóm sẽ bỏ bạn này khỏi nhóm cũ.` : "";
  // Nhóm cùng lớp với sinh viên lên trước; khác lớp ghi rõ
  const options = sortedGroups().filter(g => g.id !== current?.id)
    .sort((a, b) => Number(groupClass(b) === s.classId) - Number(groupClass(a) === s.classId)).map(g => {
    const n = groupSize(g), lead = groupLeader(g);
    const o = new Option(`${g.name} · ${CLASSES[groupClass(g)].short}${groupClass(g) !== s.classId ? " (khác lớp)" : ""} · ${n}/${GROUP_MAX}${lead ? ` · trưởng nhóm ${g.members[lead].name}` : ""}${n >= GROUP_MAX ? " · đủ người" : ""}`, g.id);
    o.disabled = n >= GROUP_MAX;
    return o;
  });
  $("atgGroup").replaceChildren(new Option(options.length ? "Chọn nhóm" : "Chưa có nhóm nào", ""), ...options);
  $("atgGroup").value = "";
  $("atgErr").textContent = "";
  $("addToGroupDialog").showModal();
}

$("atgForm").addEventListener("submit", async e => {
  e.preventDefault();
  const s = atgStudent, target = groups.find(g => g.id === $("atgGroup").value);
  if (!s) return;
  if (!target) { $("atgErr").textContent = "Chọn nhóm."; return; }
  if (groupSize(target) >= GROUP_MAX) { $("atgErr").textContent = `Nhóm ${target.name} đã đủ ${GROUP_MAX} người.`; return; }
  const key = keyCache.get(s.id);
  const current = groupOfStudent(s);
  const data = groupData(target);
  data.members[key] = { name: s.name || s.id, studentId: s.studentId || null };
  if (s.studentId) delete data.pending[cleanStudentId(s.studentId)]; // người này đang được giữ chỗ theo MSSV thì bỏ chỗ giữ
  delete data.requests[key]; // đang xin vào nhóm này thì yêu cầu coi như đã duyệt
  const ops = [{ path: `groups/${target.id}`, data: groupDoc(target, data) }];
  if (current) { const old = groupData(current); delete old.members[key]; ops.push({ path: `groups/${current.id}`, data: groupDoc(current, old) }); }
  $("atgSave").disabled = true;
  try { await replaceDocuments(ops); $("addToGroupDialog").close(); }
  catch (err) { $("atgErr").textContent = `Không lưu được: ${err.code || err.message}`; }
  finally { $("atgSave").disabled = false; }
});
$("gsTabs").addEventListener("click", e => { const b = e.target.closest(".seg-btn"); if (b) { gsTab = b.dataset.tab; renderStudents(); } });
$("gsSearch").addEventListener("input", renderStudents);
wireDialog($("addToGroupDialog"));

// --- Cấu hình: bật / tắt sinh viên tạo nhóm, số nhóm tối đa từng lớp (server/rules.js chặn thật; admin luôn tạo được) ---
function openGroupConfig() {
  const f = $("groupConfigForm");
  f.creation.checked = creationOpen;
  groupWindowFields.set(groupWindow);
  $("groupConfigLimits").replaceChildren(...Object.entries(CLASSES).map(([id, c]) => {
    const n = groups.filter(g => groupClass(g) === id).length;
    const row = el("label", "cfg-limit");
    const input = Object.assign(el("input"), { name: `limit-${id}`, type: "number", min: 1, max: 500, step: 1, placeholder: "Không giới hạn", value: groupLimits[id] ?? "" });
    input.inputMode = "numeric";
    const text = el("span", "cfg-limit-text");
    text.append(el("b", null, c.name), el("small", null, `Hiện có ${n} nhóm`));
    row.append(text, input);
    return row;
  }));
  $("groupConfigErr").textContent = "";
  $("groupConfigDialog").showModal();
}
$("groupConfigBtn").addEventListener("click", openGroupConfig);
$("groupConfigForm").addEventListener("submit", async e => {
  e.preventDefault();
  const f = $("groupConfigForm");
  const win = groupWindowFields.read();
  if (win.error) { $("groupConfigErr").textContent = win.error; return; }
  const limits = {};
  for (const id of Object.keys(CLASSES)) {
    const raw = f[`limit-${id}`].value.trim();
    if (!raw) { limits[id] = null; continue; }
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1 || n > 500) { $("groupConfigErr").textContent = `Số nhóm tối đa của ${CLASSES[id].short}: nhập số nguyên từ 1 đến 500, hoặc để trống.`; return; }
    limits[id] = n;
  }
  $("groupConfigSave").disabled = true;
  try {
    // merge: chỉ đổi cấu hình nhóm, giữ Zalo và buổi học của schedule/config
    await writeDocuments([{ path: "schedule/config", data: { groupCreation: f.creation.checked, groupWindow: win, groupLimits: limits } }]);
    $("groupConfigDialog").close();
  } catch (error) { $("groupConfigErr").textContent = `Không lưu được: ${error.code || error.message}`; }
  finally { $("groupConfigSave").disabled = false; }
});
wireDialog($("groupConfigDialog"));

// ---------- Đổi lớp nhanh một sinh viên (bấm nhãn lớp trong ô Thành viên) ----------

// Nhãn lớp của sinh viên; khác lớp của nhóm thì có viền cảnh báo. Chưa xếp lớp thì đề nghị vào lớp của nhóm.
function classButton(s, g) {
  const cls = CLASSES[s.classId] ? s.classId : "";
  const b = el("button", `chip cls-chip gm-cls ${cls ? `cls-${cls}` : "cls-none"}${cls && cls !== groupClass(g) ? " is-off" : ""}`, cls ? CLASSES[cls].short : "Chưa xếp lớp");
  b.type = "button";
  b.title = cls && cls !== groupClass(g) ? "Học khác lớp với nhóm · bấm để đổi lớp" : "Bấm để đổi lớp";
  b.setAttribute("aria-label", `Đổi lớp cho ${s.name || s.id} (đang ở ${cls ? CLASSES[cls].short : "chưa xếp lớp"})`);
  b.addEventListener("click", () => quickMoveClass(s, g, b));
  return b;
}

async function quickMoveClass(s, g, button) {
  const from = CLASSES[s.classId] ? s.classId : "";
  const to = from ? Object.keys(CLASSES).find(id => id !== from) : groupClass(g);
  const who = `${s.name || s.id}${s.studentId ? ` (${s.studentId})` : ""}`;
  const notes = [];
  if (to !== groupClass(g)) notes.push(`Nhóm ${g.name} thuộc lớp ${CLASSES[groupClass(g)].short}, sau khi đổi bạn này sẽ học khác lớp với nhóm.`);
  // Yêu cầu đổi lớp đang chờ sang đúng lớp này thì duyệt luôn (như bấm Duyệt ở mục Đổi lớp); sang lớp khác thì để nguyên
  const request = s.classRequest?.status === "pending" ? s.classRequest : null;
  const approves = request?.to === to;
  if (approves) notes.push("Yêu cầu đổi lớp đang chờ của bạn này sẽ được duyệt luôn.");
  else if (request) notes.push(`Bạn này đang có yêu cầu đổi sang lớp ${CLASSES[request.to]?.short || request.to} chờ duyệt ở mục Đổi lớp (không bị thay đổi).`);
  const ok = await confirmDialog({
    title: `Đổi sang lớp ${CLASSES[to].short}?`,
    message: `${who} sẽ chuyển ${from ? `từ lớp ${CLASSES[from].name} ` : ""}sang lớp ${CLASSES[to].name}.${notes.length ? " " + notes.join(" ") : ""}`,
    confirmLabel: `Đổi sang ${CLASSES[to].short}`,
  });
  if (!ok) return;
  button.disabled = true;
  try {
    if (approves) await reviewClassRequest(s.id, request, true, ctx.email || "");
    else await writeDocuments([{ path: `students/${s.id}`, data: { classId: to } }]);
    $("groupErr").textContent = "";
  } catch (err) {
    $("groupErr").textContent = `Không đổi được lớp: ${err.code === "permission-denied" ? "không có quyền." : err.code || err.message}`;
    button.disabled = false;
  }
}

// ---------- Xuất Excel: một file, mỗi lớp một trang (bố cục theo mẫu Book1: gộp ô theo nhóm, tô xen kẽ, dòng tổng) ----------

const EXPORT_COLS = [
  ["#", 5.5], ["Tên nhóm", 22], ["Đề tài", 45], ["STT", 6.5], ["Họ và tên", 30], ["MSSV", 13], ["Vai trò", 18], ["Sĩ số", 9],
];
const pad2 = n => String(n).padStart(2, "0");
const todayParts = () => { const d = new Date(); return [pad2(d.getDate()), pad2(d.getMonth() + 1), d.getFullYear()]; };

// Thành viên của nhóm theo thứ tự xuất: trưởng nhóm, các thành viên, rồi người giữ chỗ chưa vào hệ thống
function exportPeople(g) {
  const lead = groupLeader(g);
  const members = groupMembers(g).sort((a, b) => (b.key === lead) - (a.key === lead)).map(m => {
    const s = byKey.get(m.key);
    return { name: s?.name || m.name, studentId: s?.studentId || m.studentId || "", role: m.key === lead ? "★ Trưởng nhóm" : "Thành viên", lead: m.key === lead };
  });
  const pending = groupPending(g).map(p => ({ name: p.name, studentId: p.studentId.startsWith("_") ? "" : p.studentId, role: "Chưa vào hệ thống" }));
  return [...members, ...pending];
}

function groupSheet(classId) {
  const c = CLASSES[classId], width = EXPORT_COLS.length, last = "H";
  const list = sortedGroups().filter(g => groupClass(g) === classId);
  const blank = s => Array.from({ length: width }, () => ({ s }));
  const rows = [], merges = [`A1:${last}1`, `A2:${last}2`];
  const [dd, mm, yyyy] = todayParts();
  rows.push({ height: 34, cells: [{ v: `DANH SÁCH NHÓM – LỚP ${c.short.toUpperCase()}`, s: "title" }, ...blank("title").slice(1)] });
  rows.push({ height: 20, cells: [{ v: `${c.name} · AI Thực Chiến FA26 · xuất ngày ${dd}/${mm}/${yyyy}`, s: "sub" }] });
  rows.push({ cells: [] });
  const statsRow = rows.length + 1; // hàng nhãn thống kê; hàng sau là số
  rows.push({ height: 20, cells: [null, { v: "Số nhóm", s: "statHead" }, { v: "Tổng sinh viên", s: "statHead" }, { v: "Sĩ số TB/nhóm", s: "statHead" }] });
  rows.push({ height: 24, cells: [] }); // điền sau khi biết vùng dữ liệu
  const headRow = rows.length + 1;
  rows.push({ height: 24, cells: EXPORT_COLS.map(([label]) => ({ v: label, s: "head" })) });
  const first = rows.length + 1;
  let people = 0;
  list.forEach((g, i) => {
    const alt = i % 2 ? "Alt" : "", st = k => k + alt;
    const topic = topicOf(g.topicId);
    const ppl = exportPeople(g);
    const span = Math.max(ppl.length, 1), start = rows.length + 1, end = start + span - 1;
    people += ppl.length;
    for (let j = 0; j < span; j++) {
      const p = ppl[j];
      const top = j === 0;
      rows.push({ height: 20, cells: [
        { v: top ? i + 1 : null, s: st("center") },
        { v: top ? g.name : null, s: st("group") },
        { v: top ? (topic ? topicLabel(topic) : "Chưa chọn") : null, s: st("wrap") },
        { v: p ? j + 1 : null, s: st("center") },
        { v: p?.name, s: st(p?.lead ? "bold" : "text") },
        { v: p?.studentId, s: st("center") },
        { v: p?.role, s: st(p?.lead ? "lead" : "center") },
        top ? { f: `COUNTA(E${start}:E${end})`, v: ppl.length, s: st("boldCenter") } : { s: st("boldCenter") },
      ] });
    }
    if (span > 1) ["A", "B", "C", "H"].forEach(col => merges.push(`${col}${start}:${col}${end}`));
  });
  const lastData = Math.max(rows.length, first);
  if (!list.length) rows.push({ height: 20, cells: [{ v: "Lớp chưa có nhóm.", s: "text" }, ...blank("text").slice(1)] });
  rows[statsRow] = { height: 24, cells: [null,
    { f: `COUNTA(B${first}:B${lastData})`, v: list.length, s: "statValue" },
    { f: `COUNTA(E${first}:E${lastData})`, v: people, s: "statValue" },
    { f: `IFERROR(C${statsRow + 1}/B${statsRow + 1},0)`, v: list.length ? Math.round(people / list.length * 10) / 10 : 0, s: "statDecimal" },
  ] };
  const totalRow = rows.length + 1;
  rows.push({ height: 24, cells: [{ v: "TỔNG CỘNG", s: "total" }, ...blank("total").slice(1, width - 1), { f: `SUM(H${first}:H${lastData})`, v: people, s: "total" }] });
  merges.push(`A${totalRow}:G${totalRow}`);
  return { name: c.short, grid: { widths: EXPORT_COLS.map(([, w]) => w), rows, merges, freeze: headRow } };
}

function exportGroups() {
  const [dd, mm, yyyy] = todayParts();
  downloadXlsx(`Danh sách nhóm - AI Thực Chiến FA26 (${dd}-${mm}-${yyyy})`, Object.keys(CLASSES).map(groupSheet));
}
$("groupXlsx").addEventListener("click", exportGroups);

export function startGroups(context = {}) {
  ctx = context;
  let gen = 0;
  const fail = err => { $("groupErr").textContent = `Không tải được nhóm: ${err.code || err.message}`; };
  const stops = [
    watchCollection("groups", list => { groups = list; render(); }, fail),
    watchCollection("topics", list => { topics = list.map(t => ({ ...t, order: t.order ?? null })); render(); }, fail),
    watchDocument("schedule/config", cfg => {
      creationOpen = cfg?.groupCreation !== false;
      groupWindow = windowOf(cfg, "groupWindow");
      groupLimits = Object.fromEntries(Object.keys(CLASSES).map(id => { const v = cfg?.groupLimits?.[id]; return [id, Number.isInteger(v) && v >= 1 ? v : null]; }));
      render();
    }, fail),
    watchCollection("students", list => {
      students = list;
      const my = ++gen;
      refreshKeys().then(() => { if (my === gen) render(); }, fail);
    }, fail),
  ];
  return () => stops.forEach(stop => stop());
}
