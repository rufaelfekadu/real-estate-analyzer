/**
 * API server. Env for first-time admin (when `users` table is empty):
 *   ADMIN_USERNAME — optional, default "admin"
 *   ADMIN_PASSWORD — required once to create the first user
 *   SESSION_MAX_AGE_SEC — session cookie lifetime (default 604800 = 7 days)
 *   API_PORT — default 3001
 *   TELEGRAM_BOT_SECRET — Bearer token for POST /api/bot/listing and /api/bot/upload
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import cors from "cors";
import express from "express";
import multer from "multer";
import Database from "better-sqlite3";
import { buildListingFromPartial, defaultProperties, starterWeights } from "../shared/defaults.js";
import {
  bootstrapAdminIfNeeded,
  buildClearSessionCookie,
  buildSetSessionCookie,
  createRequireAuth,
  getSessionUser,
  parseCookie,
  prepareAuthStatements,
  randomSessionToken,
  safeUploadBasename,
  SESSION_COOKIE_NAME,
  verifyPassword,
} from "./auth.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, "..");
const dbPath = path.join(root, "data", "app.db");
const uploadsDir = path.join(root, "data", "uploads");
fs.mkdirSync(uploadsDir, { recursive: true });

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, uploadsDir),
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname) || "";
      cb(null, `${crypto.randomUUID()}${ext}`);
    },
  }),
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ok = file.mimetype.startsWith("image/") || file.mimetype.startsWith("video/");
    if (!ok) {
      cb(new Error("Only image and video files are allowed"));
      return;
    }
    cb(null, true);
  },
});

const PORT = Number(process.env.API_PORT) || 3001;
const SESSION_MAX_AGE_SEC = Number(process.env.SESSION_MAX_AGE_SEC) || 604800;
const SESSION_MAX_AGE_MS = SESSION_MAX_AGE_SEC * 1000;

const db = new Database(dbPath);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

db.exec(`
  CREATE TABLE IF NOT EXISTS properties (
    id INTEGER PRIMARY KEY NOT NULL,
    payload TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY NOT NULL,
    value TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    salt TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY NOT NULL,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );
`);

const authStmts = prepareAuthStatements(db);
bootstrapAdminIfNeeded(db, authStmts);
const requireAuth = createRequireAuth(authStmts);

const selectAllProps = db.prepare("SELECT id, payload FROM properties ORDER BY id");
const deleteAllProps = db.prepare("DELETE FROM properties");
const insertProp = db.prepare("INSERT INTO properties (id, payload) VALUES (?, ?)");
const selectWeight = db.prepare("SELECT value FROM settings WHERE key = ?");
const upsertSetting = db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)");

function readPropertiesRawFromDb() {
  const rows = selectAllProps.all();
  return rows.map((r) => JSON.parse(r.payload));
}

function requireBotSecret(req, res, next) {
  const configured = process.env.TELEGRAM_BOT_SECRET;
  const auth = req.headers.authorization || "";
  const m = /^Bearer\s+(\S+)$/i.exec(auth);
  const token = m && m[1];
  if (!configured || token !== configured) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  next();
}

function mergeClientPropertiesWithPendingServer(clientProps, serverSnapshot) {
  const clientIds = new Set(
    clientProps.map((p) => Number(p.id)).filter((id) => Number.isFinite(id))
  );
  const pendingOrphans = serverSnapshot.filter(
    (p) => !clientIds.has(Number(p.id)) && p.pending_review === true
  );
  return [...clientProps, ...pendingOrphans];
}

function readState() {
  const rows = selectAllProps.all();
  const weightsRow = selectWeight.get("weights");
  let properties = rows.map((r) => JSON.parse(r.payload));
  let weights = weightsRow ? JSON.parse(weightsRow.value) : null;

  const emptyDb = rows.length === 0 && !weightsRow;
  if (emptyDb) {
    properties = structuredClone(defaultProperties);
    weights = { ...starterWeights };
  } else {
    if (!weights) weights = { ...starterWeights };
  }

  return { properties, weights };
}

const app = express();
app.use(
  cors({
    origin: [/localhost:\d+$/, /127\.0\.0\.1:\d+$/],
    credentials: true,
  })
);
app.use(express.json({ limit: "10mb" }));

app.get("/api/auth/me", (_req, res) => {
  const user = getSessionUser(authStmts, _req);
  if (!user) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  res.json({ user: { username: user.username } });
});

app.post("/api/auth/login", (req, res) => {
  const { username, password } = req.body || {};
  if (typeof username !== "string" || typeof password !== "string" || !username || !password) {
    res.status(400).json({ error: "Missing username or password" });
    return;
  }
  const row = authStmts.selectUserByUsername.get(username.trim());
  if (!row || !verifyPassword(password, row.salt, row.password_hash)) {
    res.status(401).json({ error: "Invalid credentials" });
    return;
  }
  authStmts.deleteExpiredSessions.run(Date.now());
  const token = randomSessionToken();
  const expiresAt = Date.now() + SESSION_MAX_AGE_MS;
  authStmts.insertSession.run(token, row.id, expiresAt);
  res.setHeader("Set-Cookie", buildSetSessionCookie(token, SESSION_MAX_AGE_SEC, req));
  res.json({ user: { username: row.username } });
});

app.post("/api/auth/logout", (req, res) => {
  const cookies = parseCookie(req.headers.cookie);
  const token = cookies[SESSION_COOKIE_NAME];
  if (token) authStmts.deleteSession.run(token);
  res.setHeader("Set-Cookie", buildClearSessionCookie(req));
  res.json({ ok: true });
});

app.get("/uploads/:filename", requireAuth, (req, res) => {
  const base = safeUploadBasename(req.params.filename);
  if (!base) {
    res.status(400).json({ error: "Bad filename" });
    return;
  }
  const filePath = path.join(uploadsDir, base);
  const resolved = path.resolve(filePath);
  const resolvedDir = path.resolve(uploadsDir);
  if (!resolved.startsWith(resolvedDir + path.sep) && resolved !== resolvedDir) {
    res.status(400).json({ error: "Bad path" });
    return;
  }
  if (!fs.existsSync(resolved)) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  res.sendFile(resolved);
});

app.post(
  "/api/upload",
  requireAuth,
  (req, res, next) => {
    upload.single("file")(req, res, (err) => {
      if (err) {
        const msg = err instanceof multer.MulterError ? err.message : err.message || "Upload failed";
        res.status(400).json({ error: msg });
        return;
      }
      next();
    });
  },
  (req, res) => {
    if (!req.file) {
      res.status(400).json({ error: "No file" });
      return;
    }
    const url = `/uploads/${req.file.filename}`;
    const kind = req.file.mimetype.startsWith("video/") ? "video" : "image";
    res.json({
      url,
      originalName: req.file.originalname,
      mime: req.file.mimetype,
      kind,
    });
  }
);

app.get("/api/state", requireAuth, (_req, res) => {
  try {
    const state = readState();
    res.json(state);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to read state" });
  }
});

app.put("/api/state", requireAuth, (req, res) => {
  try {
    const { properties, weights } = req.body;
    if (!Array.isArray(properties) || typeof weights !== "object" || weights === null) {
      res.status(400).json({ error: "Expected { properties: [], weights: {} }" });
      return;
    }

    const serverSnapshot = readPropertiesRawFromDb();
    const mergedProperties = mergeClientPropertiesWithPendingServer(properties, serverSnapshot);

    const tx = db.transaction(() => {
      deleteAllProps.run();
      for (const p of mergedProperties) {
        const id = Number(p.id);
        if (!Number.isFinite(id)) continue;
        insertProp.run(id, JSON.stringify(p));
      }
      upsertSetting.run("weights", JSON.stringify(weights));
    });
    tx();

    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to save state" });
  }
});

app.post("/api/bot/listing", requireBotSecret, (req, res) => {
  try {
    const body = req.body || {};
    const { telegram_chat_id, telegram_username, ...listingFields } = body;
    const id = Date.now();
    const property = buildListingFromPartial(listingFields, id);
    if (telegram_chat_id != null) property.telegram_chat_id = telegram_chat_id;
    if (telegram_username != null) property.telegram_username = telegram_username;
    insertProp.run(property.id, JSON.stringify(property));
    res.json({ ok: true, property });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to save listing" });
  }
});

app.post(
  "/api/bot/upload",
  requireBotSecret,
  (req, res, next) => {
    upload.single("file")(req, res, (err) => {
      if (err) {
        const msg = err instanceof multer.MulterError ? err.message : err.message || "Upload failed";
        res.status(400).json({ error: msg });
        return;
      }
      next();
    });
  },
  (req, res) => {
    if (!req.file) {
      res.status(400).json({ error: "No file" });
      return;
    }
    const url = `/uploads/${req.file.filename}`;
    const kind = req.file.mimetype.startsWith("video/") ? "video" : "image";
    res.json({
      url,
      originalName: req.file.originalname,
      mime: req.file.mimetype,
      kind,
    });
  }
);

const server = app.listen(PORT, "127.0.0.1", () => {
  console.log(`API listening on http://127.0.0.1:${PORT}`);
});
server.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    console.error(
      `[api] Port ${PORT} is already in use. Stop the other process (e.g. \`lsof -i :${PORT}\`) or run with another port: API_PORT=3002 node server/index.js`
    );
  } else {
    console.error(err);
  }
  process.exit(1);
});
