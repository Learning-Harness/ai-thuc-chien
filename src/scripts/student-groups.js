// Tab Nhóm trên /lich. Có nhóm: xem thành viên (biết trưởng nhóm = người tạo), đổi tên / đề tài, rời nhóm;
// trưởng nhóm thêm bạn và duyệt / từ chối yêu cầu xin vào nhóm.
// Chưa có nhóm: xin vào một nhóm còn chỗ (chờ trưởng nhóm duyệt), hoặc tạo nhóm (tên, đề tài, 4–6 người tìm theo tên / MSSV / email).
// Mỗi thao tác chỉ gửi phần thay đổi; server/rules.js kiểm tra sĩ số, một người một nhóm, tên nhóm và đề tài không trùng.
import { watchCollection, watchDocument, mergeGroup, createGroup, createTopic, deleteDocument, readDocument, searchStudents, getVotingState } from "../lib/firebase.js";
import { confirmDialog, wireDialog } from "../components/dialog.js";
import { CLASSES } from "./course.js";
import { DEFAULT_WINDOW, windowOf, windowState, windowMessage, deadlineBadge, onWindowTick } from "../lib/deadlines.js";
import { GROUP_MAX, GROUP_MIN, memberKey, groupMembers, groupPending, groupRequests, groupSize, groupLeader, groupClass, normalize, cleanStudentId, topicLabel } from "../lib/groups.js";

const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
const btn = (label, cls, onClick) => { const b = el("button", `btn ${cls}`, label); b.type = "button"; b.addEventListener("click", onClick); return b; };
const cleanText = s => String(s || "").trim().replace(/\s+/g, " ");
const userError = message => Object.assign(new Error(message), { user: true });

let me = null, myKey = "", groups = [], topics = [], busy = false, uid = 0, loaded = false, filter = "", myGroupVoteCount = null;
let dialog = null; // { kind: "create" | "edit" | "add", dlg, err } đang mở
// Nhóm chia theo lớp: sinh viên thấy, xin vào, tạo nhóm của lớp mình. Cấu hình admin ở schedule/config:
// groupCreation (false = khoá tạo nhóm ngay), groupWindow (giờ mở / hết hạn), groupLimits[lớp] (số nhóm tối đa của lớp).
// server/rules.js chặn thật.
let creationOpen = true, classLimit = null, groupWindow = DEFAULT_WINDOW;
const windowShut = () => windowState(groupWindow) !== "open";
const myClass = () => (CLASSES[me?.classId] ? me.classId : "");
const classGroups = () => groups.filter(g => groupClass(g) === myClass());
const limitReached = () => classLimit !== null && classGroups().length >= classLimit;
// Lý do không tạo được nhóm (ngoài khung giờ): [nhãn nút, câu báo] hoặc null
function blockedReason() {
  if (!myClass()) return ["Chưa được xếp lớp", "Bạn chưa được xếp lớp nên chưa tạo nhóm được."];
  if (!creationOpen) return ["Đang khoá tạo nhóm", "Ban tổ chức đang tạm khoá tạo nhóm. Bạn vẫn xin vào nhóm còn chỗ được."];
  if (limitReached()) return ["Đã đạt số nhóm tối đa", "Lớp đã đạt số nhóm tối đa. Hãy xin vào một nhóm còn chỗ bên dưới."];
  return null;
}

const myGroup = () => groups.find(g => g.members?.[myKey]);
const topicOf = id => topics.find(t => t.id === id);
const groupWithName = (name, exceptId) => groups.find(g => g.id !== exceptId && normalize(g.name) === normalize(name));
const groupWithTopic = (topicId, exceptId) => groups.find(g => g.id !== exceptId && g.topicId === topicId);
const topicNamed = name => topics.find(t => normalize(t.name) === normalize(name));
// Giá trị thành viên phải trùng đúng doc students của mình (rules so sánh), nên đọc lại doc ngay trước khi ghi
const myMember = async () => {
  const s = await readDocument(`students/${me.email}`);
  return { name: s?.name, studentId: s?.studentId || null };
};
const mySid = () => cleanStudentId(me.studentId);

// Lỗi hiện trong dialog đang mở, không có dialog thì hiện dưới đầu trang
const setErr = text => { (dialog?.err || $("groupCardErr")).textContent = text; };
function showErr(e, denied) {
  if (!e.user) console.error(e);
  setErr(e.user ? e.message
    : e.code === "permission-denied" ? denied || "Không thực hiện được: nhóm có thể đã đủ người hoặc bạn đã ở nhóm khác. Tải lại trang để xem mới nhất."
    : `Có lỗi: ${e.code || e.message}`);
}

// Lỗi thì giữ nguyên dialog (không mất bạn đã chọn), thành công thì đóng dialog
async function run(task, { denied, button } = {}) {
  if (busy) return;
  busy = true;
  setErr("");
  if (button) button.disabled = true;
  try { await task(); dialog?.dlg.close(); render(); }
  catch (e) { showErr(e, denied); }
  finally { busy = false; if (button) button.disabled = false; }
}

// Đề tài gõ tự do: trùng tên đề tài có sẵn (chưa nhóm nào chọn) thì dùng lại, chưa có thì tạo mới
async function resolveTopic(text, group) {
  const name = cleanText(text);
  if (!name) throw userError("Nhập tên đề tài.");
  const current = topicOf(group?.topicId);
  if (current && normalize(current.name) === normalize(name)) return current.id;
  const found = topicNamed(name);
  if (found) {
    const other = groupWithTopic(found.id, group?.id);
    if (other) throw userError(`Đề tài “${found.name}” đã có nhóm ${other.name} chọn.`);
    return found.id;
  }
  const id = crypto.randomUUID();
  try { await createTopic(id, name); }
  catch (e) { throw e.code === "permission-denied" ? userError("Đề tài này vừa được tạo. Bấm lại để dùng đề tài đó.") : e; }
  return id;
}

// Ô nhập có gợi ý dưới ô: kiểm tra trùng ngay khi gõ
function field(label, input, hint, cls = "") {
  const wrap = el("label", `fld ${cls}`.trim(), label);
  wrap.append(input, hint);
  return wrap;
}
// Ô nhập nhiều dòng (tên nhóm, đề tài dài vẫn đọc được hết); Enter không xuống dòng vì giá trị là một dòng
function textInput(name, value, max, rows) {
  const box = Object.assign(el("textarea"), { name, value: value || "", maxLength: max, rows, spellcheck: false });
  box.setAttribute("autocomplete", "off");
  box.addEventListener("keydown", e => { if (e.key === "Enter") e.preventDefault(); });
  return box;
}
function setHint(hint, text, bad = false) {
  hint.textContent = text;
  hint.classList.toggle("is-bad", bad);
  hint.previousElementSibling?.setAttribute("aria-invalid", String(bad));
}

// Ô tên nhóm + ô đề tài (dùng cho tạo nhóm và đổi tên / đề tài)
function nameTopicFields(group) {
  const name = textInput("name", group?.name, 60, 2);
  name.placeholder = "Ví dụ: Nhóm Harness 01";
  const nameHint = el("small", "gp-hint");
  const checkName = () => {
    const other = cleanText(name.value) && groupWithName(name.value, group?.id);
    setHint(nameHint, other ? `Đã có nhóm tên “${other.name}”.` : "", !!other);
  };
  name.addEventListener("input", checkName);

  const topic = textInput("topic", topicOf(group?.topicId)?.name, 200, 4);
  topic.placeholder = "Gõ tên đề tài của nhóm, hoặc chọn một đề tài gợi ý bên dưới";
  const topicHint = el("small", "gp-hint");
  // Gợi ý: các đề tài chưa nhóm nào chọn, khớp với chữ đang gõ (thay cho datalist, vì ô đề tài là textarea)
  const suggest = el("div", "gp-suggest");
  const renderSuggest = () => {
    const q = normalize(topic.value);
    const free = topics.filter(t => !groupWithTopic(t.id, group?.id));
    const exact = free.some(t => normalize(t.name) === q);
    const shown = exact ? [] : free.filter(t => !q || normalize(t.name).includes(q) || normalize(topicLabel(t)).includes(q)).slice(0, 6);
    suggest.replaceChildren(...(shown.length ? [el("span", "gp-suggest-k", "Gợi ý")] : []), ...shown.map(t => {
      const b = el("button", "gp-suggest-item", topicLabel(t));
      b.type = "button";
      b.addEventListener("click", () => { topic.value = t.name; checkTopic(); topic.focus(); });
      return b;
    }));
  };
  const checkTopic = () => {
    renderSuggest();
    const text = cleanText(topic.value);
    if (!text) return setHint(topicHint, "");
    const found = topicNamed(text), other = found && groupWithTopic(found.id, group?.id);
    if (other) return setHint(topicHint, `Đề tài này đã có nhóm ${other.name} chọn.`, true);
    setHint(topicHint, found ? `Dùng đề tài có sẵn: ${topicLabel(found)}` : "Đề tài mới");
  };
  topic.addEventListener("input", checkTopic);
  checkTopic();
  const topicField = field("Đề tài", topic, topicHint, "gp-topic-fld");
  topicField.append(suggest);

  return {
    nodes: [field("Tên nhóm", name, nameHint, "gp-name-fld"), topicField],
    name, topic,
    // Kiểm tra trước khi gửi; trả về tên nhóm đã chuẩn hoá
    check() {
      const value = cleanText(name.value);
      if (!value) { name.focus(); throw userError("Nhập tên nhóm."); }
      const other = groupWithName(value, group?.id);
      if (other) { name.focus(); throw userError(`Đã có nhóm tên “${other.name}”.`); }
      if (!cleanText(topic.value)) { topic.focus(); throw userError("Nhập tên đề tài."); }
      return value;
    },
  };
}

// Ô tìm bạn kiểu GitHub: gõ tên, MSSV hoặc email → chọn từ danh sách gợi ý → thành chip, bấm × để bỏ.
// taken(key): người đã có trong nhóm; limit: số người còn thêm được.
// rows: hiện người đã chọn thành danh sách (avatar, tên, MSSV) thay cho chip; fixed: các dòng cố định ở đầu (vd. chính mình,
// trưởng nhóm); minTotal: số người tối thiểu, chỗ còn thiếu hiện thành dòng nét đứt.
// classId: chỉ chọn được bạn cùng lớp này (nhóm chia theo lớp); bạn khác lớp vẫn hiện nhưng mờ, ghi "khác lớp".
function memberPicker({ taken, limit, onChange, rows = false, fixed = [], minTotal = 0, classId = "" }) {
  const picked = new Map(); // key → kết quả tìm
  const listId = `gpResults${++uid}`, inputId = `gpSearch${uid}`;
  const wrap = el("div", rows ? "gp gp-rows" : "gp");
  const chips = el("ul", rows ? "gp-people" : "gp-chips");
  chips.setAttribute("aria-label", "Bạn đã chọn");
  const box = el("div", "gp-box");
  const input = Object.assign(el("input"), { id: inputId, type: "search", autocomplete: "off", spellcheck: false });
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-controls", listId);
  input.setAttribute("aria-expanded", "false");
  const list = el("ul", "gp-results");
  list.id = listId;
  list.setAttribute("role", "listbox");
  list.hidden = true;
  box.append(input, list);
  const label = el("label", "gp-label", "Thêm bạn cùng nhóm");
  label.htmlFor = inputId;
  // Dạng danh sách: ô tìm ở trên (kết quả hiện nổi như dropdown), người đã chọn ở dưới
  wrap.append(label, ...(rows ? [box, chips] : [chips, box]));

  let results = [], active = -1, seq = 0, timer = 0;
  const full = () => picked.size >= limit;
  const otherClass = r => !!classId && r.classId !== classId;
  const selectable = r => !r.group && !otherClass(r) && !taken(r.key) && !picked.has(r.key);
  const classShort = id => CLASSES[id]?.short || "";

  function close() { list.hidden = true; input.setAttribute("aria-expanded", "false"); input.removeAttribute("aria-activedescendant"); active = -1; }
  function setActive(i) {
    active = i;
    [...list.children].forEach((li, j) => li.setAttribute("aria-selected", String(j === i)));
    const li = list.children[i];
    if (li?.id) { input.setAttribute("aria-activedescendant", li.id); li.scrollIntoView({ block: "nearest" }); }
  }
  function show(items) {
    list.replaceChildren(...items);
    list.hidden = false;
    input.setAttribute("aria-expanded", "true");
  }
  function renderResults() {
    if (!results.length) return show([el("li", "gp-empty", "Không tìm thấy sinh viên khớp.")]);
    show(results.map((r, i) => {
      const li = el("li");
      li.id = `${listId}-${i}`;
      li.setAttribute("role", "option");
      const ok = selectable(r);
      li.setAttribute("aria-disabled", String(!ok));
      const top = el("span", "gp-name", r.member.name);
      top.append(el("small", null, [r.member.studentId, classShort(r.classId)].filter(Boolean).map(x => ` · ${x}`).join("")));
      const note = r.group ? ` · đã có nhóm (${r.group})` : otherClass(r) ? ` · khác lớp (${classShort(r.classId) || "chưa xếp lớp"})` : taken(r.key) ? " · đã trong nhóm" : picked.has(r.key) ? " · đã chọn" : "";
      li.append(top, el("small", null, r.email + note));
      li.addEventListener("mousedown", e => e.preventDefault()); // giữ focus ở ô tìm
      li.addEventListener("click", () => pick(r));
      return li;
    }));
    setActive(results.findIndex(selectable));
  }
  async function search() {
    const q = input.value.trim();
    const mine = ++seq;
    if (q.length < 2) { results = []; return close(); }
    show([el("li", "gp-empty", "Đang tìm…")]);
    try {
      const found = await searchStudents(q);
      if (mine !== seq) return; // đã gõ tiếp, bỏ kết quả cũ
      results = found;
      renderResults();
    } catch (e) {
      if (mine !== seq) return;
      console.error(e);
      show([el("li", "gp-empty", `Không tìm được: ${e.code || e.message}`)]);
    }
  }
  function pick(r) {
    if (!r || !selectable(r) || full()) return;
    picked.set(r.key, r);
    input.value = "";
    results = [];
    close();
    renderChips();
    input.focus();
  }
  // Một dòng thành viên trong danh sách: avatar, tên, dòng phụ, rồi nhãn hoặc nút bỏ
  function personRow(name, sub, extra) {
    const li = el("li", "gp-person");
    const text = el("span", "gp-person-text");
    text.append(el("b", null, name), el("small", null, sub));
    li.append(avatar(name), text);
    if (extra) li.append(extra);
    return li;
  }
  function renderRows() {
    const items = fixed.map(f => personRow(f.name, f.sub, el("span", "badge-lead", f.badge)));
    picked.forEach(r => {
      const x = el("button", "gp-remove", "×");
      x.type = "button";
      x.setAttribute("aria-label", `Bỏ ${r.member.name}`);
      x.addEventListener("click", () => { picked.delete(r.key); renderChips(); input.focus(); });
      items.push(personRow(r.member.name, [r.member.studentId, CLASSES[r.classId]?.short].filter(Boolean).join(" · ") || r.email, x));
    });
    const missing = minTotal - fixed.length - picked.size;
    for (let i = 0; i < missing; i++) items.push(el("li", "gp-person gp-slot", i === 0 ? `Cần thêm ${missing} bạn nữa` : ""));
    chips.replaceChildren(...items);
  }
  function renderChips() {
    if (rows) { renderRows(); input.disabled = full(); input.placeholder = full() ? `Đã đủ ${GROUP_MAX} người` : "Tìm theo tên, MSSV hoặc email"; onChange?.(); return; }
    chips.replaceChildren(...[...picked.values()].map(r => {
      const li = el("li", "gp-chip", r.member.name);
      if (r.member.studentId) li.append(el("small", null, ` · ${r.member.studentId}`));
      const x = el("button", null, "×");
      x.type = "button";
      x.setAttribute("aria-label", `Bỏ ${r.member.name}`);
      x.addEventListener("click", () => { picked.delete(r.key); renderChips(); input.focus(); });
      li.append(x);
      return li;
    }));
    input.disabled = full();
    input.placeholder = full() ? `Đã đủ ${GROUP_MAX} người` : "Tìm theo tên, MSSV hoặc email";
    onChange?.();
  }

  input.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(search, 200); });
  input.addEventListener("keydown", e => {
    const open = !list.hidden && results.length;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (!open) return;
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      for (let i = active + step, n = 0; n < results.length; i += step, n++) {
        const j = (i + results.length) % results.length;
        if (selectable(results[j])) { setActive(j); break; }
      }
    } else if (e.key === "Enter") {
      e.preventDefault(); // không gửi form khi đang chọn bạn
      if (open) pick(results[active]);
    } else if (e.key === "Escape" && !list.hidden) {
      e.preventDefault();
      close();
    }
  });
  input.addEventListener("blur", close);
  renderChips();
  return { node: wrap, picked: () => [...picked.values()], focus: () => input.focus() };
}

const memberEntries = list => Object.fromEntries(list.map(r => [r.key, r.member]));
const initialOf = name => (String(name || "").trim().split(/\s+/).pop() || "?").charAt(0).toUpperCase();
const avatar = name => el("span", "avatar", initialOf(name));
const leaderName = g => { const key = groupLeader(g); return key ? g.members[key].name : ""; };
// Người quản lý nhóm (thêm bạn, duyệt yêu cầu): trưởng nhóm (khớp canManage ở server/rules.js)
const canManage = g => !!g.members?.[myKey] && groupLeader(g) === myKey;
const groupOfKey = (key, exceptId) => groups.find(g => g.id !== exceptId && g.members?.[key]);

// Mở dialog (khung .modal): tiêu đề, nút Đóng, nội dung, dòng lỗi. Đóng là gỡ khỏi trang.
function openDialog(kind, title, lead, build, extraClass = "") {
  dialog?.dlg.close();
  const dlg = el("dialog", `modal gp-dialog ${extraClass}`.trim());
  const head = el("div", "modal-head");
  const h = el("h2", null, title);
  h.id = `gpDlg${++uid}`;
  dlg.setAttribute("aria-labelledby", h.id);
  const close = el("button", "btn btn-ghost btn-sm gp-close", "Đóng");
  close.type = "button";
  close.dataset.close = "";
  close.setAttribute("aria-label", "Đóng");
  head.append(h, close);
  const err = el("p", "err gp-err");
  err.setAttribute("role", "alert");
  dialog = { kind, dlg, err };
  dlg.append(head);
  if (lead) dlg.append(el("p", "modal-msg", lead));
  dlg.append(build(err));
  wireDialog(dlg);
  dlg.addEventListener("close", () => { if (dialog?.dlg === dlg) dialog = null; dlg.remove(); });
  document.body.append(dlg);
  dlg.showModal();
}

// Thanh nút cuối dialog: dòng lỗi ở trên, Huỷ / nút chính ở dưới. Là con trực tiếp của form để trên điện thoại dính đáy màn hình.
const formActions = (save, err) => {
  const actions = el("div", "modal-actions gp-actions");
  const cancel = el("button", "btn btn-ghost", "Huỷ");
  cancel.type = "button";
  cancel.dataset.close = "";
  actions.append(err, cancel, save);
  return actions;
};

// Thanh sĩ số "4/6"; dưới mức tối thiểu thì màu cảnh báo
function meter(g) {
  const n = groupSize(g);
  const box = el("span", n < GROUP_MIN ? "meter is-low" : "meter");
  const bar = el("span", "meter-bar"), fill = el("i");
  fill.style.width = `${Math.min(100, (n / GROUP_MAX) * 100)}%`;
  bar.append(fill);
  box.append(bar, `${n}/${GROUP_MAX}`);
  box.setAttribute("aria-label", `${n} trên ${GROUP_MAX} người`);
  return box;
}

function setHead(eyebrow, title, sub, actions = []) {
  $("groupCardEyebrow").textContent = eyebrow;
  $("groupCardTitle").textContent = title;
  $("groupCardSub").textContent = sub || "";
  $("groupCardSub").hidden = !sub;
  $("groupHeadActions").replaceChildren(...actions);
}

// Dialog tạo nhóm: bên trái tên nhóm và đề tài, bên phải danh sách thành viên (chính mình là trưởng nhóm + 3–5 bạn)
// Lý do không tạo được nhóm (đạt số nhóm tối đa của lớp, đang khoá tạo nhóm, chưa xếp lớp): không ghi con số
function quotaBadge(message) {
  const box = el("span", "quota is-full");
  box.append(el("span", null, message));
  return box;
}

// Nút tạo nhóm; hết hạn chót hoặc đã đủ số nhóm admin cho phép thì khoá
// (hạn và đồng hồ đếm ngược là nhãn đỏ riêng bên cạnh, deadlineBadge)
function createButton(cls = "btn-primary") {
  const state = windowState(groupWindow), over = state !== "open", blocked = blockedReason();
  const b = el("button", `btn ${cls}`, blocked ? blocked[0] : state === "before" ? "Chưa mở tạo nhóm" : over ? "Đã hết hạn tạo nhóm" : "+ Tạo nhóm mới");
  b.type = "button";
  b.disabled = over || !!blocked;
  b.addEventListener("click", openCreate);
  return b;
}

function openCreate() {
  setErr("");
  if (blockedReason()) { setErr(blockedReason()[1]); render(); return; }
  if (windowShut()) { setErr(windowMessage("tạo nhóm", groupWindow)); render(); return; }
  openDialog("create", "Tạo nhóm mới", `Bạn là trưởng nhóm. Nhóm cần ${GROUP_MIN}–${GROUP_MAX} người; tên nhóm và đề tài không trùng nhóm khác.`, err => {
    const form = el("form", "gp-create");
    form.noValidate = true;
    const fields = nameTopicFields(null);
    const left = el("div", "gp-create-info");
    left.append(el("p", "gp-col-title", "Thông tin nhóm"), fields.nodes[0], fields.nodes[1]);
    const count = el("span", "gp-count");
    let picker = null; // memberPicker gọi onChange ngay khi dựng, lúc đó picker chưa có
    const updateCount = () => {
      const n = (picker?.picked().length || 0) + 1;
      count.textContent = `${n}/${GROUP_MAX}`;
      count.classList.toggle("is-ok", n >= GROUP_MIN);
    };
    picker = memberPicker({
      taken: key => key === myKey, limit: GROUP_MAX - 1, onChange: updateCount, rows: true, minTotal: GROUP_MIN, classId: myClass(),
      fixed: [{ name: me.name || me.email, sub: [me.studentId, "bạn"].filter(Boolean).join(" · "), badge: "★ Trưởng nhóm" }],
    });
    const right = el("div", "gp-create-members");
    const head = el("div", "gp-col-head");
    head.append(el("p", "gp-col-title", "Thành viên"), count);
    right.append(head, picker.node);
    const grid = el("div", "gp-create-grid");
    grid.append(left, el("span", "gp-create-divider"), right);
    const save = el("button", "btn btn-primary", "Tạo nhóm");
    save.type = "submit";
    form.append(grid, formActions(save, err));
    updateCount();
    form.addEventListener("submit", e => {
      e.preventDefault();
      let name;
      try {
        name = fields.check();
        if (picker.picked().length + 1 < GROUP_MIN) { picker.focus(); throw userError(`Nhóm cần ít nhất ${GROUP_MIN} người (tính cả bạn).`); }
      } catch (error) { return showErr(error); }
      run(async () => {
        if (blockedReason()) throw userError(blockedReason()[1]);
        if (windowShut()) throw userError(windowMessage("tạo nhóm", groupWindow));
        const topicId = await resolveTopic(fields.topic.value, null);
        await createGroup(crypto.randomUUID(), { name, topicId, classId: myClass(), leader: myKey, members: { [myKey]: await myMember(), ...memberEntries(picker.picked()) } });
      }, { button: save, denied: "Không tạo được nhóm: có thể một bạn vừa vào nhóm khác, hoặc tên nhóm / đề tài vừa bị nhóm khác dùng. Kiểm tra lại rồi bấm Tạo nhóm." });
    });
    queueMicrotask(() => fields.name.focus());
    return form;
  }, "gp-dialog-wide");
}

// Dialog đổi tên nhóm / đề tài
function openEdit(group) {
  setErr("");
  openDialog("edit", "Đổi tên / đề tài", "", err => {
    const form = el("form");
    form.noValidate = true;
    const fields = nameTopicFields(group);
    const two = el("div", "group-two");
    two.append(fields.nodes[0], fields.nodes[1]);
    const save = el("button", "btn btn-primary", "Lưu");
    save.type = "submit";
    form.append(two, formActions(save, err));
    form.addEventListener("submit", e => {
      e.preventDefault();
      let name;
      try { name = fields.check(); } catch (error) { return showErr(error); }
      run(async () => mergeGroup(group.id, { name, topicId: await resolveTopic(fields.topic.value, group) }),
        { button: save, denied: "Không lưu được: tên nhóm hoặc đề tài vừa bị nhóm khác dùng." });
    });
    queueMicrotask(() => fields.name.focus());
    return form;
  });
}

// Dialog thêm bạn vào nhóm mình (đến khi đủ GROUP_MAX)
function openAdd(group) {
  setErr("");
  const room = GROUP_MAX - groupSize(group);
  openDialog("add", "Thêm thành viên", `“${group.name}” còn ${room} chỗ. Chỉ thêm được bạn chưa có nhóm.`, err => {
    const form = el("form");
    form.noValidate = true;
    const save = el("button", "btn btn-primary", "Thêm vào nhóm");
    save.type = "submit";
    let picker = null;
    picker = memberPicker({ taken: key => !!group.members?.[key], limit: room, classId: groupClass(group), onChange: () => { save.disabled = !picker?.picked().length; } });
    save.disabled = true;
    form.append(picker.node, formActions(save, err));
    form.addEventListener("submit", e => {
      e.preventDefault();
      const list = picker.picked();
      if (!list.length) return;
      run(() => mergeGroup(group.id, { members: memberEntries(list) }),
        { button: save, denied: "Không thêm được: có bạn vừa vào nhóm khác hoặc nhóm đã đủ người." });
    });
    queueMicrotask(() => picker.focus());
    return form;
  });
}

// Xin vào nhóm / huỷ yêu cầu (chỉ ghi yêu cầu của chính mình)
function requestJoin(g) {
  run(async () => mergeGroup(g.id, { requests: { [myKey]: await myMember() } }),
    { denied: "Không gửi được yêu cầu: nhóm có thể vừa đủ người hoặc bạn đã có nhóm." });
}
const cancelRequest = g => run(() => mergeGroup(g.id, { requests: { [myKey]: null } }));
// Trưởng nhóm duyệt: người xin thành thành viên và yêu cầu bị xoá trong cùng một lượt ghi
function approve(g, r) {
  run(() => mergeGroup(g.id, { members: { [r.key]: { name: r.name, studentId: r.studentId ?? null } }, requests: { [r.key]: null } }),
    { denied: `Không duyệt được ${r.name}: bạn này có thể đã vào nhóm khác, vừa đổi thông tin, hoặc nhóm đã đủ người. Hãy từ chối yêu cầu này.` });
}
async function reject(g, r) {
  const ok = await confirmDialog({ title: "Từ chối yêu cầu", message: `Từ chối ${r.name} vào nhóm ${g.name}?`, confirmLabel: "Từ chối", danger: true });
  if (ok) run(() => mergeGroup(g.id, { requests: { [r.key]: null } }));
}

// Vào thẳng nhóm chỉ khi nhóm giữ chỗ cho MSSV của mình (nhập từ Sheet)
function join(g) {
  const sid = mySid();
  const reserved = sid && g.pending?.[sid];
  run(async () => mergeGroup(g.id, { members: { [myKey]: await myMember() }, ...(reserved ? { pending: { [sid]: null } } : {}) }));
}

async function leave(g) {
  const last = groupMembers(g).length === 1 && !groupPending(g).length;
  const left = groupSize(g) - 1;
  // Trưởng nhóm rời thì chuyển cho thành viên vào sớm nhất còn lại. Nhóm không ghi trưởng nhóm (nhập từ Sheet)
  // thì tự chuyển theo thứ tự thành viên, không cần ghi leader.
  const lead = groupLeader(g) === myKey, stored = g.leader === myKey;
  const next = lead ? groupMembers(g).find(m => m.key !== myKey) : null;
  const ok = await confirmDialog({
    title: "Rời nhóm",
    message: last ? `Bạn là thành viên cuối cùng, nhóm ${g.name} sẽ bị xoá.`
      : [`Rời nhóm ${g.name}?`,
        left < GROUP_MIN ? `Nhóm sẽ còn ${left} người, dưới mức tối thiểu ${GROUP_MIN}.` : "",
        next ? `${next.name} sẽ làm trưởng nhóm.` : ""].filter(Boolean).join(" "),
    confirmLabel: "Rời nhóm", danger: true
  });
  if (!ok) return;
  run(() => last ? deleteDocument(`groups/${g.id}`)
    : mergeGroup(g.id, { members: { [myKey]: null }, ...(stored ? { leader: next?.key || null } : {}) }));
}

// Nhóm của mình: thẻ đầu trang (tên, đề tài, sĩ số, trưởng nhóm, trạng thái), lưới thành viên đủ GROUP_MAX ô
// (ô trống là nút thêm bạn với trưởng nhóm), rồi các yêu cầu xin vào nhóm.
function renderMine(g) {
  const topic = topicOf(g.topicId);
  const size = groupSize(g);
  const lead = groupLeader(g);
  const manage = canManage(g);
  setHead("", "", "", []);

  // Thẻ đầu trang
  const hero = el("section", "mine-hero");
  const top = el("div", "mine-hero-top");
  const titles = el("div");
  titles.append(el("p", "eyebrow", `NHÓM CỦA BẠN · ${CLASSES[groupClass(g)].short.toUpperCase()}`), el("h1", "mine-name", g.name));
  const topicLine = el("p", topic ? "mine-topic" : "mine-topic is-none", topic ? topicLabel(topic) : "Chưa chọn đề tài");
  titles.append(topicLine);
  const acts = el("div", "mine-acts");
  acts.append(btn("Đổi tên / đề tài", "btn-ghost btn-sm", () => openEdit(g)), btn("Rời nhóm", "btn-ghost btn-sm mine-leave", () => leave(g)));
  top.append(titles, acts);

  const stats = el("div", "mine-stats");
  const stat = (label, body, cls = "") => { const d = el("div", `mine-stat ${cls}`.trim()); d.append(el("span", "mine-stat-k", label), ...body); return d; };
  // Sĩ số: số lớn + thanh tiến độ, vạch đánh dấu mức tối thiểu
  const bar = el("span", "mine-bar");
  const fill = el("i");
  fill.style.width = `${(size / GROUP_MAX) * 100}%`;
  const tick = el("b", "mine-bar-min");
  tick.style.left = `${(GROUP_MIN / GROUP_MAX) * 100}%`;
  tick.title = `Tối thiểu ${GROUP_MIN} người`;
  bar.append(fill, tick);
  const big = el("span", "mine-stat-v");
  big.append(el("b", null, String(size)), el("small", null, `/${GROUP_MAX} người`));
  const voteCount = el("span", "mine-stat-v");
  voteCount.append(el("b", null, myGroupVoteCount === null ? "—" : String(myGroupVoteCount)), el("small", null, "lượt"));
  const leadBox = el("span", "mine-lead");
  if (lead) leadBox.append(avatar(g.members[lead].name), el("b", null, lead === myKey ? `${g.members[lead].name} (bạn)` : g.members[lead].name));
  else leadBox.append(el("b", null, "Chưa có"));
  const ok = size >= GROUP_MIN;
  const state = el("span", `mine-state ${ok ? "is-ok" : "is-low"}`, ok ? (size >= GROUP_MAX ? "Đã đủ 6 người" : "Đủ người") : `Cần thêm ${GROUP_MIN - size} người`);
  stats.append(
    stat("Sĩ số", [big, bar], "is-size"),
    stat("Tổng lượt bình chọn", [voteCount]),
    stat("Trưởng nhóm", [leadBox]),
    stat("Trạng thái", [state, el("small", "mine-stat-note", ok ? `Tối đa ${GROUP_MAX} người` : `Nhóm cần ít nhất ${GROUP_MIN} người`)]),
  );
  hero.append(top, stats);

  // Lưới thành viên: trưởng nhóm đầu tiên, rồi thành viên, người giữ chỗ, ô trống
  const section = el("section", "mine-section");
  const head = el("div", "mine-section-head");
  head.append(el("h2", null, "Thành viên"), el("span", "mine-count", `${size}/${GROUP_MAX}`));
  const grid = el("ul", "mine-members");
  const memberCard = (name, sub, { me: isMe, leader, pending } = {}) => {
    const li = el("li", `mcard${leader ? " is-lead" : ""}${pending ? " is-pending" : ""}`);
    const av = avatar(name);
    const text = el("div", "mcard-text");
    const nameLine = el("p", "mcard-name");
    nameLine.append(el("span", "mcard-name-text", name));
    if (isMe) nameLine.append(el("span", "mcard-you", "Bạn"));
    const meta = el("p", "mcard-meta");
    meta.append(el("span", "mcard-sub", sub));
    if (leader) meta.append(el("span", "badge-lead mcard-badge", "★ Trưởng nhóm"));
    text.append(nameLine, meta);
    li.append(av, text);
    return li;
  };
  groupMembers(g).sort((a, b) => Number(b.key === lead) - Number(a.key === lead)).forEach(m =>
    grid.append(memberCard(m.name, m.studentId || "Chưa có MSSV", { me: m.key === myKey, leader: m.key === lead })));
  groupPending(g).forEach(p => grid.append(memberCard(p.name, "Chưa đăng nhập · giữ chỗ", { pending: true })));
  // Ô trống: còn thiếu để đủ GROUP_MIN thì tô nổi hơn; trên điện thoại chỉ hiện ô đầu, kèm "còn N chỗ"
  for (let i = size; i < GROUP_MAX; i++) {
    const needed = i < GROUP_MIN;
    const li = el("li", `mcard mcard-empty${needed ? " is-needed" : ""}`);
    const caption = el("small", null, needed ? `Còn thiếu để đủ ${GROUP_MIN} người` : "Không bắt buộc");
    const more = el("small", "mcard-more", `Còn ${GROUP_MAX - size} chỗ${size < GROUP_MIN ? ` · cần thêm ${GROUP_MIN - size}` : ""}`);
    const words = el("span", "mcard-add-text");
    if (manage) {
      const add = btn("", "mcard-add", () => openAdd(g));
      words.append(el("b", null, "Thêm thành viên"), caption, more);
      add.append(el("span", "mcard-plus", "+"), words);
      li.append(add);
    } else {
      words.append(el("b", null, needed ? "Còn thiếu" : "Chỗ trống"), more);
      li.append(el("span", "mcard-slot", ""), words);
      li.firstChild.remove();
      words.classList.add("mcard-slot");
    }
    grid.append(li);
  }
  section.append(head, grid);

  const nodes = [hero, section];
  const requests = groupRequests(g);
  if (requests.length) nodes.push(requestsPanel(g, requests, manage));
  return nodes;
}

// Yêu cầu xin vào nhóm: trưởng nhóm thấy nút Duyệt / Từ chối; thành viên khác chỉ thấy danh sách đang chờ
function requestsPanel(g, requests, manage) {
  const box = el("section", "mine-section mine-requests");
  const head = el("div", "mine-section-head");
  head.append(el("h2", null, "Yêu cầu vào nhóm"), el("span", "mine-count is-hot", String(requests.length)));
  if (!manage) head.append(el("span", "muted mine-req-note", "Chờ trưởng nhóm duyệt"));
  const full = groupSize(g) >= GROUP_MAX;
  const list = el("ul", "mine-members");
  requests.forEach(r => {
    const elsewhere = groupOfKey(r.key, g.id);
    const li = el("li", "mcard rcard");
    const text = el("div", "mcard-text");
    text.append(el("p", "mcard-name", r.name), el("p", "mcard-sub", elsewhere ? `Đã vào nhóm ${elsewhere.name}` : r.studentId || "Chưa có MSSV"));
    li.append(avatar(r.name), text);
    if (manage) {
      const acts = el("div", "rcard-acts");
      const ok = btn("Duyệt", "btn-primary btn-sm", () => approve(g, r));
      ok.disabled = full || !!elsewhere;
      if (full) ok.title = "Nhóm đã đủ người";
      acts.append(ok, btn(elsewhere ? "Xoá" : "Từ chối", "btn-ghost btn-sm", () => reject(g, r)));
      li.append(acts);
    }
    list.append(li);
  });
  box.append(head, list);
  return box;
}

// Thẻ một nhóm còn chỗ: tên, sĩ số, đề tài, trưởng nhóm, thành viên, nút Vào nhóm
function groupCard(g) {
  const card = el("article", "gcard");
  const top = el("div", "gcard-top");
  top.append(el("p", "gcard-name", g.name), meter(g));
  const topic = topicOf(g.topicId);
  card.append(top, el("p", topic ? "gcard-topic" : "gcard-topic is-none", topic ? topicLabel(topic) : "Chưa chọn đề tài"));
  // Thành viên: trưởng nhóm đứng đầu có nhãn; người giữ chỗ (từ Sheet, chưa đăng nhập) mờ hơn
  const lead = groupLeader(g);
  const people = el("ul", "gcard-people");
  groupMembers(g).sort((a, b) => Number(b.key === lead) - Number(a.key === lead)).forEach(m => {
    const li = el("li", m.key === lead ? "is-lead" : null);
    li.append(avatar(m.name), el("span", "gcard-person", m.name));
    if (m.key === lead) li.append(el("span", "badge-lead", "★ Trưởng nhóm"));
    people.append(li);
  });
  groupPending(g).forEach(p => {
    const li = el("li", "is-pending");
    li.append(avatar(p.name), el("span", "gcard-person", p.name), el("small", null, "chưa đăng nhập"));
    people.append(li);
  });
  card.append(people);
  const foot = el("div", "gcard-foot");
  foot.append(el("span", "gcard-room", `Còn ${GROUP_MAX - groupSize(g)} chỗ`));
  if (g.requests?.[myKey]) {
    const wait = el("div", "request-acts");
    wait.append(el("span", "chip-wait", "Đã gửi yêu cầu"), btn("Huỷ", "btn-ghost btn-sm", () => cancelRequest(g)));
    foot.append(wait);
  } else foot.append(btn("Xin vào nhóm", "btn-primary btn-sm", () => requestJoin(g)));
  card.append(foot);
  return card;
}

const groupText = g => normalize([g.name, topicLabel(topicOf(g.topicId)), ...groupMembers(g).map(m => m.name), ...groupPending(g).map(p => p.name)].join(" "));

function openGrid(list) {
  const q = normalize(filter);
  const shown = list.filter(g => !q || groupText(g).includes(q));
  if (shown.length) {
    const grid = el("div", "gp-grid");
    grid.append(...shown.map(groupCard));
    return grid;
  }
  const empty = el("div", "empty");
  empty.append(el("p", null, q ? "Không có nhóm khớp tìm kiếm." : "Chưa có nhóm nào còn chỗ. Hãy tạo nhóm mới cùng bạn bè."));
  if (!q && !windowShut() && !blockedReason()) empty.append(createButton("btn-primary btn-sm"));
  return empty;
}

// Chưa có nhóm: nhóm giữ chỗ cho mình (từ Sheet) lên đầu, rồi các nhóm còn chỗ; nhóm đủ người không hiện
function renderNoGroup() {
  const cls = CLASSES[myClass()];
  const blocked = blockedReason();
  setHead(cls ? `NHÓM THỰC HÀNH · ${cls.short.toUpperCase()}` : "NHÓM THỰC HÀNH", "Bạn chưa có nhóm",
    `Nhóm chia theo lớp, mỗi nhóm ${GROUP_MIN}–${GROUP_MAX} bạn cùng lớp. Tạo nhóm rồi thêm bạn, hoặc xin vào một nhóm còn chỗ bên dưới và chờ trưởng nhóm duyệt.`,
    // Không tạo được (chưa xếp lớp / đang khoá / đủ số nhóm) thì báo lý do, không cần đồng hồ; còn lại nhãn giờ mở / hạn chót
    blocked ? [quotaBadge(blocked[1]), createButton()] : [deadlineBadge("tạo nhóm", groupWindow), createButton()]);
  const sid = mySid();
  // Nhóm giữ chỗ cho MSSV của mình (từ Sheet) xét ở mọi lớp; danh sách nhóm còn chỗ chỉ của lớp mình
  const sorted = [...groups].sort((a, b) => a.name.localeCompare(b.name, "vi", { numeric: true }));
  const reserved = sorted.filter(g => sid && g.pending?.[sid]);
  const nodes = reserved.map(g => {
    const box = el("div", "gp-reserved");
    const text = el("p", null, "Bạn có tên trong nhóm ");
    text.append(el("b", null, g.name), " (đăng ký trên Sheet).");
    box.append(text, btn("Vào nhóm này", "btn-primary btn-sm", () => join(g)));
    return box;
  });
  const open = sorted.filter(g => groupClass(g) === myClass() && !reserved.includes(g) && groupSize(g) < GROUP_MAX);
  const asked = sorted.filter(g => g.requests?.[myKey]);
  if (asked.length) {
    const box = el("p", "gp-asked", "Đang chờ duyệt ở: ");
    box.append(el("b", null, asked.map(g => g.name).join(", ")), ". Khi trưởng nhóm duyệt, bạn sẽ thấy nhóm của mình ở đây.");
    nodes.push(box);
  }
  const section = el("section", "gp-section");
  const head = el("div", "gp-section-head");
  head.append(el("h2", null, `Nhóm còn chỗ${cls ? ` của lớp ${cls.short}` : ""} · ${open.length}`));
  const grid = { node: openGrid(open) };
  if (open.length > 4) {
    const input = Object.assign(el("input", "gp-filter"), { id: "gpFilter", type: "search", placeholder: "Tìm nhóm, đề tài, thành viên", value: filter });
    input.setAttribute("aria-label", "Tìm nhóm còn chỗ");
    input.addEventListener("input", () => { filter = input.value; const next = openGrid(open); grid.node.replaceWith(next); grid.node = next; });
    head.append(input);
  }
  section.append(head, grid.node);
  nodes.push(section);
  return nodes;
}

// Dữ liệu mới về: vẽ lại trang (dialog đang mở giữ nguyên). Đang tạo nhóm mà được bạn khác thêm vào nhóm,
// hoặc nhóm của mình vừa bị xoá khi đang sửa, thì đóng dialog vì nó không còn ý nghĩa.
function refresh() {
  const mine = myGroup();
  if (dialog && ((dialog.kind === "create" && mine) || (dialog.kind !== "create" && !mine))) dialog.dlg.close();
  render();
}

function render() {
  const card = $("groupCard");
  if (!me || !myKey) { card.hidden = true; return; }
  card.hidden = false;
  const mine = myGroup();
  // Chấm cam trên tab Nhóm: chưa có nhóm, hoặc là trưởng nhóm đang có yêu cầu chờ duyệt
  if (loaded) $("groupTabDot").hidden = !!mine && !(canManage(mine) && groupRequests(mine).length);
  // Giữ con trỏ ở ô tìm nhóm khi danh sách vẽ lại vì có dữ liệu mới
  const typing = document.activeElement?.id === "gpFilter";
  $("groupCard").classList.toggle("is-mine", !!mine);
  $("groupBody").replaceChildren(...(mine ? renderMine(mine) : renderNoGroup()));
  if (typing) { const input = $("gpFilter"); input?.focus(); input?.setSelectionRange(input.value.length, input.value.length); }
}

// student: { email, name, studentId } của sinh viên đang đăng nhập (đã có trong danh sách)
export function startStudentGroups(student) {
  me = student;
  myKey = "";
  dialog?.dlg.close();
  groups = [];
  topics = [];
  creationOpen = true;
  classLimit = null;
  groupWindow = DEFAULT_WINDOW;
  loaded = false;
  filter = "";
  myGroupVoteCount = null;
  let stopped = false;
  const refreshVoteCount = async () => {
    try {
      const state = await getVotingState();
      if (stopped) return;
      myGroupVoteCount = Number.isFinite(state.myGroupVoteCount) ? state.myGroupVoteCount : 0;
      render();
    } catch (error) {
      console.warn("Could not load own group vote count", error?.code || error);
    }
  };
  void refreshVoteCount();
  const voteCountPoll = setInterval(() => { if (!document.hidden) void refreshVoteCount(); }, 30000);
  memberKey(me.email).then(key => { if (!stopped) { myKey = key; render(); } }, showErr);
  const stops = [
    watchCollection("groups", list => { groups = list; loaded = true; refresh(); }, showErr),
    watchCollection("topics", list => { topics = list.map(t => ({ ...t, order: t.order ?? null })); refresh(); }, showErr),
    // Cấu hình admin đặt (bật / tắt tạo nhóm, số nhóm tối đa của lớp mình): đổi là khoá / mở nút ngay
    watchDocument("schedule/config", cfg => {
      creationOpen = cfg?.groupCreation !== false;
      groupWindow = windowOf(cfg, "groupWindow");
      const v = cfg?.groupLimits?.[myClass()];
      classLimit = Number.isInteger(v) && v >= 1 ? v : null;
      if ((blockedReason() || windowShut()) && dialog?.kind === "create") { dialog.dlg.close(); setErr(blockedReason()?.[1] || windowMessage("tạo nhóm", groupWindow)); }
      refresh();
    }, e => console.warn(e.code || e)),
    // Đúng giờ mở / hết hạn thì mở / khoá nút (dialog tạo nhóm đang mở cũng đóng), và mỗi phút vẽ lại một lần
    onWindowTick(() => groupWindow, () => {
      if (windowShut() && dialog?.kind === "create") { dialog.dlg.close(); setErr(windowMessage("tạo nhóm", groupWindow)); }
      if (!dialog) render();
    }),
  ];
  return () => { stopped = true; clearInterval(voteCountPoll); stops.forEach(stop => stop()); dialog?.dlg.close(); me = null; $("groupCard").hidden = true; $("groupTabDot").hidden = true; };
}
