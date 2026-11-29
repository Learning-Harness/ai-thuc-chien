import mapboxgl from "mapbox-gl";
import QRCode from "qrcode";
import {
  attendanceExpiry, createAttendanceSession, grantAttendanceRetry, readDocument, refreshCurrentUserToken, reviewAttendanceRecord, rotateAttendanceQr, saveAttendanceDocument, signOutUser,
  watchAttendanceCurrent, watchAttendanceSessions, watchClassAttendanceRecords, watchClassAttendanceSessions, watchEachClass
} from "../lib/firebase.js";
import { attendanceQrPayload, bestRecordByStudent, formatAttendanceTime } from "../lib/attendance.js";
import { wireDialog } from "../components/dialog.js";
import { CLASSES } from "./course.js";

import "mapbox-gl/dist/mapbox-gl.css";
import "../styles/attendance.css";

const $ = id => document.getElementById(id);
const MAPBOX_TOKEN = import.meta.env.VITE_MAPBOX_ACCESS_TOKEN;
const DEFAULT_FPT_HCM_CENTER = { latitude: 10.84142, longitude: 106.81004 };
const el = (tag, cls, text) => { const node = document.createElement(tag); if (cls) node.className = cls; if (text != null) node.textContent = text; return node; };
let reasonDialogReady = false;
let reasonDialogResolve = null;

function bindReasonDialog() {
  if (reasonDialogReady) return;
  const dialog = $("attendanceReasonDialog");
  const form = $("attendanceReasonForm");
  const input = $("attendanceReasonInput");
  const error = $("attendanceReasonError");
  wireDialog(dialog);
  dialog.addEventListener("close", () => {
    const resolve = reasonDialogResolve;
    reasonDialogResolve = null;
    resolve?.(null);
  });
  form.addEventListener("submit", event => {
    event.preventDefault();
    const reason = input.value.trim();
    if (reason.length < 5) {
      error.textContent = "Vui lòng nhập ít nhất 5 ký tự.";
      input.setAttribute("aria-invalid", "true");
      input.focus();
      return;
    }
    const resolve = reasonDialogResolve;
    reasonDialogResolve = null;
    dialog.close();
    resolve?.(reason);
  });
  input.addEventListener("input", () => {
    error.textContent = "";
    input.removeAttribute("aria-invalid");
  });
  reasonDialogReady = true;
}

function requestAttendanceReason({ title, description, confirmLabel }) {
  bindReasonDialog();
  const dialog = $("attendanceReasonDialog");
  if (dialog.open) return Promise.resolve(null);
  $("attendanceReasonTitle").textContent = title;
  $("attendanceReasonDescription").textContent = description;
  $("attendanceReasonSubmit").textContent = confirmLabel;
  $("attendanceReasonInput").value = "";
  $("attendanceReasonInput").removeAttribute("aria-invalid");
  $("attendanceReasonError").textContent = "";
  return new Promise(resolve => {
    reasonDialogResolve = resolve;
    dialog.showModal();
    requestAnimationFrame(() => $("attendanceReasonInput").focus());
  });
}

function dateLabel(iso) {
  const [year, month, day] = iso.split("-");
  return `${day}/${month}/${year}`;
}

function circleFeature(center, radius) {
  const coords = [];
  const earth = 6371008.8;
  const lat = center.latitude * Math.PI / 180;
  const lng = center.longitude * Math.PI / 180;
  const angular = radius / earth;
  for (let i = 0; i <= 64; i++) {
    const bearing = 2 * Math.PI * i / 64;
    const nextLat = Math.asin(Math.sin(lat) * Math.cos(angular) + Math.cos(lat) * Math.sin(angular) * Math.cos(bearing));
    const nextLng = lng + Math.atan2(Math.sin(bearing) * Math.sin(angular) * Math.cos(lat), Math.cos(angular) - Math.sin(lat) * Math.sin(nextLat));
    coords.push([nextLng * 180 / Math.PI, nextLat * 180 / Math.PI]);
  }
  return { type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [coords] } };
}

// classIds: các lớp giảng viên được gán; bỏ trống (admin) là mọi lớp. Giảng viên không thấy phần cấu hình GPS (chỉ admin ghi).
export function startAttendanceAdmin(user, classIds = null) {
  const classSelect = $("attendanceClass"), sessionSelect = $("attendanceSession");
  const err = $("attendanceErr"), mapErr = $("mapErr");
  const isAdmin = !classIds;
  const allowedClasses = (classIds || Object.keys(CLASSES)).filter(id => CLASSES[id]);
  let current = null, currentByClass = new Map(), loadedCurrentClasses = new Set(), sessions = [], config = null, center = null;
  let recordsClassId = "", classRecords = [];
  let qrDataUrl = "", qrRenderVersion = 0;
  let activeQrRotationSeconds = 60, openQrAfterStart = false;
  let map = null, marker = null, currentWatchers = [], stopSessions = null, stopRecords = null;
  let timer = null, rotatingSessions = new Set(), watchedSessionIds = [], renderedSessionId = "";
  // Gỡ mọi listener khi đổi tài khoản, để lần mở sau (vd. admin rồi giảng viên trên cùng tab) không gắn trùng
  const listeners = new AbortController(), { signal } = listeners;
  const startedMs = session => session.startedAt?.toMillis?.() ?? new Date(session.startedAt || 0).getTime();

  $("attendanceGeofence").hidden = !isAdmin;
  err.textContent = "";
  classSelect.replaceChildren(...allowedClasses.map(id => new Option(CLASSES[id].name, id)));
  fillSessions();

  function fillSessions() {
    const cls = CLASSES[classSelect.value];
    sessionSelect.replaceChildren(...(cls?.sessions || []).map((session, i) => new Option(
      `${dateLabel(session.date)} · Buổi ${i + 1} · ${session.from}–${session.to} · ${session.topic}`,
      `${classSelect.value}:${i}`
    )));
    renderHistory();
  }

  function fillSessionOptions() {
    const old = sessionSelect.value;
    fillSessions();
    if ([...sessionSelect.options].some(option => option.value === old)) sessionSelect.value = old;
  }

  function currentSelection() {
    const [classId, index] = sessionSelect.value.split(":");
    return { classId, sessionIndex: Number(index), session: CLASSES[classId]?.sessions?.[Number(index)] };
  }

  function attendanceCurrentPath(session) {
    return session?._legacyGlobal ? "attendance/current" : `attendanceCurrent/${session.classId}`;
  }

  function watchClassCurrents() {
    for (const classId of allowedClasses) {
      currentWatchers.push(watchAttendanceCurrent(classId, doc => {
        loadedCurrentClasses.add(classId);
        if (doc) currentByClass.set(classId, doc);
        else currentByClass.delete(classId);
        if (classSelect.value === classId) {
          current = doc;
          renderCurrent();
          renderHistory();
        }
        ensureRotationTimer();
      }, e => { err.textContent = `Không tải được phiên ${CLASSES[classId]?.short || classId}: ${e.code || e.message}`; }));
    }
  }

  function ensureRotationTimer() {
    const hasActiveSession = [...currentByClass.values()].some(session => session?.active === true);
    if (hasActiveSession && !timer) timer = setInterval(tick, 1000);
    else if (!hasActiveSession && timer) { clearInterval(timer); timer = null; }
  }

  async function initializeMap() {
    // Đọc ban đầu chỉ để nạp tâm đã lưu; lỗi kết nối tạm thời không chặn bản đồ hiển thị.
    config = await readDocument("attendance/config").catch(() => null);
    center = config?.center && Number.isFinite(config.center.latitude) && Number.isFinite(config.center.longitude)
      ? config.center
      : DEFAULT_FPT_HCM_CENTER;
    $("geofenceRadius").value = config?.radiusMeters ?? "100";
    $("geofenceAccuracy").value = config?.accuracyThresholdMeters ?? "100";
    $("attendanceQrRotationSeconds").value = config?.qrRotationSeconds ?? "60";

    if (!MAPBOX_TOKEN) {
      mapErr.textContent = "Thiếu VITE_MAPBOX_ACCESS_TOKEN. Thêm public token vào .env.local rồi khởi động lại dev server để dùng bản đồ.";
      return;
    }
    mapboxgl.accessToken = MAPBOX_TOKEN;
    map = new mapboxgl.Map({
      container: "geofenceMap",
      style: "mapbox://styles/mapbox/streets-v12",
      center: [center.longitude, center.latitude],
      zoom: 15,
      attributionControl: true
    });
    map.addControl(new mapboxgl.NavigationControl(), "top-right");
    map.on("load", () => {
      map.addSource("geofence", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      map.addLayer({ id: "geofence-fill", type: "fill", source: "geofence", paint: { "fill-color": "#f97316", "fill-opacity": 0.13 } });
      map.addLayer({ id: "geofence-line", type: "line", source: "geofence", paint: { "line-color": "#f97316", "line-width": 2 } });
      if (center) setCenter(center, false);
      map.resize();
    });
    map.on("click", event => setCenter({ latitude: event.lngLat.lat, longitude: event.lngLat.lng }));
  }

  function setCenter(next, fly = true) {
    center = next;
    if (!map || !map.isStyleLoaded()) return;
    if (!marker) {
      marker = new mapboxgl.Marker({ color: "#f97316", draggable: true }).setLngLat([center.longitude, center.latitude]).addTo(map);
      marker.on("dragend", () => {
        const point = marker.getLngLat();
        setCenter({ latitude: point.lat, longitude: point.lng }, false);
      });
    } else marker.setLngLat([center.longitude, center.latitude]);
    const radius = Math.max(1, Number($("geofenceRadius").value) || 100);
    map.getSource("geofence")?.setData(circleFeature(center, radius));
    if (fly) map.flyTo({ center: [center.longitude, center.latitude], zoom: Math.max(map.getZoom(), 15) });
  }

  function updateCircle() {
    if (center && map?.isStyleLoaded()) map.getSource("geofence")?.setData(circleFeature(center, Math.max(1, Number($("geofenceRadius").value) || 100)));
  }

  function renderCurrent() {
    const live = current?.active === true;
    $("attendanceLive").hidden = !live;
    $("attendanceStart").disabled = live || !sessionSelect.value || !loadedCurrentClasses.has(classSelect.value);
    $("attendanceEnd").disabled = !live;
    if (!live) {
      if (renderedSessionId) {
        renderedSessionId = "";
        qrRenderVersion++;
        qrDataUrl = "";
        $("attendanceQrOpen").disabled = true;
        $("attendanceQr").removeAttribute("src");
        if ($("attendanceQrDialog").open) $("attendanceQrDialog").close();
      }
      ensureRotationTimer();
      return;
    }
    if (renderedSessionId && renderedSessionId !== current.sessionId && $("attendanceQrDialog").open) $("attendanceQrDialog").close();
    renderedSessionId = current.sessionId;
    const cls = CLASSES[current.classId];
    const session = cls?.sessions?.[current.sessionIndex];
    activeQrRotationSeconds = Number(current.qrRotationSeconds) || Number(config?.qrRotationSeconds) || 60;
    $("attendanceLiveTitle").textContent = `${cls?.short || current.classId} · ${session?.topic || "Buổi học"}`;
    $("attendanceLiveInfo").textContent = `${session ? dateLabel(session.date) + " · " + session.from + "–" + session.to + " · " + session.room : ""} · QR đang hoạt động`;
    if (current.currentToken) renderQr(current.sessionId, current.currentToken);
    ensureRotationTimer();
    tick();
  }

  async function renderQr(sessionId, token) {
    const version = ++qrRenderVersion;
    qrDataUrl = "";
    $("attendanceQrOpen").disabled = true;
    $("attendanceQr").removeAttribute("src");
    $("attendanceQrFullscreen").removeAttribute("src");
    try {
      const dataUrl = await QRCode.toDataURL(attendanceQrPayload(sessionId, token), { width: 640, margin: 3, errorCorrectionLevel: "H" });
      if (version !== qrRenderVersion || current?.sessionId !== sessionId || current?.currentToken !== token) return;
      qrDataUrl = dataUrl;
      $("attendanceQr").src = dataUrl;
      if ($("attendanceQrDialog").open) $("attendanceQrFullscreen").src = dataUrl;
      $("attendanceQrOpen").disabled = false;
      if (openQrAfterStart && current?.active && current.sessionId === sessionId) {
        openQrAfterStart = false;
        openFullscreenQr();
      }
    } catch (e) { err.textContent = `Không tạo được QR: ${e.message}`; }
  }

  function openFullscreenQr() {
    if (!current?.active || !qrDataUrl) return;
    const cls = CLASSES[current.classId];
    const session = cls?.sessions?.[current.sessionIndex];
    $("attendanceQrClass").textContent = cls?.name || current.classId;
    $("attendanceQrDialogTitle").textContent = session?.topic || "Buổi học";
    $("attendanceQrInfo").textContent = session ? `${dateLabel(session.date)} · ${session.from}–${session.to} · ${session.room}` : "";
    $("attendanceQrFullscreen").src = qrDataUrl;
    $("attendanceQrCountdown").textContent = $("attendanceCountdown").textContent;
    $("attendanceQrDialog").showModal();
  }

  function tick() {
    for (const session of currentByClass.values()) {
      if (!session?.active) continue;
      const expiry = session.tokenExpiresAt?.toMillis?.() || 0;
      if (expiry - Date.now() <= 1500 && !rotatingSessions.has(session.sessionId)) rotateToken(session);
    }
    if (!current?.active) return;
    const expiry = current.tokenExpiresAt?.toMillis?.() || 0;
    const remaining = expiry - Date.now();
    $("attendanceCountdown").textContent = remaining > 0
      ? `Mã hiện tại hết hạn sau ${Math.ceil(remaining / 1000)} giây`
      : "Đang làm mới mã điểm danh…";
    $("attendanceQrCountdown").textContent = $("attendanceCountdown").textContent;
  }

  async function rotateToken(session) {
    if (!session?.active || rotatingSessions.has(session.sessionId)) return;
    rotatingSessions.add(session.sessionId);
    const token = crypto.randomUUID().replaceAll("-", "");
    try {
      await rotateAttendanceQr(
        attendanceCurrentPath(session), session.sessionId, token,
        attendanceExpiry(Date.now() + (Number(session.qrRotationSeconds) || Number(config?.qrRotationSeconds) || 60) * 1000)
      );
    } catch (e) {
      err.textContent = `Không đổi được mã QR: ${e.code || e.message}`;
    } finally { rotatingSessions.delete(session.sessionId); }
  }

  async function startSession() {
    err.textContent = "";
    if (current?.active) return;
    const { classId, sessionIndex, session } = currentSelection();
    if (!session) { err.textContent = "Chọn lớp và buổi học hợp lệ."; return; }
    if (!loadedCurrentClasses.has(classId)) { err.textContent = "Đang tải trạng thái điểm danh của lớp. Hãy thử lại sau giây lát."; return; }
    try {
      await refreshCurrentUserToken();
      config = await readDocument("attendance/config");
    } catch (e) {
      if (import.meta.env.DEV && e.code === "auth/invalid-refresh-token") {
        await signOutUser();
        $("loginErr").textContent = "Phiên đăng nhập Auth Emulator đã hết hạn. Đăng nhập nhanh · Quản trị rồi thử lại.";
        return;
      }
      err.textContent = e.code === "unavailable"
        ? "Không kết nối được Firestore Emulator. Hãy dùng cùng địa chỉ host với emulator (ví dụ http://192.168.1.3:5173) hoặc khởi động npm run emulators:lan."
        : `Không đọc được cấu hình GPS: ${e.code || e.message}`;
      return;
    }
    if (!config?.center || !Number.isFinite(config.radiusMeters) || !Number.isFinite(config.accuracyThresholdMeters)) {
      err.textContent = "Chưa lưu cấu hình điểm danh. Hãy xác nhận tâm và phạm vi GPS, thời gian đổi QR rồi bấm Lưu cấu hình trước khi Bắt đầu.";
      return;
    }
    activeQrRotationSeconds = Number(config.qrRotationSeconds) || 60;
    const sessionId = crypto.randomUUID();
    const initialToken = crypto.randomUUID().replaceAll("-", "");
    const doc = {
      sessionId, classId, sessionIndex, date: session.date, from: session.from, to: session.to,
      room: session.room, topic: session.topic, active: true,
      startedBy: String(user?.email || "").toLowerCase(), startedAt: new Date(),
      qrRotationSeconds: activeQrRotationSeconds,
      currentToken: initialToken, tokenExpiresAt: attendanceExpiry(Date.now() + activeQrRotationSeconds * 1000)
    };
    $("attendanceStart").disabled = true;
    openQrAfterStart = true;
    try {
      const { currentToken, tokenExpiresAt, ...sessionHistory } = doc;
      const started = await createAttendanceSession(classId, sessionId, doc, sessionHistory);
      if (!started) {
        openQrAfterStart = false;
        err.textContent = "Lớp này đã có phiên điểm danh đang chạy. Chọn lớp khác hoặc kết thúc phiên hiện tại trước.";
        $("attendanceStart").disabled = false;
        return;
      }
      currentByClass.set(classId, doc);
      current = doc;
      ensureRotationTimer();
      renderCurrent();
      renderHistory();
      err.textContent = "";
    } catch (e) {
      openQrAfterStart = false;
      err.textContent = `Không mở được phiên: ${e.code || e.message}`;
      $("attendanceStart").disabled = false;
    }
  }

  async function endSession() {
    if (!current?.active) return;
    $("attendanceEnd").disabled = true;
    const endedAt = new Date();
    try {
      await Promise.all([
        saveAttendanceDocument(attendanceCurrentPath(current), { active: false, currentToken: "", endedAt, endedBy: String(user?.email || "").toLowerCase() }),
        saveAttendanceDocument(`attendanceSessions/${current.sessionId}`, { active: false, endedAt, endedBy: String(user?.email || "").toLowerCase() })
      ]);
    } catch (e) {
      err.textContent = `Không kết thúc được phiên: ${e.code || e.message}`;
      $("attendanceEnd").disabled = false;
    }
  }

  async function saveGeofence() {
    mapErr.textContent = "";
    const radiusMeters = Number($("geofenceRadius").value);
    const accuracyThresholdMeters = Number($("geofenceAccuracy").value);
    const qrRotationSeconds = Number($("attendanceQrRotationSeconds").value);
    if (!center) { mapErr.textContent = "Bấm lên bản đồ để chọn tâm khuôn viên trước."; return; }
    if (!Number.isInteger(radiusMeters) || radiusMeters < 1 || radiusMeters > 50000) { mapErr.textContent = "Bán kính phải là số nguyên từ 1 đến 50.000 mét."; return; }
    if (!Number.isInteger(accuracyThresholdMeters) || accuracyThresholdMeters < 1 || accuracyThresholdMeters > 1000) { mapErr.textContent = "Sai số GPS tối đa phải là số nguyên từ 1 đến 1.000 mét."; return; }
    if (!Number.isInteger(qrRotationSeconds) || qrRotationSeconds < 10 || qrRotationSeconds > 600) { mapErr.textContent = "Thời gian đổi mã QR phải là số nguyên từ 10 đến 600 giây."; return; }
    $("geofenceSave").disabled = true;
    try {
      config = { center, radiusMeters, accuracyThresholdMeters, qrRotationSeconds, configuredBy: String(user?.email || "").toLowerCase() };
      await saveAttendanceDocument("attendance/config", config);
      mapErr.textContent = "Đã lưu cấu hình GPS và thời gian đổi mã QR.";
      updateCircle();
    } catch (e) { mapErr.textContent = `Không lưu được: ${e.code || e.message}`; }
    finally { $("geofenceSave").disabled = false; }
  }

  function renderHistory() {
    const { classId, sessionIndex } = currentSelection();
    const sessionKey = `${classId}:${sessionIndex}`;
    const matching = sessions.filter(item => item.classId === classId && item.sessionIndex === sessionIndex);
    const latest = matching[0];
    $("attendanceRecordsMeta").textContent = latest
      ? `Phiên mở gần nhất: ${formatAttendanceTime(latest.startedAt)} · ${matching.length} lần mở${matching.length > 1 ? " · bảng gộp kết quả của mọi lần mở" : ""}`
      : "Buổi này chưa có phiên điểm danh.";
    // Theo dõi bản ghi của mọi lần mở buổi này (phiên đang chạy có thể chưa kịp vào danh sách sessions)
    const liveHere = current?.active && current.classId === classId && current.sessionIndex === sessionIndex;
    watchedSessionIds = [...new Set([liveHere ? current.sessionId : "", ...matching.map(item => item.sessionId)].filter(Boolean))];
    // Một listener cho bản ghi của cả lớp đang chọn (giảng viên chỉ được truy vấn theo lớp), lọc theo buổi ở renderRecords
    if (classId && classId !== recordsClassId) {
      stopRecords?.();
      recordsClassId = classId;
      classRecords = [];
      stopRecords = watchClassAttendanceRecords(classId, rows => { classRecords = rows; renderRecords(); }, e => { $("attendanceErr").textContent = `Không tải được bản ghi: ${e.code || e.message}`; });
    }
    renderRecords();
    if (sessionSelect.dataset.key !== sessionKey) sessionSelect.dataset.key = sessionKey;
  }

  function renderRecords() {
    const tbody = $("attendanceRows");
    const records = classRecords.filter(record => watchedSessionIds.includes(record.sessionId));
    const shown = [...bestRecordByStudent(records).values()];
    tbody.replaceChildren(...shown.map(record => {
      const tr = document.createElement("tr");
      const outcome = record.retryAllowed
        ? "Được điểm danh lại · chờ sinh viên quét"
        : record.status === "present" ? "Có mặt" : record.status === "excused" ? "Ngoại lệ đã duyệt" : "Bị từ chối";
      [record.studentName || "—", record.studentEmail || "—"].forEach(value => tr.append(el("td", null, value)));
      const result = el("td");
      result.append(el("span", null, `${outcome} · ${record.gpsResult || "—"}`));
      if (record.reviewReason) result.append(el("small", "attendance-review-note", record.reviewReason));
      if (record.retryHistory?.length) {
        const details = document.createElement("details");
        details.className = "attendance-retry-history";
        details.append(el("summary", null, `Lịch sử ${record.retryHistory.length} lần trước`));
        const list = document.createElement("ul");
        record.retryHistory.forEach(attempt => list.append(el("li", null, `Lần ${attempt.attempt}: ${attempt.status === "present" ? "Có mặt" : "Bị từ chối"} · ${attempt.gpsResult || "—"} · sai số ${attempt.accuracyMeters == null ? "không có" : Math.round(attempt.accuracyMeters) + " m"} · ${formatAttendanceTime(attempt.submittedAt)}${attempt.retryReason ? " · " + attempt.retryReason : ""}`)));
        details.append(list);
        result.append(details);
      }
      tr.append(result);
      [record.accuracyMeters == null ? "Không có" : `${Math.round(record.accuracyMeters)} m`, formatAttendanceTime(record.submittedAt)].forEach(value => tr.append(el("td", null, value)));
      const action = el("td");
      const sessionIsActive = current?.active === true && current.sessionId === record.sessionId;
      // Bản ghi của lần mở trước trong khi buổi đã được mở lại: sinh viên chỉ cần quét QR của phiên mới
      const reopened = current?.active === true && !sessionIsActive && watchedSessionIds.includes(current.sessionId);
      if (reopened && record.status === "rejected") {
        const retry = el("button", "btn btn-ghost btn-sm", "Sinh viên quét lại trong phiên mới");
        retry.type = "button";
        retry.disabled = true;
        action.append(retry);
      } else if (!reopened && ["rejected", "excused"].includes(record.status)) {
        const retry = el("button", "btn btn-primary btn-sm", record.retryAllowed
          ? "Đã cho phép · chờ quét"
          : sessionIsActive ? "Cho điểm danh lại" : "Mở phiên để điểm danh lại");
        retry.type = "button";
        retry.disabled = !!record.retryAllowed || !sessionIsActive;
        retry.addEventListener("click", () => grantRetry(record, retry));
        action.append(retry);
      }
      const button = el("button", "btn btn-ghost btn-sm", record.status === "rejected" ? "Duyệt ngoại lệ" : "Đánh dấu vắng mặt");
      button.type = "button";
      button.addEventListener("click", () => reviewRecord(record));
      action.append(button);
      tr.append(action);
      return tr;
    }));
    if (!records.length) {
      const tr = document.createElement("tr"), td = el("td", "muted", "Chưa có bản ghi cho phiên này.");
      td.colSpan = 6; tr.append(td); tbody.append(tr);
    }
  }

  async function reviewRecord(record) {
    const nextStatus = record.status === "rejected" ? "excused" : "rejected";
    const action = nextStatus === "excused" ? "duyệt ngoại lệ" : "đánh dấu sinh viên vắng mặt";
    const reason = await requestAttendanceReason({
      title: nextStatus === "excused" ? "Duyệt ngoại lệ" : "Đánh dấu vắng mặt",
      description: `Nhập lý do ${action}. Lý do sẽ được lưu cùng bản ghi.`,
      confirmLabel: nextStatus === "excused" ? "Duyệt ngoại lệ" : "Đánh dấu vắng mặt"
    });
    if (reason == null) return;
    try {
      await reviewAttendanceRecord(record.id, {
        status: nextStatus,
        reviewReason: reason,
        reviewedBy: String(user?.email || "").toLowerCase(),
        retryAllowed: false
      });
      err.textContent = "Đã lưu điều chỉnh kèm lý do.";
    } catch (e) { err.textContent = `Không sửa được bản ghi: ${e.code || e.message}`; }
  }

  async function grantRetry(record, button) {
    if (!["rejected", "excused"].includes(record.status) || record.retryAllowed) return;
    if (!current?.active || current.sessionId !== record.sessionId) {
      err.textContent = "Hãy mở đúng phiên điểm danh để sinh viên có QR đang hoạt động và quét lại.";
      return;
    }
    const reason = await requestAttendanceReason({
      title: "Cho phép điểm danh lại",
      description: `Cấp một lượt quét QR mới cho ${record.studentName || record.studentEmail}. Nhập lý do để lưu vào lịch sử.`,
      confirmLabel: "Cho điểm danh lại"
    });
    if (reason == null) return;
    if (button) button.disabled = true;
    err.textContent = "Đang cấp lượt điểm danh lại…";
    const attemptCount = Math.max(1, Number(record.attemptCount) || 1);
    const retryHistory = [...(record.retryHistory || []), {
      attempt: attemptCount,
      status: record.status,
      gpsResult: record.gpsResult || "unavailable",
      accuracyMeters: record.accuracyMeters ?? null,
      submittedAt: record.submittedAt || null,
      retryReason: reason
    }];
    try {
      await refreshCurrentUserToken();
      await grantAttendanceRetry(record.id, {
        retryAllowed: true,
        retryReason: reason,
        retryAllowedBy: String(user?.email || "").toLowerCase(),
        attemptCount,
        retryHistory
      });
      err.textContent = "Đã cho phép điểm danh lại; sinh viên hãy quét QR mới trong thời gian còn hiệu lực.";
    } catch (e) {
      if (import.meta.env.DEV && e.code === "auth/invalid-refresh-token") {
        await signOutUser();
        $("loginErr").textContent = "Phiên đăng nhập Auth Emulator đã hết hạn. Đăng nhập nhanh · Quản trị rồi thử lại.";
        return;
      }
      err.textContent = e.code === "permission-denied"
        ? "Firestore Emulator từ chối thao tác. Kiểm tra tài khoản quản trị và rules đang chạy trên emulator."
        : `Không cấp được lượt điểm danh lại: ${e.code || e.message}`;
    } finally {
      if (button?.isConnected) button.disabled = !!record.retryAllowed;
    }
  }

  classSelect.addEventListener("change", () => {
    fillSessionOptions();
    current = currentByClass.get(classSelect.value) || null;
    renderCurrent();
    renderHistory();
  }, { signal });
  sessionSelect.addEventListener("change", renderHistory, { signal });
  $("attendanceStart").addEventListener("click", startSession, { signal });
  $("attendanceEnd").addEventListener("click", endSession, { signal });
  $("attendanceQrOpen").addEventListener("click", openFullscreenQr, { signal });
  $("attendanceQrClose").addEventListener("click", () => $("attendanceQrDialog").close(), { signal });
  $("attendanceQrDialog").addEventListener("click", event => { if (event.target === $("attendanceQrDialog")) $("attendanceQrDialog").close(); }, { signal });
  $("geofenceRadius").addEventListener("input", updateCircle, { signal });
  $("geofenceSave").addEventListener("click", saveGeofence, { signal });
  $("geofenceLocate").addEventListener("click", () => {
    if (!navigator.geolocation) { mapErr.textContent = "Thiết bị admin không hỗ trợ định vị."; return; }
    navigator.geolocation.getCurrentPosition(pos => setCenter({ latitude: pos.coords.latitude, longitude: pos.coords.longitude }), e => { mapErr.textContent = `Không lấy được vị trí thiết bị: ${e.message}`; }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
  }, { signal });
  watchClassCurrents();
  // Mới nhất trước; giảng viên chỉ được truy vấn phiên theo từng lớp mình
  const onSessions = rows => { sessions = [...rows].sort((a, b) => startedMs(b) - startedMs(a)); renderHistory(); };
  const onSessionsError = e => { err.textContent = `Không tải được lịch sử phiên: ${e.code || e.message}`; };
  stopSessions = isAdmin
    ? watchAttendanceSessions(onSessions, onSessionsError)
    : watchEachClass(watchClassAttendanceSessions, allowedClasses, onSessions, onSessionsError);
  if (isAdmin) initializeMap();

  return () => {
    listeners.abort();
    if (timer) clearInterval(timer);
    currentWatchers.forEach(stop => stop()); stopSessions?.(); stopRecords?.();
    map?.remove();
  };
}
