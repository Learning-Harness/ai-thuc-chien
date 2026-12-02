import mapboxgl from "mapbox-gl";
import QRCode from "qrcode";
import {
  attendanceExpiry, createAttendanceSession, createManualAttendance, grantAttendanceRetry, readDocument, refreshCurrentUserToken, reviewAttendanceRecord, rotateAttendanceQr, saveAttendanceDocument, signOutUser,
  watchAttendanceCurrent, watchAttendanceSessions, watchDocument, watchClassAttendanceRecords, watchClassAttendanceSessions, watchClassStudents, watchEachClass
} from "../lib/firebase.js";
import { attendanceCode, attendanceQrPayload, bestRecordByStudent, formatAttendanceTime } from "../lib/attendance.js";
import { CLASSES, applySessionEdits } from "./course.js";
import { statusBar, pct, attended } from "../components/att-stats.js";

import "mapbox-gl/dist/mapbox-gl.css";
import "../styles/attendance.css";

const $ = id => document.getElementById(id);
const MAPBOX_TOKEN = import.meta.env.VITE_MAPBOX_ACCESS_TOKEN;
const DEFAULT_FPT_HCM_CENTER = { latitude: 10.84142, longitude: 106.81004 };
// Phiên mở tối đa 15 phút rồi tự kết thúc (trang admin/giảng viên đang mở sẽ đóng phiên khi hết giờ)
const SESSION_MINUTES = 15;
// Lý do tự ghi kèm mỗi thao tác (rules yêu cầu có lý do; giảng viên không phải gõ, bấm là ghi ngay)
const MANUAL_REASON = "Giảng viên ghi có mặt";
const REVIEW_REASON = { excused: "Giảng viên duyệt ngoại lệ", rejected: "Giảng viên đánh dấu vắng mặt" };
const RETRY_REASON = "Giảng viên cho quét lại";
const AUTO_REASONS = new Set([MANUAL_REASON, RETRY_REASON, ...Object.values(REVIEW_REASON)]);
const GPS_LABEL = { inside: "QR", outside: "Ngoài khu vực", poor_accuracy: "GPS kém", unavailable: "Không có GPS" };
// Ngày hôm nay theo giờ Việt Nam (YYYY-MM-DD); buổi có ngày sau hôm nay chưa cho mở phiên hay điểm danh tay
const todayVN = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh" }).format(new Date());
const isFutureSession = session => !!session && session.date > todayVN();
const mmss = ms => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
// Lọc bảng điểm danh theo tên, email hoặc MSSV (không dấu, không phân biệt hoa thường)
const fold = value => String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[đĐ]/g, "d").toLowerCase();
const el = (tag, cls, text) => { const node = document.createElement(tag); if (cls) node.className = cls; if (text != null) node.textContent = text; return node; };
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
  let recordsClassId = "", classRecords = [], classStudents = [], stopStudents = null;
  let qrDataUrl = "", qrRenderVersion = 0;
  let activeQrRotationSeconds = 60, openQrAfterStart = false;
  let map = null, marker = null, currentWatchers = [], stopSessions = null, stopRecords = null;
  let timer = null, rotatingSessions = new Set(), watchedSessionIds = [], renderedSessionId = "";
  let sessionPicked = false; // admin/giảng viên tự chọn buổi thì không tự đổi theo ngày nữa
  const endingSessions = new Set();
  // Gỡ mọi listener khi đổi tài khoản, để lần mở sau (vd. admin rồi giảng viên trên cùng tab) không gắn trùng
  const listeners = new AbortController(), { signal } = listeners;
  const startedMs = session => session.startedAt?.toMillis?.() ?? new Date(session.startedAt || 0).getTime();

  $("attendanceGeofence").hidden = !isAdmin;
  err.textContent = "";
  classSelect.replaceChildren(...allowedClasses.map(id => new Option(CLASSES[id].name, id)));
  fillSessions();
  // Phòng / tên buổi admin sửa ở tab Lớp: cập nhật danh sách buổi, giữ buổi đang chọn
  const stopSessionEdits = watchDocument("schedule/config", cfg => {
    if (!applySessionEdits(cfg?.sessions)) return;
    const keep = sessionSelect.value;
    fillSessions();
    if ([...sessionSelect.options].some(o => o.value === keep)) sessionSelect.value = keep;
  }, e => console.warn(e.code || e));
  signal.addEventListener("abort", stopSessionEdits);

  // Buổi tự chọn: phiên đang mở của lớp; nếu không có thì buổi đang diễn ra hoặc sắp tới gần nhất
  // (giờ lịch học là giờ Việt Nam); qua hết lịch thì chọn buổi cuối
  function targetSessionIndex(classId) {
    const list = CLASSES[classId]?.sessions || [];
    const live = currentByClass.get(classId);
    if (live?.active === true && list[live.sessionIndex]) return live.sessionIndex;
    const now = Date.now();
    const next = list.findIndex(s => new Date(`${s.date}T${s.to}:00+07:00`).getTime() >= now);
    return next === -1 ? list.length - 1 : next;
  }

  function selectTargetSession() {
    const value = `${classSelect.value}:${targetSessionIndex(classSelect.value)}`;
    if (sessionSelect.value !== value && [...sessionSelect.options].some(option => option.value === value)) sessionSelect.value = value;
  }

  function fillSessions() {
    const cls = CLASSES[classSelect.value];
    sessionSelect.replaceChildren(...(cls?.sessions || []).map((session, i) => new Option(
      `${dateLabel(session.date)} · Buổi ${i + 1} · ${session.from}–${session.to} · ${session.topic}`,
      `${classSelect.value}:${i}`
    )));
    selectTargetSession();
    renderHistory();
  }

  function fillSessionOptions() {
    sessionPicked = false;
    fillSessions();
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
          if (!sessionPicked) selectTargetSession();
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
    $("attendanceStart").disabled = live || !sessionSelect.value || !loadedCurrentClasses.has(classSelect.value) || isFutureSession(currentSelection().session);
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
    $("attendanceLiveInfo").textContent = session ? `${dateLabel(session.date)} · ${session.from}–${session.to} · ${session.room}` : "";
    if (current.currentToken) renderQr(current.sessionId, current.currentToken);
    $("attendanceCode").textContent = $("attendanceQrCodeText").textContent = attendanceCode(current.currentToken);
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
      const dataUrl = await QRCode.toDataURL(attendanceQrPayload(sessionId, token), { width: 640, margin: 3, errorCorrectionLevel: "M" });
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
    $("attendanceQrFullscreen").src = qrDataUrl;
    $("attendanceQrCountdown").textContent = mmss(sessionRemainingMs(current));
    $("attendanceQrDialog").showModal();
  }

  const sessionRemainingMs = session => startedMs(session) + SESSION_MINUTES * 60_000 - Date.now();

  function tick() {
    for (const session of currentByClass.values()) {
      if (!session?.active) continue;
      if (sessionRemainingMs(session) <= 0) { endSessionDoc(session); continue; }
      const expiry = session.tokenExpiresAt?.toMillis?.() || 0;
      if (expiry - Date.now() <= 1500 && !rotatingSessions.has(session.sessionId)) rotateToken(session);
    }
    if (!current?.active) return;
    const left = mmss(sessionRemainingMs(current));
    $("attendanceCountdown").textContent = `Còn ${left}`;
    $("attendanceQrCountdown").textContent = left;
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
    if (isFutureSession(session)) { err.textContent = "Buổi này chưa tới ngày học, chưa mở điểm danh được."; return; }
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

  function endSession() {
    if (!current?.active) return;
    $("attendanceEnd").disabled = true;
    endSessionDoc(current);
  }

  // Dùng cho nút Kết thúc và khi phiên hết 15 phút; mỗi phiên chỉ gửi một lần
  async function endSessionDoc(session) {
    if (endingSessions.has(session.sessionId)) return;
    endingSessions.add(session.sessionId);
    const endedAt = new Date(), endedBy = String(user?.email || "").toLowerCase();
    try {
      await Promise.all([
        saveAttendanceDocument(attendanceCurrentPath(session), { active: false, currentToken: "", endedAt, endedBy }),
        saveAttendanceDocument(`attendanceSessions/${session.sessionId}`, { active: false, endedAt, endedBy })
      ]);
    } catch (e) {
      endingSessions.delete(session.sessionId);
      err.textContent = `Không kết thúc được phiên: ${e.code || e.message}`;
      if (session === current) $("attendanceEnd").disabled = false;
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
    const opened = matching.filter(item => !item.manual);
    const latest = opened[0];
    $("attendanceRecordsMeta").textContent = latest
      ? `Phiên mở gần nhất: ${formatAttendanceTime(latest.startedAt)} · ${opened.length} lần mở${opened.length > 1 ? " · bảng gộp kết quả của mọi lần mở" : ""}`
      : isFutureSession(currentSelection().session)
        ? `Buổi này học ngày ${dateLabel(currentSelection().session.date)}, chưa tới ngày nên chưa mở điểm danh được.`
        : "Buổi này chưa mở phiên QR. Vẫn điểm danh tay được.";
    // Theo dõi bản ghi của mọi lần mở buổi này (phiên đang chạy có thể chưa kịp vào danh sách sessions)
    const liveHere = current?.active && current.classId === classId && current.sessionIndex === sessionIndex;
    watchedSessionIds = [...new Set([liveHere ? current.sessionId : "", ...matching.map(item => item.sessionId)].filter(Boolean))];
    // Một listener cho bản ghi của cả lớp đang chọn (giảng viên chỉ được truy vấn theo lớp), lọc theo buổi ở renderRecords
    if (classId && classId !== recordsClassId) {
      stopRecords?.();
      stopStudents?.();
      recordsClassId = classId;
      classRecords = [];
      classStudents = [];
      // Danh sách lớp để thấy cả sinh viên chưa quét và điểm danh tay cho họ
      stopStudents = watchClassStudents(classId, rows => { classStudents = rows; renderRecords(); }, e => { $("attendanceErr").textContent = `Không tải được danh sách lớp: ${e.code || e.message}`; });
      stopRecords = watchClassAttendanceRecords(classId, rows => { classRecords = rows; renderRecords(); }, e => { $("attendanceErr").textContent = `Không tải được bản ghi: ${e.code || e.message}`; });
    }
    renderRecords();
    if (sessionSelect.dataset.key !== sessionKey) sessionSelect.dataset.key = sessionKey;
  }

  // Mỗi sinh viên một hàng (trên điện thoại là một thẻ): tên + email/MSSV, trạng thái, giờ ghi nhận, nút bấm là ghi ngay
  function statusOf(record) {
    if (!record) return ["missing", "Chưa điểm danh"];
    if (record.retryAllowed) return ["retry", "Chờ quét lại"];
    return { present: ["present", "Có mặt"], excused: ["excused", "Ngoại lệ"], rejected: ["rejected", "Vắng / bị từ chối"] }[record.status] || ["rejected", record.status];
  }

  function actionButton(label, cls, onClick) {
    const button = el("button", `btn btn-sm ${cls}`, label);
    button.type = "button";
    button.addEventListener("click", () => onClick(button));
    return button;
  }

  function recordRow(student, record, { name, email, studentId }) {
    const tr = document.createElement("tr");
    if (!record) tr.className = "attendance-row-missing";
    const who = el("td", "att-who");
    who.append(el("b", null, name || "—"), el("small", null, [studentId, email].filter(Boolean).join(" · ")));
    const [kind, label] = statusOf(record);
    const result = el("td", "att-result");
    result.append(el("span", `att-status att-status-${kind}`, label));
    if (record) {
      const how = record.gpsResult === "manual" ? "Điểm danh tay"
        : record.accuracyMeters == null ? (GPS_LABEL[record.gpsResult] || "") : `${GPS_LABEL[record.gpsResult] || "QR"} · ±${Math.round(record.accuracyMeters)} m`;
      if (how) result.append(el("small", "attendance-review-note", how));
      if (record.reviewReason && !AUTO_REASONS.has(record.reviewReason)) result.append(el("small", "attendance-review-note", record.reviewReason));
      if (record.retryHistory?.length) {
        const details = document.createElement("details");
        details.className = "attendance-retry-history";
        details.append(el("summary", null, `${record.retryHistory.length} lần quét trước`));
        const list = document.createElement("ul");
        record.retryHistory.forEach(attempt => list.append(el("li", null, `Lần ${attempt.attempt}: ${attempt.status === "present" ? "Có mặt" : "Bị từ chối"} · ${formatAttendanceTime(attempt.submittedAt)}`)));
        details.append(list);
        result.append(details);
      }
    }
    const time = el("td", "att-time", record ? formatAttendanceTime(record.submittedAt) : "");
    const action = el("td", "att-act");
    if (!record) {
      const button = actionButton("Có mặt", "btn-primary", b => markManual(student, b));
      button.disabled = !manualTargetSession();
      action.append(button);
    } else {
      const sessionIsActive = current?.active === true && current.sessionId === record.sessionId;
      // Bản ghi của lần mở trước trong khi buổi đã được mở lại: sinh viên chỉ cần quét QR của phiên mới
      const reopened = current?.active === true && !sessionIsActive && watchedSessionIds.includes(current.sessionId);
      if (record.status === "rejected") action.append(actionButton("Có mặt", "btn-primary", b => markPresent(record, b)), actionButton("Ngoại lệ", "btn-ghost", b => reviewRecord(record, "excused", b)));
      else action.append(actionButton("Vắng", "btn-ghost att-btn-absent", b => reviewRecord(record, "rejected", b)));
      if (!reopened && sessionIsActive && ["rejected", "excused"].includes(record.status)) {
        const retry = actionButton(record.retryAllowed ? "Chờ quét" : "Quét lại", "btn-ghost", b => grantRetry(record, b));
        retry.disabled = !!record.retryAllowed;
        action.append(retry);
      }
    }
    tr.append(who, result, time, action);
    return tr;
  }

  function renderRecords() {
    const tbody = $("attendanceRows");
    const records = classRecords.filter(record => watchedSessionIds.includes(record.sessionId));
    const query = fold($("attendanceSearch").value.trim());
    const studentByEmail = new Map(classStudents.map(student => [String(student.email || student.id).toLowerCase(), student]));
    const sidOf = email => studentByEmail.get(String(email || "").toLowerCase())?.studentId || "";
    // Tên lấy theo danh sách lớp hiện tại (sinh viên có thể đã sửa tên sau khi điểm danh), không còn thì dùng tên trong bản ghi
    const nameOf = record => studentByEmail.get(String(record.studentEmail || "").toLowerCase())?.name || record.studentName;
    const matches = (name, email) => !query || fold(`${name} ${email} ${sidOf(email)}`).includes(query);
    const allShown = [...bestRecordByStudent(records).values()];
    const recorded = new Set(allShown.map(record => String(record.studentEmail || "").toLowerCase()));
    const allMissing = classStudents.filter(student => !recorded.has(String(student.email || student.id).toLowerCase()));
    renderRunStats(allShown, allMissing);
    // Đã điểm danh ở trên (Có mặt → Ngoại lệ → Bị từ chối, cùng nhóm thì theo tên), chưa điểm danh ở dưới
    const order = record => record.retryAllowed ? 2 : record.status === "present" ? 0 : record.status === "excused" ? 1 : 2;
    const byName = (a, b) => String(a || "").localeCompare(String(b || ""), "vi");
    const shown = allShown.filter(record => matches(nameOf(record), record.studentEmail))
      .sort((a, b) => order(a) - order(b) || byName(nameOf(a), nameOf(b)));
    tbody.replaceChildren(...shown.map(record => recordRow(null, record, { name: nameOf(record), email: record.studentEmail, studentId: sidOf(record.studentEmail) })));
    const missing = allMissing
      .filter(student => matches(student.name, student.email || student.id))
      .sort((a, b) => byName(a.name, b.name));
    tbody.append(...missing.map(student => recordRow(student, null, { name: student.name, email: student.email || student.id, studentId: student.studentId })));
    if (!shown.length && !missing.length) {
      const tr = document.createElement("tr"), td = el("td", "muted", query ? "Không có sinh viên khớp tìm kiếm." : "Lớp chưa có sinh viên.");
      td.colSpan = 4; tr.append(td); tbody.append(tr);
    }
  }

  // Thống kê buổi đang chọn: số lớn "đã điểm danh X/Y", tỉ lệ, thanh trạng thái (không phụ thuộc ô tìm kiếm)
  function renderRunStats(records, missing) {
    const counts = { present: 0, excused: 0, rejected: 0, missing: missing.length };
    records.forEach(record => {
      if (record.retryAllowed) counts.rejected++;
      else if (record.status === "present") counts.present++;
      else if (record.status === "excused") counts.excused++;
      else counts.rejected++;
    });
    const total = records.length + missing.length;
    const done = attended(counts);
    const box = $("attendanceStats");
    const head = el("div", "att-run-head");
    const big = el("div", "att-run-big");
    big.append(el("b", null, `${done}/${total}`), el("span", null, "đã điểm danh"));
    const rate = el("div", `att-run-rate${total && done === total ? " is-full" : ""}`);
    rate.append(el("b", null, total ? `${pct(done, total)}%` : "—"), el("span", null, "tỉ lệ có mặt"));
    head.append(big, rate);
    box.replaceChildren(head, statusBar(counts, total));
  }

  // Phiên để gắn bản ghi điểm danh tay: phiên đang mở của buổi này, không thì lần mở gần nhất.
  // Buổi chưa từng mở thì dùng phiên "điểm danh tay" cố định của buổi (tạo khi ghi bản đầu tiên, không có QR).
  function manualTargetSession() {
    const { classId, sessionIndex, session } = currentSelection();
    if (!session || isFutureSession(session)) return null;
    if (current?.active && current.classId === classId && current.sessionIndex === sessionIndex) return current;
    return sessions.find(item => item.classId === classId && item.sessionIndex === sessionIndex)
      || { sessionId: `manual-${classId}-${sessionIndex}`, classId, sessionIndex, session, needsCreate: true };
  }

  async function markManual(student, button) {
    const target = manualTargetSession();
    if (!target) return;
    const email = String(student.email || student.id).toLowerCase();
    const reason = MANUAL_REASON;
    button.disabled = true;
    try {
      if (target.needsCreate) {
        const { session } = target;
        await saveAttendanceDocument(`attendanceSessions/${target.sessionId}`, {
          sessionId: target.sessionId, classId: target.classId, sessionIndex: target.sessionIndex,
          date: session.date, from: session.from, to: session.to, room: session.room, topic: session.topic,
          active: false, manual: true, startedBy: String(user?.email || "").toLowerCase(), startedAt: new Date()
        });
      }
      await createManualAttendance(`${target.sessionId}_${email}`, {
        sessionId: target.sessionId, classId: target.classId, studentEmail: email,
        studentName: String(student.name || "").slice(0, 120),
        status: "present", gpsResult: "manual", accuracyMeters: null, attemptCount: 1, retryAllowed: false,
        reviewReason: reason, reviewedBy: String(user?.email || "").toLowerCase()
      });
      err.textContent = "";
    } catch (e) {
      button.disabled = false;
      err.textContent = `Không điểm danh tay được: ${e.code || e.message}`;
    }
  }

  // Sinh viên đã có bản ghi bị từ chối / vắng: giảng viên xác nhận có mặt ngay, không cần mở phiên hay nhập lý do
  async function markPresent(record, button) {
    button.disabled = true;
    try {
      await reviewAttendanceRecord(record.id, {
        status: "present",
        reviewReason: MANUAL_REASON,
        reviewedBy: String(user?.email || "").toLowerCase(),
        retryAllowed: false
      });
      err.textContent = "";
    } catch (e) {
      button.disabled = false;
      err.textContent = `Không ghi có mặt được: ${e.code || e.message}`;
    }
  }

  async function reviewRecord(record, nextStatus, button) {
    button.disabled = true;
    try {
      await reviewAttendanceRecord(record.id, {
        status: nextStatus,
        reviewReason: REVIEW_REASON[nextStatus],
        reviewedBy: String(user?.email || "").toLowerCase(),
        retryAllowed: false
      });
      err.textContent = "";
    } catch (e) {
      button.disabled = false;
      err.textContent = `Không sửa được bản ghi: ${e.code || e.message}`;
    }
  }

  async function grantRetry(record, button) {
    if (!["rejected", "excused"].includes(record.status) || record.retryAllowed) return;
    if (!current?.active || current.sessionId !== record.sessionId) {
      err.textContent = "Hãy mở đúng phiên điểm danh để sinh viên có QR đang hoạt động và quét lại.";
      return;
    }
    const reason = RETRY_REASON;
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
  sessionSelect.addEventListener("change", () => { sessionPicked = true; renderCurrent(); renderHistory(); }, { signal });
  $("attendanceSearch").addEventListener("input", () => renderRecords(), { signal });
  $("attendanceStart").addEventListener("click", startSession, { signal });
  $("attendanceEnd").addEventListener("click", endSession, { signal });
  $("attendanceQrOpen").addEventListener("click", openFullscreenQr, { signal });
  $("attendanceQrClose").addEventListener("click", () => $("attendanceQrDialog").close(), { signal });
  $("attendanceQrDialog").addEventListener("click", event => { if (event.target === $("attendanceQrDialog")) $("attendanceQrDialog").close(); }, { signal });
  $("geofenceRadius").addEventListener("input", updateCircle, { signal });
  $("geofenceSave").addEventListener("click", saveGeofence, { signal });
  // Bản đồ tạo khi tab Cấu hình đang ẩn: vẽ lại kích thước khi mở tab
  $("attendanceTabConfig").addEventListener("click", () => requestAnimationFrame(() => map?.resize()), { signal });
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
    currentWatchers.forEach(stop => stop()); stopSessions?.(); stopRecords?.(); stopStudents?.();
    map?.remove();
  };
}
