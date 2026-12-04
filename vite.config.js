import { defineConfig } from "vite";
import { resolve } from "node:path";

const root = import.meta.dirname;

// Send page routes without a trailing slash to their static host paths.
const toPageSlash = (req, res, next) => {
  const m = /^\/(admin|lich|khao-sat)(\?.*)?$/.exec(req.url);
  if (m) {
    res.statusCode = 301;
    res.setHeader("Location", `/${m[1]}/${m[2] || ""}`);
    res.end();
    return;
  }
  next();
};

// Four pages: landing, admin, schedule registration, and the course survey.
export default defineConfig({
  appType: "mpa", // no SPA fallback: unknown paths 404 instead of silently serving the landing page
  plugins: [{
    name: "page-trailing-slash",
    configureServer: server => { server.middlewares.use(toPageSlash); },
    configurePreviewServer: server => { server.middlewares.use(toPageSlash); }
  }],
  build: {
    rollupOptions: {
      input: {
        main: resolve(root, "index.html"),
        admin: resolve(root, "admin/index.html"),
        lich: resolve(root, "lich/index.html"),
        survey: resolve(root, "khao-sat/index.html")
      }
    }
  }
});
