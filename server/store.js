// Kho document: SQLite là nơi lưu bền, bản sao trong RAM để đọc (dữ liệu chỉ vài nghìn document).
// Giá trị thời gian lưu dạng { __ts: milliseconds }, giống Timestamp của Firestore.
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

export const COLLECTIONS = ["attendance", "attendanceCurrent", "attendanceRecords", "attendanceSessions", "availability", "courseSurveyResponses", "groups", "registrations", "schedule", "students", "topics", "voteConfig", "votes"];

export function openStore(file) {
  if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
  const sql = new DatabaseSync(file);
  sql.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
  sql.exec("CREATE TABLE IF NOT EXISTS docs (col TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (col, id))");
  const upsert = sql.prepare("INSERT INTO docs (col, id, data) VALUES (?, ?, ?) ON CONFLICT (col, id) DO UPDATE SET data = excluded.data");
  const remove = sql.prepare("DELETE FROM docs WHERE col = ? AND id = ?");

  const mem = new Map(COLLECTIONS.map(c => [c, new Map()]));
  for (const row of sql.prepare("SELECT col, id, data FROM docs").all()) mem.get(row.col)?.set(row.id, JSON.parse(row.data));

  return {
    get: (col, id) => mem.get(col)?.get(id) ?? null,
    all: col => [...(mem.get(col) ?? new Map()).entries()],
    count: () => [...mem.values()].reduce((n, m) => n + m.size, 0),
    // changes: [{ col, id, data | null }]; ghi tất cả hoặc không ghi gì
    commit(changes) {
      sql.exec("BEGIN");
      try {
        for (const { col, id, data } of changes) data ? upsert.run(col, id, JSON.stringify(data)) : remove.run(col, id);
        sql.exec("COMMIT");
      } catch (e) { sql.exec("ROLLBACK"); throw e; }
      for (const { col, id, data } of changes) data ? mem.get(col).set(id, data) : mem.get(col).delete(id);
    },
    // Bản sao lưu nhất quán, giữ `keep` bản mới nhất
    backup(dir, keep = 72) {
      mkdirSync(dir, { recursive: true });
      const stamp = new Date().toISOString().slice(0, 13).replace(/[-T:]/g, "");
      const target = join(dir, `data-${stamp}.db`);
      rmSync(target, { force: true });
      sql.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
      readdirSync(dir).filter(f => /^data-\d+\.db$/.test(f)).sort().slice(0, -keep).forEach(f => rmSync(join(dir, f)));
      return target;
    },
    close: () => sql.close(),
  };
}
