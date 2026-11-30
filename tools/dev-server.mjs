// Chạy backend ở chế độ dev (cổng 8790, DB server/data/dev.db, nhận token của Auth emulator). Dùng: npm run server:dev
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const server = fileURLToPath(new URL("../server/index.js", import.meta.url));
spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "--watch", server], {
  stdio: "inherit",
  env: {
    ...process.env,
    PORT: process.env.PORT || "8790",
    HOST: process.env.HOST || "0.0.0.0",
    DB_FILE: process.env.DB_FILE || fileURLToPath(new URL("../server/data/dev.db", import.meta.url)),
    AUTH_EMULATOR: "1",
    ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS || "http://localhost:5173,http://127.0.0.1:5173,http://192.168.1.3:5173",
  },
}).on("exit", code => process.exit(code ?? 0));
