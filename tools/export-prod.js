// Xuất toàn bộ dữ liệu backend production ra file JSON (chỉ đọc). Dán vào Console của trình duyệt (F12)
// trên trang https://aithucchien.learnharness.org/admin/ khi đã đăng nhập bằng tài khoản admin.
// Sau đó: node --disable-warning=ExperimentalWarning tools/import-export-json.mjs ~/Downloads/aithucchien-prod-export.json
(async () => {
  const API = "https://aithucchien.recafe.site";
  // ID token Firebase Auth mà trang đang dùng (lưu trong IndexedDB của trang)
  const idb = await new Promise((ok, no) => { const r = indexedDB.open("firebaseLocalStorageDb"); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
  const rows = await new Promise((ok, no) => { const r = idb.transaction("firebaseLocalStorage").objectStore("firebaseLocalStorage").getAll(); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
  const user = rows.map(x => x.value).find(v => v && v.stsTokenManager);
  if (!user) throw new Error("Chưa đăng nhập trên trang này.");
  if (user.stsTokenManager.expirationTime < Date.now() + 60_000) throw new Error("Token sắp hết hạn: tải lại trang rồi chạy lại.");
  const token = user.stsTokenManager.accessToken;
  const post = async (path, body) => {
    const res = await fetch(API + path, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
    const json = await res.json();
    if (!res.ok) throw new Error(`${path} ${JSON.stringify(body)}: ${json.error?.code || res.status}`);
    return json;
  };
  const out = {};
  for (const collection of ["attendanceCurrent", "attendanceRecords", "attendanceSessions", "availability", "groups", "registrations", "schedule", "students", "topics"]) {
    out[collection] = (await post("/api/query", { collection })).docs;
  }
  // Collection attendance không cho list: đọc từng document đã biết
  out.attendance = [];
  for (const id of ["config", "teachers", "current"]) {
    const { doc } = await post("/api/get", { path: `attendance/${id}` });
    if (doc) out.attendance.push({ id, data: doc });
  }
  const health = await (await fetch(API + "/api/health")).json();
  const total = Object.values(out).reduce((n, list) => n + list.length, 0);
  console.table(Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.length])));
  console.log(`Đã lấy ${total} document, server có ${health.docs}.`);
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(out)], { type: "application/json" }));
  a.download = "aithucchien-prod-export.json";
  a.click();
})().catch(e => console.error("Xuất dữ liệu lỗi:", e));
