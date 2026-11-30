// Chép toàn bộ dữ liệu Firestore (ai-thuc-chien-fa26) vào SQLite của backend (server/).
// Chỉ ĐỌC Firestore, bằng tài khoản đã `firebase login` trên máy này (cần quyền Owner/Editor project).
// Dùng: node tools/firestore-import.mjs <đường-dẫn-data.db> [--replace]
//   --replace: xoá dữ liệu đang có trong file DB trước khi chép (mặc định từ chối nếu DB đã có dữ liệu).
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { openStore, COLLECTIONS } from "../server/store.js";

const [file, flag] = process.argv.slice(2);
if (!file) throw new Error("Usage: node tools/firestore-import.mjs <data.db> [--replace]");
const PROJECT = process.env.PROJECT_ID || "ai-thuc-chien-fa26";

// Token của firebase-tools (client id/secret là hằng công khai của firebase-tools)
const config = createRequire(import.meta.url)(`${homedir()}/.config/configstore/firebase-tools.json`);
let accessToken = config.tokens?.access_token;
if (!accessToken || Date.now() > (config.tokens.expires_at || 0) - 60_000) {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: config.tokens.refresh_token, client_id: "563584335869-fgrhgmd47bqnekij5i8b5pr03ho849e6.apps.googleusercontent.com", client_secret: "j9iVZfS8kkCEFUPaAeJV0sAi" }),
  });
  accessToken = (await res.json()).access_token;
  if (!accessToken) throw new Error("Could not refresh the firebase-tools token; run `npx firebase-tools login`.");
}

const base = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents`;
const decode = v => {
  if ("stringValue" in v) return v.stringValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return v.doubleValue;
  if ("booleanValue" in v) return v.booleanValue;
  if ("nullValue" in v) return null;
  if ("timestampValue" in v) return { __ts: Date.parse(v.timestampValue) };
  if ("arrayValue" in v) return (v.arrayValue.values || []).map(decode);
  if ("mapValue" in v) return Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, decode(x)]));
  throw new Error(`Unsupported Firestore value: ${Object.keys(v).join(",")}`);
};

async function readCollection(col) {
  const out = [];
  let pageToken = "";
  do {
    const res = await fetch(`${base}/${col}?pageSize=300${pageToken ? `&pageToken=${pageToken}` : ""}`, { headers: { authorization: `Bearer ${accessToken}` } });
    const body = await res.json();
    if (!res.ok) throw new Error(`${col}: HTTP ${res.status} ${body.error?.message || ""}`);
    for (const d of body.documents || []) {
      out.push({ col, id: decodeURIComponent(d.name.split("/").pop()), data: Object.fromEntries(Object.entries(d.fields || {}).map(([k, v]) => [k, decode(v)])) });
    }
    pageToken = body.nextPageToken || "";
  } while (pageToken);
  return out;
}

const store = openStore(file);
if (store.count() && flag !== "--replace") throw new Error(`${file} already has ${store.count()} documents; pass --replace to overwrite.`);

const docs = [];
for (const col of COLLECTIONS) {
  const rows = await readCollection(col);
  console.log(`${col}: ${rows.length}`);
  docs.push(...rows);
}
const removals = flag === "--replace" ? COLLECTIONS.flatMap(col => store.all(col).map(([id]) => ({ col, id, data: null }))) : [];
store.commit([...removals, ...docs]);
console.log(`Imported ${docs.length} documents into ${file}.`);
store.close();
