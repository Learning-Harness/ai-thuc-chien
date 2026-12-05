// Các thao tác dữ liệu (không phụ thuộc HTTP): đọc, truy vấn, ghi theo lô, hai transaction điểm danh.
// Mọi thao tác đều qua rules.js; lỗi ném ra mang `code` giống mã lỗi của Firestore.
import { COLLECTIONS } from "./store.js";
import { makeRules, memberKey, memberValue, normalize, OWNERS, groupClass } from "./rules.js";

export class ApiError extends Error {
  constructor(code, message = code) { super(message); this.code = code; }
}
const deny = () => new ApiError("permission-denied", "Missing or insufficient permissions.");
const invalid = message => new ApiError("invalid-argument", message);

const MAX_DOC_BYTES = 1_000_000;
const MAX_OPS = 500;
const SURVEY_RATING_KEYS = ["content", "teaching", "practice", "overall"];
const cleanSurveyComment = value => String(value ?? "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim();

export function parsePath(path) {
  if (typeof path !== "string") throw invalid("path must be a string");
  const parts = path.split("/");
  if (parts.length !== 2 || !COLLECTIONS.includes(parts[0]) || !parts[1] || parts[1].length > 1500 || parts[1] === "." || parts[1] === "..") throw invalid(`bad document path: ${path}`);
  return { col: parts[0], id: parts[1] };
}

const isPlainObject = v => v !== null && typeof v === "object" && !Array.isArray(v);

// Thay sentinel { __serverTime: true } bằng giờ server; chỉ nhận giá trị JSON thuần
function resolveValue(v, time, depth = 0) {
  if (depth > 20) throw invalid("value nested too deeply");
  if (v === null || typeof v === "string" || typeof v === "boolean") return v;
  if (typeof v === "number") { if (!Number.isFinite(v)) throw invalid("numbers must be finite"); return v; }
  if (Array.isArray(v)) return v.map(x => resolveValue(x, time, depth + 1));
  if (isPlainObject(v)) {
    if (v.__serverTime === true && Object.keys(v).length === 1) return { __ts: time };
    if ("__ts" in v) {
      if (Object.keys(v).length !== 1 || !Number.isFinite(v.__ts)) throw invalid("bad timestamp");
      return { __ts: v.__ts };
    }
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, resolveValue(x, time, depth + 1)]));
  }
  throw invalid("unsupported value");
}

// Gộp kiểu setDoc(..., { merge: true }): map lồng nhau được gộp từng trường, các giá trị khác ghi đè
function deepMerge(base, patch) {
  const out = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    out[k] = isPlainObject(v) && !("__ts" in v) && isPlainObject(base?.[k]) && !("__ts" in base[k]) ? deepMerge(base[k], v) : v;
  }
  return out;
}

const compare = (a, b) => {
  const x = a?.__ts ?? a, y = b?.__ts ?? b;
  if (typeof x === "number" && typeof y === "number") return x - y;
  return String(x) < String(y) ? -1 : String(x) > String(y) ? 1 : 0;
};
const sameValue = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export function createCore(store, { now = () => Date.now() } = {}) {
  const evaluate = makeRules(store);

  function getDoc(auth, path) {
    const { col, id } = parsePath(path);
    const doc = store.get(col, id);
    if (!evaluate("get", col, { auth, id, old: doc, data: null, time: now() })) throw deny();
    return doc;
  }

  // where: [[field, "==", value]] (chỉ cần phép bằng), orderBy: { field, direction }
  function query(auth, { collection, where = [], orderBy } = {}) {
    if (!COLLECTIONS.includes(collection)) throw invalid(`unknown collection: ${collection}`);
    if (!Array.isArray(where) || where.some(w => !Array.isArray(w) || w.length !== 3 || typeof w[0] !== "string" || w[1] !== "==")) throw invalid("only == filters are supported");
    const time = now();
    // Như Firestore: rules phải cho phép chỉ dựa trên điều kiện của truy vấn (document giả chỉ có các trường được lọc),
    // nên truy vấn thiếu bộ lọc bị từ chối ngay cả khi lúc này mọi kết quả đều đọc được.
    const constrained = Object.fromEntries(where.map(([field, , value]) => [field, value]));
    if (!evaluate("list", collection, { auth, id: undefined, old: constrained, data: null, time })) throw deny();
    let rows = store.all(collection).filter(([, doc]) => where.every(([field, , value]) => Object.hasOwn(doc, field) && sameValue(doc[field], value)));
    if (orderBy) {
      const { field, direction = "asc" } = orderBy;
      rows = rows.filter(([, doc]) => Object.hasOwn(doc, field)); // như Firestore: bỏ document thiếu trường sắp xếp
      rows.sort(([, a], [, b]) => (direction === "desc" ? -1 : 1) * compare(a[field], b[field]));
    } else {
      rows.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    }
    // Phòng thủ thêm: có một document không được đọc thì cả truy vấn bị từ chối
    if (rows.some(([id, doc]) => !evaluate("list", collection, { auth, id, old: doc, data: null, time }))) throw deny();
    return rows.map(([id, doc]) => ({ id, data: doc }));
  }

  // Nhóm lưu bản sao { name, studentId } của từng thành viên / người xin vào (rules so khớp đúng doc students).
  // Khi sinh viên hoặc admin sửa họ tên, MSSV thì cập nhật luôn các bản sao đó trong cùng lần ghi; nếu không,
  // nhóm vẫn hiện tên cũ và trưởng nhóm không duyệt được yêu cầu đã gửi trước khi sửa.
  // Đây là ghi phụ của hệ thống, không qua rules (người sửa thông tin thường không có quyền ghi nhóm).
  function syncGroupMembers(staged) {
    const fresh = new Map(); // memberKey → giá trị thành viên mới
    for (const [key, next] of staged) {
      const [col, id] = key.split(/\/(.*)/s);
      if (col !== "students" || !next) continue;
      const old = store.get(col, id);
      if (!old || typeof next.name !== "string") continue;
      const value = memberValue(next);
      if (!sameValue(memberValue(old), value)) fresh.set(memberKey(id), value);
    }
    if (!fresh.size) return;
    for (const [gid, stored] of store.all("groups")) {
      const key = `groups/${gid}`;
      const g = staged.has(key) ? staged.get(key) : stored;
      if (!g) continue;
      let next = null;
      for (const field of ["members", "requests"]) {
        if (!isPlainObject(g[field])) continue;
        for (const [k, value] of fresh) {
          const cur = (next ?? g)[field][k];
          if (cur == null || sameValue(cur, value)) continue;
          next ??= { ...g };
          if (next[field] === g[field]) next[field] = { ...g[field] };
          next[field][k] = value;
        }
      }
      if (next) staged.set(key, next);
    }
  }

  // ops: [{ path, kind: "set" | "merge" | "update" | "delete", data }]. Kiểm tra quyền từng thao tác, rồi ghi tất cả cùng lúc.
  function write(auth, ops) {
    if (!Array.isArray(ops) || !ops.length || ops.length > MAX_OPS) throw invalid(`ops must contain 1-${MAX_OPS} operations`);
    const time = now();
    const staged = new Map();
    for (const op of ops) {
      const { col, id } = parsePath(op?.path);
      const key = `${col}/${id}`;
      const old = staged.has(key) ? staged.get(key) : store.get(col, id);
      let next = null;
      if (op.kind !== "delete") {
        if (!isPlainObject(op.data)) throw invalid("data must be an object");
        const data = resolveValue(op.data, time);
        if (op.kind === "set") next = data;
        else if (op.kind === "merge") next = deepMerge(old ?? {}, data);
        else if (op.kind === "update") {
          if (!old) throw new ApiError("not-found", `No document to update: ${key}`);
          next = { ...old, ...data };
        } else throw invalid(`unknown op kind: ${op.kind}`);
        if (JSON.stringify(next).length > MAX_DOC_BYTES) throw invalid("document too large");
      }
      const action = op.kind === "delete" ? "delete" : old ? "update" : "create";
      if (!evaluate(action, col, { auth, id, old, data: next, time })) throw deny();
      staged.set(key, next);
    }
    syncGroupMembers(staged);
    const changes = [...staged].map(([key, data]) => { const [col, id] = key.split(/\/(.*)/s); return { col, id, data }; });
    store.commit(changes);
    return changes;
  }

  // Giữ đúng logic transaction của rotateAttendanceQr phía client: chỉ đổi mã khi phiên còn mở và mã sắp hết hạn
  function rotateQr(auth, { path, sessionId, token, expiresAt }) {
    const { col, id } = parsePath(path);
    const current = getDoc(auth, path);
    if (!current) return { ok: false, changes: [] };
    const expiry = current.tokenExpiresAt?.__ts || 0;
    if (current.active !== true || current.sessionId !== sessionId || expiry - now() > 1500) return { ok: false, changes: [] };
    const changes = write(auth, [{ path: `${col}/${id}`, kind: "update", data: { currentToken: token, tokenExpiresAt: expiresAt, updatedAt: { __serverTime: true } } }]);
    return { ok: true, changes };
  }

  // Giữ đúng logic transaction của createAttendanceSession: không mở phiên mới khi lớp đang có phiên mở
  function createSession(auth, { classId, sessionId, current, history }) {
    const classCurrent = getDoc(auth, `attendanceCurrent/${classId}`);
    const legacy = getDoc(auth, "attendance/current");
    if (classCurrent?.active === true) return { ok: false, changes: [] };
    if (legacy?.active === true && legacy.classId === classId) return { ok: false, changes: [] };
    const changes = write(auth, [
      { path: `attendanceSessions/${sessionId}`, kind: "set", data: { ...history, updatedAt: { __serverTime: true } } },
      { path: `attendanceCurrent/${classId}`, kind: "set", data: { ...current, updatedAt: { __serverTime: true } } },
    ]);
    return { ok: true, changes };
  }

  function castVote(auth, { groupId, round = "preliminary" }) {
    if (!auth?.emailVerified || typeof auth.email !== "string") throw new ApiError("permission-denied");
    const email = auth.email.toLowerCase(), student = store.get("students", email);
    if (!student) throw new ApiError("permission-denied");
    const time = now(), config = store.get("voteConfig", "config") || {};
    const final = config.final || {};
    const finalSelected = final.enabled === true && Array.isArray(final.groupIds) && final.groupIds.length > 0;
    const activeRound = finalSelected && Number.isFinite(final.startAt) && Number.isFinite(final.endAt)
      && (time >= final.startAt || (Number.isFinite(config.endAt) && time >= config.endAt)) ? "final" : "preliminary";
    if (round !== activeRound) throw new ApiError("failed-precondition", "Vòng bình chọn đã thay đổi. Hãy tải lại trang.");
    const roundConfig = round === "final" ? final : config;
    if (roundConfig.enabled !== true || !Number.isFinite(roundConfig.startAt) || !Number.isFinite(roundConfig.endAt) || time < roundConfig.startAt || time >= roundConfig.endAt)
      throw new ApiError("failed-precondition", "Bình chọn hiện không mở.");
    const group = store.get("groups", groupId);
    if (!group) throw new ApiError("not-found", "Không tìm thấy nhóm.");
    if (round !== "final" && groupClass(group) !== student.classId) throw new ApiError("failed-precondition", "Vòng sơ loại chỉ cho phép bình chọn dự án cùng lớp.");
    if (round === "final" && !final.groupIds.includes(groupId)) throw new ApiError("failed-precondition", "Nhóm này không vào vòng chung kết.");
    const voterKey = memberKey(email);
    if (group.members?.[voterKey]) throw new ApiError("failed-precondition", "Bạn không thể bình chọn nhóm của mình.");
    const id = voterKey, old = store.get("votes", id) || {};
    const field = round === "final" ? "finalGroupId" : "groupId";
    const data = { ...old, [field]: groupId, updatedAt: { __ts: time } };
    store.commit([{ col: "votes", id, data }]);
    return { ok: true, changed: old[field] !== groupId, changes: [{ col: "votes", id, data }] };
  }

  function clearVote(auth, { round = "preliminary" } = {}) {
    if (!auth?.emailVerified || typeof auth.email !== "string") throw new ApiError("permission-denied");
    const email = auth.email.toLowerCase(), student = store.get("students", email);
    if (!student) throw new ApiError("permission-denied");
    const time = now(), config = store.get("voteConfig", "config") || {};
    const final = config.final || {};
    const finalSelected = final.enabled === true && Array.isArray(final.groupIds) && final.groupIds.length > 0;
    const activeRound = finalSelected && Number.isFinite(final.startAt) && Number.isFinite(final.endAt)
      && (time >= final.startAt || (Number.isFinite(config.endAt) && time >= config.endAt)) ? "final" : "preliminary";
    const roundConfig = round === "final" ? final : config;
    if (!['preliminary', 'final'].includes(round) || round !== activeRound || roundConfig.enabled !== true || !Number.isFinite(roundConfig.startAt) || !Number.isFinite(roundConfig.endAt) || time < roundConfig.startAt || time >= roundConfig.endAt)
      throw new ApiError("failed-precondition", "Bình chọn hiện không mở.");
    const id = memberKey(email);
    const old = store.get("votes", id);
    const field = round === "final" ? "finalGroupId" : "groupId";
    if (!old?.[field]) return { ok: true, removed: false, changes: [] };
    if ((old.groupId || old.finalGroupId) && !store.get("courseSurveyResponses", id))
      throw new ApiError("failed-precondition", "Hãy hoàn thành khảo sát sau bình chọn trước khi bỏ phiếu.");
    const next = { ...old, updatedAt: { __ts: time } };
    delete next[field];
    const changes = [{ col: "votes", id, data: next.groupId || next.finalGroupId ? next : null }];
    store.commit(changes);
    return { ok: true, removed: true, changes };
  }

  function votingState(auth) {
    if (!auth?.emailVerified || typeof auth.email !== "string") throw deny();
    const student = store.get("students", auth.email.toLowerCase());
    if (!student) throw deny();
    const config = store.get("voteConfig", "config") || {};
    const time = now();
    const final = config.final || {};
    const finalSelected = final.enabled === true && Array.isArray(final.groupIds) && final.groupIds.length > 0;
    const round = finalSelected && Number.isFinite(final.startAt) && Number.isFinite(final.endAt)
      && (time >= final.startAt || (Number.isFinite(config.endAt) && time >= config.endAt)) ? "final" : "preliminary";
    const roundConfig = round === "final" ? final : config;
    const roundStatus = roundConfig.enabled !== true || !Number.isFinite(roundConfig.startAt) || !Number.isFinite(roundConfig.endAt)
      ? "disabled" : time < roundConfig.startAt ? "upcoming" : time >= roundConfig.endAt ? "ended" : "open";
    const open = roundStatus === "open";
    const vote = store.get("votes", memberKey(auth.email));
    const myGroupIds = store.all("groups").filter(([, g]) => g.members?.[memberKey(auth.email)]).map(([id]) => id);
    const myGroupId = myGroupIds[0] ?? null;
    const myGroupVoteCount = myGroupId ? store.all("votes").reduce((count, [, item]) => count + Number(item.groupId === myGroupId) + Number(item.finalGroupId === myGroupId), 0) : 0;
    const voteField = round === "final" ? "finalGroupId" : "groupId";
    const surveyCompleted = Boolean(store.get("courseSurveyResponses", memberKey(auth.email)));
    const hasVoted = Boolean(vote?.groupId || vote?.finalGroupId);
    return { config: { enabled: config.enabled === true, startAt: config.startAt ?? null, endAt: config.endAt ?? null, leaderboardEnabled: config.leaderboardEnabled === true, final: { enabled: final.enabled === true, startAt: final.startAt ?? null, endAt: final.endAt ?? null, groupIds: Array.isArray(final.groupIds) ? final.groupIds : [] } }, round, roundStatus, open, classId: student.classId ?? null, myGroupId, myGroupIds, myGroupVoteCount, finalGroupIds: Array.isArray(final.groupIds) ? final.groupIds : [], myVoteByRound: { preliminary: vote?.groupId ?? null, final: vote?.finalGroupId ?? null }, votedGroupId: vote?.[voteField] ?? null, surveyCompleted, surveyRequired: hasVoted && !surveyCompleted };
  }

  function votingLeaderboard(auth) {
    if (auth?.emailVerified !== true || typeof auth.email !== "string") throw deny();
    const student = store.get("students", auth.email.toLowerCase());
    if (!student) throw deny();
    const config = store.get("voteConfig", "config") || {};
    if (config.leaderboardEnabled !== true) throw new ApiError("failed-precondition", "Bảng xếp hạng bình chọn hiện đang tắt.");

    const time = now(), final = config.final || {};
    const finalSelected = final.enabled === true && Array.isArray(final.groupIds) && final.groupIds.length > 0;
    const round = finalSelected && Number.isFinite(final.startAt) && Number.isFinite(final.endAt)
      && (time >= final.startAt || (Number.isFinite(config.endAt) && time >= config.endAt)) ? "final" : "preliminary";
    const finalists = Array.isArray(final.groupIds) ? final.groupIds : [];
    const field = round === "final" ? "finalGroupId" : "groupId";
    const counts = new Map();
    for (const [, vote] of store.all("votes")) {
      if (vote[field]) counts.set(vote[field], (counts.get(vote[field]) || 0) + 1);
    }
    const projects = store.all("groups")
      .filter(([id]) => round !== "final" || finalists.includes(id))
      .map(([id, group]) => ({
        id,
        name: group.name || "Nhóm chưa đặt tên",
        topicId: group.topicId || null,
        classId: group.classId || null,
        memberCount: Object.values(group.members || {}).filter(Boolean).length,
        votes: counts.get(id) || 0,
      }));
    projects.sort((a, b) => b.votes - a.votes || a.name.localeCompare(b.name, "vi", { numeric: true }));
    return { enabled: true, round, projects, totalVotes: projects.reduce((sum, project) => sum + project.votes, 0) };
  }

  function submitCourseSurvey(auth, { ratings, mostUseful = "", improvement = "", comment = "" } = {}) {
    if (auth?.emailVerified !== true || typeof auth.email !== "string") throw new ApiError("permission-denied");
    const email = auth.email.toLowerCase();
    if (!store.get("students", email)) throw new ApiError("permission-denied");
    const voterKey = memberKey(email);
    if (store.get("courseSurveyResponses", voterKey)) return { ok: true, alreadySubmitted: true };
    if (!ratings || typeof ratings !== "object" || Array.isArray(ratings)
      || SURVEY_RATING_KEYS.some(key => !Number.isInteger(ratings[key]) || ratings[key] < 1 || ratings[key] > 5))
      throw invalid("Hãy đánh giá đủ bốn tiêu chí theo thang điểm 1–5.");
    if (typeof mostUseful !== "string" || typeof improvement !== "string" || typeof comment !== "string") throw invalid("Câu trả lời phải là văn bản.");
    const safeMostUseful = cleanSurveyComment(mostUseful);
    const safeImprovement = cleanSurveyComment(improvement);
    const safeComment = cleanSurveyComment(comment);
    if ([...safeMostUseful].length > 300) throw invalid("Câu trả lời về nội dung hữu ích tối đa 300 ký tự.");
    if ([...safeImprovement].length > 1000) throw invalid("Đề xuất cải thiện tối đa 1000 ký tự.");
    if ([...safeComment].length > 1200) throw invalid("Góp ý tối đa 1200 ký tự.");
    const data = {
      ratings: Object.fromEntries(SURVEY_RATING_KEYS.map(key => [key, ratings[key]])),
      mostUseful: safeMostUseful,
      improvement: safeImprovement,
      comment: safeComment,
      submittedAt: { __ts: now() },
    };
    store.commit([{ col: "courseSurveyResponses", id: voterKey, data }]);
    return { ok: true, alreadySubmitted: false };
  }

  function courseSurveyResults(auth) {
    const email = String(auth?.email || "").toLowerCase(), teachers = store.get("attendance", "teachers") || {};
    if (auth?.emailVerified !== true || (!OWNERS.includes(email) && !(teachers.admins || []).map(x => String(x).toLowerCase()).includes(email))) throw deny();
    const studentsByKey = new Map(store.all("students").map(([studentEmail, student]) => [memberKey(studentEmail), {
      name: String(student?.name || "").trim(),
      studentId: String(student?.studentId || "").trim(),
      email: String(studentEmail).toLowerCase(),
    }]));
    const responses = store.all("courseSurveyResponses").map(([key, response]) => ({
      ...(studentsByKey.get(key) || { name: "", studentId: "", email: "" }),
      ratings: Object.fromEntries(SURVEY_RATING_KEYS.map(key => [key, response.ratings?.[key]])),
      mostUseful: cleanSurveyComment(response.mostUseful),
      improvement: cleanSurveyComment(response.improvement),
      comment: cleanSurveyComment(response.comment),
      submittedAt: response.submittedAt ?? null,
    }));
    const averages = Object.fromEntries(SURVEY_RATING_KEYS.map(key => {
      const values = responses.map(response => response.ratings[key]).filter(value => Number.isInteger(value) && value >= 1 && value <= 5);
      return [key, values.length ? Number((values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(1)) : null];
    }));
    const distributions = Object.fromEntries(SURVEY_RATING_KEYS.map(key => [key,
      Object.fromEntries([1, 2, 3, 4, 5].map(score => [score, responses.filter(response => response.ratings[key] === score).length]))
    ]));
    return {
      count: responses.length,
      averages,
      distributions,
      comments: responses.map(response => response.comment).filter(Boolean),
      responses,
    };
  }

  function votingResults(auth, { round = "preliminary" } = {}) {
    const email = String(auth?.email || "").toLowerCase(), teachers = store.get("attendance", "teachers") || {};
    if (auth?.emailVerified !== true || (!OWNERS.includes(email) && !(teachers.admins || []).map(x => String(x).toLowerCase()).includes(email))) throw deny();
    const config = store.get("voteConfig", "config") || {};
    const finalists = Array.isArray(config.final?.groupIds) ? config.final.groupIds : [];
    const field = round === "final" ? "finalGroupId" : "groupId";
    const counts = new Map();
    for (const [, vote] of store.all("votes")) if (vote[field]) counts.set(vote[field], (counts.get(vote[field]) || 0) + 1);
    const projects = store.all("groups").filter(([id]) => round !== "final" || finalists.includes(id)).map(([id, g]) => ({ id, name: g.name || "Nhóm chưa đặt tên", topicId: g.topicId || null, classId: g.classId || null, memberCount: Object.values(g.members || {}).filter(Boolean).length, votes: counts.get(id) || 0 }));
    projects.sort((a, b) => b.votes - a.votes || a.name.localeCompare(b.name, "vi", { numeric: true }));
    return { round: round === "final" ? "final" : "preliminary", projects, totalVotes: projects.reduce((sum, project) => sum + project.votes, 0), config };
  }

  // Sinh viên tìm bạn để thêm vào nhóm (theo tên, MSSV hoặc email). Sinh viên không đọc được danh sách students,
  // nên chỉ trả những gì cần để thêm: khoá thành viên, giá trị thành viên, lớp, email đã che và nhóm hiện tại.
  function searchStudents(auth, { q } = {}) {
    const me = auth?.emailVerified === true && typeof auth.email === "string" ? auth.email.toLowerCase() : null;
    if (!me || !store.get("students", me)) throw deny();
    const raw = String(q ?? "").trim().toLowerCase().slice(0, 100);
    const text = normalize(raw);
    if (text.length < 2) return { results: [] };
    const words = text.split(" "), compact = text.replace(/ /g, "");
    const groupOf = new Map();
    for (const [, g] of store.all("groups")) for (const [k, v] of Object.entries(g.members || {})) if (v) groupOf.set(k, g.name);
    const hits = [];
    for (const [email, s] of store.all("students")) {
      if (email === me || typeof s.name !== "string" || !s.name.trim()) continue;
      const name = normalize(s.name), sid = String(s.studentId || "").replace(/\s+/g, "").toLowerCase();
      const bySid = !!sid && compact.length >= 3 && sid.includes(compact);
      const byName = words.every(w => name.includes(w));
      const byEmail = raw.length >= 3 && email.includes(raw);
      if (!bySid && !byName && !byEmail) continue;
      // Khớp từ đầu (MSSV, tên, email) xếp trước
      const rank = (sid && sid.startsWith(compact)) || name.startsWith(text) || email.startsWith(raw) ? 0 : 1;
      const key = memberKey(email);
      const [local, domain] = email.split("@");
      hits.push({ rank, key, member: memberValue(s), classId: s.classId || null, email: `${local.slice(0, 2)}***@${domain}`, group: groupOf.get(key) || null });
    }
    hits.sort((a, b) => a.rank - b.rank || Number(!!a.group) - Number(!!b.group) || a.member.name.localeCompare(b.member.name, "vi"));
    return { results: hits.slice(0, 8).map(({ rank, ...h }) => h) };
  }

  return { getDoc, query, write, rotateQr, createSession, searchStudents, castVote, clearVote, votingState, votingLeaderboard, votingResults, submitCourseSurvey, courseSurveyResults };
}
