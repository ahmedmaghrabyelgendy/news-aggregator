// Auth: scrypt password hashing (Node's built-in crypto), server-side
// sessions in the sessions table, role checks. Same pattern as the
// school-portal project.
'use strict';
const crypto = require('crypto');
const { db } = require('./db');

const SESSION_TTL_MS = 12 * 3600 * 1000; // 12 hours

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

function verifyPassword(password, stored) {
  try {
    const [, saltHex, hashHex] = stored.split('$');
    const hash = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), 64);
    return crypto.timingSafeEqual(hash, Buffer.from(hashHex, 'hex'));
  } catch {
    return false;
  }
}

function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString().slice(0, 19).replace('T', ' ');
  db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(token, userId, expiresAt);
  return token;
}

function deleteSession(token) {
  db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
}

// Required auth: 401 without a valid Bearer token.
function authMiddleware(req, res, next) {
  const user = userFromRequest(req);
  if (!user) return res.status(401).json({ error: 'missing or invalid token' });
  req.user = user;
  next();
}

// Optional auth: attaches req.user when a valid token is present,
// otherwise continues anonymous (used by article detail + recommendations).
function optionalAuth(req, res, next) {
  const user = userFromRequest(req);
  if (user) req.user = user;
  next();
}

function userFromRequest(req) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return null;
  const row = db.prepare(
    `SELECT s.token, s.expires_at, u.id AS user_id, u.name, u.username, u.role
     FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?`
  ).get(token);
  if (!row) return null;
  if (new Date(row.expires_at.replace(' ', 'T') + 'Z') < new Date()) return null;
  return { id: row.user_id, name: row.name, username: row.username, role: row.role };
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!roles.includes(req.user.role)) return res.status(403).json({ error: 'forbidden: role not allowed' });
    next();
  };
}

module.exports = {
  hashPassword, verifyPassword, createSession, deleteSession,
  authMiddleware, optionalAuth, requireRole,
};
