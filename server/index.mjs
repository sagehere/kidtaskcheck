import { createReadStream, existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { handleApiRequest } from "./api/router.mjs";
import { BASE_SECURITY_HEADERS } from "./api/lib/security.js";
import { logSystemError } from "./api/utils.js";
import { schedulerTick } from "./scheduler-tick.mjs";
import { createSqliteDb } from "./sqlite-db.mjs";
import { createNodeExecutionContext, createRuntimeEnv } from "./runtime-env.mjs";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const distDir = resolve(process.env.STATIC_DIR || join(root, "dist"));
const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || "0.0.0.0";
const databasePath = resolve(process.env.DATABASE_PATH || join(root, "data", "taskcheck.sqlite"));
const migrationsDir = resolve(process.env.MIGRATIONS_DIR || join(root, "migrations"));
const trustProxy = ["true", "1"].includes(String(process.env.TRUST_PROXY || "").toLowerCase());

function runMigrations() {
  if (!existsSync(migrationsDir)) {
    console.log("migrations directory not found, skipping");
    return;
  }
  const db = createSqliteDb(databasePath);
  db.exec(`CREATE TABLE IF NOT EXISTS __vps_migrations (
    name TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`);
  const applied = new Set(
    db.prepare("SELECT name FROM __vps_migrations").all().results.map((row) => row.name)
  );
  const files = readdirSync(migrationsDir).filter((file) => file.endsWith(".sql")).sort();
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = readFileSync(join(migrationsDir, file), "utf8");
    try {
      db.exec("BEGIN IMMEDIATE");
      db.exec(sql);
      db.prepare("INSERT INTO __vps_migrations (name) VALUES (?)").bind(file).run();
      db.exec("COMMIT");
      console.log(`applied migration: ${file}`);
    } catch (error) {
      try { db.exec("ROLLBACK"); } catch {}
      console.error(`migration failed: ${file}:`, error?.message || error);
      db.close();
      process.exit(1);
    }
  }
  db.close();
}

runMigrations();

const env = createRuntimeEnv();

const contentTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8"
};

function requestBody(req) {
  if (req.method === "GET" || req.method === "HEAD") return undefined;
  return req;
}

function resolveProto(req) {
  if (trustProxy) {
    const raw = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
    if (raw === "https" || raw === "http") return raw;
  }
  return req.socket?.encrypted ? "https" : "http";
}

function nodeRequestToWeb(req) {
  const proto = resolveProto(req);
  const hostHeader = req.headers.host || `localhost:${port}`;
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (key.toLowerCase() === "x-kidtask-remote-addr") continue;
    if (Array.isArray(value)) {
      for (const item of value) headers.append(key, item);
    } else if (value !== undefined) {
      headers.set(key, value);
    }
  }
  if (req.socket?.remoteAddress) {
    headers.set("x-kidtask-remote-addr", req.socket.remoteAddress);
  }
  return new Request(`${proto}://${hostHeader}${req.url}`, {
    method: req.method,
    headers,
    body: requestBody(req),
    duplex: "half"
  });
}

async function writeWebResponse(res, webResponse) {
  res.statusCode = webResponse.status;
  for (const [k, v] of Object.entries(BASE_SECURITY_HEADERS)) {
    if (!webResponse.headers.has(k)) res.setHeader(k, v);
  }
  const cookies = typeof webResponse.headers.getSetCookie === "function" ? webResponse.headers.getSetCookie() : [];
  webResponse.headers.forEach((value, key) => {
    if (key.toLowerCase() === "set-cookie") return;
    res.setHeader(key, value);
  });
  if (cookies.length) {
    res.setHeader("set-cookie", cookies);
  } else {
    const singleCookie = webResponse.headers.get("set-cookie");
    if (singleCookie) res.setHeader("set-cookie", singleCookie);
  }
  if (!webResponse.body) {
    res.end();
    return;
  }
  const reader = webResponse.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!res.write(value)) await new Promise((resolveWrite) => res.once("drain", resolveWrite));
    }
    res.end();
  } catch (error) {
    res.destroy(error);
  }
}

function staticPath(urlPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath.split("?")[0]);
  } catch {
    return { badRequest: true, file: null };
  }
  const relative = normalize(decoded === "/" ? "/index.html" : decoded).replace(/^([/\\])+/, "");
  const file = resolve(distDir, relative);
  if (file !== distDir && !file.startsWith(`${distDir}${sep}`)) return { badRequest: false, file: null };
  if (existsSync(file) && statSync(file).isFile()) return { badRequest: false, file };
  if (extname(file)) return { badRequest: false, file: null };
  return { badRequest: false, file: resolve(distDir, "index.html") };
}

function serveStatic(req, res) {
  const { badRequest, file } = staticPath(req.url || "/");
  if (badRequest) {
    res.writeHead(400, { ...BASE_SECURITY_HEADERS, "content-type": "text/plain; charset=utf-8" });
    res.end("bad request");
    return;
  }
  if (!file || !existsSync(file)) {
    res.writeHead(404, { ...BASE_SECURITY_HEADERS, "content-type": "text/plain; charset=utf-8" });
    res.end("not found");
    return;
  }
  res.writeHead(200, {
    ...BASE_SECURITY_HEADERS,
    "content-type": contentTypes[extname(file)] || "application/octet-stream",
    "cache-control": file.endsWith("index.html") ? "no-store" : "public, max-age=31536000, immutable"
  });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  const stream = createReadStream(file);
  stream.on("error", () => {
    if (!res.headersSent) {
      res.writeHead(500, { ...BASE_SECURITY_HEADERS, "content-type": "text/plain; charset=utf-8" });
      res.end("read error");
    } else {
      res.destroy();
    }
  });
  stream.pipe(res);
}

const server = createServer(async (req, res) => {
  try {
    let pathname;
    try {
      pathname = new URL(req.url || "/", "http://local").pathname;
    } catch {
      res.writeHead(400, { ...BASE_SECURITY_HEADERS, "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: { code: "BAD_REQUEST", message: "请求路径无效" } }));
      return;
    }
    if (pathname === "/healthz") {
      res.writeHead(200, { ...BASE_SECURITY_HEADERS, "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (pathname.startsWith("/api")) {
      const response = await handleApiRequest(nodeRequestToWeb(req), env, createNodeExecutionContext());
      await writeWebResponse(res, response);
      return;
    }
    serveStatic(req, res);
  } catch (error) {
    console.error("Node server error:", error?.stack || error);
    await logSystemError(env, {
      source: "node_server",
      message: error?.message || String(error || "server error"),
      stack: error?.stack || "",
      status: 500,
      method: req.method,
      path: req.url || ""
    });
    if (!res.headersSent) {
      res.writeHead(500, { ...BASE_SECURITY_HEADERS, "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: { code: "SERVER_ERROR", message: "server error" } }));
    } else {
      res.destroy();
    }
  }
});

server.listen(port, host, () => {
  console.log(`taskcheck server listening on http://${host}:${port}`);
});

let schedulerTimer = null;
let schedulerRunning = false;

if (process.env.ENABLE_BUILTIN_SCHEDULER === "true") {
  const intervalMs = Number(process.env.SCHEDULER_INTERVAL_MS || 30 * 60 * 1000);
  console.log(`builtin scheduler enabled, interval=${intervalMs}ms`);

  async function tick() {
    if (schedulerRunning) return;
    schedulerRunning = true;
    try {
      const result = await schedulerTick(env);
      console.log(JSON.stringify(result));
    } catch (error) {
      console.error("scheduled refresh failed:", error?.stack || error);
      await logSystemError(env, {
        source: "scheduler",
        message: error?.message || String(error || "scheduled refresh failed"),
        stack: error?.stack || "",
        status: 500
      });
    } finally {
      schedulerRunning = false;
    }
  }

  void tick();
  schedulerTimer = setInterval(() => void tick(), intervalMs);
  schedulerTimer.unref();
}

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`received ${signal}, shutting down gracefully...`);
  if (schedulerTimer) clearInterval(schedulerTimer);
  server.close(() => {
    try { env.DB.close(); } catch {}
    process.exit(0);
  });
  setTimeout(() => {
    try { env.DB.close(); } catch {}
    process.exit(1);
  }, 10000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
