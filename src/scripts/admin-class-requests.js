// Mục Đổi lớp (chỉ admin): duyệt yêu cầu xin đổi lớp của sinh viên (students/{email}.classRequest, gửi từ /lich).
// Duyệt thì đổi classId sang lớp xin chuyển; từ chối thì chỉ ghi kết quả. Sinh viên thấy kết quả ngay trên /lich.
import { watchCollection, reviewClassRequest } from "../lib/firebase.js";
import { confirmDialog } from "../components/dialog.js";
import { CLASSES } from "./course.js";

const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
const ms = ts => ts?.toMillis?.() ?? 0;
const fmt = ts => ms(ts) ? new Date(ms(ts)).toLocaleString("vi-VN", { dateStyle: "short", timeStyle: "short" }) : "—";
const classChip = id => el("span", `chip cc-chip cc-${id || "none"}`, CLASSES[id]?.short || "Chưa xếp lớp");

let rows = [], tab = "pending", ctx = {}, me = "";

function render() {
  const pending = rows.filter(s => s.classRequest.status === "pending").sort((a, b) => ms(a.classRequest.createdAt) - ms(b.classRequest.createdAt));
  const done = rows.filter(s => s.classRequest.status !== "pending").sort((a, b) => ms(b.classRequest.reviewedAt) - ms(a.classRequest.reviewedAt));
  $("ccPendingN").textContent = pending.length;
  $("ccDoneN").textContent = done.length;
  $("ccPendingN").parentElement.classList.toggle("is-warn", pending.length > 0);
  $("ccSummary").textContent = pending.length ? `${pending.length} yêu cầu đang chờ duyệt` : "Không có yêu cầu nào đang chờ";
  ctx.setBadge?.("doi-lop", pending.length ? String(pending.length) : "");
  document.querySelectorAll("#ccTabs .seg-btn").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.tab === tab)));
  $("ccLastCol").textContent = tab === "pending" ? "Thao tác" : "Kết quả";
  const list = tab === "pending" ? pending : done;
  $("ccRows").replaceChildren(...list.map((s, i) => {
    const r = s.classRequest;
    const tr = el("tr");
    const who = el("td");
    who.append(el("b", null, s.name || s.id), el("div", "muted cc-mail", s.id));
    const move = el("td", "cc-move");
    // Lớp "từ": lúc đang chờ là lớp hiện tại; đã duyệt thì lớp hiện tại đã là lớp mới nên chỉ ghi lớp đích
    if (r.status === "pending") move.append(classChip(s.classId), el("span", "cc-arrow", "→"), classChip(r.to));
    else move.append(el("span", "cc-arrow", "→"), classChip(r.to));
    tr.append(el("td", "mono", String(i + 1)), who, el("td", "mono", s.studentId || "—"), el("td", null, s.term ? `Kỳ ${s.term}` : "—"), move,
      el("td", "cc-reason-cell", r.reason || ""), el("td", "mono cc-time", fmt(r.createdAt)));
    const last = el("td", "cell-act");
    if (r.status === "pending") {
      const ok = el("button", "btn btn-primary btn-sm", "Duyệt");
      ok.type = "button";
      ok.setAttribute("aria-label", `Duyệt ${s.name} chuyển sang ${CLASSES[r.to]?.name}`);
      ok.addEventListener("click", () => decide(s, true, ok));
      const no = el("button", "btn btn-ghost btn-sm", "Từ chối");
      no.type = "button";
      no.addEventListener("click", () => decide(s, false, no));
      last.append(ok, " ", no);
    } else {
      last.append(el("span", `chip ${r.status === "approved" ? "cc-ok" : "chip-warn"}`, r.status === "approved" ? "Đã duyệt" : "Từ chối"),
        el("div", "muted cc-time", `${r.reviewedBy || ""} · ${fmt(r.reviewedAt)}`));
    }
    tr.append(last);
    return tr;
  }));
  if (!list.length) {
    const tr = el("tr"), td = el("td", "muted", tab === "pending" ? "Chưa có yêu cầu đổi lớp nào đang chờ." : "Chưa xử lý yêu cầu nào.");
    td.colSpan = 8;
    tr.append(td);
    $("ccRows").replaceChildren(tr);
  }
}

async function decide(s, approved, button) {
  const r = s.classRequest;
  if (!approved) {
    const ok = await confirmDialog({ title: "Từ chối đổi lớp", message: `Từ chối yêu cầu chuyển ${s.name || s.id} sang lớp ${CLASSES[r.to]?.name}?`, confirmLabel: "Từ chối", danger: true });
    if (!ok) return;
  }
  button.disabled = true;
  try { await reviewClassRequest(s.id, r, approved, me); $("ccErr").textContent = ""; }
  catch (e) { console.error(e); $("ccErr").textContent = `Không lưu được: ${e.code || e.message}`; button.disabled = false; }
}

$("ccTabs").addEventListener("click", e => { const b = e.target.closest(".seg-btn"); if (b) { tab = b.dataset.tab; render(); } });

export function startClassRequests(context) {
  ctx = context;
  me = String(context.email || "").toLowerCase();
  const stop = watchCollection("students", list => { rows = list.filter(s => s.classRequest && CLASSES[s.classRequest.to]); render(); },
    e => { $("ccErr").textContent = `Không tải được: ${e.code || e.message}`; });
  return () => { stop(); rows = []; };
}
