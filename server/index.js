// Backend dữ liệu AI Thực Chiến: thay Firestore, vẫn dùng Firebase Auth (Google) để xác thực.
// HTTP JSON + SSE realtime. Cấu hình qua biến môi trường (xem server/README.md).
import http from "node:http";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { createRemoteJWKSet, decodeJwt, jwtVerify } from "jose";
import { openStore } from "./store.js";
import { ApiError, createCore, parsePath } from "./core.js";

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || "127.0.0.1";
const DB_FILE = process.env.DB_FILE || fileURLToPath(new URL("./data/data.db", import.meta.url));
const BACKUP_DIR = process.env.BACKUP_DIR || "";
const PROJECT_ID = process.env.PROJECT_ID || "ai-thuc-chien-fa26";
const ORIGINS = (process.env.ALLOWED_ORIGINS || "https://aithucchien.learnharness.org").split(",").map(s => s.trim()).filter(Boolean);
const AUTH_EMULATOR = process.env.AUTH_EMULATOR === "1"; // chỉ dùng khi dev: nhận token chưa ký của Firebase Auth emulator
const MAX_BODY = 5 * 1024 * 1024;
// Bản code đang chạy: hash cây thư mục server/ trong git, do deploy/pull-deploy.sh ghi; CI chờ giá trị này trước khi deploy trang
const REVISION = (() => { try { return readFileSync(new URL("./REVISION", import.meta.url), "utf8").trim(); } catch { return "dev"; } })();

const store = openStore(DB_FILE);
const core = createCore(store);

// --- Xác thực: Firebase ID token ---
const JWKS = createRemoteJWKSet(new URL("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com"));
const tokenCache = new Map(); // token → { auth, exp }

async function verifyToken(token) {
  const cached = tokenCache.get(token);
  if (cached && cached.exp * 1000 > Date.now()) return cached;
  let payload;
  try {
    if (AUTH_EMULATOR) {
      payload = decodeJwt(token);
      if (payload.iss !== `https://securetoken.google.com/${PROJECT_ID}` || payload.aud !== PROJECT_ID || payload.exp * 1000 < Date.now()) throw new Error("bad emulator token");
    } else {
      ({ payload } = await jwtVerify(token, JWKS, { issuer: `https://securetoken.google.com/${PROJECT_ID}`, audience: PROJECT_ID, algorithms: ["RS256"] }));
    }
  } catch {
    throw new ApiError("unauthenticated", "Invalid or expired ID token.");
  }
  if (!payload.sub) throw new ApiError("unauthenticated", "Invalid ID token.");
  const entry = { auth: { uid: payload.sub, email: payload.email, emailVerified: payload.email_verified === true }, exp: payload.exp };
  if (tokenCache.size > 5000) tokenCache.clear();
  tokenCache.set(token, entry);
  return entry;
}

async function authOf(req) {
  const header = req.headers.authorization || "";
  if (!header) return { auth: null, exp: Infinity };
  const match = /^Bearer (.+)$/.exec(header);
  if (!match) throw new ApiError("unauthenticated", "Malformed Authorization header.");
  return verifyToken(match[1]);
}

// --- Realtime: mỗi trình duyệt một luồng SSE, đăng ký document/truy vấn qua POST ---
const connections = new Map(); // connId → { res, auth, subs: Map<subId, { target, deps, last }> }
const PERMISSION_DEPS = ["students", "attendance", "schedule"]; // quyền đọc phụ thuộc các collection này

// Luồng có thể vừa đóng (hết hạn token, mất mạng) trước khi sự kiện close kịp dọn: không ghi vào luồng đã đóng
const write = (conn, text) => { if (!conn.res.writableEnded && !conn.res.destroyed) conn.res.write(text); };
const send = (conn, payload) => write(conn, `data: ${JSON.stringify(payload)}\n\n`);

function evaluateSub(conn, subId, sub) {
  let result;
  try {
    result = sub.target.doc ? { doc: core.getDoc(conn.auth, sub.target.doc) } : { docs: core.query(conn.auth, sub.target.query) };
  } catch (e) {
    conn.subs.delete(subId);
    return send(conn, { sub: subId, error: { code: e.code || "internal", message: e.code ? e.message : "Internal error" } });
  }
  const json = JSON.stringify(result);
  if (json === sub.last) return;
  sub.last = json;
  write(conn, `data: {"sub":${JSON.stringify(subId)},${json.slice(1)}\n\n`);
}

// Gom các lượt ghi trong cùng một vòng sự kiện, rồi tính lại các đăng ký bị ảnh hưởng
let pendingCols = null;
function notify(changes) {
  if (!changes.length) return;
  if (!pendingCols) {
    pendingCols = new Set();
    setImmediate(() => {
      const cols = pendingCols; pendingCols = null;
      for (const conn of connections.values()) {
        for (const [subId, sub] of conn.subs) if ([...sub.deps].some(c => cols.has(c))) evaluateSub(conn, subId, sub);
      }
    });
  }
  changes.forEach(c => pendingCols.add(c.col));
}

function openStream(req, res, { auth, exp }) {
  const connId = randomUUID();
  res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform", "x-accel-buffering": "no", connection: "keep-alive" });
  const conn = { res, auth, subs: new Map() };
  connections.set(connId, conn);
  // Ping đều đặn: giữ kết nối qua proxy/tunnel và để trình duyệt biết luồng còn sống
  const ping = setInterval(() => write(conn, ": ping\n\n"), 20_000);
  // Đóng khi token hết hạn để trình duyệt nối lại bằng token mới
  const lifetime = Math.min(Math.max((exp - Date.now() / 1000) * 1000, 60_000), 60 * 60_000);
  const close = () => { clearInterval(ping); clearTimeout(expire); connections.delete(connId); };
  const expire = setTimeout(() => { close(); res.end(); }, lifetime);
  res.on("close", close);
  res.on("error", close);
  write(conn, `event: hello\ndata: ${JSON.stringify({ conn: connId })}\n\n`);
}

function connFor(body, auth) {
  const conn = connections.get(body?.conn);
  if (!conn) throw new ApiError("not-found", "Stream is closed.");
  if ((conn.auth?.uid ?? null) !== (auth?.uid ?? null)) throw new ApiError("permission-denied", "Stream belongs to another user.");
  return conn;
}

function subscribe(body, auth) {
  const conn = connFor(body, auth);
  const { sub, target } = body;
  if (typeof sub !== "string" || !sub || sub.length > 64) throw new ApiError("invalid-argument", "bad subscription id");
  let col;
  if (target?.doc) col = parsePath(target.doc).col;
  else if (target?.query) col = target.query.collection;
  else throw new ApiError("invalid-argument", "target must have doc or query");
  if (conn.subs.size >= 200) throw new ApiError("resource-exhausted", "Too many subscriptions.");
  const entry = { target, deps: new Set([col, ...PERMISSION_DEPS]), last: null };
  conn.subs.set(sub, entry);
  evaluateSub(conn, sub, entry);
}

// --- HTTP ---
const STATUS = { "invalid-argument": 400, unauthenticated: 401, "permission-denied": 403, "not-found": 404, "resource-exhausted": 429, "failed-precondition": 409 };

function cors(req, res) {
  const origin = req.headers.origin;
  if (origin && ORIGINS.includes(origin)) {
    res.setHeader("access-control-allow-origin", origin);
    res.setHeader("vary", "Origin");
    res.setHeader("access-control-allow-headers", "authorization, content-type");
    res.setHeader("access-control-allow-methods", "GET, POST, OPTIONS");
    res.setHeader("access-control-max-age", "600");
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on("data", c => {
      size += c.length;
      if (size > MAX_BODY) { reject(new ApiError("invalid-argument", "Request too large.")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}); }
      catch { reject(new ApiError("invalid-argument", "Body must be JSON.")); }
    });
    req.on("error", reject);
  });
}

const json = (res, status, body) => { res.writeHead(status, { "content-type": "application/json; charset=utf-8" }); res.end(JSON.stringify(body)); };

const routes = {
  "POST /api/get": (b, a) => ({ doc: core.getDoc(a, b.path) }),
  "POST /api/query": (b, a) => ({ docs: core.query(a, b) }),
  "POST /api/write": (b, a) => { notify(core.write(a, b.ops)); return { ok: true }; },
  "POST /api/rotate-qr": (b, a) => { const r = core.rotateQr(a, b); notify(r.changes); return { ok: r.ok }; },
  "POST /api/create-session": (b, a) => { const r = core.createSession(a, b); notify(r.changes); return { ok: r.ok }; },
  "POST /api/search-students": (b, a) => core.searchStudents(a, b),
  "POST /api/cast-vote": (b, a) => { const r = core.castVote(a, b); notify(r.changes); return { ok: r.ok, changed: r.changed }; },
  "POST /api/clear-vote": (b, a) => { const r = core.clearVote(a, b); notify(r.changes); return { ok: r.ok, removed: r.removed }; },
  "POST /api/voting-state": (_b, a) => core.votingState(a),
  "POST /api/voting-leaderboard": (_b, a) => core.votingLeaderboard(a),
  "POST /api/voting-results": (b, a) => core.votingResults(a, b),
  "POST /api/submit-course-survey": (b, a) => core.submitCourseSurvey(a, b),
  "POST /api/course-survey-results": (_b, a) => core.courseSurveyResults(a),
  "POST /api/subscribe": (b, a) => { subscribe(b, a); return { ok: true }; },
  "POST /api/unsubscribe": (b, a) => { connFor(b, a).subs.delete(b.sub); return { ok: true }; },
};

const server = http.createServer(async (req, res) => {
  cors(req, res);
  const url = new URL(req.url, "http://x");
  if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }
  try {
    if (req.method === "GET" && url.pathname === "/api/health") return json(res, 200, { ok: true, revision: REVISION, docs: store.count(), connections: connections.size });
    const session = await authOf(req);
    if (req.method === "GET" && url.pathname === "/api/stream") return openStream(req, res, session);
    const handler = routes[`${req.method} ${url.pathname}`];
    if (!handler) return json(res, 404, { error: { code: "not-found", message: "Unknown endpoint." } });
    const body = await readBody(req);
    return json(res, 200, handler(body, session.auth));
  } catch (e) {
    if (!(e instanceof ApiError)) console.error(new Date().toISOString(), req.method, url.pathname, e);
    const code = e instanceof ApiError ? e.code : "internal";
    if (!res.headersSent) json(res, STATUS[code] || 500, { error: { code, message: e instanceof ApiError ? e.message : "Internal error" } });
  }
});

if (BACKUP_DIR) {
  const backup = () => { try { store.backup(BACKUP_DIR); } catch (e) { console.error("backup failed", e); } };
  backup();
  setInterval(backup, 60 * 60_000).unref();
}

server.listen(PORT, HOST, () => console.log(`ai-thuc-chien backend on http://${HOST}:${PORT} (${store.count()} docs${AUTH_EMULATOR ? ", auth emulator" : ""})`));

for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => { server.close(); store.close(); process.exit(0); });
