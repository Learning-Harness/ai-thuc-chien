// Kiểm tra phân quyền và các thao tác dữ liệu (chạy: cd server && npm test)
import { test } from "node:test";
import assert from "node:assert/strict";
import { openStore } from "./store.js";
import { createCore } from "./core.js";

const NOW = Date.UTC(2026, 10, 30, 2, 0, 0);
const SESSION = "11111111-2222-4333-8444-555555555555";
const OTHER_SESSION = "66666666-7777-4888-9999-aaaaaaaaaaaa";
const TOKEN = "tok_abcdefghijklmnop";

const user = (email, uid = email) => ({ uid, email, emailVerified: true });
const owner = user("phuonglhk@gmail.com");
const teacher = user("teacher.modern@example.test");
const teacherHarness = user("teacher.harness@example.test");
const student = user("linh@example.test");
const crossStudent = user("binh@example.test"); // lớp harness, học xen kẽ sang modern
const stranger = user("stranger@example.test");
const ts = ms => ({ __ts: ms });
const SERVER = { __serverTime: true };

function setup() {
  const store = openStore(":memory:");
  store.commit([
    { col: "attendance", id: "teachers", data: { byEmail: { "teacher.modern@example.test": ["modern"], "teacher.harness@example.test": ["harness"] }, admins: [], names: {} } },
    { col: "attendance", id: "config", data: { accuracyThresholdMeters: 100, qrRotationSeconds: 60 } },
    { col: "students", id: "linh@example.test", data: { name: "Linh", email: "linh@example.test", classId: "modern" } },
    { col: "students", id: "binh@example.test", data: { name: "Bình", email: "binh@example.test", classId: "harness" } },
    { col: "attendanceSessions", id: SESSION, data: { classId: "modern", sessionIndex: 0, active: true, startedAt: ts(NOW - 60_000) } },
    { col: "attendanceSessions", id: OTHER_SESSION, data: { classId: "harness", sessionIndex: 0, active: true, startedAt: ts(NOW - 30_000) } },
    { col: "attendanceCurrent", id: "modern", data: { classId: "modern", active: true, sessionId: SESSION, currentToken: TOKEN, tokenExpiresAt: ts(NOW + 30_000) } },
    { col: "schedule", id: "config", data: { status: "published" } },
  ]);
  return { store, core: createCore(store, { now: () => NOW }) };
}

const scan = (who, extra = {}) => ({
  path: `attendanceRecords/${SESSION}_${who.email}`, kind: "set",
  data: { sessionId: SESSION, classId: "modern", studentEmail: who.email, studentName: "X", status: "present", gpsResult: "inside", accuracyMeters: 20, token: TOKEN, submittedAt: SERVER, attemptCount: 1, ...extra },
});
const denied = fn => assert.throws(fn, e => e.code === "permission-denied");

test("sinh viên quét đúng mã thì ghi được, sai/hết hạn thì bị chặn", () => {
  const { core, store } = setup();
  denied(() => core.write(student, [scan(student, { token: "tok_wrongwrongwrong" })]));
  denied(() => core.write(student, [scan(student, { submittedAt: ts(NOW - 1) })]));
  denied(() => core.write(student, [scan(student, { accuracyMeters: 500 })]));
  core.write(student, [scan(student)]);
  assert.equal(store.get("attendanceRecords", `${SESSION}_linh@example.test`).submittedAt.__ts, NOW);
  // ghi lần hai là update, sinh viên không được tự ghi đè bản ghi "Có mặt"
  denied(() => core.write(student, [scan(student)]));
});

test("mã hết hạn bị chặn", () => {
  const { core, store } = setup();
  store.commit([{ col: "attendanceCurrent", id: "modern", data: { ...store.get("attendanceCurrent", "modern"), tokenExpiresAt: ts(NOW - 1) } }]);
  denied(() => core.write(student, [scan(student)]));
});

test("sinh viên học xen kẽ điểm danh được phiên lớp kia bằng mã của lớp đó", () => {
  const { core } = setup();
  core.write(crossStudent, [scan(crossStudent)]);
  // nhưng không được giả classId khác với lớp của phiên
  denied(() => core.write(crossStudent, [{ ...scan(crossStudent), path: `attendanceRecords/${SESSION}_x`, data: { ...scan(crossStudent).data, classId: "harness" } }]));
});

test("người ngoài danh sách và người chưa đăng nhập không ghi/đọc được", () => {
  const { core } = setup();
  denied(() => core.write(stranger, [scan(stranger)]));
  denied(() => core.write(null, [scan(student)]));
  denied(() => core.getDoc(null, "attendance/config"));
  denied(() => core.getDoc({ ...student, emailVerified: false }, "attendance/config"));
});

test("sinh viên chỉ đọc bản ghi của mình", () => {
  const { core } = setup();
  core.write(student, [scan(student)]);
  assert.equal(core.getDoc(student, `attendanceRecords/${SESSION}_linh@example.test`).status, "present");
  assert.equal(core.getDoc(student, `attendanceRecords/${OTHER_SESSION}_linh@example.test`), null); // chưa có vẫn theo dõi được
  denied(() => core.getDoc(crossStudent, `attendanceRecords/${SESSION}_linh@example.test`));
  // như Firestore: truy vấn không lọc theo email của mình bị từ chối ngay, kể cả khi chưa có bản ghi của người khác
  denied(() => core.query(student, { collection: "attendanceRecords", where: [["classId", "==", "modern"]] }));
  core.write(crossStudent, [scan(crossStudent)]);
  denied(() => core.query(student, { collection: "attendanceRecords", where: [["classId", "==", "modern"]] }));
  assert.equal(core.query(student, { collection: "attendanceRecords", where: [["classId", "==", "modern"], ["studentEmail", "==", student.email]] }).length, 1);
});

test("giảng viên chỉ làm việc với lớp mình", () => {
  const { core } = setup();
  assert.equal(core.query(teacher, { collection: "students", where: [["classId", "==", "modern"]] }).length, 1);
  denied(() => core.query(teacher, { collection: "students" }));
  denied(() => core.query(teacherHarness, { collection: "students", where: [["classId", "==", "modern"]] }));
  denied(() => core.write(teacherHarness, [{ path: "attendanceCurrent/modern", kind: "merge", data: { active: false } }]));
  core.write(teacher, [{ path: "attendanceCurrent/modern", kind: "merge", data: { active: false, updatedAt: SERVER } }]);
});

test("điểm danh tay: đúng lớp, đủ lý do", () => {
  const { core } = setup();
  const manual = (who, extra = {}) => ({
    path: `attendanceRecords/${SESSION}_linh@example.test`, kind: "set",
    data: { sessionId: SESSION, classId: "modern", studentEmail: "linh@example.test", studentName: "Linh", status: "present", gpsResult: "manual", accuracyMeters: null, submittedAt: SERVER, attemptCount: 1, retryAllowed: false, reviewReason: "Giảng viên ghi có mặt", reviewedBy: who.email, reviewedAt: SERVER, ...extra },
  });
  denied(() => core.write(teacherHarness, [manual(teacherHarness)]));
  denied(() => core.write(teacher, [manual(teacher, { reviewReason: "ok" })]));
  denied(() => core.write(teacher, [manual(teacher, { reviewedBy: "someone@else.test" })]));
  core.write(teacher, [manual(teacher)]);
  core.write(owner, [{ ...manual(owner), path: `attendanceRecords/${OTHER_SESSION}_binh@example.test`, data: { ...manual(owner).data, sessionId: OTHER_SESSION, classId: "harness", studentEmail: "binh@example.test" } }]);
});

test("duyệt bản ghi và cho điểm danh lại", () => {
  const { core, store } = setup();
  core.write(student, [scan(student, { gpsResult: "outside", status: "rejected", accuracyMeters: 30 })]);
  const id = `attendanceRecords/${SESSION}_linh@example.test`;
  // sinh viên tự quét lại khi bị từ chối do GPS
  core.write(student, [{ path: id, kind: "update", data: { status: "present", gpsResult: "inside", accuracyMeters: 10, token: TOKEN, submittedAt: SERVER, retryAllowed: false, attemptCount: 2 } }]);
  assert.equal(store.get("attendanceRecords", `${SESSION}_linh@example.test`).status, "present");
  // sinh viên không tự sửa trạng thái khi đã có mặt
  denied(() => core.write(student, [{ path: id, kind: "update", data: { status: "present", gpsResult: "inside", accuracyMeters: 10, token: TOKEN, submittedAt: SERVER, retryAllowed: false, attemptCount: 3 } }]));
  denied(() => core.write(teacherHarness, [{ path: id, kind: "update", data: { status: "excused", reviewReason: "Ốm có giấy", reviewedBy: teacherHarness.email, reviewedAt: SERVER, retryAllowed: false } }]));
  core.write(teacher, [{ path: id, kind: "update", data: { status: "excused", reviewReason: "Ốm có giấy", reviewedBy: teacher.email, reviewedAt: SERVER, retryAllowed: false } }]);
  denied(() => core.write(teacher, [{ path: id, kind: "update", data: { classId: "harness" } }]));
});

test("sinh viên tự vào lớp và sửa thông tin của mình", () => {
  const { core } = setup();
  const join = { name: "Mới", email: "new@example.test", studentId: "SE123456", major: "SE", term: "5", classId: "modern", selfJoined: true, infoConfirmedAt: SERVER, createdAt: SERVER };
  denied(() => core.write(user("new@example.test"), [{ path: "students/new@example.test", kind: "set", data: { ...join, classId: "other" } }]));
  denied(() => core.write(stranger, [{ path: "students/new@example.test", kind: "set", data: join }]));
  core.write(user("new@example.test"), [{ path: "students/new@example.test", kind: "set", data: join }]);
  core.write(student, [{ path: "students/linh@example.test", kind: "update", data: { name: "Linh Nguyễn", infoConfirmedAt: SERVER } }]);
  denied(() => core.write(student, [{ path: "students/linh@example.test", kind: "update", data: { classId: "harness" } }]));
  denied(() => core.write(student, [{ path: "students/linh@example.test", kind: "update", data: { studentId: "bad" } }]));
});

test("admin quản lý người dùng; người khác thì không", () => {
  const { core, store } = setup();
  denied(() => core.write(teacher, [{ path: "attendance/teachers", kind: "set", data: { byEmail: {}, admins: [teacher.email] } }]));
  core.write(owner, [{ path: "attendance/teachers", kind: "merge", data: { admins: ["helper@example.test"], updatedAt: SERVER } }]);
  assert.deepEqual(store.get("attendance", "teachers").admins, ["helper@example.test"]);
  assert.ok(store.get("attendance", "teachers").byEmail["teacher.modern@example.test"], "merge giữ các trường khác");
  assert.ok(core.query(user("helper@example.test"), { collection: "students" }).length === 2);
  denied(() => core.write(owner, [{ path: "attendance/teachers", kind: "delete" }]));
});

test("lịch học: sinh viên chỉ thấy lớp khi đã công bố; ghi ca chỉ khi đang mở", () => {
  const { core, store } = setup();
  store.commit([{ col: "schedule", id: "classes", data: { list: [] } }]);
  assert.ok(core.getDoc(student, "schedule/classes"));
  store.commit([{ col: "schedule", id: "config", data: { status: "draft" } }]);
  denied(() => core.getDoc(student, "schedule/classes"));
  denied(() => core.write(student, [{ path: "availability/linh@example.test", kind: "set", data: { sessionIds: ["a"], updatedAt: SERVER } }]));
  store.commit([{ col: "schedule", id: "config", data: { status: "open" } }]);
  core.write(student, [{ path: "availability/linh@example.test", kind: "set", data: { sessionIds: ["a"], updatedAt: SERVER } }]);
  denied(() => core.write(student, [{ path: "availability/binh@example.test", kind: "set", data: { sessionIds: ["a"], updatedAt: SERVER } }]));
});

test("mở phiên và xoay mã QR giữ đúng điều kiện transaction", () => {
  const { core, store } = setup();
  // lớp modern đang có phiên mở: không mở thêm
  assert.equal(core.createSession(teacher, { classId: "modern", sessionId: "new-session", current: { classId: "modern", active: true }, history: { classId: "modern" } }).ok, false);
  denied(() => core.createSession(teacher, { classId: "harness", sessionId: "s2", current: { classId: "harness", active: true }, history: { classId: "harness" } }));
  store.commit([{ col: "attendanceCurrent", id: "modern", data: { ...store.get("attendanceCurrent", "modern"), active: false } }]);
  assert.equal(core.createSession(teacher, { classId: "modern", sessionId: "new-session", current: { classId: "modern", active: true, sessionId: "new-session", currentToken: TOKEN, tokenExpiresAt: ts(NOW + 1000) }, history: { classId: "modern", startedAt: ts(NOW) } }).ok, true);
  assert.equal(store.get("attendanceSessions", "new-session").updatedAt.__ts, NOW);
  // mã còn hạn hơn 1,5 giây: không đổi; sắp hết hạn: đổi
  store.commit([{ col: "attendanceCurrent", id: "modern", data: { ...store.get("attendanceCurrent", "modern"), tokenExpiresAt: ts(NOW + 10_000) } }]);
  assert.equal(core.rotateQr(teacher, { path: "attendanceCurrent/modern", sessionId: "new-session", token: "tok_next_next_next", expiresAt: ts(NOW + 60_000) }).ok, false);
  store.commit([{ col: "attendanceCurrent", id: "modern", data: { ...store.get("attendanceCurrent", "modern"), tokenExpiresAt: ts(NOW + 1000) } }]);
  assert.equal(core.rotateQr(teacher, { path: "attendanceCurrent/modern", sessionId: "new-session", token: "tok_next_next_next", expiresAt: ts(NOW + 60_000) }).ok, true);
  assert.equal(store.get("attendanceCurrent", "modern").currentToken, "tok_next_next_next");
  denied(() => core.rotateQr(teacherHarness, { path: "attendanceCurrent/modern", sessionId: "new-session", token: "x", expiresAt: ts(NOW) }));
});

test("ghi theo lô là tất cả hoặc không gì cả", () => {
  const { core, store } = setup();
  denied(() => core.write(teacher, [
    { path: "attendanceCurrent/modern", kind: "merge", data: { active: false } },
    { path: "attendanceCurrent/harness", kind: "merge", data: { active: false } },
  ]));
  assert.equal(store.get("attendanceCurrent", "modern").active, true);
});

test("đường dẫn và dữ liệu không hợp lệ bị từ chối", () => {
  const { core } = setup();
  assert.throws(() => core.getDoc(owner, "secrets/x"), e => e.code === "invalid-argument");
  assert.throws(() => core.getDoc(owner, "students/a/b"), e => e.code === "invalid-argument");
  assert.throws(() => core.write(owner, [{ path: "students/a", kind: "set", data: { x: { __ts: "nope" } } }]), e => e.code === "invalid-argument");
  assert.throws(() => core.write(owner, [{ path: "students/missing", kind: "update", data: { a: 1 } }]), e => e.code === "not-found");
});

test("orderBy bỏ document thiếu trường, sắp đúng thứ tự thời gian", () => {
  const { core, store } = setup();
  store.commit([{ col: "attendanceSessions", id: "manual-no-start", data: { classId: "modern" } }]);
  const list = core.query(owner, { collection: "attendanceSessions", orderBy: { field: "startedAt", direction: "desc" } });
  assert.deepEqual(list.map(x => x.id), [OTHER_SESSION, SESSION]);
});
