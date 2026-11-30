// Kết nối tới backend dữ liệu (server/), thay cho Firestore SDK. Firebase Auth vẫn cấp ID token để xác thực.
// - call(): gọi API JSON, lỗi ném ra có `code` giống Firestore ("permission-denied", "unavailable", …)
// - listen(): theo dõi realtime một document hoặc một truy vấn qua một luồng SSE dùng chung, tự nối lại khi mất mạng
const API = (import.meta.env.VITE_API_URL || (import.meta.env.DEV ? `http://${location.hostname}:8790` : "")).replace(/\/$/, "");

export class Timestamp {
  constructor(ms) { this._ms = ms; }
  static fromMillis(ms) { return new Timestamp(ms); }
  static now() { return new Timestamp(Date.now()); }
  toMillis() { return this._ms; }
  toDate() { return new Date(this._ms); }
  get seconds() { return Math.floor(this._ms / 1000); }
  get nanoseconds() { return (this._ms % 1000) * 1e6; }
  valueOf() { return this._ms; }
  toJSON() { return { __ts: this._ms }; }
}

const SERVER_TIME = Object.freeze({ __serverTime: true });
export const serverTimestamp = () => SERVER_TIME;

// Date/Timestamp → { __ts }, bỏ trường undefined
function encode(v) {
  if (v instanceof Timestamp) return { __ts: v.toMillis() };
  if (v instanceof Date) return { __ts: v.getTime() };
  if (Array.isArray(v)) return v.map(encode);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, encode(x)]));
  return v;
}
const revive = (_, v) => v && typeof v === "object" && !Array.isArray(v) && typeof v.__ts === "number" && Object.keys(v).length === 1 ? new Timestamp(v.__ts) : v;

const apiError = (code, message) => Object.assign(new Error(message || code), { code });

let getToken = async () => null;
let currentUid = null;

// firebase.js gọi một lần: cấp hàm lấy ID token và báo khi người dùng đổi
export function initBackend({ token, onUser }) {
  getToken = token;
  onUser(user => {
    const uid = user?.uid ?? null;
    if (uid === currentUid) return;
    currentUid = uid;
    restartStream();
  });
}

export async function call(endpoint, body, retried = false) {
  if (!API) throw apiError("unavailable", "Backend URL is not configured (VITE_API_URL).");
  const token = await getToken(retried);
  let res;
  try {
    res = await fetch(API + endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(encode(body)),
    });
  } catch (e) {
    throw apiError("unavailable", `Không kết nối được máy chủ dữ liệu (${e.message}).`);
  }
  const text = await res.text();
  let data = {};
  try { data = text ? JSON.parse(text, revive) : {}; } catch { throw apiError("unavailable", `Máy chủ dữ liệu trả lời không hợp lệ (HTTP ${res.status}).`); }
  if (res.status === 401 && token && !retried) return call(endpoint, body, true); // token vừa hết hạn: lấy token mới rồi thử lại một lần
  if (!res.ok) throw apiError(data.error?.code || "unavailable", data.error?.message || `HTTP ${res.status}`);
  return data;
}

// --- Realtime ---
const subs = new Map(); // id → { target, onData, onError }
let seq = 0, stream = null, generation = 0, backoff = 1000;

function deliver(msg) {
  const sub = subs.get(msg.sub);
  if (!sub) return;
  if (msg.error) { subs.delete(msg.sub); sub.onError?.(apiError(msg.error.code, msg.error.message)); return; }
  sub.onData(sub.target.doc ? msg.doc ?? null : msg.docs);
}

function register(id) {
  const conn = stream?.conn;
  if (!conn || !subs.has(id)) return;
  call("/api/subscribe", { conn, sub: id, target: subs.get(id).target }).catch(e => {
    if (stream?.conn !== conn) return; // luồng đã đổi, lần nối lại sẽ đăng ký lại
    if (e.code === "not-found" || e.code === "unavailable") return restartStream();
    const sub = subs.get(id);
    subs.delete(id);
    sub?.onError?.(e);
  });
}

function handleEvent(chunk, own) {
  let event = "message", data = "";
  for (const line of chunk.split("\n")) {
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:")) data += line.slice(5).trim();
  }
  if (!data) return;
  const msg = JSON.parse(data, revive);
  if (event === "hello") {
    own.conn = msg.conn;
    backoff = 1000;
    [...subs.keys()].forEach(register);
  } else deliver(msg);
}

async function connect() {
  const gen = ++generation;
  const own = { conn: null, controller: new AbortController(), lastByte: Date.now() };
  stream = own;
  try {
    const token = await getToken(false);
    const res = await fetch(API + "/api/stream", { headers: token ? { authorization: `Bearer ${token}` } : {}, signal: own.controller.signal, cache: "no-store" });
    if (res.status === 401) await getToken(true);
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      own.lastByte = Date.now();
      buffer += value;
      let end;
      while ((end = buffer.indexOf("\n\n")) >= 0) {
        const chunk = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (gen === generation) handleEvent(chunk, own);
      }
    }
  } catch (e) {
    if (own.controller.signal.aborted) return;
    console.warn("backend stream", e.message || e);
  }
  if (gen !== generation) return;
  stream = null;
  const wait = backoff;
  backoff = Math.min(backoff * 2, 15_000);
  setTimeout(() => { if (gen === generation && subs.size) connect(); }, wait);
}

function restartStream() {
  generation++;
  stream?.controller.abort();
  stream = null;
  if (subs.size && API) connect();
}

// Server ping mỗi 20 giây. Điện thoại ngủ hoặc đổi mạng có thể để lại luồng "chết" không báo lỗi:
// quá 45 giây không nhận byte nào, hoặc vừa có mạng lại / mở lại tab sau 30 giây, thì nối lại.
const STALL_MS = 45_000;
const staleFor = () => (stream ? Date.now() - stream.lastByte : Infinity);
setInterval(() => { if (subs.size && stream && staleFor() > STALL_MS) restartStream(); }, 15_000);
addEventListener("online", () => { if (subs.size) restartStream(); });
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && subs.size && staleFor() > 30_000) restartStream();
});

// target: { doc: "col/id" } | { query: { collection, where, orderBy } }. Trả về hàm huỷ theo dõi.
export function listen(target, onData, onError) {
  const id = `s${++seq}`;
  subs.set(id, { target, onData, onError });
  if (!API) { queueMicrotask(() => deliver({ sub: id, error: { code: "unavailable", message: "Backend URL is not configured (VITE_API_URL)." } })); }
  else if (!stream) connect();
  else register(id);
  return () => {
    if (!subs.delete(id)) return;
    const conn = stream?.conn;
    if (conn) call("/api/unsubscribe", { conn, sub: id }).catch(() => {});
    if (!subs.size) { generation++; stream?.controller.abort(); stream = null; }
  };
}
