// Xin đổi lớp trên /lich: sinh viên chọn lớp kia và ghi lý do; ban tổ chức duyệt ở mục Đổi lớp của trang admin.
// Yêu cầu nằm ở students/{email}.classRequest = { to, reason, status, createdAt, reviewedBy?, reviewedAt? } (server/rules.js kiểm tra).
// Được duyệt thì classId đổi: trang tải lại để lịch, điểm danh và Zalo theo lớp mới.
import { watchDocument, setClassRequest } from "../lib/firebase.js";
import { wireDialog } from "../components/dialog.js";
import { CLASSES } from "./course.js";
import { DEFAULT_WINDOW, windowOf, windowState, windowMessage, deadlineBadge, countdown, timeLabel, onWindowTick } from "../lib/deadlines.js";

const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
const DOW = ["CN", "T2", "T3", "T4", "T5", "T6", "T7"];
const dayShort = iso => { const [y, m, d] = iso.split("-").map(Number); return `${DOW[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]} ${iso.slice(8, 10)}/${iso.slice(5, 7)}`; };

let me = null, request = null, busy = false;
// Cấu hình admin ở schedule/config: classChange (false = khoá gửi yêu cầu ngay), classChangeWindow (giờ mở / hết hạn)
let changeOpen = true, changeWindow = DEFAULT_WINDOW;
// Lý do không gửi được yêu cầu lúc này: { label (chữ trên nút), message } hoặc null
function shutReason() {
  if (!changeOpen) return { label: "Đang khoá đổi lớp", message: "Ban tổ chức đang khoá gửi yêu cầu đổi lớp." };
  const s = windowState(changeWindow);
  if (s === "before") return { label: "Chưa mở đổi lớp", message: windowMessage("gửi yêu cầu đổi lớp", changeWindow) };
  if (s === "closed") return { label: "Hết hạn đổi lớp", message: windowMessage("gửi yêu cầu đổi lớp", changeWindow) };
  return null;
}

// Tóm tắt lịch một lớp: các ngày học và phòng (để sinh viên so sánh trước khi xin chuyển)
function classSummary(id) {
  const c = CLASSES[id];
  const days = [...new Set(c.sessions.map(s => s.date))].map(dayShort).join(", ");
  const rooms = [...new Set(c.sessions.map(s => s.room))].join(", ");
  return `${c.sessions.length} buổi · ${days} · ${rooms}`;
}

function renderBanner() {
  const box = $("classReqBanner");
  const has = CLASSES[me?.classId];
  $("classChangeBtn").textContent = has ? "Xin đổi lớp" : "Xin vào lớp";
  $("classChangeMenu").lastChild.textContent = has ? "Đổi lớp" : "Xin vào lớp";
  const pending = request?.status === "pending";
  $("classChangeBtn").hidden = !me || pending;
  $("classChangeMenu").hidden = !me || pending;
  // Ngoài khung giờ hoặc admin đang khoá: khoá nút (huỷ yêu cầu đang chờ vẫn được)
  const shut = shutReason(), over = !!shut;
  $("classChangeBtn").disabled = over;
  $("classChangeMenu").disabled = over;
  if (over) $("classChangeBtn").textContent = shut.label;
  $("classChangeBtn").title = over ? shut.message
    : changeWindow.end !== null ? `Hạn gửi yêu cầu: ${timeLabel(changeWindow.end)} (còn ${countdown(changeWindow.end)})` : "";
  if (!request || !CLASSES[request.to]) { box.hidden = true; return; }
  const to = CLASSES[request.to].name;
  const kind = request.status === "approved" ? "ok" : request.status === "rejected" ? "bad" : "wait";
  const text = el("p");
  if (kind === "wait") text.append("Đang chờ duyệt chuyển sang lớp ", el("b", null, to), ".");
  else if (kind === "ok") text.append("Đã được chuyển sang lớp ", el("b", null, to), ".");
  else text.append("Yêu cầu chuyển sang lớp ", el("b", null, to), " chưa được duyệt.");
  const actions = el("div", "class-req-acts");
  const action = (label, cls, fn) => { const b = el("button", `btn ${cls} btn-sm`, label); b.type = "button"; b.addEventListener("click", fn); actions.append(b); };
  if (kind === "wait") action("Huỷ yêu cầu", "btn-ghost", () => save(null));
  if (kind === "bad" && !over) action("Gửi lại", "btn-primary", openDialog);
  if (kind !== "wait") action("Đóng", "btn-ghost", () => save(null));
  box.className = `class-req is-${kind}`;
  box.replaceChildren(text, actions);
  box.hidden = false;
}

async function save(value, errEl) {
  if (busy) return false;
  busy = true;
  try { await setClassRequest(me.email, value); return true; }
  catch (e) {
    console.error(e);
    const msg = e.code === "permission-denied" ? "Không gửi được yêu cầu. Tải lại trang rồi thử lại." : `Có lỗi: ${e.code || e.message}`;
    if (errEl) errEl.textContent = msg; else $("mainErr").textContent = msg;
    return false;
  } finally { busy = false; }
}

// Dialog: lớp hiện tại, chọn lớp muốn chuyển (thẻ có lịch tóm tắt), lý do. Cùng khung với dialog nhóm (toàn màn hình trên điện thoại).
function openDialog() {
  if (shutReason()) { renderBanner(); return; }
  const others = Object.keys(CLASSES).filter(id => id !== me.classId);
  const dlg = el("dialog", "modal gp-dialog cc-dialog");
  const head = el("div", "modal-head");
  const h = el("h2", null, CLASSES[me.classId] ? "Xin đổi lớp" : "Xin vào lớp");
  h.id = "ccTitle";
  dlg.setAttribute("aria-labelledby", h.id);
  const close = el("button", "btn btn-ghost btn-sm gp-close", "Đóng");
  close.type = "button";
  close.dataset.close = "";
  close.setAttribute("aria-label", "Đóng");
  head.append(h, close);
  const form = el("form");
  form.noValidate = true;
  if (CLASSES[me.classId]) {
    const cur = el("div", "cc-current");
    cur.append(el("span", "cc-k", "Lớp hiện tại"), el("b", null, CLASSES[me.classId].name), el("small", null, classSummary(me.classId)));
    form.append(cur);
  }
  const pick = el("fieldset", "cc-pick");
  pick.append(el("legend", null, "Chuyển sang lớp"));
  others.forEach((id, i) => {
    const label = el("label", "cc-option");
    const radio = Object.assign(el("input"), { type: "radio", name: "to", value: id, checked: i === 0 });
    const text = el("span", "cc-option-text");
    text.append(el("b", null, CLASSES[id].name), el("small", null, classSummary(id)));
    label.append(radio, text);
    pick.append(label);
  });
  const reasonField = el("label", "fld cc-reason", "Lý do");
  const reason = Object.assign(el("textarea"), { name: "reason", rows: 3, maxLength: 500, placeholder: "Ví dụ: trùng lịch làm thêm vào buổi chiều thứ Tư" });
  reasonField.append(reason);
  const note = el("p", "cc-note", "Ban tổ chức sẽ xem và duyệt. Khi được duyệt, lịch học, điểm danh và nhóm Zalo trên trang này chuyển sang lớp mới.");
  const err = el("p", "err gp-err");
  err.setAttribute("role", "alert");
  const actions = el("div", "modal-actions gp-actions");
  const cancel = el("button", "btn btn-ghost", "Huỷ");
  cancel.type = "button";
  cancel.dataset.close = "";
  const submit = el("button", "btn btn-primary", "Gửi yêu cầu");
  submit.type = "submit";
  actions.append(err, cancel, submit);
  form.prepend(deadlineBadge("đổi lớp", changeWindow));
  form.append(pick, reasonField, note, actions);
  form.addEventListener("submit", async e => {
    e.preventDefault();
    const to = form.to?.value || others[0];
    const text = reason.value.trim().replace(/\s+/g, " ");
    if (text.length < 3) { err.textContent = "Ghi lý do xin đổi lớp."; reason.focus(); return; }
    if (shutReason()) { err.textContent = shutReason().message; return; }
    submit.disabled = true;
    err.textContent = "";
    if (await save({ to, reason: text }, err)) dlg.close();
    submit.disabled = false;
  });
  dlg.append(head, form);
  wireDialog(dlg);
  dlg.addEventListener("close", () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  reason.focus();
}

$("classChangeBtn").addEventListener("click", () => me && openDialog());
$("classChangeMenu").addEventListener("click", () => me && openDialog());

// student: { email, classId, … } của sinh viên đang đăng nhập; theo dõi doc của mình để thấy kết quả duyệt ngay
export function startClassChange(student) {
  me = student;
  request = null;
  renderBanner();
  const stop = watchDocument(`students/${me.email}`, doc => {
    if (!doc) return;
    // Lớp vừa đổi (admin duyệt): tải lại trang để mọi phần theo lớp mới
    if ((doc.classId || "") !== (me.classId || "")) { location.reload(); return; }
    request = doc.classRequest || null;
    renderBanner();
  }, e => console.warn(e.code || e));
  // Cấu hình admin đổi (khoá / mở, giờ mở / hết hạn) là cập nhật nút ngay
  const stopCfg = watchDocument("schedule/config", cfg => {
    changeOpen = cfg?.classChange !== false;
    changeWindow = windowOf(cfg, "classChangeWindow");
    renderBanner();
  }, e => console.warn(e.code || e));
  const stopTick = onWindowTick(() => changeWindow, renderBanner); // mở / khoá nút đúng giờ, cập nhật thời gian còn lại
  return () => { stop(); stopCfg(); stopTick(); changeOpen = true; changeWindow = DEFAULT_WINDOW; me = null; request = null; $("classReqBanner").hidden = true; $("classChangeBtn").hidden = true; $("classChangeMenu").hidden = true; };
}
