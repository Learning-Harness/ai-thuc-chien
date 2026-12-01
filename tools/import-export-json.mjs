// Nạp file JSON xuất từ backend production (đoạn script chạy trong trình duyệt của admin, xem tools/export-prod.js)
// vào một file SQLite để chạy backend local với dữ liệu thật.
// Dùng: node --disable-warning=ExperimentalWarning tools/import-export-json.mjs <export.json> [server/data/prod-copy.db]
import { readFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { COLLECTIONS, openStore } from "../server/store.js";

const [src, out = fileURLToPath(new URL("../server/data/prod-copy.db", import.meta.url))] = process.argv.slice(2);
if (!src) { console.error("Cần đường dẫn file JSON."); process.exit(1); }
const data = JSON.parse(readFileSync(src, "utf8"));
for (const suffix of ["", "-wal", "-shm"]) rmSync(out + suffix, { force: true }); // ghi đè bản cũ
const store = openStore(out);
const changes = [];
for (const [col, docs] of Object.entries(data)) {
  if (!COLLECTIONS.includes(col)) { console.warn(`Bỏ qua collection lạ: ${col}`); continue; }
  for (const { id, data: doc } of docs) changes.push({ col, id, data: doc });
}
store.commit(changes);
console.log(`Đã nạp ${store.count()} document vào ${out}`);
for (const col of COLLECTIONS) console.log(`  ${col}: ${store.all(col).length}`);
store.close();
