import {
  watchAttendanceSessions, watchClassAttendanceRecords, watchClassAttendanceSessions, watchClassStudents, watchCollection, watchEachClass
} from "../lib/firebase.js";
import { downloadXlsx } from "../lib/xlsx.js";
import { bestRecordByStudent } from "../lib/attendance.js";
import { CLASSES } from "./course.js";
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
  unavailable: "Không lấy được GPS"
};

// classIds: các lớp giảng viên được gán; bỏ trống (admin) là mọi lớp
export function startAttendanceReport(classIds = null) {
  let sessions = [], attendanceRecords = [], students = [], selectedSlotKey = "";
  const stops = [];
  const listeners = new AbortController();
  const isAdmin = !classIds;
  const allowed = Object.entries(CLASSES).filter(([classId]) => isAdmin || classIds.includes(classId));

  // Dựng lại bộ lọc mỗi lần mở (đổi tài khoản admin ↔ giảng viên thì danh sách lớp khác nhau)
  $("attendanceReportClass").replaceChildren(new Option(isAdmin ? "Tất cả lớp" : "Tất cả lớp của tôi", ""),
    ...allowed.map(([classId, cls]) => new Option(cls.name, classId)));
  const dates = [...new Set(allowed.flatMap(([, cls]) => cls.sessions.map(session => session.date)))].sort();
  $("attendanceReportDate").replaceChildren(new Option("Tất cả ngày", ""),
    ...dates.map(date => new Option(`${dayLabel(date)} · ${dateLabel(date)}`, date)));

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
    const classId = $("attendanceReportClass").value;
    const date = $("attendanceReportDate").value;
    const state = $("attendanceReportState").value;
    return allSlots.filter(slot => {
      if (classId && slot.classId !== classId) return false;
      if (date && slot.scheduled.date !== date) return false;
      if (state === "active" && !slot.latest?.active) return false;
      if (state === "ended" && (!slot.latest || slot.latest.active)) return false;
      if (state === "unopened" && slot.latest) return false;
      if (state === "issues" && !slot.counts.rejected && !slot.counts.retryPending) return false;
      return true;
    });
  }

  function renderKpis(slots) {
    const totals = slots.reduce((sum, slot) => {
      sum.expected += slot.details.length;
      sum.present += slot.counts.present;
      sum.excused += slot.counts.excused;
      sum.retryPending += slot.counts.retryPending;
      sum.rejected += slot.counts.rejected;
      sum.noRecord += slot.counts.noRecord;
      return sum;
    }, { expected: 0, present: 0, excused: 0, retryPending: 0, rejected: 0, noRecord: 0 });
    const metrics = [
      ["Slot trong bộ lọc", String(slots.length), "Lớp × ngày × buổi"],
      ["Có mặt", String(totals.present), `Tỷ lệ ${percent(totals.present + totals.excused, totals.expected)}`],
      ["Ngoại lệ đã duyệt", String(totals.excused), "Được admin xác nhận"],
      ["Chờ điểm danh lại", String(totals.retryPending), "Đã cấp lượt quét mới"],
      ["Bị từ chối", String(totals.rejected), "Không qua điều kiện GPS"],
      ["Chưa có bản ghi", String(totals.noRecord), "Theo các slot đang lọc"]
    ];
    $("attendanceReportKpis").replaceChildren(...metrics.map(([label, value, hint]) => {
      const card = el("article", "attendance-report-kpi");
      card.append(el("span", null, label), el("strong", null, value), el("small", null, hint));
      return card;
    }));
  }

  function slotSessionLabel(slot) {
    if (!slot.latest) return ["Chưa mở", "unopened"];
    return slot.latest.active ? ["Đang mở", "active"] : ["Đã kết thúc", "ended"];
  }

  function renderSummary(slots, allSlotCount) {
    $("attendanceReportMeta").textContent = `${slots.length} / ${allSlotCount} slot · ${students.length} sinh viên trong danh sách · ${sessions.length} lần mở phiên`;
    $("attendanceReportSlotCount").textContent = `${slots.length} slot`;
    const body = $("attendanceReportSlots");
    body.replaceChildren(...slots.map(slot => {
      const tr = document.createElement("tr");
      if (slot.key === selectedSlotKey) tr.classList.add("attendance-report-selected");
      const day = el("td", "attendance-report-day");
      day.append(el("strong", null, `${dayLabel(slot.scheduled.date)} · ${dateLabel(slot.scheduled.date)}`));
      day.append(el("small", null, `Buổi ${slot.sessionIndex + 1} · ${slot.scheduled.topic}`));
      tr.append(day);
      tr.append(el("td", null, slot.cls.name));
      tr.append(el("td", null, `${slot.scheduled.from}–${slot.scheduled.to} · ${slot.scheduled.room}`));
      const [sessionLabel, sessionKind] = slotSessionLabel(slot);
      const state = el("td");
      state.append(el("span", `attendance-report-badge attendance-report-badge-${sessionKind}`, sessionLabel));
      tr.append(state);
      [String(slot.runs.length), String(slot.details.length), String(slot.counts.present), String(slot.counts.excused), String(slot.counts.retryPending), String(slot.counts.rejected), String(slot.counts.noRecord), percent(slot.counts.present + slot.counts.excused, slot.details.length)].forEach((value, index) => {
        tr.append(el("td", index === 0 || index === 1 ? "mono" : "attendance-report-number", value));
      });
      const action = el("td", "attendance-report-action");
      const button = el("button", "btn btn-ghost btn-sm", "Chi tiết");
      button.type = "button";
      button.addEventListener("click", () => { selectedSlotKey = slot.key; render(); });
      action.append(button);
      tr.append(action);
      return tr;
    }));
    $("attendanceReportEmpty").hidden = slots.length > 0;
  }

  function renderDetails(slot) {
    const body = $("attendanceReportStudents");
    if (!slot) {
      $("attendanceReportDetailTitle").textContent = "Chi tiết sinh viên";
      $("attendanceReportDetailMeta").textContent = "Chọn một slot ở bảng tổng hợp để xem danh sách.";
      body.replaceChildren();
      $("attendanceReportStudentEmpty").hidden = false;
      $("attendanceReportStudentEmpty").textContent = "Chưa có slot phù hợp bộ lọc.";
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
    $("attendanceReportStudentEmpty").textContent = slot.details.length ? "Không có sinh viên khớp tìm kiếm." : "Slot này chưa có sinh viên trong lớp.";
  }

  function render() {
    const allSlots = buildSlots();
    const slots = visibleSlots(allSlots);
    if (!slots.some(slot => slot.key === selectedSlotKey)) selectedSlotKey = slots[0]?.key || "";
    renderKpis(slots);
    renderSummary(slots, allSlots.length);
    renderDetails(slots.find(slot => slot.key === selectedSlotKey) || null);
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
      ["Lớp", $("attendanceReportClass").selectedOptions[0]?.text || "Tất cả lớp"],
      ["Ngày", $("attendanceReportDate").selectedOptions[0]?.text || "Tất cả ngày"],
      ["Trạng thái slot", $("attendanceReportState").selectedOptions[0]?.text || "Tất cả trạng thái"],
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

  $("attendanceReportClass").addEventListener("change", render, { signal: listeners.signal });
  $("attendanceReportDate").addEventListener("change", render, { signal: listeners.signal });
  $("attendanceReportState").addEventListener("change", render, { signal: listeners.signal });
  $("attendanceReportStudentSearch").addEventListener("input", () => renderDetails(visibleSlots(buildSlots()).find(slot => slot.key === selectedSlotKey) || null), { signal: listeners.signal });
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
