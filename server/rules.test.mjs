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

test("bình chọn giới hạn trong lớp sinh viên; có thể bỏ phiếu khi phiên còn mở", () => {
  const { core, store } = setup();
  store.commit([
    { col: "voteConfig", id: "config", data: { enabled: true, startAt: NOW - 1_000, endAt: NOW + 60_000 } },
    { col: "groups", id: "modern-project", data: { classId: "modern", members: {} } },
    { col: "groups", id: "modern-project-2", data: { classId: "modern", members: {} } },
    { col: "groups", id: "harness-project", data: { classId: "harness", members: {} } },
  ]);

  assert.equal(core.votingState(student).classId, "modern");
  assert.equal(core.castVote(student, { groupId: "modern-project" }).ok, true);
  assert.equal(store.all("votes").length, 1);
  assert.equal(core.castVote(student, { groupId: "modern-project-2" }).changed, true);
  assert.throws(() => core.castVote(student, { groupId: "harness-project" }), error => error.code === "failed-precondition");
  assert.throws(() => core.clearVote(student), error => error.code === "failed-precondition");
  core.submitCourseSurvey(student, { ratings: { content: 4, teaching: 4, practice: 5, overall: 4 } });
  assert.equal(core.clearVote(student).ok, true);
  assert.equal(store.all("votes").length, 0);

  assert.equal(core.castVote(crossStudent, { groupId: "harness-project" }).ok, true);
  assert.throws(() => core.castVote(crossStudent, { groupId: "modern-project" }), error => error.code === "failed-precondition");
  const unassigned = user("unassigned@example.test");
  store.commit([{ col: "students", id: unassigned.email, data: { name: "Unassigned", email: unassigned.email } }]);
  assert.equal(core.votingState(unassigned).classId, null);
  assert.throws(() => core.castVote(unassigned, { groupId: "modern-project" }), error => error.code === "failed-precondition");

  core.castVote(student, { groupId: "modern-project" });
  store.commit([{ col: "voteConfig", id: "config", data: { enabled: true, startAt: NOW - 60_000, endAt: NOW - 1 } }]);
  assert.throws(() => core.clearVote(student), error => error.code === "failed-precondition");
  assert.equal(store.all("votes").length, 2);
});

test("sinh viên trong danh sách có thể gửi khảo sát dù chưa bình chọn", () => {
  const { core, store } = setup();
  const ratings = { content: 4, teaching: 5, practice: 4, overall: 5 };
  store.commit([{ col: "students", id: student.email, data: { name: "Linh Nguyễn", studentId: "SE123456", email: student.email, classId: "modern" } }]);

  assert.equal(core.votingState(student).surveyRequired, false);
  assert.deepEqual(core.submitCourseSurvey(student, { ratings }), { ok: true, alreadySubmitted: false });
  assert.deepEqual(core.submitCourseSurvey(student, { ratings }), { ok: true, alreadySubmitted: true });
  assert.equal(store.all("votes").length, 0);
  denied(() => core.submitCourseSurvey(stranger, { ratings }));
  denied(() => core.courseSurveyResults(student));
  const report = core.courseSurveyResults(owner);
  assert.deepEqual(
    (({ name, studentId, email }) => ({ name, studentId, email }))(report.responses[0]),
    { name: "Linh Nguyễn", studentId: "SE123456", email: student.email },
  );
  assert.deepEqual(report.responses[0].ratings, ratings);
});

test("sinh viên chỉ xem bảng xếp hạng khi admin bật; dữ liệu chỉ gồm tổng hợp theo nhóm", () => {
  const { core, store } = setup();
  store.commit([
    { col: "voteConfig", id: "config", data: { enabled: true, startAt: NOW - 1_000, endAt: NOW + 60_000 } },
    { col: "groups", id: "campus", data: { name: "Team Campus", classId: "harness", members: { a: true, b: true } } },
    { col: "groups", id: "green", data: { name: "Team Green", classId: "modern", members: { c: true } } },
    { col: "votes", id: "linh@example.test", data: { groupId: "campus" } },
    { col: "votes", id: "binh@example.test", data: { groupId: "campus" } },
    { col: "votes", id: "voter-3", data: { groupId: "green" } },
  ]);

  assert.equal(core.votingState(student).config.leaderboardEnabled, false);
  assert.throws(() => core.votingLeaderboard(student), error => error.code === "failed-precondition");
  denied(() => core.votingLeaderboard(stranger));

  store.commit([{ col: "voteConfig", id: "config", data: { enabled: true, startAt: NOW - 1_000, endAt: NOW + 60_000, leaderboardEnabled: true } }]);
  const preliminary = core.votingLeaderboard(student);
  assert.equal(preliminary.round, "preliminary");
  assert.equal(preliminary.totalVotes, 3);
  assert.deepEqual(preliminary.projects.map(({ id, votes }) => [id, votes]), [["campus", 2], ["green", 1]]);
  assert.deepEqual(Object.keys(preliminary.projects[0]).sort(), ["classId", "id", "memberCount", "name", "topicId", "votes"].sort());
  assert.equal(JSON.stringify(preliminary).includes("linh@example.test"), false);
  assert.equal(JSON.stringify(preliminary).includes("binh@example.test"), false);

  store.commit([
    { col: "voteConfig", id: "config", data: { enabled: false, startAt: NOW - 60_000, endAt: NOW - 1, leaderboardEnabled: true, final: { enabled: true, startAt: NOW - 1_000, endAt: NOW + 60_000, groupIds: ["green"] } } },
    { col: "votes", id: "linh@example.test", data: { groupId: "campus", finalGroupId: "green" } },
  ]);
  const final = core.votingLeaderboard(student);
  assert.equal(final.round, "final");
  assert.deepEqual(final.projects.map(({ id, votes }) => [id, votes]), [["green", 1]]);
});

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

// --- Nhóm thực hành ---
import { memberKey } from "./rules.js";

// Linh (modern), Bình (harness) và bốn bạn khác: đủ người để tạo nhóm 4–6
const extra = [3, 4, 5, 6, 7].map(i => ({ email: `sv${i}@example.test`, name: `Sinh viên ${i}`, studentId: `SE10000${i}` }));
function groupSetup() {
  const ctx = setup();
  ctx.store.commit([
    { col: "students", id: "linh@example.test", data: { name: "Linh", email: "linh@example.test", classId: "modern", studentId: "SE100001" } },
    { col: "students", id: "binh@example.test", data: { name: "Bình", email: "binh@example.test", classId: "harness", studentId: "SE100002" } },
    ...extra.map(x => ({ col: "students", id: x.email, data: { ...x, classId: "modern" } })),
    { col: "topics", id: "t1", data: { name: "Đề tài 1", order: 1 } },
    { col: "topics", id: "t2", data: { name: "Quản lý thư viện", order: null } },
  ]);
  return ctx;
}
const memberOf = (name, studentId) => ({ name, studentId });
const LINH = memberOf("Linh", "SE100001"), BINH = memberOf("Bình", "SE100002");
const sv = i => [memberKey(`sv${i}@example.test`), memberOf(`Sinh viên ${i}`, `SE10000${i}`)];
// Linh tạo nhóm kèm các bạn sv3..: mặc định 4 người
const membersWith = (...ids) => Object.fromEntries([[memberKey(student.email), LINH], ...ids.map(sv)]);
const newGroup = (who, extra = {}) => ({
  path: "groups/g1", kind: "set",
  data: { name: "Nhóm A", topicId: "t1", classId: "modern", members: membersWith(3, 4, 5), leader: memberKey(who.email), createdAt: SERVER, updatedAt: SERVER, ...extra },
});
const joinOp = (who, value, extra = {}) => ({ path: "groups/g1", kind: "merge", data: { members: { [memberKey(who.email)]: value }, updatedAt: SERVER, ...extra } });

test("sinh viên tạo nhóm 4–6 người gồm chính mình, ai cũng chưa có nhóm", () => {
  const { core, store } = groupSetup();
  denied(() => core.write(stranger, [newGroup(student)]));
  // thiếu người, quá người, không có mình
  denied(() => core.write(student, [newGroup(student, { members: membersWith(3, 4) })]));
  denied(() => core.write(student, [newGroup(student, { members: { ...membersWith(3, 4, 5, 6, 7), [memberKey(crossStudent.email)]: BINH } })]));
  denied(() => core.write(student, [newGroup(student, { members: Object.fromEntries([3, 4, 5, 6].map(sv)) })]));
  // giá trị thành viên phải đúng doc students, khoá phải là sinh viên có thật
  denied(() => core.write(student, [newGroup(student, { members: { ...membersWith(3, 4), [memberKey("sv5@example.test")]: memberOf("Tên giả", "SE100005") } })]));
  denied(() => core.write(student, [newGroup(student, { members: { ...membersWith(3, 4), khongco: memberOf("X", null) } })]));
  denied(() => core.write(student, [newGroup(student, { topicId: "khong-co" })]));
  denied(() => core.write(student, [newGroup(student, { pending: { SE999999: { name: "X" } } })]));
  // trưởng nhóm phải là người tạo
  denied(() => core.write(student, [newGroup(student, { leader: sv(3)[0] })]));
  const noLeader = newGroup(student);
  delete noLeader.data.leader;
  denied(() => core.write(student, [noLeader]));
  core.write(student, [newGroup(student, { members: membersWith(3, 4, 5, 6, 7) })]);
  assert.equal(Object.keys(store.get("groups", "g1").members).length, 6);
  // Bình tạo nhóm khác: không lấy được người đã có nhóm, không trùng tên, không trùng đề tài
  store.commit([{ col: "students", id: crossStudent.email, data: { ...store.get("students", crossStudent.email), classId: "modern" } }]);
  const binhGroup = (members, extra = {}) => ({ path: "groups/g2", kind: "set", data: { name: "Nhóm B", topicId: "t2", classId: "modern", members, leader: memberKey(crossStudent.email), createdAt: SERVER, updatedAt: SERVER, ...extra } });
  const binhWith = ids => Object.fromEntries([[memberKey(crossStudent.email), BINH], ...ids.map(sv)]);
  denied(() => core.write(crossStudent, [binhGroup(binhWith([3, 4, 5]))]));
  store.commit([{ col: "groups", id: "g1", data: { ...store.get("groups", "g1"), members: membersWith(3) } }]);
  denied(() => core.write(crossStudent, [binhGroup(binhWith([4, 5, 6]), { name: "nhóm  a" })]));
  denied(() => core.write(crossStudent, [binhGroup(binhWith([4, 5, 6]), { topicId: "t1" })]));
  core.write(crossStudent, [binhGroup(binhWith([4, 5, 6]))]);
  // đã có nhóm thì không tạo thêm nhóm khác
  denied(() => core.write(student, [{ ...newGroup(student, { name: "Nhóm C", topicId: null, members: membersWith(7) }), path: "groups/g3" }]));
});

test("vào nhóm, rời nhóm, giới hạn 6 người và chỗ giữ theo MSSV", () => {
  const { core, store } = groupSetup();
  const full = Object.fromEntries([1, 2, 3, 4, 5].map(i => [`k${i}`, memberOf(`SV${i}`, null)]));
  store.commit([{ col: "groups", id: "g1", data: { name: "Nhóm A", topicId: "t1", members: full, pending: { SE100002: { name: "Bình" } } } }]);
  // nhóm đủ 6 (5 thành viên + 1 chỗ giữ): Linh không vào được
  denied(() => core.write(student, [joinOp(student, LINH)]));
  // Bình có chỗ giữ: vào được khi bỏ chỗ giữ của mình, không được giả tên
  denied(() => core.write(crossStudent, [joinOp(crossStudent, BINH)]));
  denied(() => core.write(crossStudent, [joinOp(crossStudent, memberOf("Bình giả", "SE100002"), { pending: { SE100002: null } })]));
  core.write(crossStudent, [joinOp(crossStudent, BINH, { pending: { SE100002: null } })]);
  assert.deepEqual(store.get("groups", "g1").members[memberKey(crossStudent.email)], BINH);
  // không gỡ người khác
  denied(() => core.write(crossStudent, [{ path: "groups/g1", kind: "merge", data: { members: { k1: null } } }]));
  // rời nhóm
  core.write(crossStudent, [joinOp(crossStudent, null)]);
  assert.equal(store.get("groups", "g1").members[memberKey(crossStudent.email)], null);
  // nhóm còn chỗ nhưng không giữ chỗ cho Linh: không vào thẳng được, phải xin
  denied(() => core.write(student, [joinOp(student, LINH)]));
});

test("xin vào nhóm: trưởng nhóm duyệt hoặc từ chối; người khác không duyệt hộ", () => {
  const { core, store } = groupSetup();
  const sv3 = { uid: "sv3", email: "sv3@example.test", emailVerified: true };
  const sv7 = { uid: "sv7", email: "sv7@example.test", emailVerified: true };
  // Bình là trưởng nhóm, nhóm có Bình + sv3 + sv4
  store.commit([{ col: "groups", id: "g1", data: { name: "Nhóm A", topicId: "t1", leader: memberKey(crossStudent.email), members: Object.fromEntries([[memberKey(crossStudent.email), BINH], sv(3), sv(4)]) } }]);
  const ask = (who, value) => core.write(who, [{ path: "groups/g1", kind: "merge", data: { requests: { [memberKey(who.email)]: value }, updatedAt: SERVER } }]);
  denied(() => ask(student, memberOf("Linh giả", "SE100001")));
  ask(student, LINH);
  ask(sv7, sv(7)[1]);
  assert.deepEqual(store.get("groups", "g1").requests[memberKey(student.email)], LINH);
  // không xin hộ / huỷ hộ người khác
  denied(() => core.write(student, [{ path: "groups/g1", kind: "merge", data: { requests: { [sv(7)[0]]: null } } }]));
  // thành viên thường (không phải trưởng nhóm) không duyệt được
  const approve = (who, k, value) => core.write(who, [{ path: "groups/g1", kind: "merge", data: { members: { [k]: value }, requests: { [k]: null }, updatedAt: SERVER } }]);
  denied(() => approve(sv3, memberKey(student.email), LINH));
  // duyệt phải xoá yêu cầu cùng lúc; duyệt đúng thì Linh thành thành viên
  denied(() => core.write(crossStudent, [{ path: "groups/g1", kind: "merge", data: { members: { [memberKey(student.email)]: LINH } } }]));
  approve(crossStudent, memberKey(student.email), LINH);
  assert.deepEqual(store.get("groups", "g1").members[memberKey(student.email)], LINH);
  assert.equal(store.get("groups", "g1").requests[memberKey(student.email)], null);
  // từ chối: chỉ xoá yêu cầu
  denied(() => core.write(sv3, [{ path: "groups/g1", kind: "merge", data: { requests: { [sv(7)[0]]: null } } }]));
  core.write(crossStudent, [{ path: "groups/g1", kind: "merge", data: { requests: { [sv(7)[0]]: null } } }]);
  // sv7 huỷ được yêu cầu của mình khi còn; đã bị xoá thì thôi
  ask(sv7, sv(7)[1]);
  ask(sv7, null);
  // đã có nhóm thì không xin nhóm khác
  store.commit([{ col: "groups", id: "g2", data: { name: "Nhóm B", topicId: null, members: Object.fromEntries([sv(5)]) } }]);
  denied(() => core.write(student, [{ path: "groups/g2", kind: "merge", data: { requests: { [memberKey(student.email)]: LINH } } }]));
  // nhóm không ghi trưởng nhóm (nhập từ Sheet): thành viên đầu tiên là trưởng nhóm và duyệt được
  const sv5 = { uid: "sv5", email: "sv5@example.test", emailVerified: true };
  core.write(sv7, [{ path: "groups/g2", kind: "merge", data: { requests: { [sv(7)[0]]: sv(7)[1] } } }]);
  core.write(sv5, [{ path: "groups/g2", kind: "merge", data: { members: { [sv(7)[0]]: sv(7)[1] }, requests: { [sv(7)[0]]: null } } }]);
  assert.deepEqual(store.get("groups", "g2").members[sv(7)[0]], sv(7)[1]);
});

test("trưởng nhóm (nhóm không ghi thì thành viên đầu tiên) thêm bạn chưa có nhóm, không quá 6", () => {
  const { core, store } = groupSetup();
  // có trưởng nhóm thì thành viên khác không thêm được
  store.commit([{ col: "groups", id: "g0", data: { name: "Nhóm Z", topicId: null, leader: sv(5)[0], members: Object.fromEntries([sv(5), sv(6)]) } }]);
  const sv6 = { uid: "sv6", email: "sv6@example.test", emailVerified: true };
  denied(() => core.write(sv6, [{ path: "groups/g0", kind: "merge", data: { members: Object.fromEntries([sv(4)]) } }]));
  store.commit([{ col: "groups", id: "g0", data: null }]);
  store.commit([{ col: "groups", id: "g1", data: { name: "Nhóm A", topicId: "t1", members: membersWith(3) } }]);
  store.commit([{ col: "groups", id: "g2", data: { name: "Nhóm B", topicId: null, members: Object.fromEntries([sv(7)]) } }]);
  const add = (who, ids) => core.write(who, [{ path: "groups/g1", kind: "merge", data: { members: Object.fromEntries(ids.map(sv)), updatedAt: SERVER } }]);
  denied(() => add(crossStudent, [4]));
  denied(() => add(student, [7])); // sv7 đã ở nhóm B
  denied(() => core.write(student, [{ path: "groups/g1", kind: "merge", data: { members: { [memberKey("sv4@example.test")]: memberOf("Giả", "SE100004") } } }]));
  add(student, [4, 5]);
  assert.equal(Object.keys(store.get("groups", "g1").members).length, 4);
  add(student, [6]);
  // 5 người + Bình = 6 được; người thứ 7 thì không (Bình chuyển sang lớp modern để cùng lớp với nhóm)
  store.commit([{ col: "students", id: crossStudent.email, data: { ...store.get("students", crossStudent.email), classId: "modern" } }]);
  core.write(student, [{ path: "groups/g1", kind: "merge", data: { members: { [memberKey(crossStudent.email)]: BINH } } }]);
  store.commit([{ col: "groups", id: "g2", data: null }]);
  denied(() => add(student, [7]));
});

test("thành viên đổi tên/đề tài không trùng nhóm khác; thành viên cuối xoá nhóm trống", () => {
  const { core, store } = groupSetup();
  core.write(student, [newGroup(student)]);
  store.commit([{ col: "groups", id: "g2", data: { name: "Nhóm Khác", topicId: "t2", members: Object.fromEntries([sv(7)]) } }]);
  denied(() => core.write(crossStudent, [{ path: "groups/g1", kind: "merge", data: { name: "Đổi tên" } }]));
  denied(() => core.write(student, [{ path: "groups/g1", kind: "merge", data: { name: "" } }]));
  denied(() => core.write(student, [{ path: "groups/g1", kind: "merge", data: { name: "nhom khac" } }]));
  denied(() => core.write(student, [{ path: "groups/g1", kind: "merge", data: { topicId: "t2" } }]));
  core.write(student, [{ path: "groups/g1", kind: "merge", data: { name: "Nhóm B", topicId: null, updatedAt: SERVER } }]);
  assert.equal(store.get("groups", "g1").name, "Nhóm B");
  denied(() => core.write(crossStudent, [{ path: "groups/g1", kind: "delete" }]));
  store.commit([{ col: "groups", id: "g1", data: { ...store.get("groups", "g1"), members: membersWith() } }]);
  core.write(student, [{ path: "groups/g1", kind: "delete" }]);
  assert.equal(store.get("groups", "g1"), null);
});

test("đề tài: sinh viên tạo đề tài mới không trùng tên, không sửa đề tài có sẵn; admin ghi tự do", () => {
  const { core, store } = groupSetup();
  assert.equal(core.query(student, { collection: "topics" }).length, 2);
  denied(() => core.query(stranger, { collection: "groups" }));
  denied(() => core.write(stranger, [{ path: "topics/t3", kind: "set", data: { name: "Mới", order: null } }]));
  denied(() => core.write(student, [{ path: "topics/t3", kind: "set", data: { name: "X", order: 2 } }]));
  denied(() => core.write(student, [{ path: "topics/t3", kind: "set", data: { name: "quan ly THU VIEN", order: null } }]));
  denied(() => core.write(student, [{ path: "topics/t2", kind: "set", data: { name: "Đổi tên đề tài", order: null } }]));
  core.write(student, [{ path: "topics/t3", kind: "set", data: { name: "Chatbot tuyển sinh", order: null, updatedAt: SERVER } }]);
  assert.equal(store.get("topics", "t3").name, "Chatbot tuyển sinh");
  core.write(owner, [{ path: "topics/t4", kind: "set", data: { name: "Đề tài 4", order: 4, updatedAt: SERVER } }]);
  core.write(owner, [{ path: "groups/g9", kind: "set", data: { name: "Nhóm 9", topicId: "t4", members: { k1: memberOf("A", "SE1") }, pending: { SE190170: { name: "B" } }, createdAt: SERVER, updatedAt: SERVER } }]);
  assert.equal(store.get("groups", "g9").pending.SE190170.name, "B");
});

test("tìm bạn: chỉ sinh viên trong danh sách, không lộ email, báo người đã có nhóm", () => {
  const { core, store } = groupSetup();
  assert.throws(() => core.searchStudents(stranger, { q: "linh" }), e => e.code === "permission-denied");
  assert.deepEqual(core.searchStudents(student, { q: "b" }).results, []);
  store.commit([{ col: "groups", id: "g2", data: { name: "Nhóm B", topicId: null, members: Object.fromEntries([sv(3)]) } }]);
  const byName = core.searchStudents(student, { q: "sinh vien" }).results;
  assert.equal(byName.length, 5);
  assert.equal(byName.at(-1).group, "Nhóm B"); // người đã có nhóm xếp cuối
  assert.ok(byName.every(r => r.email.includes("***@") && !r.email.startsWith("sv3@")));
  const bySid = core.searchStudents(student, { q: "se100002" }).results;
  assert.deepEqual(bySid.map(r => r.member), [BINH]);
  assert.equal(bySid[0].key, memberKey(crossStudent.email));
  assert.deepEqual(core.searchStudents(student, { q: "binh@exa" }).results.map(r => r.member), [BINH]);
  assert.equal(core.searchStudents(student, { q: "linh" }).results.length, 0); // không trả chính mình
});

test("trưởng nhóm: rời nhóm thì chuyển cho thành viên còn lại; người khác không tự nhận", () => {
  const { core, store } = groupSetup();
  core.write(student, [newGroup(student)]);
  assert.equal(store.get("groups", "g1").leader, memberKey(student.email));
  const sv3 = { uid: "sv3", email: "sv3@example.test", emailVerified: true };
  denied(() => core.write(sv3, [{ path: "groups/g1", kind: "merge", data: { leader: sv(3)[0] } }]));
  denied(() => core.write(sv3, [{ path: "groups/g1", kind: "merge", data: { members: { [sv(3)[0]]: null }, leader: sv(4)[0] } }]));
  // chuyển cho người không còn trong nhóm thì không được
  denied(() => core.write(student, [{ path: "groups/g1", kind: "merge", data: { members: { [memberKey(student.email)]: null }, leader: memberKey(crossStudent.email) } }]));
  core.write(student, [{ path: "groups/g1", kind: "merge", data: { members: { [memberKey(student.email)]: null }, leader: sv(3)[0], updatedAt: SERVER } }]);
  assert.equal(store.get("groups", "g1").leader, sv(3)[0]);
});

test("schedule/config (Zalo, phòng / tên buổi đã sửa): sinh viên và giảng viên đọc, chỉ admin ghi", () => {
  const { core } = setup();
  assert.equal(core.getDoc(student, "schedule/config").status, "published");
  assert.equal(core.getDoc(teacher, "schedule/config").status, "published");
  denied(() => core.getDoc(stranger, "schedule/config"));
  denied(() => core.write(teacher, [{ path: "schedule/config", kind: "merge", data: { sessions: { modern: { 0: { topic: "X", room: "P1" } } } } }]));
  core.write(owner, [{ path: "schedule/config", kind: "merge", data: { sessions: { modern: { 0: { topic: "Buổi mở đầu", room: "P101" } } } } }]);
  assert.equal(core.getDoc(student, "schedule/config").sessions.modern["0"].room, "P101");
});

test("nhóm nhập từ Sheet không có leader: thành viên đầu tiên là trưởng nhóm, người sau không duyệt được", () => {
  const { core, store } = groupSetup();
  const sv4 = { uid: "sv4", email: "sv4@example.test", emailVerified: true };
  store.commit([{ col: "groups", id: "g1", data: { name: "Nhóm Sheet", topicId: null, members: Object.fromEntries([sv(3), sv(4)]) } }]);
  core.write(student, [{ path: "groups/g1", kind: "merge", data: { requests: { [memberKey(student.email)]: LINH } } }]);
  const approve = who => core.write(who, [{ path: "groups/g1", kind: "merge", data: { members: { [memberKey(student.email)]: LINH }, requests: { [memberKey(student.email)]: null } } }]);
  denied(() => approve(sv4));
  approve({ uid: "sv3", email: "sv3@example.test", emailVerified: true });
  assert.deepEqual(store.get("groups", "g1").members[memberKey(student.email)], LINH);
});

test("xin đổi lớp: sinh viên gửi / huỷ yêu cầu của mình, không tự đổi lớp; admin duyệt", () => {
  const { core, store } = setup();
  const ask = (who, value, path = `students/${who.email}`) => core.write(who, [{ path, kind: "update", data: { classRequest: value } }]);
  const req = (to, extra = {}) => ({ to, reason: "Trùng lịch làm thêm", status: "pending", createdAt: SERVER, ...extra });
  denied(() => ask(student, req("modern")));                       // đang ở lớp modern
  denied(() => ask(student, req("khac")));
  denied(() => ask(student, req("harness", { status: "approved" })));
  denied(() => ask(student, req("harness", { reason: "" })));
  denied(() => ask(student, req("harness"), "students/binh@example.test")); // không gửi hộ người khác
  denied(() => core.write(student, [{ path: `students/${student.email}`, kind: "update", data: { classId: "harness" } }]));
  ask(student, req("harness"));
  assert.equal(store.get("students", student.email).classRequest.status, "pending");
  ask(student, null);
  assert.equal(store.get("students", student.email).classRequest, null);
  ask(student, req("harness"));
  core.write(owner, [{ path: `students/${student.email}`, kind: "update", data: { classId: "harness", classRequest: { ...store.get("students", student.email).classRequest, status: "approved", reviewedBy: owner.email, reviewedAt: SERVER } } }]);
  assert.equal(store.get("students", student.email).classId, "harness");
});

test("sau hạn chót: sinh viên không tạo nhóm, không gửi yêu cầu đổi lớp (vẫn huỷ được); admin không bị chặn", async () => {
  const { STUDENT_DEADLINE } = await import("./rules.js");
  const { store } = groupSetup();
  const late = createCore(store, { now: () => STUDENT_DEADLINE + 1000 });
  denied(() => late.write(student, [newGroup(student)]));
  denied(() => late.write(student, [{ path: `students/${student.email}`, kind: "update", data: { classRequest: { to: "harness", reason: "Trùng lịch", status: "pending", createdAt: SERVER } } }]));
  store.commit([{ col: "students", id: student.email, data: { ...store.get("students", student.email), classRequest: { to: "harness", reason: "x", status: "pending", createdAt: { __ts: 1 } } } }]);
  late.write(student, [{ path: `students/${student.email}`, kind: "update", data: { classRequest: null } }]);
  late.write(owner, [{ path: "groups/gAdmin", kind: "set", data: { name: "Nhóm admin", topicId: null, members: {}, createdAt: SERVER, updatedAt: SERVER } }]);
});

test("khung giờ admin cấu hình: tạo nhóm / đổi lớp chỉ trong [start, end); khoá ngay bằng groupCreation / classChange = false", () => {
  const { store } = groupSetup();
  const now = Date.parse("2026-12-05T09:00:00+07:00");
  const at = createCore(store, { now: () => now });
  const cfg = extra => store.commit([{ col: "schedule", id: "config", data: { ...store.get("schedule", "config"), ...extra } }]);
  const ask = () => at.write(student, [{ path: `students/${student.email}`, kind: "update", data: { classRequest: { to: "harness", reason: "Trùng lịch", status: "pending", createdAt: SERVER } } }]);
  // mặc định (chưa cấu hình) hạn chót 17:00 02/12 đã qua
  denied(() => at.write(student, [newGroup(student)]));
  denied(ask);
  // chưa đến giờ mở
  cfg({ groupWindow: { start: now + 60_000, end: null }, classChangeWindow: { start: now + 60_000, end: null } });
  denied(() => at.write(student, [newGroup(student)]));
  denied(ask);
  // đã hết hạn
  cfg({ groupWindow: { start: null, end: now }, classChangeWindow: { start: null, end: now } });
  denied(() => at.write(student, [newGroup(student)]));
  denied(ask);
  // đang trong khung nhưng admin khoá ngay
  cfg({ groupWindow: { start: now - 1, end: now + 1 }, classChangeWindow: { start: null, end: null }, groupCreation: false, classChange: false });
  denied(() => at.write(student, [newGroup(student)]));
  denied(ask);
  denied(() => at.write(student, [{ path: "schedule/config", kind: "merge", data: { classChange: true } }]));
  // mở lại
  cfg({ groupCreation: true, classChange: true });
  at.write(student, [newGroup(student)]);
  ask();
});

test("nhóm theo lớp: tạo / thêm / xin vào chỉ trong lớp mình; giới hạn mỗi lớp; tắt tạo nhóm", () => {
  const { core, store } = groupSetup();
  const harnessStudent = { uid: "h1", email: "h1@example.test", emailVerified: true };
  store.commit([{ col: "students", id: harnessStudent.email, data: { name: "Hà", email: harnessStudent.email, classId: "harness", studentId: "SE200001" } }]);
  // không tạo nhóm cho lớp khác, không kéo người khác lớp vào nhóm
  denied(() => core.write(student, [newGroup(student, { classId: "harness" })]));
  denied(() => core.write(student, [newGroup(student, { members: { ...membersWith(3, 4), [memberKey(harnessStudent.email)]: memberOf("Hà", "SE200001") } })]));
  // giới hạn mỗi lớp: modern đủ 1 nhóm thì sinh viên modern không tạo thêm; lớp harness không bị ảnh hưởng
  store.commit([
    { col: "schedule", id: "config", data: { ...store.get("schedule", "config"), groupLimits: { modern: 1 } } },
    { col: "groups", id: "g0", data: { name: "Nhóm cũ", topicId: null, members: Object.fromEntries([sv(7)]) } }, // chưa ghi lớp = modern
  ]);
  denied(() => core.write(student, [newGroup(student)]));
  core.write(owner, [{ path: "groups/gAdmin", kind: "set", data: { name: "Nhóm admin", topicId: null, classId: "harness", members: {}, createdAt: SERVER, updatedAt: SERVER } }]);
  store.commit([{ col: "schedule", id: "config", data: { ...store.get("schedule", "config"), groupLimits: { modern: 5 } } }]);
  core.write(student, [newGroup(student)]);
  // sinh viên lớp harness không xin vào nhóm lớp modern
  denied(() => core.write(harnessStudent, [{ path: "groups/g1", kind: "merge", data: { requests: { [memberKey(harnessStudent.email)]: memberOf("Hà", "SE200001") } } }]));
  // tắt tạo nhóm: không ai tạo được (admin vẫn được); sinh viên không tự sửa cấu hình
  store.commit([{ col: "schedule", id: "config", data: { ...store.get("schedule", "config"), groupCreation: false } }]);
  store.commit([{ col: "groups", id: "g1", data: null }]);
  denied(() => core.write(student, [newGroup(student)]));
  denied(() => core.write(student, [{ path: "schedule/config", kind: "merge", data: { groupCreation: true } }]));
  core.write(owner, [{ path: "groups/g9", kind: "set", data: { name: "Nhóm 9", topicId: null, classId: "modern", members: {}, createdAt: SERVER, updatedAt: SERVER } }]);
});


test("sửa họ tên / MSSV thì bản sao trong nhóm (thành viên, yêu cầu) cập nhật theo", () => {
  const { core, store } = groupSetup();
  const binhKey = memberKey(crossStudent.email);
  store.commit([
    { col: "students", id: crossStudent.email, data: { ...store.get("students", crossStudent.email), classId: "modern" } },
    { col: "groups", id: "g1", data: { name: "Nhóm A", topicId: "t1", classId: "modern", members: membersWith(3, 4), leader: memberKey(student.email), requests: { [binhKey]: BINH } } },
  ]);
  // Bình sửa tên sau khi đã xin vào nhóm; Linh (thành viên) đổi MSSV
  core.write(crossStudent, [{ path: `students/${crossStudent.email}`, kind: "update", data: { name: "Bình Trần", infoConfirmedAt: SERVER } }]);
  core.write(student, [{ path: `students/${student.email}`, kind: "update", data: { studentId: "SE199999", infoConfirmedAt: SERVER } }]);
  const g = store.get("groups", "g1");
  assert.deepEqual(g.requests[binhKey], memberOf("Bình Trần", "SE100002"));
  assert.deepEqual(g.members[memberKey(student.email)], memberOf("Linh", "SE199999"));
  assert.deepEqual(g.members[sv(3)[0]], sv(3)[1]);
  // trưởng nhóm vẫn duyệt được yêu cầu (giá trị mới khớp doc students)
  core.write(student, [{ path: "groups/g1", kind: "merge", data: { members: { [binhKey]: memberOf("Bình Trần", "SE100002") }, requests: { [binhKey]: null }, updatedAt: SERVER } }]);
  // admin sửa tên cũng đồng bộ
  core.write(owner, [{ path: "students/sv3@example.test", kind: "merge", data: { name: "Sinh viên Ba" } }]);
  assert.equal(store.get("groups", "g1").members[sv(3)[0]].name, "Sinh viên Ba");
});
