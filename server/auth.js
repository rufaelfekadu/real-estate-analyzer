/**
 * Auth helpers: scrypt password hashing, SQLite sessions, HTTP-only cookies.
 *
 * Env (first-time bootstrap when `users` is empty):
 *   ADMIN_USERNAME — default "admin"
 *   ADMIN_PASSWORD — required to create the first user
 *   SESSION_MAX_AGE_SEC — session lifetime in seconds (default 604800 = 7 days)
 */
import crypto from "node:crypto";
import path from "node:path";

export const SESSION_COOKIE_NAME = "session";

const SCRYPT_KEYLEN = 64;

export function parseCookie(header) {
  if (!header || typeof header !== "string") return {};
  const out = {};
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    let v = part.slice(idx + 1).trim();
    try {
      v = decodeURIComponent(v);
    } catch {
      /* keep raw */
    }
    out[k] = v;
  }
  return out;
}

function hashPassword(password, saltBuf) {
  return crypto.scryptSync(password, saltBuf, SCRYPT_KEYLEN);
}

export function hashPasswordForNewUser(password) {
  const salt = crypto.randomBytes(16);
  const digest = hashPassword(password, salt);
  return {
    saltHex: salt.toString("hex"),
    hashHex: digest.toString("hex"),
  };
}

export function verifyPassword(password, saltHex, hashHex) {
  let saltBuf;
  let storedBuf;
  try {
    saltBuf = Buffer.from(saltHex, "hex");
    storedBuf = Buffer.from(hashHex, "hex");
  } catch {
    return false;
  }
  if (saltBuf.length === 0 || storedBuf.length !== SCRYPT_KEYLEN) return false;
  const computed = hashPassword(password, saltBuf);
  if (computed.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(computed, storedBuf);
}

function secureCookieFlag(req) {
  const proto = req.headers["x-forwarded-proto"];
  if (proto === "https") return "; Secure";
  if (req.secure) return "; Secure";
  return "";
}

export function buildSetSessionCookie(token, maxAgeSec, req) {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAgeSec}`,
    secureCookieFlag(req),
  ];
  return parts.filter(Boolean).join("; ");
}

export function buildClearSessionCookie(req) {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
    secureCookieFlag(req),
  ];
  return parts.filter(Boolean).join("; ");
}

export function randomSessionToken() {
  return crypto.randomBytes(32).toString("hex");
}

/**
 * @param {import("better-sqlite3").Database} db
 */
export function prepareAuthStatements(db) {
  return {
    countUsers: db.prepare("SELECT COUNT(*) AS c FROM users"),
    selectUserByUsername: db.prepare(
      "SELECT id, username, password_hash, salt FROM users WHERE username = ?"
    ),
    insertUser: db.prepare(
      "INSERT INTO users (username, password_hash, salt) VALUES (?, ?, ?)"
    ),
    selectSessionUser: db.prepare(`
      SELECT s.token AS token, s.expires_at AS expires_at, u.id AS user_id, u.username AS username
      FROM sessions s
      JOIN users u ON u.id = s.user_id
      WHERE s.token = ?
    `),
    insertSession: db.prepare(
      "INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)"
    ),
    deleteSession: db.prepare("DELETE FROM sessions WHERE token = ?"),
    deleteExpiredSessions: db.prepare("DELETE FROM sessions WHERE expires_at < ?"),
  };
}

/**
 * @param {ReturnType<typeof prepareAuthStatements>} stmts
 * @param {import("express").Request} req
 */
export function getSessionUser(stmts, req) {
  const cookies = parseCookie(req.headers.cookie);
  const token = cookies[SESSION_COOKIE_NAME];
  if (!token || typeof token !== "string") return null;
  stmts.deleteExpiredSessions.run(Date.now());
  const row = stmts.selectSessionUser.get(token);
  if (!row) return null;
  if (row.expires_at < Date.now()) {
    stmts.deleteSession.run(token);
    return null;
  }
  return { id: row.user_id, username: row.username };
}

/**
 * @param {import("better-sqlite3").Database} db
 * @param {ReturnType<typeof prepareAuthStatements>} stmts
 */
export function bootstrapAdminIfNeeded(db, stmts) {
  const { c } = stmts.countUsers.get();
  if (c > 0) return;

  const adminPassword = process.env.ADMIN_PASSWORD;
  if (!adminPassword) {
    console.error(
      "[api] No users in database. Set ADMIN_PASSWORD (and optionally ADMIN_USERNAME) to create the first admin, then restart."
    );
    process.exit(1);
  }

  const username = process.env.ADMIN_USERNAME?.trim() || "admin";
  const { saltHex, hashHex } = hashPasswordForNewUser(adminPassword);
  stmts.insertUser.run(username, hashHex, saltHex);
  console.log(`[api] Created initial admin user "${username}".`);
}

/**
 * @param {ReturnType<typeof prepareAuthStatements>} stmts
 */
export function createRequireAuth(stmts) {
  return function requireAuth(req, res, next) {
    const user = getSessionUser(stmts, req);
    if (!user) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    req.authUser = user;
    next();
  };
}

/** @param {string} filename */
export function safeUploadBasename(filename) {
  if (!filename || typeof filename !== "string") return null;
  const base = path.basename(filename);
  if (base !== filename || base === "." || base === "..") return null;
  if (base.includes("..")) return null;
  return base;
}
