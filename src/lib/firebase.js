import { initializeApp } from "firebase/app";
import { getAuth, GoogleAuthProvider, signInWithPopup, signInWithCredential, signOut, onAuthStateChanged, connectAuthEmulator } from "firebase/auth";
import { Timestamp, call, initBackend, listen, serverTimestamp } from "./backend.js";
import { firebaseConfig } from "./firebase-config.js";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);

// Development dùng Auth emulator để không đăng nhập nhầm tài khoản thật; dữ liệu nằm ở backend local (npm run server:dev, cổng 8790).
// Riêng `npm run dev:prod-api` (mode prod-api): đăng nhập Google thật và gọi backend thật qua VITE_API_URL — ghi vào dữ liệu thật.
// Có VITE_API_URL (vd. trong .env.local) là gọi backend thật, nên cũng đăng nhập Google thật (backend thật không nhận token emulator).
const useAuthEmulator = import.meta.env.DEV && import.meta.env.MODE !== "prod-api" && !import.meta.env.VITE_API_URL;
if (useAuthEmulator) {
  const emulatorHost = import.meta.env.VITE_FIREBASE_EMULATOR_HOST || window.location.hostname || "127.0.0.1";
  connectAuthEmulator(auth, `http://${emulatorHost}:9099`, { disableWarnings: true });
}

// Dữ liệu đi qua backend riêng (src/lib/backend.js); Firebase chỉ còn lo đăng nhập Google và cấp ID token
// Phiên không làm mới được token (vd. phiên của Auth emulator còn lưu khi chuyển sang `npm run dev:prod-api`):
// SDK không tự đăng xuất với các mã này, nên đăng xuất để quay về màn hình đăng nhập thay vì thử lại mãi.
const DEAD_SESSION = new Set(["auth/invalid-refresh-token", "auth/user-token-expired", "auth/user-disabled", "auth/user-not-found", "auth/invalid-user-token"]);
initBackend({
  token: async (forceRefresh) => {
    await auth.authStateReady();
    if (!auth.currentUser) return null;
    try {
      return await auth.currentUser.getIdToken(forceRefresh);
    } catch (error) {
      if (DEAD_SESSION.has(error?.code)) { await signOut(auth); return null; }
      throw error;
    }
  },
  onUser: cb => onAuthStateChanged(auth, cb),
});

export async function signInWithGoogle(params = {}) {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account", ...params });
  const { user } = await signInWithPopup(auth, provider);
  return user;
}

export async function signInWithDemoRole(role) {
  if (!useAuthEmulator) throw new Error("Demo sign-in is available only with the Auth emulator (npm run dev).");

  const accounts = {
    admin: { sub: "local-demo-admin", email: "phuonglhk@gmail.com", name: "Demo Admin" },
    student: { sub: "local-demo-student-linh", email: "linh.nguyen@example.test", name: "Nguyễn Minh Linh" },
  };
  const account = accounts[role];
  if (!account) throw new Error("Unknown demo role.");

  const provider = GoogleAuthProvider.credential(JSON.stringify({ ...account, email_verified: true }));
  const { user } = await signInWithCredential(auth, provider);
  return user;
}

export const signOutUser = () => signOut(auth);

// Nút đăng nhập nhanh chỉ có nghĩa khi dùng Auth emulator (npm run dev), không có ở dev:prod-api
export const demoSignInAvailable = useAuthEmulator;

export const refreshCurrentUserToken = () => auth.currentUser?.getIdToken(true);

export const onUserChange = cb => onAuthStateChanged(auth, cb);

const rows = list => list.map(({ id, data }) => ({ id, ...data }));
const watchQuery = (q, onData, onError) => listen({ query: q }, list => onData(rows(list)), onError);
const watchDoc = (path, onData, onError) => listen({ doc: path }, onData, onError);
const writeOne = (path, kind, data) => call("/api/write", { ops: [{ path, kind, data }] });

export const watchRegistrations = (onData, onError) =>
  watchQuery({ collection: "registrations", orderBy: { field: "createdAt", direction: "desc" } }, onData, onError);

// --- Đăng ký lịch học: students, schedule/config, schedule/classes, availability ---

export const watchCollection = (name, onData, onError) => watchQuery({ collection: name }, onData, onError);

export const watchAttendanceCurrent = (classId, onData, onError) => {
  let classSession = null, classSessionExists = false, legacySession = null;
  const publish = () => {
    if (classSessionExists) return onData(classSession);
    onData(legacySession?.classId === classId ? { ...legacySession, _legacyGlobal: true } : null);
  };
  const stopClassSession = watchDoc(`attendanceCurrent/${classId}`, data => {
    classSessionExists = data !== null;
    classSession = data;
    publish();
  }, onError);
  const stopLegacySession = watchDoc("attendance/current", data => {
    legacySession = data;
    publish();
  }, error => {
    // A listed student may not read the legacy global slot while another class is using it.
    if (error.code === "permission-denied") return;
    onError(error);
  });
  return () => { stopClassSession(); stopLegacySession(); };
};

export const watchAttendanceRecord = (id, onData, onError) =>
  watchDoc(`attendanceRecords/${id}`, data => onData(data ? { id, ...data } : null), onError);

export const watchAttendanceSessions = (onData, onError) =>
  watchQuery({ collection: "attendanceSessions", orderBy: { field: "startedAt", direction: "desc" } }, onData, onError);

export const watchClassAttendanceSessions = (classId, onData, onError) =>
  watchQuery({ collection: "attendanceSessions", where: [["classId", "==", classId]] }, onData, onError);

export const watchStudentAttendanceRecords = (classId, email, onData, onError) =>
  watchQuery({ collection: "attendanceRecords", where: [["classId", "==", classId], ["studentEmail", "==", email]] }, onData, onError);

// Bản ghi điểm danh và danh sách sinh viên của một lớp. Giảng viên chỉ được truy vấn có lọc classId == lớp mình (server/rules.js).
export const watchClassAttendanceRecords = (classId, onData, onError) =>
  watchQuery({ collection: "attendanceRecords", where: [["classId", "==", classId]] }, onData, onError);

export const watchClassStudents = (classId, onData, onError) =>
  watchQuery({ collection: "students", where: [["classId", "==", classId]] }, onData, onError);

// Một listener cho mỗi lớp (vd. watchClassStudents), gộp kết quả các lớp lại thành một mảng
export function watchEachClass(watch, classIds, onData, onError) {
  const byClass = new Map();
  const stops = classIds.map(id => watch(id, list => { byClass.set(id, list); onData([...byClass.values()].flat()); }, onError));
  return () => stops.forEach(stop => stop());
}

export const watchDocument = (path, onData, onError) => watchDoc(path, onData, onError);

export async function readDocument(path) {
  return (await call("/api/get", { path })).doc ?? null;
}

// Ghi đè cả document, kèm updatedAt theo giờ server (rules của availability bắt buộc trường này)
export const saveDocument = (path, data) => writeOne(path, "set", { ...data, updatedAt: serverTimestamp() });

export const saveAttendanceDocument = (path, data) => writeOne(path, "merge", { ...data, updatedAt: serverTimestamp() });

export const replaceAttendanceDocument = (path, data) => writeOne(path, "set", { ...data, updatedAt: serverTimestamp() });

export const saveAttendanceRecord = (id, data) => writeOne(`attendanceRecords/${id}`, "set", { ...data, attemptCount: 1, submittedAt: serverTimestamp() });

export const reviewAttendanceRecord = (id, data) => writeOne(`attendanceRecords/${id}`, "update", { ...data, reviewedAt: serverTimestamp() });

// Điểm danh tay (admin/giảng viên): tạo bản ghi "Có mặt" cho sinh viên chưa quét, server/rules.js kiểm tra validManualAttendance
export const createManualAttendance = (id, data) => writeOne(`attendanceRecords/${id}`, "set", { ...data, submittedAt: serverTimestamp(), reviewedAt: serverTimestamp() });

export const grantAttendanceRetry = (id, data) => writeOne(`attendanceRecords/${id}`, "update", { ...data, retryAllowedAt: serverTimestamp() });

export const retryAttendanceRecord = (id, data) => writeOne(`attendanceRecords/${id}`, "update", { ...data, submittedAt: serverTimestamp() });

// Server chỉ đổi mã khi phiên còn mở và mã hiện tại sắp hết hạn (cùng điều kiện với transaction cũ)
export async function rotateAttendanceQr(path, sessionId, token, expiresAt) {
  return (await call("/api/rotate-qr", { path, sessionId, token, expiresAt })).ok === true;
}

// Server không mở phiên mới khi lớp đang có phiên mở
export async function createAttendanceSession(classId, sessionId, currentData, historyData) {
  return (await call("/api/create-session", { classId, sessionId, current: currentData, history: historyData })).ok === true;
}

export const attendanceExpiry = (milliseconds) => Timestamp.fromMillis(milliseconds);

// Sinh viên không đăng ký nhưng đi học tự vào lớp (/lich); rules chỉ cho tạo doc của chính mình
export const joinClass = (email, info) => writeOne(`students/${email}`, "set", { ...info, email, selfJoined: true, infoConfirmedAt: serverTimestamp(), createdAt: serverTimestamp() });

// Sinh viên tự kiểm tra và sửa thông tin của mình; infoConfirmedAt đánh dấu đã kiểm tra
export const updateStudentInfo = (email, info) => writeOne(`students/${email}`, "update", { ...info, infoConfirmedAt: serverTimestamp() });

// ops: [{ path, data }], data = null là xoá. merge: giữ các trường admin không gửi lên, vd. infoConfirmedAt của sinh viên.
export async function writeDocuments(ops) {
  for (let i = 0; i < ops.length; i += 400) {
    await call("/api/write", { ops: ops.slice(i, i + 400).map(({ path, data }) => data ? { path, kind: "merge", data: { ...data, updatedAt: serverTimestamp() } } : { path, kind: "delete" }) });
  }
}

// Ghi đè nhiều document trong một lượt (tất cả hoặc không gì): ops = [{ path, data }], data = null là xoá. Dùng khi map cần bỏ khoá (vd. thành viên nhóm).
export const replaceDocuments = ops => call("/api/write", { ops: ops.map(({ path, data }) => data ? { path, kind: "set", data: { ...data, updatedAt: serverTimestamp() } } : { path, kind: "delete" }) });

// Sinh viên chỉ gửi phần thay đổi của mình (vào/rời nhóm, đổi tên/đề tài); server gộp vào nhóm hiện tại
export const mergeGroup = (id, data) => writeOne(`groups/${id}`, "merge", { ...data, updatedAt: serverTimestamp() });
export const createGroup = (id, data) => writeOne(`groups/${id}`, "set", { ...data, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
export const deleteDocument = path => writeOne(path, "delete");
// Xin đổi lớp: value = { to, reason } để gửi (status "pending"), null để huỷ. Ghi đè cả trường (update), server/rules.js kiểm tra.
export const setClassRequest = (email, value) => writeOne(`students/${email}`, "update", { classRequest: value ? { ...value, status: "pending", createdAt: serverTimestamp() } : null });
// Admin duyệt / từ chối: approved thì đổi classId sang lớp xin chuyển
export const reviewClassRequest = (email, request, approved, reviewer) => writeOne(`students/${email}`, "update", {
  ...(approved ? { classId: request.to } : {}),
  classRequest: { ...request, status: approved ? "approved" : "rejected", reviewedBy: reviewer, reviewedAt: serverTimestamp() },
  updatedAt: serverTimestamp(),
});
// Sinh viên tạo đề tài mới khi lập nhóm (không số thứ tự; server chặn trùng tên)
export const createTopic = (id, name) => writeOne(`topics/${id}`, "set", { name, order: null, updatedAt: serverTimestamp() });
// Tìm bạn để thêm vào nhóm: [{ key, member: { name, studentId }, classId, email (đã che), group (tên nhóm đang ở | null) }]
export const searchStudents = async q => (await call("/api/search-students", { q })).results;

// Bình chọn dự án: phiếu được ghi tại server theo tài khoản đã xác thực; client không gửi mã người bỏ phiếu.
export const getVotingState = () => call("/api/voting-state", {});
export const castProjectVote = (groupId, round = "preliminary") => call("/api/cast-vote", { groupId, round });
export const clearProjectVote = (round = "preliminary") => call("/api/clear-vote", { round });
export const getVotingResults = (round = "preliminary") => call("/api/voting-results", { round });
export const getVotingLeaderboard = () => call("/api/voting-leaderboard", {});
export const submitCourseSurvey = payload => call("/api/submit-course-survey", payload);
export const getCourseSurveyResults = () => call("/api/course-survey-results", {});
