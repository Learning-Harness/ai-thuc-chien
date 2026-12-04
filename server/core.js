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

  function castVote(auth, { groupId }) {
    if (!auth?.emailVerified || typeof auth.email !== "string") throw new ApiError("permission-denied");
    const email = auth.email.toLowerCase(), student = store.get("students", email);
    if (!student) throw new ApiError("permission-denied");
    const time = now(), config = store.get("voteConfig", "config") || {};
    if (config.enabled !== true || !Number.isFinite(config.startAt) || !Number.isFinite(config.endAt) || time < config.startAt || time >= config.endAt)
      throw new ApiError("failed-precondition", "Bình chọn hiện không mở.");
    const group = store.get("groups", groupId);
    if (!group) throw new ApiError("not-found", "Không tìm thấy nhóm.");
    if (groupClass(group) !== student.classId) throw new ApiError("failed-precondition", "Bạn chỉ có thể bình chọn dự án cùng lớp.");
    const voterKey = memberKey(email);
    if (group.members?.[voterKey]) throw new ApiError("failed-precondition", "Bạn không thể bình chọn nhóm của mình.");
    const id = voterKey, old = store.get("votes", id);
    const data = { groupId, updatedAt: { __ts: time } };
    store.commit([{ col: "votes", id, data }]);
    return { ok: true, changed: old?.groupId !== groupId, changes: [{ col: "votes", id, data }] };
  }

  function clearVote(auth) {
    if (!auth?.emailVerified || typeof auth.email !== "string") throw new ApiError("permission-denied");
    const email = auth.email.toLowerCase(), student = store.get("students", email);
    if (!student) throw new ApiError("permission-denied");
    const time = now(), config = store.get("voteConfig", "config") || {};
    if (config.enabled !== true || !Number.isFinite(config.startAt) || !Number.isFinite(config.endAt) || time < config.startAt || time >= config.endAt)
      throw new ApiError("failed-precondition", "Bình chọn hiện không mở.");
    const id = memberKey(email);
    if (!store.get("votes", id)) return { ok: true, removed: false, changes: [] };
    const changes = [{ col: "votes", id, data: null }];
    store.commit(changes);
    return { ok: true, removed: true, changes };
  }

  function votingState(auth) {
    if (!auth?.emailVerified || typeof auth.email !== "string") throw deny();
    const student = store.get("students", auth.email.toLowerCase());
    if (!student) throw deny();
    const config = store.get("voteConfig", "config") || {};
    const time = now();
    const open = config.enabled === true && Number.isFinite(config.startAt) && Number.isFinite(config.endAt) && time >= config.startAt && time < config.endAt;
    const vote = store.get("votes", memberKey(auth.email));
    const myGroupIds = store.all("groups").filter(([, g]) => g.members?.[memberKey(auth.email)]).map(([id]) => id);
    const myGroupId = myGroupIds[0] ?? null;
    const myGroupVoteCount = myGroupId ? store.all("votes").filter(([, item]) => item.groupId === myGroupId).length : 0;
    return { config: { enabled: config.enabled === true, startAt: config.startAt ?? null, endAt: config.endAt ?? null }, open, classId: student.classId ?? null, myGroupId, myGroupIds, myGroupVoteCount, votedGroupId: vote?.groupId ?? null };
  }

  function votingResults(auth) {
    const email = String(auth?.email || "").toLowerCase(), teachers = store.get("attendance", "teachers") || {};
    if (auth?.emailVerified !== true || (!OWNERS.includes(email) && !(teachers.admins || []).map(x => String(x).toLowerCase()).includes(email))) throw deny();
    const counts = new Map();
    for (const [, vote] of store.all("votes")) counts.set(vote.groupId, (counts.get(vote.groupId) || 0) + 1);
    const projects = store.all("groups").map(([id, g]) => ({ id, name: g.name || "Nhóm chưa đặt tên", topicId: g.topicId || null, classId: g.classId || null, memberCount: Object.values(g.members || {}).filter(Boolean).length, votes: counts.get(id) || 0 }));
    projects.sort((a, b) => b.votes - a.votes || a.name.localeCompare(b.name, "vi", { numeric: true }));
    return { projects, totalVotes: [...counts.values()].reduce((n, x) => n + x, 0), config: store.get("voteConfig", "config") || {} };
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

  return { getDoc, query, write, rotateQr, createSession, searchStudents, castVote, clearVote, votingState, votingResults };
}
