// Phân quyền: dịch 1:1 từ firestore.rules (giữ tên hàm để đối chiếu). Mỗi lượt kiểm tra nhận
// ctx = { auth, id, data (document sau khi ghi), old (document trước khi ghi, null nếu chưa có), time (ms giờ server) }.
// Đọc document khác (get/exists trong rules) đi qua store, tức là trạng thái TRƯỚC lượt ghi, như Firestore.
// Truy cập trường của document không tồn tại trả undefined, và so sánh với undefined luôn sai (eq),
// tương đương việc Firestore coi lỗi trong một vế điều kiện là không cho phép.

import { createHash } from "node:crypto";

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
// Khoá thành viên nhóm: băm email để sinh viên đọc danh sách nhóm mà không thấy email của nhau (khớp memberKey trong src/lib/groups.js)
export const memberKey = email => createHash("sha256").update(String(email).toLowerCase()).digest("hex").slice(0, 24);
export const GROUP_MAX = 6;
export const GROUP_MIN = 4; // sinh viên tạo nhóm phải có đủ số người này
// Hai lớp; nhóm chưa ghi lớp (tạo trước khi chia nhóm theo lớp) thuộc DEFAULT_GROUP_CLASS. Khớp groupClass trong src/lib/groups.js.
export const CLASS_IDS = ["modern", "harness"];
export const DEFAULT_GROUP_CLASS = "modern";
export const groupClass = g => (CLASS_IDS.includes(g?.classId) ? g.classId : DEFAULT_GROUP_CLASS);
// Khung thời gian sinh viên tạo nhóm / gửi yêu cầu đổi lớp: schedule/config.groupWindow / classChangeWindow = { start, end }
// (ms giờ server; null = không giới hạn phía đó). Chưa cấu hình thì chỉ có hạn chót mặc định STUDENT_DEADLINE (17:00 02/12, giờ Việt Nam).
// Giữ khớp src/lib/deadlines.js.
export const STUDENT_DEADLINE = Date.parse("2026-12-02T17:00:00+07:00");
export const DEFAULT_WINDOW = { start: null, end: STUDENT_DEADLINE };
const msOrNull = v => (Number.isFinite(v) ? v : null);
export const windowOf = (cfg, key) => {
  const w = cfg?.[key];
  return w && typeof w === "object" ? { start: msOrNull(w.start), end: msOrNull(w.end) } : DEFAULT_WINDOW;
};
export const inWindow = (w, t) => (w.start === null || t >= w.start) && (w.end === null || t < w.end);
// Bỏ dấu, chữ thường, gộp khoảng trắng (khớp normalize trong src/lib/groups.js): so tên nhóm, đề tài không phụ thuộc cách gõ
export const normalize = s => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D")
  .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
// Giá trị thành viên nhóm của một sinh viên (khớp đúng doc students)
export const memberValue = s => ({ name: s.name, studentId: getField(s, "studentId", null) || null });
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

    // --- Nhóm thực hành ---
    // groups/{id} = { name, topicId, members: { memberKey: { name, studentId } | null }, pending: { MSSV: { name } | null }, leader, createdAt, updatedAt }
    // leader: memberKey của trưởng nhóm (người tạo nhóm); trưởng nhóm rời nhóm thì chuyển cho một thành viên còn lại.
    // requests: { memberKey: { name, studentId } | null }: sinh viên xin vào nhóm, trưởng nhóm duyệt (thành thành viên) hoặc từ chối (xoá).
    // members khoá bằng memberKey(email); pending là người có tên trong Sheet nhưng chưa có trong hệ thống.
    // Sinh viên chỉ ghi phần thay đổi của chính mình (merge), nên hai người vào nhóm cùng lúc không ghi đè nhau.
    const isObj = v => v !== null && typeof v === "object" && !Array.isArray(v);
    const filled = m => isObj(m) ? keys(m).filter(k => m[k] !== null) : [];
    const groupSize = g => filled(g.members).length + filled(g.pending).length;
    const groupName = v => isStr(v) && len(v.trim()) > 0 && len(v) <= 60;
    const topicOk = v => v === null || (isStr(v) && store.get("topics", v) !== null);
    const memberValueOk = v => v === null || (isObj(v) && hasOnly(keys(v), ["name", "studentId"]) && isStr(v.name) && len(v.name) <= 120 && (v.studentId === null || (isStr(v.studentId) && len(v.studentId) <= 20)));
    const pendingValueOk = v => v === null || (isObj(v) && hasOnly(keys(v), ["name"]) && isStr(v.name) && len(v.name) <= 120);
    const validGroupAdmin = () => hasOnly(keys(d), ["name", "topicId", "classId", "members", "pending", "leader", "requests", "createdAt", "updatedAt"])
      && (d.classId === undefined || CLASS_IDS.includes(d.classId))
      && (d.requests === undefined || (isObj(d.requests) && keys(d.requests).length <= 60 && Object.values(d.requests).every(memberValueOk)))
      && groupName(d.name) && (d.topicId === null || isStr(d.topicId)) && (d.leader === undefined || d.leader === null || isStr(d.leader))
      && isObj(d.members) && keys(d.members).length <= 60 && Object.values(d.members).every(memberValueOk)
      && (d.pending === undefined || (isObj(d.pending) && keys(d.pending).length <= 60 && Object.values(d.pending).every(pendingValueOk)));
    const myKey = () => memberKey(myEmail());
    const myMember = () => memberValue(store.get("students", myEmail()));
    let keyIndex = null; // memberKey → doc students, tính một lần cho mỗi lượt kiểm tra
    const studentByKey = key => {
      keyIndex ??= new Map(store.all("students").map(([email, s]) => [memberKey(email), s]));
      return keyIndex.get(key) ?? null;
    };
    const inOtherGroup = (key = myKey()) => store.all("groups").some(([gid, g]) => gid !== id && isObj(g.members) && g.members[key] != null);
    // Người được thêm vào nhóm: có trong danh sách, giá trị đúng doc students, chưa ở nhóm khác
    // Người được thêm vào nhóm: có trong danh sách, cùng lớp với nhóm, giá trị đúng doc students, chưa ở nhóm khác
    const addable = (key, v, cls) => { const s = studentByKey(key); return !!s && s.classId === cls && deepEqual(v, memberValue(s)) && !inOtherGroup(key); };
    // Tên nhóm và đề tài không trùng nhóm khác (đề tài admin gán trùng từ trước vẫn giữ, chỉ chặn khi sinh viên chọn)
    const nameFree = name => !store.all("groups").some(([gid, g]) => gid !== id && normalize(g.name) === normalize(name));
    const topicFree = topicId => topicId === null || !store.all("groups").some(([gid, g]) => gid !== id && g.topicId === topicId);
    const changedIn = (a, b) => affectedKeys(isObj(a) ? a : {}, isObj(b) ? b : {});
    // Trưởng nhóm: leader nếu còn trong nhóm, không thì thành viên đầu tiên (nhóm nhập từ Sheet chưa có trường leader;
    // thứ tự khoá giữ theo lúc ghi). Khớp groupLeader trong src/lib/groups.js. Chỉ trưởng nhóm thêm bạn và duyệt yêu cầu.
    const leaderOf = g => (isStr(g.leader) && g.members?.[g.leader] != null ? g.leader : filled(g.members)[0] ?? null);
    const canManage = (g, key) => g.members?.[key] != null && leaderOf(g) === key;
    const stampOk = changed => !changed.includes("updatedAt") || serverTime(d.updatedAt);

    // Cấu hình ở schedule/config: groupCreation (false = khoá tạo nhóm ngay), groupWindow (giờ mở / hết hạn tạo nhóm),
    // groupLimits[lớp] (số nhóm tối đa của lớp, ≥ 1); classChange (false = khoá gửi yêu cầu đổi lớp ngay), classChangeWindow
    const groupConfig = () => store.get("schedule", "config") || {};
    const creationOpen = () => groupConfig().groupCreation !== false && inWindow(windowOf(groupConfig(), "groupWindow"), time);
    const classChangeOpen = () => groupConfig().classChange !== false && inWindow(windowOf(groupConfig(), "classChangeWindow"), time);
    const limitOf = cls => { const v = groupConfig().groupLimits?.[cls]; return Number.isInteger(v) && v >= 1 ? v : null; };
    const underGroupLimit = cls => limitOf(cls) === null || store.all("groups").filter(([, g]) => groupClass(g) === cls).length < limitOf(cls);
    // Sinh viên tạo nhóm kèm các bạn cùng nhóm: đủ GROUP_MIN–GROUP_MAX người, có chính mình, ai cũng chưa có nhóm
    const studentCreatesGroup = () => isListed()
      && hasOnly(keys(d), ["name", "topicId", "classId", "members", "leader", "createdAt", "updatedAt"]) && hasAll(keys(d), ["name", "topicId", "classId", "members", "leader", "createdAt"])
      && CLASS_IDS.includes(d.classId) && d.classId === myStudentClass()
      && d.leader === myKey()
      && groupName(d.name) && nameFree(d.name) && topicOk(d.topicId) && topicFree(d.topicId)
      && isObj(d.members) && keys(d.members).length >= GROUP_MIN && keys(d.members).length <= GROUP_MAX
      && deepEqual(d.members[myKey()], myMember())
      && keys(d.members).every(k => addable(k, d.members[k], d.classId))
      && serverTime(d.createdAt) && stampOk(keys(d))
      && creationOpen() && underGroupLimit(d.classId);

    const studentUpdatesGroup = () => {
      if (!isListed()) return false;
      const changed = affectedKeys(d, old), key = myKey();
      const amMember = old.members?.[key] != null;
      // Thành viên đổi tên nhóm / đề tài
      if (amMember && hasOnly(changed, ["name", "topicId", "updatedAt"])) {
        return groupName(d.name) && (!changed.includes("name") || nameFree(d.name))
          && topicOk(d.topicId) && (!changed.includes("topicId") || topicFree(d.topicId)) && stampOk(changed);
      }
      if (!hasOnly(changed, ["members", "pending", "leader", "requests", "updatedAt"]) || !stampOk(changed)) return false;
      const leaderChanged = changed.includes("leader");
      const requestDiff = changedIn(d.requests, old.requests);
      // Xin vào nhóm / huỷ yêu cầu: người chưa ở nhóm này chỉ đổi yêu cầu của chính mình
      if (!amMember && hasOnly(changed, ["requests", "updatedAt"])) {
        if (!deepEqual(requestDiff, [key])) return false;
        if (d.requests[key] === null) return old.requests?.[key] != null;
        return deepEqual(d.requests[key], myMember()) && !inOtherGroup() && myStudentClass() === groupClass(old)
          && groupSize(old) < GROUP_MAX && filled(d.requests).length <= 30;
      }
      const memberDiff = changedIn(d.members, old.members), pendingDiff = changedIn(d.pending, old.pending);
      // Trưởng nhóm thêm bạn chưa có nhóm, duyệt yêu cầu (người xin thành thành viên, yêu cầu bị xoá) hoặc từ chối (chỉ xoá yêu cầu); không quá GROUP_MAX
      if (amMember && (memberDiff.length > 0 || requestDiff.length > 0) && !memberDiff.includes(key)) {
        return canManage(old, key) && !leaderChanged && pendingDiff.length === 0
          && memberDiff.every(k => old.members?.[k] == null && addable(k, d.members[k], groupClass(old)) && (old.requests?.[k] == null || d.requests?.[k] === null))
          && requestDiff.every(k => d.requests[k] === null)
          && groupSize(d) <= GROUP_MAX;
      }
      if (!hasOnly(memberDiff, [key])) return false;
      // Rời nhóm; trưởng nhóm rời thì chuyển cho một thành viên còn lại (hoặc bỏ trống)
      if (amMember) {
        return d.members[key] === null && pendingDiff.length === 0 && requestDiff.length === 0
          && (!leaderChanged || (old.leader === key && (d.leader === null || (isStr(d.leader) && d.leader !== key && d.members?.[d.leader] != null))));
      }
      if (leaderChanged || requestDiff.length > 0) return false;
      // Vào thẳng nhóm chỉ khi nhóm giữ chỗ cho MSSV của mình (nhập từ Sheet); còn lại phải xin và chờ duyệt
      const sid = String(myMember().studentId || "").replace(/\s+/g, "").toUpperCase(); // khoá pending là MSSV đã chuẩn hoá (cleanStudentId)
      const reserved = !!sid && old.pending?.[sid] != null;
      if (!deepEqual(d.members[key], myMember()) || inOtherGroup()) return false;
      return reserved && deepEqual(pendingDiff, [sid]) && d.pending[sid] === null;
    };

    const topicName = v => isStr(v) && len(v.trim()) > 0 && len(v) <= 200;
    const validTopicAdmin = () => hasOnly(keys(d), ["name", "order", "updatedAt"]) && topicName(d.name)
      && (d.order === null || (Number.isInteger(d.order) && d.order >= 0 && d.order <= 999));
    const studentCreatesTopic = () => isListed()
      && hasOnly(keys(d), ["name", "order", "updatedAt"]) && hasAll(keys(d), ["name", "order"])
      && d.order === null && topicName(d.name) && stampOk(keys(d))
      && !store.all("topics").some(([, t]) => normalize(t.name) === normalize(d.name));

    const STUDENT_RECORD_FIELDS =["sessionId", "classId", "studentEmail", "studentName", "status", "gpsResult", "accuracyMeters", "token", "submittedAt", "attemptCount"];
    const JOIN_FIELDS = ["name", "email", "studentId", "major", "term", "classId", "selfJoined", "infoConfirmedAt", "createdAt"];
    // Xin đổi lớp: students/{email}.classRequest = { to, reason, status: "pending", createdAt } (sinh viên gửi hoặc huỷ = null);
    // admin duyệt thì đổi classId và ghi status "approved" / "rejected" kèm reviewedBy, reviewedAt
    const classRequestOk = v => v === null || (v !== null && typeof v === "object" && !Array.isArray(v)
      && hasOnly(keys(v), ["to", "reason", "status", "createdAt"]) && hasAll(keys(v), ["to", "reason", "status", "createdAt"])
      && CLASS_IDS.includes(v.to) && v.to !== getField(old, "classId", null)
      && isStr(v.reason) && len(v.reason.trim()) >= 3 && len(v.reason) <= 500
      && v.status === "pending" && serverTime(v.createdAt)
      && classChangeOpen()); // huỷ (null) thì không giới hạn thời gian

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
          && hasOnly(affectedKeys(d, old), ["name", "studentId", "major", "term", "infoConfirmedAt", "classRequest"])
          && changedOk(d, affectedKeys(d, old))
          && (!affectedKeys(d, old).includes("classRequest") || classRequestOk(d.classRequest))),
      },

      schedule: {
        // config: Zalo, phòng / tên buổi học đã sửa (sinh viên trong danh sách và giảng viên đọc được)
        get: () => isAdmin() || (id === "config" && (isListed() || isTeacher())) || (id === "classes" && isListed() && scheduleStatus() === "published"),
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

      // Đề tài: admin quản lý; sinh viên tạo được đề tài mới (không số, không trùng tên) khi lập nhóm, không sửa được đề tài có sẵn
      topics: {
        get: () => isAdmin() || isListed(),
        list() { return this.get(); },
        create: () => (isAdmin() && validTopicAdmin()) || studentCreatesTopic(),
        update: () => isAdmin() && validTopicAdmin(),
        delete: () => isAdmin(),
      },

      groups: {
        get: () => isAdmin() || isListed(),
        list() { return this.get(); },
        create: () => (isAdmin() && validGroupAdmin()) || studentCreatesGroup(),
        update: () => (isAdmin() && validGroupAdmin()) || studentUpdatesGroup(),
        // Admin xoá bất kỳ nhóm nào; thành viên cuối cùng rời nhóm thì xoá luôn nhóm trống
        delete: () => isAdmin() || (isListed() && deepEqual(filled(old.members), [myKey()]) && filled(old.pending).length === 0),
      },

      voteConfig: {
        get: () => isAdmin() || (id === "config" && isListed()),
        list() { return this.get(); },
        create: () => isAdmin(), update: () => isAdmin(), delete: () => isAdmin(),
      },
      votes: {
        get: () => isAdmin() || (isListed() && id === memberKey(myEmail())),
        list: () => isAdmin(),
        create: () => false, update: () => false,
        delete: () => isAdmin(),
      },
      courseSurveyResponses: {
        // Chỉ các route khảo sát phía server đọc/ghi; không trả dữ liệu định danh/pseudonymous ID qua API document chung.
        get: () => false,
        list: () => false,
        create: () => false, update: () => false,
        delete: () => false,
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
