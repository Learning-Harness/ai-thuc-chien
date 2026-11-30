// Phân quyền: dịch 1:1 từ firestore.rules (giữ tên hàm để đối chiếu). Mỗi lượt kiểm tra nhận
// ctx = { auth, id, data (document sau khi ghi), old (document trước khi ghi, null nếu chưa có), time (ms giờ server) }.
// Đọc document khác (get/exists trong rules) đi qua store, tức là trạng thái TRƯỚC lượt ghi, như Firestore.
// Truy cập trường của document không tồn tại trả undefined, và so sánh với undefined luôn sai (eq),
// tương đương việc Firestore coi lỗi trong một vế điều kiện là không cho phép.

export const OWNERS = ["phuonglhk@gmail.com", "nguyenquocan1010@gmail.com"]; // giữ khớp src/lib/admins.js
const MAJORS = ["SE", "AI", "IA", "IS", "OTHER"];

const isStr = v => typeof v === "string";
const isNum = v => typeof v === "number" && Number.isFinite(v);
const isTs = v => v !== null && typeof v === "object" && isNum(v.__ts);
const len = s => [...s].length;
const full = re => { const r = new RegExp(`^(?:${re})$`); return v => isStr(v) && r.test(v); };
const STUDENT_ID = full("[A-Z]{2}[0-9]{6}"), TERM = full("[1-9]");

export function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every(k => Object.hasOwn(b, k) && deepEqual(a[k], b[k]));
}
const eq = (a, b) => a !== undefined && b !== undefined && deepEqual(a, b);
const keys = d => Object.keys(d);
const hasOnly = (list, allowed) => list.every(k => allowed.includes(k));
const hasAll = (list, required) => required.every(k => list.includes(k));
const affectedKeys = (d, old) => [...new Set([...keys(d), ...keys(old)])].filter(k => !deepEqual(d[k], old[k]));
const getField = (d, k, fallback) => d && Object.hasOwn(d, k) ? d[k] : fallback;
const reason = v => isStr(v) && len(v) >= 5 && len(v) <= 500;

export function makeRules(store) {
  return function evaluate(op, col, ctx) {
    const { auth, id, data: d, old, time } = ctx;
    const serverTime = v => isTs(v) && v.__ts === time;

    const signedIn = () => !!auth && auth.emailVerified === true && isStr(auth.email);
    const myEmail = () => auth.email.toLowerCase();
    const teachersDoc = () => store.get("attendance", "teachers");
    const isOwner = () => signedIn() && OWNERS.includes(myEmail());
    const isAdmin = () => isOwner() || (signedIn() && Array.isArray(teachersDoc()?.admins) && teachersDoc().admins.includes(myEmail()));
    const isStudent = signedIn;
    const isListed = () => signedIn() && store.get("students", myEmail()) !== null;
    const teacherClasses = () => {
      const list = teachersDoc()?.byEmail?.[myEmail()];
      return Array.isArray(list) ? list : [];
    };
    const isTeacher = () => signedIn() && teacherClasses().length > 0;
    const isTeacherOf = classId => signedIn() && classId !== undefined && teacherClasses().includes(classId);
    const scheduleStatus = () => store.get("schedule", "config")?.status;
    const myStudentClass = () => store.get("students", myEmail())?.classId;

    const changedOk = (doc, changed) =>
      (!changed.includes("name") || (isStr(doc.name) && len(doc.name) > 0 && len(doc.name) <= 80))
      && (!changed.includes("studentId") || STUDENT_ID(doc.studentId))
      && (!changed.includes("major") || MAJORS.includes(doc.major))
      && (!changed.includes("term") || TERM(doc.term))
      && (!changed.includes("infoConfirmedAt") || serverTime(doc.infoConfirmedAt));

    const validAttendanceResult = r => {
      const config = store.get("attendance", "config");
      if (!config) return false;
      return ["inside", "outside", "poor_accuracy", "unavailable"].includes(r.gpsResult)
        && ((r.gpsResult === "inside" && r.status === "present" && isNum(r.accuracyMeters) && r.accuracyMeters <= config.accuracyThresholdMeters)
          || (r.gpsResult !== "inside" && r.status === "rejected"))
        && (r.accuracyMeters === null || (isNum(r.accuracyMeters) && r.accuracyMeters >= 0 && r.accuracyMeters <= 10000));
    };

    // QR/mã đang hiệu lực của phiên thuộc lớp r.classId (sinh viên học xen kẽ điểm danh được phiên lớp khác, mỗi lớp một mã)
    const validCurrentAttendanceQr = r => {
      if (!isStr(r.classId) || !isStr(r.sessionId)) return false;
      const session = store.get("attendanceSessions", r.sessionId);
      if (!session || session.classId !== r.classId) return false;
      const live = c => c.active === true && c.sessionId === r.sessionId && c.currentToken === r.token && isTs(c.tokenExpiresAt) && c.tokenExpiresAt.__ts > time;
      const classCurrent = store.get("attendanceCurrent", r.classId);
      if (classCurrent) return live(classCurrent);
      const legacy = store.get("attendance", "current");
      return !!legacy && legacy.classId === r.classId && live(legacy);
    };

    const validAdminAttendanceReview = () =>
      hasOnly(affectedKeys(d, old), ["status", "reviewReason", "reviewedBy", "reviewedAt", "retryAllowed"])
      && ["present", "rejected", "excused"].includes(d.status)
      && reason(d.reviewReason)
      && d.reviewedBy === myEmail()
      && serverTime(d.reviewedAt)
      && d.retryAllowed === false;

    const MANUAL_FIELDS = ["sessionId", "classId", "studentEmail", "studentName", "status", "gpsResult", "accuracyMeters", "submittedAt", "attemptCount", "retryAllowed", "reviewReason", "reviewedBy", "reviewedAt"];
    const validManualAttendance = () => {
      if (!hasOnly(keys(d), MANUAL_FIELDS) || !hasAll(keys(d), MANUAL_FIELDS) || !isStr(d.sessionId) || !isStr(d.studentEmail)) return false;
      const session = store.get("attendanceSessions", d.sessionId), student = store.get("students", d.studentEmail);
      return id === `${d.sessionId}_${d.studentEmail}`
        && !!session && session.classId === d.classId
        && !!student && getField(student, "classId", "") === d.classId
        && isStr(d.studentName) && len(d.studentName) <= 120
        && d.status === "present" && d.gpsResult === "manual" && d.accuracyMeters === null
        && d.attemptCount === 1 && d.retryAllowed === false
        && serverTime(d.submittedAt) && serverTime(d.reviewedAt)
        && reason(d.reviewReason)
        && d.reviewedBy === myEmail();
    };

    const validAdminRetryGrant = () =>
      ["rejected", "excused"].includes(old.status)
      && old.retryAllowed !== true
      && hasOnly(affectedKeys(d, old), ["retryAllowed", "retryReason", "retryAllowedBy", "retryAllowedAt", "attemptCount", "retryHistory"])
      && d.retryAllowed === true
      && reason(d.retryReason)
      && d.retryAllowedBy === myEmail()
      && serverTime(d.retryAllowedAt)
      && Number.isInteger(d.attemptCount) && d.attemptCount >= 1 && d.attemptCount <= 50
      && Array.isArray(d.retryHistory) && d.retryHistory.length >= 1 && d.retryHistory.length <= 50;

    const STUDENT_RECORD_FIELDS = ["sessionId", "classId", "studentEmail", "studentName", "status", "gpsResult", "accuracyMeters", "token", "submittedAt", "attemptCount"];
    const JOIN_FIELDS = ["name", "email", "studentId", "major", "term", "classId", "selfJoined", "infoConfirmedAt", "createdAt"];

    const rules = {
      // Form đăng ký công khai đã gỡ khỏi trang; chỉ admin đọc/xoá dữ liệu cũ
      registrations: {
        get: () => isAdmin() || (isStudent() && auth.uid === id),
        list: () => isAdmin(),
        create: () => false,
        update: () => false,
        delete: () => isAdmin(),
      },

      students: {
        get: () => isAdmin() || (signedIn() && myEmail() === id),
        list: () => isAdmin() || isTeacherOf(old.classId),
        delete: () => isAdmin(),
        // Sinh viên không đăng ký nhưng đi học tự vào lớp trên /lich: chỉ tạo doc của chính mình
        create: () => isAdmin() || (signedIn() && myEmail() === id
          && hasOnly(keys(d), JOIN_FIELDS) && hasAll(keys(d), JOIN_FIELDS)
          && d.email === id
          && changedOk(d, keys(d))
          && ["modern", "harness"].includes(d.classId)
          && d.selfJoined === true
          && serverTime(d.createdAt)),
        // Sinh viên tự sửa thông tin của mình; chỉ kiểm tra trường thực sự đổi
        update: () => isAdmin() || (signedIn() && myEmail() === id
          && hasOnly(affectedKeys(d, old), ["name", "studentId", "major", "term", "infoConfirmedAt"])
          && changedOk(d, affectedKeys(d, old))),
      },

      schedule: {
        get: () => isAdmin() || (id === "config" && isListed()) || (id === "classes" && isListed() && scheduleStatus() === "published"),
        list() { return this.get(); },
        create: () => isAdmin(),
        update: () => isAdmin(),
        delete: () => isAdmin(),
      },

      availability: {
        get: () => isAdmin() || (signedIn() && myEmail() === id),
        list: () => isAdmin(),
        delete: () => isAdmin(),
        create: () => isAdmin() || (isListed() && myEmail() === id
          && scheduleStatus() === "open"
          && hasOnly(keys(d), ["sessionIds", "updatedAt"]) && hasAll(keys(d), ["sessionIds", "updatedAt"])
          && Array.isArray(d.sessionIds) && d.sessionIds.length <= 60
          && serverTime(d.updatedAt)),
        update() { return this.create(); },
      },

      attendance: {
        get: () => isAdmin()
          || (id === "config" && (isListed() || isTeacher()))
          || (id === "teachers" && isTeacher())
          || (id === "current" && isListed() && (old === null || eq(old.classId, myStudentClass())))
          || (id === "current" && isTeacher()),
        list: () => false,
        create: () => isAdmin() && (id !== "teachers" || Array.isArray(getField(d, "admins", []))),
        update() { return this.create(); },
        delete: () => isAdmin() && id !== "teachers",
      },

      attendanceCurrent: {
        // Sinh viên đọc phiên đang mở của mọi lớp, nhưng phải có mã đúng của lớp đó mới điểm danh được
        get: () => isAdmin() || isListed() || isTeacherOf(id),
        list: () => isAdmin(),
        create: () => isAdmin() || (isTeacherOf(id) && d.classId === id),
        update() { return this.create(); },
        delete: () => isAdmin(),
      },

      attendanceSessions: {
        get: () => isAdmin() || (isListed() && eq(old?.classId, myStudentClass())) || isTeacherOf(old?.classId),
        list() { return this.get(); },
        create: () => isAdmin() || isTeacherOf(d.classId),
        update: () => isAdmin() || (isTeacherOf(old.classId) && d.classId === old.classId),
        delete: () => isAdmin(),
      },

      attendanceRecords: {
        // Id là "{sessionId}_{email}": so theo id để sinh viên theo dõi được bản ghi của mình khi bản ghi chưa có
        get: () => isAdmin() || (isListed() && id === `${id.split("_")[0]}_${myEmail()}`) || isTeacherOf(old?.classId),
        list: () => isAdmin() || (isListed() && eq(old.classId, myStudentClass()) && old.studentEmail === myEmail()) || isTeacherOf(old.classId),
        create: () => ((isAdmin() || isTeacherOf(d.classId)) && validManualAttendance())
          || (isListed()
            && hasOnly(keys(d), STUDENT_RECORD_FIELDS) && hasAll(keys(d), STUDENT_RECORD_FIELDS)
            && isStr(d.sessionId)
            && d.studentEmail === myEmail()
            && isStr(d.studentName) && len(d.studentName) <= 120
            && ["present", "rejected"].includes(d.status)
            && validAttendanceResult(d)
            && d.attemptCount === 1
            && isStr(d.token) && len(d.token) >= 16
            && serverTime(d.submittedAt)
            && id === `${d.sessionId}_${myEmail()}`
            && validCurrentAttendanceQr(d)),
        // Admin/giảng viên lớp đó duyệt hoặc cho điểm danh lại; sinh viên quét lại khi được phép hoặc bị từ chối do GPS
        update: () => ((isAdmin() || isTeacherOf(old.classId)) && validAdminAttendanceReview())
          || ((isAdmin() || isTeacherOf(old.classId)) && validAdminRetryGrant())
          || (isListed()
            && (getField(old, "retryAllowed", false) === true || (old.status === "rejected" && getField(old, "reviewReason", null) === null))
            && hasOnly(affectedKeys(d, old), ["status", "gpsResult", "accuracyMeters", "token", "submittedAt", "retryAllowed", "attemptCount"])
            && d.retryAllowed === false
            && d.attemptCount === old.attemptCount + 1
            && d.attemptCount <= 50
            && d.sessionId === old.sessionId
            && d.classId === old.classId
            && d.studentEmail === myEmail()
            && ["present", "rejected"].includes(d.status)
            && validAttendanceResult(d)
            && isStr(d.token) && len(d.token) >= 16
            && serverTime(d.submittedAt)
            && id === `${d.sessionId}_${myEmail()}`
            && validCurrentAttendanceQr(d)),
        delete: () => isAdmin(),
      },
    };

    const check = rules[col]?.[op];
    if (!check) return false;
    try { return check.call(rules[col]) === true; } catch { return false; } // lỗi khi đánh giá = không cho phép, như Firestore
  };
}
