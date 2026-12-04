import { readFile } from "node:fs/promises";
import path from "node:path";
import { isIP } from "node:net";
import { networkInterfaces } from "node:os";
import { fileURLToPath } from "node:url";
import { initializeApp } from "firebase/app";
import {
  connectAuthEmulator,
  GoogleAuthProvider,
  inMemoryPersistence,
  initializeAuth,
  signInWithCredential,
  signOut,
} from "firebase/auth";
import { CLASSES } from "../src/scripts/course.js";
import { openStore } from "../server/store.js";
import { memberKey } from "../server/rules.js";
import { firebaseConfig as webFirebaseConfig } from "../src/lib/firebase-config.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const projectConfig = JSON.parse(await readFile(path.join(root, ".firebaserc"), "utf8"));
const configFile = process.argv[2] || "firebase.json";
const firebaseConfig = JSON.parse(await readFile(path.resolve(root, configFile), "utf8"));
const projectId = projectConfig.projects?.default;
const authHost = firebaseConfig.emulators?.auth?.host;
const authPort = firebaseConfig.emulators?.auth?.port;
const dbFile = process.env.DB_FILE || path.join(root, "server", "data", "dev.db");
const localInterfaceAddresses = new Set(Object.values(networkInterfaces()).flatMap(items =>
  (items || []).filter(item => item.family === "IPv4" && !item.internal).map(item => item.address)
));
const isLocalEmulatorHost = host => host === "localhost" || host === "::1"
  || isIP(host) === 4 && (host.startsWith("127.") || localInterfaceAddresses.has(host));

if (!projectId || !authHost || !authPort) throw new Error("Missing Firebase project or Auth emulator configuration.");
if (!isLocalEmulatorHost(authHost)) throw new Error("Refusing to seed anywhere except a loopback or local-interface Auth emulator.");
if (path.basename(dbFile) === "data.db") throw new Error("Refusing to seed the production database file name (data.db); use dev.db.");

const authConnectHost = authHost;
const nowMs = Date.now();
const now = new Date(nowMs).toISOString();
const students = [
  { email: "linh.nguyen@example.test", name: "Nguyễn Minh Linh", studentId: "SE123456", major: "SE", term: "3", classId: "modern", confirmed: true },
  { email: "minh.tran@example.test", name: "Trần Gia Minh", studentId: "AI234567", major: "AI", term: "4", classId: "harness", confirmed: true },
  { email: "an.pham@example.test", name: "Phạm Hoàng An", studentId: "IS345678", major: "IS", term: "2", confirmed: false },
  { email: "ha.le@example.test", name: "Lê Ngọc Hà", studentId: "IA456789", major: "IA", term: "8", classId: "modern", confirmed: true },
  { email: "quan.vo@example.test", name: "Võ Đức Quân", studentId: "SE567890", major: "SE", term: "8", classId: "harness", confirmed: true },
  { email: "vy.do@example.test", name: "Đỗ Khánh Vy", studentId: "AI678901", major: "AI", term: "9", classId: "modern", confirmed: false },
  { email: "khoa.bui@example.test", name: "Bùi Đăng Khoa", studentId: "SE789012", major: "SE", term: "9", classId: "harness", confirmed: true },
  { email: "my.hoang@example.test", name: "Hoàng Ngọc My", studentId: "IS890123", major: "IS", term: "1", classId: "modern", confirmed: true },
  { email: "duc.ngo@example.test", name: "Ngô Anh Đức", studentId: "IA901234", major: "IA", term: "1", classId: "harness", confirmed: false },
  { email: "thao.dang@example.test", name: "Đặng Phương Thảo", studentId: "SE012345", major: "SE", term: "2", classId: "modern", confirmed: true },
  { email: "nam.huynh@example.test", name: "Huỳnh Quốc Nam", studentId: "AI112233", major: "AI", term: "2", classId: "harness", confirmed: true },
  { email: "trang.nguyen@example.test", name: "Nguyễn Bảo Trang", studentId: "IS223344", major: "IS", term: "5", classId: "modern", confirmed: false },
  { email: "long.pham@example.test", name: "Phạm Thành Long", studentId: "IA334455", major: "IA", term: "5", classId: "harness", confirmed: true },
  { email: "nhu.vo@example.test", name: "Võ Mỹ Như", studentId: "SE445566", major: "SE", term: "6", classId: "modern", confirmed: true },
  { email: "tuan.le@example.test", name: "Lê Minh Tuấn", studentId: "AI556677", major: "AI", term: "6", classId: "harness", confirmed: false },
  { email: "mai.dinh@example.test", name: "Đinh Hoài Mai", major: "OTHER", term: "7", classId: "modern", confirmed: false },
  { email: "phuc.tran@example.test", name: "Trần Minh Phúc", studentId: "SE667788", major: "SE", term: "7", confirmed: true },
  { email: "yen.nguyen@example.test", name: "Nguyễn Thùy Yến", studentId: "IS778899", major: "IS", confirmed: false },
];

const votingProjects = [
  {
    id: "dev-vote-project-1",
    name: "Team Insight",
    topicId: "dev-vote-topic-1",
    classId: "modern",
    members: ["linh.nguyen@example.test", "ha.le@example.test", "vy.do@example.test", "my.hoang@example.test", "thao.dang@example.test", "nhu.vo@example.test"],
  },
  {
    id: "dev-vote-project-2",
    name: "Team Campus",
    topicId: "dev-vote-topic-2",
    classId: "harness",
    members: ["minh.tran@example.test", "quan.vo@example.test", "khoa.bui@example.test", "duc.ngo@example.test", "nam.huynh@example.test", "long.pham@example.test"],
  },
  {
    id: "dev-vote-project-3",
    name: "Team Green",
    topicId: "dev-vote-topic-3",
    classId: "modern",
    members: ["trang.nguyen@example.test", "tuan.le@example.test", "phuc.tran@example.test", "yen.nguyen@example.test"],
  },
];
const demoVotes = [
  ["linh.nguyen@example.test", "dev-vote-project-3"],
  ["minh.tran@example.test", "dev-vote-project-1"],
  ["ha.le@example.test", "dev-vote-project-2"],
  ["quan.vo@example.test", "dev-vote-project-3"],
  ["vy.do@example.test", "dev-vote-project-2"],
  ["khoa.bui@example.test", "dev-vote-project-1"],
  ["phuc.tran@example.test", "dev-vote-project-2"],
  ["tuan.le@example.test", "dev-vote-project-1"],
];

const pendingRegistrations = [
  { email: "thanh.dao@example.test", name: "Đào Nhật Thành", studentId: "SE889900", major: "SE", term: "3", lang: "vi" },
  { email: "chi.nguyen@example.test", name: "Nguyễn Hải Chi", major: "AI", term: "4", lang: "en" },
  { email: "phong.ly@example.test", name: "Lý Hoàng Phong", studentId: "IS990011", major: "IS", term: "8", lang: "vi" },
];

// Định dạng lưu của backend: thời gian là { __ts: milliseconds }
const toFields = value => JSON.parse(JSON.stringify(value, function (key, item) {
  const raw = this[key];
  return raw instanceof Date ? { __ts: raw.getTime() } : item;
}));
const docs = [];
const registrationRows = [...students, ...pendingRegistrations];

for (const [index, row] of registrationRows.entries()) {
  const { confirmed, classId, ...profile } = row;
  const registration = {
    ...profile,
    pledge: true,
    lang: row.lang || (index % 4 === 0 ? "en" : "vi"),
    createdAt: new Date(nowMs - (index + 2) * 86400000),
  };
  docs.push({ collection: "registrations", id: row.email, fields: toFields(registration) });
}

// One legacy UID-keyed document exercises the older registration shape.
docs.push({
  collection: "registrations",
  id: "mock-legacy-user-001",
  fields: toFields({
    uid: "mock-legacy-user-001",
    name: "Tài khoản cũ Mock",
    email: "legacy.account@example.test",
    studentId: "SE101010",
    major: "SE",
    term: "1",
    pledge: true,
    lang: "vi",
    createdAt: new Date(nowMs - 45 * 86400000),
    updatedAt: new Date(nowMs - 30 * 86400000),
  }),
});

for (const row of students) {
  const { confirmed, ...profile } = row;
  const student = {
    ...profile,
    ...(confirmed ? { infoConfirmedAt: new Date(nowMs - 2 * 86400000) } : {}),
  };
  docs.push({ collection: "students", id: row.email, fields: toFields(student) });
}

for (const [index, row] of students.filter((_, i) => i % 3 === 0).entries()) {
  docs.push({
    collection: "availability",
    id: row.email,
    fields: toFields({
      sessionIds: index % 2 === 0 ? ["mock-session-1", "mock-session-3"] : ["mock-session-2"],
      updatedAt: new Date(nowMs - index * 3600000),
    }),
  });
}

const scheduleSessions = Object.entries(CLASSES).flatMap(([classId, cls]) =>
  cls.sessions.map((session, index) => ({ id: `${classId}-${index + 1}`, classId, ...session })),
);

docs.push(
  {
    collection: "attendance",
    id: "config",
    fields: toFields({ accuracyThresholdMeters: 100, qrRotationSeconds: 60, updatedAt: new Date(now) }),
  },
  {
    collection: "attendance",
    id: "teachers",
    fields: toFields({ byEmail: {}, admins: [], names: {}, updatedAt: new Date(now) }),
  },
  {
    collection: "schedule",
    id: "config",
    fields: toFields({
      status: "published",
      zalo: { modern: "", harness: "" },
      updatedAt: new Date(now),
    }),
  },
  {
    collection: "schedule",
    id: "classes",
    fields: toFields({
      classes: Object.fromEntries(Object.entries(CLASSES).map(([id, cls]) => [id, { name: cls.name, short: cls.short }])),
      sessions: scheduleSessions,
      updatedAt: new Date(now),
    }),
  },
);

docs.push(
  {
    collection: "voteConfig",
    id: "config",
    fields: toFields({ enabled: true, startAt: nowMs - 60 * 60 * 1000, endAt: nowMs + 14 * 24 * 60 * 60 * 1000, updatedAt: new Date(now) }),
  },
  ...[
    { id: "dev-vote-topic-1", name: "Trợ lý AI hỗ trợ học tập", order: 1 },
    { id: "dev-vote-topic-2", name: "Ứng dụng tiện ích trong khuôn viên", order: 2 },
    { id: "dev-vote-topic-3", name: "Giải pháp sống xanh", order: 3 },
  ].map(topic => ({ collection: "topics", id: topic.id, fields: toFields(topic) })),
  ...votingProjects.map(project => {
    const members = Object.fromEntries(project.members.map(email => {
      const student = students.find(row => row.email === email);
      return [memberKey(email), { name: student.name, studentId: student.studentId || "" }];
    }));
    return {
      collection: "groups",
      id: project.id,
      fields: toFields({ name: project.name, topicId: project.topicId, classId: project.classId, members, pending: {}, requests: {}, leader: Object.keys(members)[0] }),
    };
  }),
  ...demoVotes.map(([email, groupId]) => ({
    collection: "votes",
    id: memberKey(email),
    fields: toFields({ groupId, updatedAt: new Date(nowMs - 30 * 60 * 1000) }),
  })),
);

try {
  await fetch(`http://${authConnectHost}:${authPort}/`, { signal: AbortSignal.timeout(1500) });
} catch {
  throw new Error("Auth emulator is not reachable. Start it with npm run emulators first.");
}

const demoAccounts = [
  { sub: "local-demo-admin", email: "phuonglhk@gmail.com", name: "Demo Admin" },
  { sub: "local-demo-student-linh", email: "linh.nguyen@example.test", name: "Nguyễn Minh Linh" },
];
const authApp = initializeApp(webFirebaseConfig, `emulator-seed-${process.pid}`);
const auth = initializeAuth(authApp, { persistence: inMemoryPersistence });
connectAuthEmulator(auth, `http://${authConnectHost}:${authPort}`, { disableWarnings: true });
for (const account of demoAccounts) {
  const idpCredential = GoogleAuthProvider.credential(JSON.stringify({ ...account, email_verified: true }));
  await signInWithCredential(auth, idpCredential);
  await signOut(auth);
}
const authAccountsResponse = await fetch(
  `http://${authConnectHost}:${authPort}/identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/accounts:query`,
  { method: "POST", headers: { Authorization: "Bearer owner", "Content-Type": "application/json" }, body: "{}" },
);
if (!authAccountsResponse.ok) throw new Error(`Could not verify seeded Auth Emulator accounts (${authAccountsResponse.status}).`);
const authAccounts = await authAccountsResponse.json();
const authEmails = new Set((authAccounts.userInfo || []).map(account => account.email));
const missingDemoEmails = demoAccounts.filter(account => !authEmails.has(account.email)).map(account => account.email);
if (missingDemoEmails.length) throw new Error(`Auth Emulator is missing demo accounts: ${missingDemoEmails.join(", ")}.`);

const store = openStore(dbFile);
store.commit(docs.map(d => ({ col: d.collection, id: d.id, data: d.fields })));
store.close();

console.log(`Seeded ${docs.length} mock documents into ${dbFile}.`);
console.log(`registrations: ${registrationRows.length} email-keyed + 1 legacy UID; students: ${students.length}; availability: ${students.filter((_, i) => i % 3 === 0).length}; groups: ${votingProjects.length}; seeded votes: ${demoVotes.length}; voting open for 14 days.`);
console.log("Auth Emulator accounts seeded: admin and student demo roles.");
console.log("All student names, IDs, and example.test emails are synthetic; only the local dev database and Auth emulator were written.");
