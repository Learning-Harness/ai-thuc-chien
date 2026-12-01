// Nhóm thực hành: logic thuần dùng chung cho trang admin và /lich.
// groups/{id} = { name, topicId, members: { memberKey: { name, studentId } | null }, pending: { MSSV: { name } | null }, leader }
// leader: memberKey của trưởng nhóm (người tạo nhóm trên /lich, hoặc admin chọn). Nhóm nhập từ Sheet trước khi có trường này
// thì leader trống: khi đó thành viên đầu tiên của nhóm (thứ tự trong Sheet) là trưởng nhóm (groupLeader, leaderOf ở server).
// requests: { memberKey: { name, studentId } | null }: sinh viên xin vào nhóm, chờ trưởng nhóm duyệt.
// topics/{id} = { name, order }. Quyền ghi kiểm tra ở server/rules.js.

import { CLASSES } from "../scripts/course.js";

export const GROUP_MAX = 6;
// Nhóm thuộc một lớp (groups/{id}.classId). Nhóm tạo trước khi chia theo lớp chưa ghi lớp: coi như DEFAULT_GROUP_CLASS.
// Khớp groupClass trong server/rules.js.
export const DEFAULT_GROUP_CLASS = "modern";
export const groupClass = g => (CLASSES[g?.classId] ? g.classId : DEFAULT_GROUP_CLASS); // khớp GROUP_MAX trong server/rules.js
export const GROUP_MIN = 4; // khớp GROUP_MIN trong server/rules.js: sinh viên tạo nhóm phải đủ 4 người; dưới 4 thì hiện cảnh báo

// Băm email làm khoá thành viên (khớp memberKey trong server/rules.js): sinh viên xem nhóm mà không thấy email của nhau
export async function memberKey(email) {
  if (!globalThis.crypto?.subtle) throw Object.assign(new Error("Trang cần mở bằng HTTPS."), { code: "insecure-context" });
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(email).toLowerCase()));
  return [...new Uint8Array(hash)].map(b => b.toString(16).padStart(2, "0")).join("").slice(0, 24);
}

const filledEntries = map => Object.entries(map || {}).filter(([, v]) => v);
export const groupMembers = g => filledEntries(g.members).map(([key, v]) => ({ key, ...v }));
export const groupPending = g => filledEntries(g.pending).map(([studentId, v]) => ({ studentId, ...v }));
export const groupSize = g => groupMembers(g).length + groupPending(g).length;
export const groupRequests = g => filledEntries(g.requests).map(([key, v]) => ({ key, ...v }));
// Trưởng nhóm: leader nếu còn trong nhóm, không thì thành viên đầu tiên; null khi nhóm chưa có thành viên nào (khớp leaderOf ở server)
export const groupLeader = g => (g.leader && g.members?.[g.leader] ? g.leader : groupMembers(g)[0]?.key || null);

// Bỏ dấu, chữ thường, gộp khoảng trắng: so tên và đề tài không phụ thuộc cách gõ
export const normalize = s => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D")
  .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

// Tên trong Sheet và tên trong hệ thống khớp khi mọi chữ của tên ngắn hơn đều có trong tên dài hơn ("Hùng Nhân" ~ "Nguyễn Hùng Nhân")
export function sameName(a, b) {
  const [x, y] = [normalize(a).split(" ").filter(Boolean), normalize(b).split(" ").filter(Boolean)].sort((p, q) => p.length - q.length);
  return x.length > 0 && x.every(w => y.includes(w));
}

// Cùng đủ các chữ, không kể thứ tự ("Cao Kỳ Nguyễn Hà" = "Nguyễn Hà Cao Kỳ"): dùng khi MSSV không khớp
const nameTokens = s => normalize(s).split(" ").filter(Boolean).sort().join(" ");
export const sameFullName = (a, b) => !!nameTokens(a) && nameTokens(a) === nameTokens(b);

export const cleanStudentId = s => String(s || "").replace(/\s+/g, "").toUpperCase();

export const topicLabel = t => !t ? "" : t.order != null ? `Đề tài ${t.order}: ${t.name}` : t.name;
export const sortTopics = list => [...list].sort((a, b) => (a.order ?? 1e9) - (b.order ?? 1e9) || a.name.localeCompare(b.name, "vi"));

// "Đề tài 07\nQuản lý…" / "5. Quản lý…" / "Quản lý…" → { order, name }
export function parseTopic(text) {
  const flat = String(text || "").normalize("NFC").replace(/\s+/g, " ").trim();
  const m = /^(?:đề tài\s*)?(\d{1,3})\s*[.:)\-–]?\s+(.*)$/i.exec(flat);
  return m && m[2] ? { order: Number(m[1]), name: m[2].trim() } : { order: null, name: flat };
}

// Đề tài trong danh sách khớp với đề tài ghi trong Sheet: theo số trước, rồi theo tên
export function matchTopic(parsed, topics) {
  if (parsed.order != null) {
    const byOrder = topics.find(t => t.order === parsed.order);
    if (byOrder) return byOrder;
  }
  const key = normalize(parsed.name);
  return topics.find(t => normalize(t.name) === key)
    || topics.find(t => { const n = normalize(t.name); return n && key && (n.includes(key) || key.includes(n)); })
    || null;
}

// Bảng dán từ Google Sheet (tab) hoặc CSV; ô nhiều dòng nằm trong dấu ngoặc kép
export function parseTable(text) {
  const src = String(text || "").replace(/\r\n?/g, "\n");
  const firstLine = src.split("\n").find(l => l.trim()) || "";
  const sep = firstLine.includes("\t") ? "\t" : ",";
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === "") quoted = true;
    else if (c === sep) { row.push(cell); cell = ""; }
    else if (c === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else cell += c;
  }
  row.push(cell);
  rows.push(row);
  return rows.map(r => r.map(c => c.trim()));
}

// Bảng đăng ký nhóm (cột Khối nhóm, Tên nhóm, Họ và tên, MSSV, Đề tài) → [{ label, name, topics: [text], people: [{ name, studentId }] }]
export function parseGroupSheet(text) {
  const rows = parseTable(text);
  const headerAt = rows.findIndex(r => r.some(c => normalize(c) === "mssv") && r.some(c => /ho (va )?ten/.test(normalize(c))));
  if (headerAt < 0) throw new Error("Không thấy dòng tiêu đề có cột “Họ và tên” và “MSSV”.");
  const header = rows[headerAt].map(normalize);
  const col = re => header.findIndex(h => re.test(h));
  const at = { block: col(/^khoi nhom/), group: col(/^ten nhom/), person: col(/^ho (va )?ten/), sid: col(/^mssv/), topic: col(/^de tai/) };
  const groups = [];
  let current = null;
  for (const r of rows.slice(headerAt + 1)) {
    const get = i => (i >= 0 ? r[i] || "" : "");
    const block = get(at.block), groupName = get(at.group);
    // Có cột Khối nhóm thì mỗi ô "Nhóm N" mở một nhóm; không có thì đổi tên nhóm là sang nhóm mới
    if (at.block >= 0 ? block : groupName && normalize(groupName) !== normalize(current?.name)) {
      current = { label: block || groupName, name: "", topics: [], people: [] };
      groups.push(current);
    }
    if (!current) continue;
    if (groupName && !current.name) current.name = groupName;
    const topic = get(at.topic);
    if (topic && !current.topics.some(t => normalize(t) === normalize(topic))) current.topics.push(topic);
    const person = get(at.person);
    if (person) current.people.push({ name: person.replace(/\s+/g, " "), studentId: cleanStudentId(get(at.sid)) });
  }
  return groups.filter(g => g.people.length).map(g => ({ ...g, name: g.name || g.label }));
}

// Nhóm ở dạng ghi lại được: bỏ các khoá null do sinh viên rời nhóm
export const groupData = g => ({
  name: g.name, topicId: g.topicId || null, classId: groupClass(g), leader: g.leader || null,
  requests: Object.fromEntries(filledEntries(g.requests)),
  members: Object.fromEntries(groupMembers(g).map(({ key, name, studentId }) => [key, { name, studentId }])),
  pending: Object.fromEntries(groupPending(g).map(({ studentId, name }) => [studentId, { name }])),
});

// Kế hoạch nhập nhóm từ Sheet (chưa ghi gì): { plan: [{ id, existing, name, topicId, members, pending, notes }], newTopics, moved: [{ group, data }] }
// students: [{ id: email, name, studentId }], keyOf(email) → memberKey đã tính sẵn
export function planGroupImport({ text, students, keyOf, groups, topics, newId }) {
  const parsed = parseGroupSheet(text);
  if (!parsed.length) throw new Error("Không đọc được nhóm nào.");
  const bySid = new Map();
  students.forEach(s => { const sid = cleanStudentId(s.studentId); if (sid) bySid.set(sid, [...(bySid.get(sid) || []), s]); });
  const groupOfKey = (key, exceptId) => groups.find(g => g.id !== exceptId && g.members?.[key]);

  // Đề tài: khớp với danh sách có sẵn; chưa có thì tạo (đề tài có số xử lý trước để đề tài không số khớp theo tên)
  const known = topics.map(t => ({ ...t }));
  const newTopics = [];
  const numbered = g => Number(g.topics.length > 0 && parseTopic(g.topics[0]).order != null);
  [...parsed].sort((a, b) => numbered(b) - numbered(a)).forEach(g => {
    if (!g.topics.length) return;
    const p = parseTopic(g.topics[0]);
    let t = matchTopic(p, known);
    if (!t) { t = { id: newId(), name: p.name, order: p.order }; known.push(t); newTopics.push(t); }
    g.topic = t;
  });

  const taken = new Map(); // memberKey → tên nhóm trong lần nhập này
  const sheetNames = new Set(parsed.map(g => normalize(g.name)));
  const plan = parsed.map(g => {
    const existing = groups.find(x => normalize(x.name) === normalize(g.name));
    const members = {}, pending = {}, notes = [];
    if (g.topics.length > 1) notes.push(`Sheet ghi ${g.topics.length} đề tài, lấy đề tài đầu: ${topicLabel(g.topic)}`);
    g.people.forEach((p, i) => {
      const bySidList = bySid.get(p.studentId) || [];
      const named = bySidList.filter(s => sameName(p.name, s.name));
      // MSSV không khớp (sai hoặc chưa có trong hệ thống): đối chiếu theo họ tên đầy đủ, chỉ nhận khi có đúng một người
      const byName = named.length ? [] : students.filter(x => sameFullName(p.name, x.name));
      const s = named.length === 1 ? named[0] : byName.length === 1 ? byName[0] : null;
      if (s) {
        const key = keyOf(s.id);
        if (taken.has(key)) { notes.push(`${p.name} đã có trong nhóm ${taken.get(key)} (Sheet ghi hai lần), bỏ qua`); return; }
        taken.set(key, g.name);
        const other = groupOfKey(key, existing?.id);
        if (other && !sheetNames.has(normalize(other.name))) notes.push(`${p.name} chuyển từ nhóm ${other.name} sang`);
        if (!named.length) notes.push(`${p.name} khớp theo tên (MSSV Sheet ${p.studentId || "trống"}, hệ thống ${s.studentId || "trống"})`);
        members[key] = { name: s.name || p.name, studentId: s.studentId || null };
        return;
      }
      if (byName.length > 1) notes.push(`${p.name}: có ${byName.length} sinh viên cùng tên, giữ chỗ`);
      else if (named.length > 1) notes.push(`MSSV ${p.studentId} trùng ở ${named.length} sinh viên cùng tên: giữ chỗ cho ${p.name}`);
      else if (bySidList.length) notes.push(`MSSV ${p.studentId} trong hệ thống là “${bySidList.map(x => x.name).join("”, “")}”, khác tên Sheet “${p.name}”: giữ chỗ`);
      pending[p.studentId || `_${i + 1}`] = { name: p.name };
    });
    if (existing) {
      const dropped = groupMembers(existing).filter(m => !members[m.key]).map(m => m.name);
      if (dropped.length) notes.push(`Bỏ khỏi nhóm (không có trong Sheet): ${dropped.join(", ")}`);
    }
    return { id: existing?.id || newId(), existing, name: g.name, topicId: g.topic?.id || existing?.topicId || null, members, pending, notes };
  });
  // Sinh viên chuyển sang nhóm trong Sheet thì bỏ khỏi nhóm cũ (nhóm không có trong Sheet)
  const moved = groups.filter(g => !plan.some(p => p.id === g.id) && groupMembers(g).some(m => taken.has(m.key)))
    .map(g => { const data = groupData(g); taken.forEach((_, key) => delete data.members[key]); return { group: g, data }; });
  return { plan, newTopics, moved };
}
