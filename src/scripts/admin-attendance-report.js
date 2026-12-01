import {
  watchAttendanceSessions, watchClassAttendanceRecords, watchClassAttendanceSessions, watchClassStudents, watchCollection, watchEachClass
} from "../lib/firebase.js";
import { downloadXlsx } from "../lib/xlsx.js";
import { bestRecordByStudent } from "../lib/attendance.js";
import { CLASSES } from "./course.js";
import { statusBar, statTile, rateChart, pct, attended } from "../components/att-stats.js";
import "../styles/attendance.css";

const $ = id => document.getElementById(id);
const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
};
const dayNames = ["Chủ nhật", "Thứ Hai", "Thứ Ba", "Thứ Tư", "Thứ Năm", "Thứ Sáu", "Thứ Bảy"];
const dateValue = iso => new Date(`${iso}T12:00:00`);
const dayLabel = iso => dayNames[dateValue(iso).getDay()];
const dateLabel = iso => dateValue(iso).toLocaleDateString("vi-VN");
const timestampMs = value => value?.toMillis?.() ?? (value instanceof Date ? value.getTime() : new Date(value || 0).getTime());
const timestampLabel = value => {
  const ms = timestampMs(value);
  return ms > 0 ? new Date(ms).toLocaleString("vi-VN", { dateStyle: "short", timeStyle: "short" }) : "—";
};
const emailKey = value => String(value || "").trim().toLowerCase();
const percent = (value, total) => total ? `${Math.round(value * 100 / total)}%` : "—";

const GPS_LABELS = {
  inside: "Trong khuôn viên",
  outside: "Ngoài khuôn viên",
  poor_accuracy: "Sai số GPS cao",
  unavailable: "Không lấy được GPS",
  manual: "Điểm danh tay"
};

// classIds: các lớp giảng viên được gán; bỏ trống (admin) là mọi lớp
export function startAttendanceReport(classIds = null) {
  let sessions = [], attendanceRecords = [], students = [], selectedSlotKey = "";
  const stops = [];
  const listeners = new AbortController();
  const isAdmin = !classIds;
  const allowed = Object.entries(CLASSES).filter(([classId]) => isAdmin || classIds.includes(classId));

  let classFilter = ""; // nút lọc lớp trên lịch tổng hợp; rỗng là tất cả lớp được xem

  function buildSlots() {
    const sortedSessions = [...sessions].sort((a, b) => timestampMs(b.startedAt) - timestampMs(a.startedAt));
    return allowed.flatMap(([classId, cls]) => cls.sessions.map((scheduled, sessionIndex) => {
      const runs = sortedSessions.filter(run => run.classId === classId && Number(run.sessionIndex) === sessionIndex);
      const latest = runs[0] || null;
      const slotKey = `${classId}:${sessionIndex}`;
      // Gộp bản ghi của mọi lần mở buổi này: lỡ kết thúc rồi mở lại không làm mất lượt đã quét
      const runIds = new Set(runs.map(run => run.sessionId));
      const recordsByEmail = bestRecordByStudent(attendanceRecords.filter(record => runIds.has(record.sessionId)));
      const roster = students
        .filter(student => student.classId === classId)
        .sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""), "vi"));
      const details = roster.map(student => detailForStudent(student, recordsByEmail.get(emailKey(student.email || student.id)), latest));
      const rosterEmails = new Set(roster.map(student => emailKey(student.email || student.id)));
      for (const record of recordsByEmail.values()) {
        if (!rosterEmails.has(emailKey(record.studentEmail))) details.push(detailForStudent({
          id: record.studentEmail,
          email: record.studentEmail,
          name: record.studentName || "Sinh viên không còn trong danh sách lớp"
        }, record, latest));
      }
      const counts = {
        present: details.filter(item => item.state === "Có mặt").length,
        excused: details.filter(item => item.state === "Ngoại lệ đã duyệt").length,
        retryPending: details.filter(item => item.state === "Chờ điểm danh lại").length,
        rejected: details.filter(item => item.state === "Bị từ chối").length,
        noRecord: details.filter(item => !item.record).length
      };
      return { key: slotKey, classId, cls, scheduled, sessionIndex, runs, latest, details, counts };
    }));
  }

  function detailForStudent(student, record, latest) {
    const state = record?.retryAllowed
      ? "Chờ điểm danh lại"
      : record?.status === "present" ? "Có mặt"
        : record?.status === "excused" ? "Ngoại lệ đã duyệt"
          : record?.status === "rejected" ? "Bị từ chối"
            : latest ? latest.active ? "Chưa điểm danh" : "Vắng / chưa có bản ghi" : "Chưa mở phiên";
    const notes = [];
    if (record?.retryReason) notes.push(`Lý do cho điểm danh lại: ${record.retryReason}`);
    if (record?.reviewReason) notes.push(`Ghi chú admin: ${record.reviewReason}`);
    if (record?.retryHistory?.length) {
      const history = record.retryHistory.map(attempt => `Lượt ${attempt.attempt}: ${attempt.status === "present" ? "Có mặt" : "Bị từ chối"} · ${GPS_LABELS[attempt.gpsResult] || attempt.gpsResult || "—"} · ${timestampLabel(attempt.submittedAt)}${attempt.retryReason ? ` · ${attempt.retryReason}` : ""}`);
      notes.push(`Lịch sử: ${history.join(" | ")}`);
    }
    return {
      student,
      record: record || null,
      state,
      note: notes.join(" · "),
      email: student.email || student.id || record?.studentEmail || "",
      name: student.name || record?.studentName || "—",
      studentId: student.studentId || ""
    };
  }

  function visibleSlots(allSlots) {
    return classFilter ? allSlots.filter(slot => slot.classId === classFilter) : allSlots;
  }

  // Lọc lớp trên lịch: Tất cả + từng lớp (giảng viên một lớp thì không cần nút lọc)
  function renderClassFilter() {
    const options = [["", "Tất cả lớp"], ...allowed.map(([id, cls]) => [id, cls.short])];
    const seg = $("attendanceReportClassFilter");
    seg.hidden = allowed.length < 2;
    seg.replaceChildren(...options.map(([id, text]) => {
      const b = el("button", "seg-btn", text);
      b.type = "button";
      b.setAttribute("aria-pressed", String(id === classFilter));
      b.addEventListener("click", () => { classFilter = id; render(); });
      return b;
    }));
  }

  function slotSessionLabel(slot) {
    if (!slot.latest) return ["Chưa mở", "unopened"];
    if (slot.runs.every(run => run.manual)) return ["Điểm danh tay", "ended"];
    return slot.latest.active ? ["Đang mở", "active"] : ["Đã kết thúc", "ended"];
  }

  // Tổng hợp dạng lịch: mỗi ngày một cột, trong ngày chia Sáng/Chiều, mỗi buổi của từng lớp là một thẻ
  function slotCard(slot) {
    const { present, excused, retryPending, rejected } = slot.counts;
    const total = slot.details.length;
    const card = el("button", "att-cal-slot");
    card.type = "button";
    if (slot.key === selectedSlotKey) card.classList.add("is-selected");
    const [sessionLabel, sessionKind] = slotSessionLabel(slot);
    card.dataset.state = sessionKind;
    const head = el("span", "att-cal-head");
    head.append(el("strong", null, slot.cls.short));
    if (slot.latest) head.append(el("span", `attendance-report-badge attendance-report-badge-${sessionKind}`, sessionLabel));
    card.append(head, el("span", "att-cal-time", `${slot.scheduled.from}–${slot.scheduled.to} · ${slot.scheduled.room}`),
      el("span", "att-cal-topic", `Buổi ${slot.sessionIndex + 1} · ${slot.scheduled.topic}`));
    if (slot.latest) {
      const done = present + excused;
      const bar = el("span", "att-cal-bar");
      const fill = el("i");
      fill.style.width = total ? `${Math.round(done / total * 100)}%` : "0";
      bar.append(fill);
      card.append(bar, el("span", "att-cal-count", `${done}/${total} có mặt · ${percent(done, total)}`));
      const issues = el("span", "att-cal-issues");
      if (retryPending) issues.append(el("span", "attendance-report-badge attendance-report-badge-retry", `${retryPending} chờ quét lại`));
      if (rejected) issues.append(el("span", "attendance-report-badge attendance-report-badge-rejected", `${rejected} bị từ chối`));
      if (issues.childElementCount) card.append(issues);
    } else card.append(el("span", "att-cal-count muted", `Sĩ số ${total}`));
    card.setAttribute("aria-label", `${slot.cls.name}, buổi ${slot.sessionIndex + 1}, ${dateLabel(slot.scheduled.date)}, ${sessionLabel}. Xem chi tiết`);
    card.addEventListener("click", () => { selectedSlotKey = slot.key; render(); showTab("detail"); });
    return card;
  }

  const classOrder = Object.keys(CLASSES);
  function renderSummary(slots) {
    $("attendanceReportTabSlotsN").textContent = String(slots.length);
    const days = new Map();
    for (const slot of [...slots].sort((x, y) => `${x.scheduled.date}${x.scheduled.from}`.localeCompare(`${y.scheduled.date}${y.scheduled.from}`) || classOrder.indexOf(x.classId) - classOrder.indexOf(y.classId))) {
      if (!days.has(slot.scheduled.date)) days.set(slot.scheduled.date, []);
      days.get(slot.scheduled.date).push(slot);
    }
    $("attendanceReportSlots").replaceChildren(...[...days].map(([date, list]) => {
      const col = el("section", "att-cal-day");
      const head = el("header", "att-cal-date");
      head.append(el("span", null, dayLabel(date)), el("strong", null, dateLabel(date)));
      col.append(head);
      [["Sáng", list.filter(s => shiftOf(s) === "Sáng")], ["Chiều", list.filter(s => shiftOf(s) === "Chiều")]].forEach(([shift, items]) => {
        if (!items.length) return;
        col.append(el("p", "att-cal-shift", shift), ...items.map(slotCard));
      });
      return col;
    }));
    $("attendanceReportEmpty").hidden = slots.length > 0;
  }

  const shiftOf = slot => slot.scheduled.from < "12:00" ? "Sáng" : "Chiều";
  // Chọn buổi xem chi tiết theo Lớp → Ngày → Sáng/Chiều; đổi lớp hoặc ngày thì giữ ca nếu ca đó có, không thì lấy ca đầu
  function renderPicker(slots, slot) {
    const pick = (classId, date, shift) => {
      const pool = slots.filter(s => s.classId === classId);
      const sameDay = pool.filter(s => s.scheduled.date === date);
      const next = sameDay.find(s => shiftOf(s) === shift) || sameDay[0] || pool[0];
      if (next) { selectedSlotKey = next.key; render(); }
    };
    const row = (label, options, current, onPick) => {
      const wrap = el("div", "att-pick-row");
      wrap.append(el("span", "att-pick-k", label));
      const seg = el("div", "seg");
      seg.setAttribute("role", "group");
      seg.setAttribute("aria-label", label);
      for (const [value, text] of options) {
        const b = el("button", "seg-btn", text);
        b.type = "button";
        b.setAttribute("aria-pressed", String(value === current));
        b.addEventListener("click", () => onPick(value));
        seg.append(b);
      }
      wrap.append(seg);
      return wrap;
    };
    if (!slot) { $("attendanceReportPick").replaceChildren(); return; }
    const classIds = classOrder.filter(id => slots.some(s => s.classId === id));
    const daySlots = slots.filter(s => s.classId === slot.classId);
    const dates = [...new Set(daySlots.map(s => s.scheduled.date))].sort();
    const shifts = daySlots.filter(s => s.scheduled.date === slot.scheduled.date).map(shiftOf);
    $("attendanceReportPick").replaceChildren(
      row("Lớp", classIds.map(id => [id, CLASSES[id].short]), slot.classId, id => pick(id, slot.scheduled.date, shiftOf(slot))),
      row("Ngày", dates.map(d => [d, `${dayLabel(d)} · ${dateLabel(d)}`]), slot.scheduled.date, d => pick(slot.classId, d, shiftOf(slot))),
      row("Buổi", [...new Set(shifts)].map(x => [x, x]), shiftOf(slot), x => pick(slot.classId, slot.scheduled.date, x))
    );
  }

  function renderDetails(slot) {
    const body = $("attendanceReportStudents");
    if (!slot) {
      $("attendanceReportDetailTitle").textContent = "Chi tiết sinh viên";
      $("attendanceReportDetailMeta").textContent = "";
      body.replaceChildren();
      $("attendanceReportStudentEmpty").hidden = false;
      $("attendanceReportStudentEmpty").textContent = "Chưa có buổi phù hợp bộ lọc.";
      return;
    }
    $("attendanceReportDetailTitle").textContent = `${slot.cls.name} · Buổi ${slot.sessionIndex + 1}`;
    $("attendanceReportDetailMeta").textContent = `${dayLabel(slot.scheduled.date)} ${dateLabel(slot.scheduled.date)} · ${slot.scheduled.from}–${slot.scheduled.to} · ${slot.scheduled.topic} · ${slot.latest ? `Phiên ${slot.latest.sessionId}` : "Chưa mở phiên"}`;
    const query = $("attendanceReportStudentSearch").value.trim().toLocaleLowerCase("vi");
    const details = slot.details.filter(item => !query || [item.name, item.email, item.studentId].some(value => String(value || "").toLocaleLowerCase("vi").includes(query)));
    body.replaceChildren(...details.map((item, index) => {
      const tr = document.createElement("tr");
      tr.append(el("td", "mono", String(index + 1)));
      tr.append(el("td", null, item.name));
      tr.append(el("td", null, item.email || "—"));
      tr.append(el("td", "mono", item.studentId || "—"));
      const state = el("td");
      const stateClass = item.state === "Có mặt" ? "present" : item.state === "Ngoại lệ đã duyệt" ? "excused" : item.state === "Chờ điểm danh lại" ? "retry" : item.state === "Bị từ chối" ? "rejected" : "pending";
      state.append(el("span", `attendance-report-badge attendance-report-badge-${stateClass}`, item.state));
      tr.append(state);
      tr.append(el("td", null, item.record ? GPS_LABELS[item.record.gpsResult] || item.record.gpsResult || "—" : "—"));
      tr.append(el("td", "mono", item.record?.accuracyMeters == null ? "—" : `${Math.round(item.record.accuracyMeters)} m`));
      tr.append(el("td", null, timestampLabel(item.record?.submittedAt)));
      tr.append(el("td", "mono", item.record ? String(item.record.attemptCount || 1) : "—"));
      tr.append(el("td", "attendance-report-note", item.note || "—"));
      return tr;
    }));
    $("attendanceReportStudentEmpty").hidden = details.length > 0;
    $("attendanceReportStudentEmpty").textContent = slot.details.length ? "Không có sinh viên khớp tìm kiếm." : "Buổi này chưa có sinh viên trong lớp.";
  }

  function render() {
    const allSlots = buildSlots();
    const slots = visibleSlots(allSlots);
    if (!allSlots.some(slot => slot.key === selectedSlotKey)) selectedSlotKey = allSlots[0]?.key || "";
    renderClassFilter();
    renderSummary(slots);
    // Tab chi tiết có bộ chọn Lớp/Ngày/Buổi riêng, không phụ thuộc nút lọc của lịch
    const selected = allSlots.find(slot => slot.key === selectedSlotKey) || null;
    renderPicker(allSlots, selected);
    renderDetails(selected);
    renderStats(allSlots);
  }

  // --- Thống kê: chỉ tính các buổi đã mở điểm danh; "Chờ điểm danh lại" gộp vào Bị từ chối ---
  function renderStats(allSlots) {
    const countsOf = slot => ({ present: slot.counts.present, excused: slot.counts.excused, rejected: slot.counts.rejected + slot.counts.retryPending, missing: slot.counts.noRecord, total: slot.details.length });
    const sum = list => list.map(countsOf).reduce((acc, c) => { Object.keys(acc).forEach(k => { acc[k] += c[k]; }); return acc; },
      { present: 0, excused: 0, rejected: 0, missing: 0, total: 0 });
    const opened = allSlots.filter(slot => slot.runs.length);
    const all = sum(opened);
    const rosterOf = id => students.filter(student => student.classId === id).length;
    const roster = allowed.reduce((n, [id]) => n + rosterOf(id), 0);
    // Theo ngày: mỗi ngày học (sáng + chiều) đã mở, đếm trên sĩ số lớp bao nhiêu bạn đi đủ / vắng 1 buổi / vắng cả ngày
    const ATTENDED = new Set(["Có mặt", "Ngoại lệ đã duyệt"]);
    const daysOf = id => {
      const roster = students.filter(student => student.classId === id);
      const byDate = new Map();
      opened.filter(slot => slot.classId === id).forEach(slot => byDate.set(slot.scheduled.date, [...(byDate.get(slot.scheduled.date) || []), slot]));
      return [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, slots]) => {
        const seen = new Map();
        slots.forEach(slot => slot.details.forEach(item => { if (ATTENDED.has(item.state)) { const k = emailKey(item.email); seen.set(k, (seen.get(k) || 0) + 1); } }));
        const counts = { full: 0, partial: 0, none: 0 };
        roster.forEach(student => {
          const n = seen.get(emailKey(student.email || student.id)) || 0;
          counts[!n ? "none" : n >= slots.length ? "full" : "partial"]++;
        });
        const scheduled = allSlots.filter(slot => slot.classId === id && slot.scheduled.date === date).length;
        return { date, slots: slots.sort((a, b) => a.sessionIndex - b.sessionIndex), scheduled, counts, total: roster.length };
      });
    };
    $("attStatsTiles").replaceChildren(
      statTile(String(roster), "Sinh viên", allowed.map(([id, cls]) => `${cls.short} ${rosterOf(id)}`).join(" · ")),
      statTile(`${opened.length}/${allSlots.length}`, "Buổi đã mở", "đã mở điểm danh"),
      statTile(all.total ? `${pct(attended(all), all.total)}%` : "—", "Tỉ lệ có mặt mỗi buổi", opened.length ? "trung bình các buổi đã mở" : "chưa có buổi nào mở"),
    );
    // Theo lớp, từng ngày: "Thứ Hai 30/11 · Sáng, Chiều" + thanh đi đủ / vắng 1 buổi / vắng cả ngày (không cộng dồn các ngày)
    $("attStatsClasses").replaceChildren(...allowed.map(([id, cls]) => {
      const days = daysOf(id);
      const card = el("article", "att-class-stat");
      card.style.setProperty("--cls", { modern: "#E8722A", harness: "#2F6FD1" }[id] || "#6A6274");
      const head = el("div", "att-class-stat-head");
      const name = el("div");
      name.append(el("b", null, cls.name), el("span", null, `${rosterOf(id)} sinh viên · ${opened.filter(slot => slot.classId === id).length}/${cls.sessions.length} buổi đã mở điểm danh`));
      head.append(name);
      card.append(head);
      if (!days.length) card.append(el("p", "muted", "Chưa mở buổi nào."));
      days.forEach(day => {
        const row = el("section", "att-day");
        const two = day.slots.length >= 2;
        const statuses = two
          ? [{ key: "full", label: `Đi đủ ${day.slots.length} buổi` }, { key: "partial", label: "Vắng 1 buổi" }, { key: "none", label: `Vắng cả ${day.slots.length} buổi` }]
          : [{ key: "full", label: "Có mặt" }, { key: "none", label: "Vắng" }];
        const top = el("div", "att-day-head");
        const when = el("div", "att-day-when");
        const halves = day.slots.map(slot => (slot.scheduled.from < "12:00" ? "Sáng" : "Chiều")).join(", ");
        when.append(el("b", null, `${dayLabel(day.date)} ${day.date.slice(8, 10)}/${day.date.slice(5, 7)}`),
          el("span", null, `${halves}${day.slots.length < day.scheduled ? ` · mới mở ${day.slots.length}/${day.scheduled} buổi` : ""}`));
        const head2 = el("div", "att-day-rate");
        head2.append(el("b", null, `${day.counts.full}/${day.total}`), el("span", null, `${two ? "đi đủ" : "có mặt"} · ${pct(day.counts.full, day.total)}%`));
        top.append(when, head2);
        row.append(top, statusBar(day.counts, day.total, statuses, " sinh viên"));
        card.append(row);
      });
      return card;
    }));
    // Biểu đồ: mỗi buổi một nhóm cột, mỗi lớp một cột
    const most = Math.max(...allowed.map(([, cls]) => cls.sessions.length));
    const groups = Array.from({ length: most }, (_, i) => ({
      label: `Buổi ${i + 1}`,
      bars: allowed.map(([id, cls]) => {
        const slot = allSlots.find(item => item.classId === id && item.sessionIndex === i);
        if (!slot || !slot.runs.length) return { classId: id, value: null };
        const c = countsOf(slot), done = attended(c);
        return { classId: id, value: pct(done, c.total), tip: `${cls.short} · Buổi ${i + 1} (${dateLabel(slot.scheduled.date)}): ${done}/${c.total} có mặt · ${pct(done, c.total)}%` };
      }),
    }));
    $("attStatsChart").replaceChildren(rateChart(groups, allowed.map(([id, cls]) => [id, cls.name])));
    // Bảng số liệu
    $("attStatsRows").replaceChildren(...opened.map(slot => {
      const c = countsOf(slot);
      const tr = el("tr");
      [slot.cls.short, `Buổi ${slot.sessionIndex + 1}`, dateLabel(slot.scheduled.date), c.present, c.excused, c.rejected, c.missing, c.total ? `${pct(attended(c), c.total)}%` : "—"]
        .forEach((v, i) => tr.append(el("td", i >= 3 ? "mono" : null, String(v))));
      return tr;
    }));
    if (!opened.length) { const tr = el("tr"), td = el("td", "muted", "Chưa có buổi nào mở điểm danh."); td.colSpan = 8; tr.append(td); $("attStatsRows").replaceChildren(tr); }
  }

  function exportReport() {
    const slots = visibleSlots(buildSlots());
    const slotKeys = new Set(slots.map(slot => slot.key));
    const studentQuery = $("attendanceReportStudentSearch").value.trim().toLocaleLowerCase("vi");
    const detailRows = slots.flatMap(slot => slot.details
      .filter(item => !studentQuery || [item.name, item.email, item.studentId].some(value => String(value || "").toLocaleLowerCase("vi").includes(studentQuery)))
      .map(item => [
      slot.scheduled.date,
      dayLabel(slot.scheduled.date),
      slot.cls.name,
      slot.sessionIndex + 1,
      `${slot.scheduled.from}–${slot.scheduled.to}`,
      slot.scheduled.room,
      slot.scheduled.topic,
      item.record?.sessionId || slot.latest?.sessionId || "",
      item.student.name || item.name,
      item.email,
      item.studentId,
      item.state,
      item.record ? GPS_LABELS[item.record.gpsResult] || item.record.gpsResult || "" : "",
      item.record?.accuracyMeters ?? "",
      timestampLabel(item.record?.submittedAt),
      item.record?.attemptCount || (item.record ? 1 : ""),
      item.record?.retryAllowed ? "Có" : "Không",
      item.record?.retryReason || "",
      item.record?.reviewReason || "",
      item.note
      ]));
    const summaryRows = slots.map(slot => [
      slot.scheduled.date,
      dayLabel(slot.scheduled.date),
      slot.cls.name,
      slot.sessionIndex + 1,
      `${slot.scheduled.from}–${slot.scheduled.to}`,
      slot.scheduled.room,
      slot.scheduled.topic,
      slot.latest?.active ? "Đang mở" : slot.latest ? "Đã kết thúc" : "Chưa mở",
      slot.runs.length,
      slot.latest?.sessionId || "",
      slot.details.length,
      slot.counts.present,
      slot.counts.excused,
      slot.counts.retryPending,
      slot.counts.rejected,
      slot.counts.noRecord,
      percent(slot.counts.present + slot.counts.excused, slot.details.length)
    ]);
    const sessionRows = sessions
      .filter(run => slotKeys.has(`${run.classId}:${Number(run.sessionIndex)}`))
      .map(run => [
        run.date || "",
        CLASSES[run.classId]?.name || run.classId,
        Number(run.sessionIndex) + 1,
        `${run.from || ""}–${run.to || ""}`,
        run.room || "",
        run.topic || "",
        run.sessionId || "",
        run.active ? "Đang mở" : "Đã kết thúc",
        timestampLabel(run.startedAt),
        timestampLabel(run.endedAt),
        run.startedBy || "",
        run.endedBy || ""
      ]);
    const filters = [
      ["Lớp", classFilter ? CLASSES[classFilter].name : "Tất cả lớp"],
      ["Xuất lúc", new Date().toLocaleString("vi-VN")]
    ];
    const summaryColumns = ["Ngày", "Thứ", "Lớp", "Buổi", "Thời gian", "Phòng", "Chủ đề", "Trạng thái phiên", "Số lần mở", "Session ID gần nhất", "Sĩ số", "Có mặt", "Ngoại lệ", "Chờ điểm danh lại", "Bị từ chối", "Chưa có bản ghi", "Tỷ lệ có mặt"];
    const detailColumns = ["Ngày", "Thứ", "Lớp", "Buổi", "Thời gian", "Phòng", "Chủ đề", "Session ID", "Họ tên", "Email", "MSSV", "Kết quả", "GPS", "Sai số GPS (m)", "Ghi nhận lúc", "Số lượt", "Được thử lại", "Lý do thử lại", "Ghi chú admin", "Lịch sử lượt thử"];
    const sessionColumns = ["Ngày", "Lớp", "Buổi", "Thời gian", "Phòng", "Chủ đề", "Session ID", "Trạng thái", "Bắt đầu lúc", "Kết thúc lúc", "Mở bởi", "Kết thúc bởi"];
    // Ngày theo giờ máy (dd-mm-yyyy) như các file Excel khác; toISOString là giờ UTC, trước 7h sáng sẽ ra ngày hôm trước
    const now = new Date();
    const today = [now.getDate(), now.getMonth() + 1].map(n => String(n).padStart(2, "0")).join("-") + `-${now.getFullYear()}`;
    downloadXlsx(`Báo cáo điểm danh - AI Thực Chiến FA26 (${today})`, [
      { name: "Tổng hợp slot", title: "BÁO CÁO ĐIỂM DANH · TỔNG HỢP", info: filters, columns: summaryColumns.map((label, i) => ({ label, center: [3, 8, 10, 11, 12, 13, 14, 15, 16].includes(i) })), rows: summaryRows },
      { name: "Chi tiết sinh viên", title: "BÁO CÁO ĐIỂM DANH · CHI TIẾT SINH VIÊN", info: filters, columns: detailColumns.map((label, i) => ({ label, center: [3, 13, 15, 16].includes(i) })), rows: detailRows },
      { name: "Lịch sử phiên", title: "BÁO CÁO ĐIỂM DANH · LỊCH SỬ MỞ PHIÊN", info: filters, columns: sessionColumns.map((label, i) => ({ label, center: [2, 7].includes(i) })), rows: sessionRows }
    ]);
  }

  // Tab: chỉ hiện một bảng mỗi lúc
  function showTab(tab) {
    document.querySelectorAll("[data-report-tab]").forEach(button => {
      const on = button.dataset.reportTab === tab;
      button.setAttribute("aria-selected", String(on));
      button.setAttribute("aria-pressed", String(on));
    });
    $("attendanceReportStatsCard").hidden = tab !== "stats";
    $("attendanceReportSlotsCard").hidden = tab !== "slots";
    $("attendanceReportDetailCard").hidden = tab !== "detail";
  }
  document.querySelectorAll("[data-report-tab]").forEach(button =>
    button.addEventListener("click", () => showTab(button.dataset.reportTab), { signal: listeners.signal }));
  showTab("stats");

  $("attendanceReportStudentSearch").addEventListener("input", () => renderDetails(buildSlots().find(slot => slot.key === selectedSlotKey) || null), { signal: listeners.signal });
  $("attendanceReportExport").addEventListener("click", exportReport, { signal: listeners.signal });

  // Admin đọc cả collection; giảng viên chỉ được truy vấn theo từng lớp mình (firestore.rules)
  const classIdsAllowed = allowed.map(([classId]) => classId);
  const watchAll = (adminWatch, classWatch, onRows, label) => {
    const onData = rows => { onRows(rows); render(); $("attendanceReportErr").textContent = ""; };
    const onError = e => { $("attendanceReportErr").textContent = `Không tải được ${label}: ${e.code || e.message}`; };
    stops.push(isAdmin ? adminWatch(onData, onError) : watchEachClass(classWatch, classIdsAllowed, onData, onError));
  };
  watchAll(watchAttendanceSessions, watchClassAttendanceSessions, rows => { sessions = rows; }, "lịch sử phiên");
  watchAll((onData, onError) => watchCollection("attendanceRecords", onData, onError), watchClassAttendanceRecords, rows => { attendanceRecords = rows; }, "bản ghi điểm danh");
  watchAll((onData, onError) => watchCollection("students", onData, onError), watchClassStudents, rows => { students = rows; }, "danh sách lớp");
  render();
  return () => {
    listeners.abort();
    stops.forEach(stop => stop());
  };
}
