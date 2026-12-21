const express = require("express");
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const { Pool } = require("pg");
const { WebSocketServer } = require("ws");

// ---- secrets live in Render, not in this file ----
const HUNTER_CODE = process.env.OWNER_CODE || "";
const DEFAULT_ROOM3 = process.env.ROOM3_CODE || "1201";

// ---- database ----
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL && process.env.DATABASE_URL.includes("render.com") ? { rejectUnauthorized: false } : false
});

async function setupDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      username TEXT NOT NULL,
      username_lower TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      birthday DATE NOT NULL,
      email TEXT,
      bio TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'online',
      account_status TEXT NOT NULL DEFAULT 'active',
      auto_connect BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_seen TIMESTAMPTZ
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      expires_at TIMESTAMPTZ NOT NULL
    );
    CREATE TABLE IF NOT EXISTS audit_log (
      id SERIAL PRIMARY KEY,
      actor TEXT NOT NULL,
      action TEXT NOT NULL,
      detail TEXT,
      at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS friendships (
      id SERIAL PRIMARY KEY,
      requester_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      addressee_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (requester_id, addressee_id)
    );
    CREATE TABLE IF NOT EXISTS direct_messages (
      id SERIAL PRIMARY KEY,
      sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      receiver_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      body TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      read_at TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS dm_pair_idx ON direct_messages (sender_id, receiver_id, created_at);
    CREATE TABLE IF NOT EXISTS custom_rooms (
      id SERIAL PRIMARY KEY,
      owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS custom_room_members (
      room_id INTEGER NOT NULL REFERENCES custom_rooms(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      PRIMARY KEY (room_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS group_chats (
      id SERIAL PRIMARY KEY,
      owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS group_chat_members (
      group_id INTEGER NOT NULL REFERENCES group_chats(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      PRIMARY KEY (group_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS group_messages (
      id SERIAL PRIMARY KEY,
      group_id INTEGER NOT NULL REFERENCES group_chats(id) ON DELETE CASCADE,
      sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      body TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
}

// ---- small helpers ----
function hashToken(t) { return crypto.createHash("sha256").update(t).digest("hex"); }

function parseCookies(req) {
  const out = {};
  String(req.headers.cookie || "").split(";").forEach((p) => {
    const i = p.indexOf("=");
    if (i > -1) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}

function setSessionCookie(res, token) {
  const maxAge = 60 * 60 * 24 * 60;
  res.setHeader("Set-Cookie", "fc_session=" + token + "; HttpOnly; Path=/; SameSite=Lax; Max-Age=" + maxAge + (process.env.NODE_ENV === "production" || process.env.RENDER ? "; Secure" : ""));
}
function clearSessionCookie(res) {
  res.setHeader("Set-Cookie", "fc_session=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0");
}

async function createSession(userId) {
  const token = crypto.randomBytes(32).toString("hex");
  await pool.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, NOW() + INTERVAL '60 days')", [hashToken(token), userId]);
  return token;
}

async function userFromRequest(req) {
  const token = parseCookies(req).fc_session;
  if (!token) return null;
  const r = await pool.query(
    "SELECT u.id, u.username, u.birthday, u.email, u.bio, u.status, u.account_status, u.created_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = $1 AND s.expires_at > NOW()",
    [hashToken(token)]
  );
  const u = r.rows[0];
  if (!u || u.account_status === "banned") return null;
  return u;
}

function publicUser(u) {
  return { id: u.id, username: u.username, bio: u.bio, status: u.status, createdAt: u.created_at };
}

async function audit(actor, action, detail) {
  try { await pool.query("INSERT INTO audit_log (actor, action, detail) VALUES ($1, $2, $3)", [actor, action, detail || ""]); } catch (e) {}
}

// ---- simple limit so nobody can guess passwords fast ----
const attempts = new Map();
function tooManyAttempts(key) {
  const now = Date.now();
  const list = (attempts.get(key) || []).filter((t) => now - t < 15 * 60 * 1000);
  attempts.set(key, list);
  return list.length >= 10;
}
function noteAttempt(key) {
  const list = attempts.get(key) || [];
  list.push(Date.now());
  attempts.set(key, list);
}

// ---- the web app and account routes ----
const app = express();
app.use(express.json({ limit: "100kb" }));

// your logo, served from the top folder next to server.js
app.get("/logo.png", (req, res) => {
  const file = path.join(__dirname, "E17EEA90-87A8-435F-9F4A-42B687770C4D.png");
  if (fs.existsSync(file)) res.sendFile(file); else res.status(404).end();
});

app.get("/api/username-check", async (req, res) => {
  const name = String(req.query.name || "").trim();
  if (!/^[A-Za-z0-9_.-]{3,20}$/.test(name)) return res.json({ ok: false, reason: "Use 3 to 20 letters, numbers, dots, dashes, or underscores." });
  try {
    const r = await pool.query("SELECT 1 FROM users WHERE username_lower = $1", [name.toLowerCase()]);
    res.json({ ok: r.rowCount === 0, reason: r.rowCount ? "That name is taken." : "" });
  } catch (e) { res.status(500).json({ ok: false, reason: "Try again in a moment." }); }
});

app.post("/api/signup", async (req, res) => {
  try {
    const username = String((req.body && req.body.username) || "").trim();
    const password = String((req.body && req.body.password) || "");
    const birthday = String((req.body && req.body.birthday) || "");
    const emailRaw = String((req.body && req.body.email) || "").trim();
    if (!/^[A-Za-z0-9_.-]{3,20}$/.test(username)) return res.status(400).json({ error: "Username must be 3 to 20 letters, numbers, dots, dashes, or underscores." });
    if (password.length < 8 || password.length > 100) return res.status(400).json({ error: "Password must be at least 8 characters." });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(birthday) || isNaN(Date.parse(birthday))) return res.status(400).json({ error: "Please enter your birthday." });
    const bd = new Date(birthday);
    if (bd > new Date() || bd.getFullYear() < 1900) return res.status(400).json({ error: "That birthday does not look right." });
    let email = null;
    if (emailRaw) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailRaw) || emailRaw.length > 200) return res.status(400).json({ error: "That email address does not look right." });
      email = emailRaw;
    }
    if (username.toLowerCase() === "hunter" && !HUNTER_CODE) return res.status(400).json({ error: "That name is reserved." });
    const hash = await bcrypt.hash(password, 12);
    let user;
    try {
      const r = await pool.query(
        "INSERT INTO users (username, username_lower, password_hash, birthday, email) VALUES ($1, $2, $3, $4, $5) RETURNING id, username, bio, status, created_at",
        [username, username.toLowerCase(), hash, birthday, email]
      );
      user = r.rows[0];
    } catch (e) {
      if (e.code === "23505") return res.status(400).json({ error: "That name is taken." });
      throw e;
    }
    const token = await createSession(user.id);
    setSessionCookie(res, token);
    audit(username, "signup", "");
    res.json({ user: publicUser(user) });
  } catch (e) {
    console.log("signup error", e.message);
    res.status(500).json({ error: "Something went wrong. Please try again." });
  }
});

app.post("/api/login", async (req, res) => {
  try {
    const username = String((req.body && req.body.username) || "").trim();
    const password = String((req.body && req.body.password) || "");
    const key = (req.ip || "") + "|" + username.toLowerCase();
    if (tooManyAttempts(key)) return res.status(429).json({ error: "Too many tries. Please wait 15 minutes." });
    const r = await pool.query("SELECT * FROM users WHERE username_lower = $1", [username.toLowerCase()]);
    const u = r.rows[0];
    const ok = u ? await bcrypt.compare(password, u.password_hash) : false;
    if (!u || !ok) { noteAttempt(key); return res.status(400).json({ error: "Wrong username or password." }); }
    if (u.account_status === "banned") return res.status(403).json({ error: "This account has been banned." });
    const token = await createSession(u.id);
    setSessionCookie(res, token);
    res.json({ user: publicUser(u) });
  } catch (e) {
    console.log("login error", e.message);
    res.status(500).json({ error: "Something went wrong. Please try again." });
  }
});

app.post("/api/logout", async (req, res) => {
  const token = parseCookies(req).fc_session;
  if (token) { try { await pool.query("DELETE FROM sessions WHERE token_hash = $1", [hashToken(token)]); } catch (e) {} }
  clearSessionCookie(res);
  res.json({ ok: true });
});

app.get("/api/me", async (req, res) => {
  try {
    const u = await userFromRequest(req);
    if (!u) return res.json({ user: null });
    res.json({ user: publicUser(u) });
  } catch (e) { res.json({ user: null }); }
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server, maxPayload: 4 * 1024 * 1024 });

// ---- friends and saved direct messages ----
async function needUser(req, res) {
  try {
    const u = await userFromRequest(req);
    if (!u) { res.status(401).json({ error: "Please log in first." }); return null; }
    return u;
  } catch (e) {
    res.status(500).json({ error: "Try again in a moment." });
    return null;
  }
}

app.get("/api/friends", async (req, res) => {
  const me = await needUser(req, res);
  if (!me) return;
  try {
    const r = await pool.query(
      "SELECT f.id, f.status, f.requester_id, f.addressee_id, u.id AS other_id, u.username AS other_name FROM friendships f JOIN users u ON u.id = CASE WHEN f.requester_id = $1 THEN f.addressee_id ELSE f.requester_id END WHERE f.requester_id = $1 OR f.addressee_id = $1",
      [me.id]
    );
    const onlineIds = new Set();
    wss.clients.forEach((c) => { if (c.user && c.readyState === 1) onlineIds.add(c.user.id); });
    const friends = [], incoming = [], outgoing = [];
    r.rows.forEach((row) => {
      const item = { friendshipId: row.id, userId: row.other_id, username: row.other_name, online: onlineIds.has(row.other_id) };
      if (row.status === "accepted") friends.push(item);
      else if (row.addressee_id === me.id) incoming.push(item);
      else outgoing.push(item);
    });
    res.json({ friends, incoming, outgoing });
  } catch (e) {
    console.log("friends list error", e.message);
    res.status(500).json({ error: "Try again in a moment." });
  }
});

app.post("/api/friends/request", async (req, res) => {
  const me = await needUser(req, res);
  if (!me) return;
  try {
    const name = String((req.body && req.body.username) || "").trim().toLowerCase();
    if (!name) return res.status(400).json({ error: "Type a username." });
    const t = await pool.query("SELECT id, username, account_status FROM users WHERE username_lower = $1", [name]);
    const target = t.rows[0];
    if (!target || target.account_status === "banned") return res.status(404).json({ error: "No one has that username." });
    if (target.id === me.id) return res.status(400).json({ error: "That is you." });
    const existing = await pool.query(
      "SELECT id, status, requester_id FROM friendships WHERE (requester_id = $1 AND addressee_id = $2) OR (requester_id = $2 AND addressee_id = $1)",
      [me.id, target.id]
    );
    if (existing.rows[0]) {
      const ex = existing.rows[0];
      if (ex.status === "accepted") return res.status(400).json({ error: "You are already friends." });
      if (ex.requester_id === me.id) return res.status(400).json({ error: "You already sent a request." });
      await pool.query("UPDATE friendships SET status = 'accepted' WHERE id = $1", [ex.id]);
      return res.json({ ok: true, message: "You are now friends with " + target.username + "." });
    }
    await pool.query("INSERT INTO friendships (requester_id, addressee_id) VALUES ($1, $2)", [me.id, target.id]);
    res.json({ ok: true, message: "Request sent to " + target.username + "." });
  } catch (e) {
    console.log("friend request error", e.message);
    res.status(500).json({ error: "Try again in a moment." });
  }
});

app.post("/api/friends/respond", async (req, res) => {
  const me = await needUser(req, res);
  if (!me) return;
  try {
    const id = Number(req.body && req.body.friendshipId);
    const action = String((req.body && req.body.action) || "");
    if (!Number.isInteger(id)) return res.status(400).json({ error: "Bad request." });
    const f = await pool.query("SELECT * FROM friendships WHERE id = $1 AND (requester_id = $2 OR addressee_id = $2)", [id, me.id]);
    const row = f.rows[0];
    if (!row) return res.status(404).json({ error: "Not found." });
    if (action === "accept") {
      if (row.addressee_id !== me.id || row.status !== "pending") return res.status(400).json({ error: "Cannot accept that." });
      await pool.query("UPDATE friendships SET status = 'accepted' WHERE id = $1", [id]);
    } else if (action === "decline" || action === "cancel" || action === "remove") {
      await pool.query("DELETE FROM friendships WHERE id = $1", [id]);
    } else {
      return res.status(400).json({ error: "Bad request." });
    }
    res.json({ ok: true });
  } catch (e) {
    console.log("friend respond error", e.message);
    res.status(500).json({ error: "Try again in a moment." });
  }
});

async function areFriends(a, b) {
  const r = await pool.query(
    "SELECT 1 FROM friendships WHERE status = 'accepted' AND ((requester_id = $1 AND addressee_id = $2) OR (requester_id = $2 AND addressee_id = $1))",
    [a, b]
  );
  return r.rowCount > 0;
}

app.get("/api/dm/:friendId", async (req, res) => {
  const me = await needUser(req, res);
  if (!me) return;
  try {
    const friendId = Number(req.params.friendId);
    if (!Number.isInteger(friendId) || !(await areFriends(me.id, friendId))) return res.status(403).json({ error: "You can only message friends." });
    const r = await pool.query(
      "SELECT id, sender_id, body, created_at FROM direct_messages WHERE (sender_id = $1 AND receiver_id = $2) OR (sender_id = $2 AND receiver_id = $1) ORDER BY created_at DESC LIMIT 100",
      [me.id, friendId]
    );
    await pool.query("UPDATE direct_messages SET read_at = NOW() WHERE sender_id = $2 AND receiver_id = $1 AND read_at IS NULL", [me.id, friendId]);
    res.json({ messages: r.rows.reverse().map((m) => ({ id: m.id, mine: m.sender_id === me.id, body: m.body, at: m.created_at })) });
  } catch (e) {
    console.log("dm read error", e.message);
    res.status(500).json({ error: "Try again in a moment." });
  }
});

app.post("/api/dm/:friendId", async (req, res) => {
  const me = await needUser(req, res);
  if (!me) return;
  try {
    const friendId = Number(req.params.friendId);
    const body = String((req.body && req.body.body) || "").trim().slice(0, 1000);
    if (!body) return res.status(400).json({ error: "Type a message first." });
    if (!Number.isInteger(friendId) || !(await areFriends(me.id, friendId))) return res.status(403).json({ error: "You can only message friends." });
    const r = await pool.query("INSERT INTO direct_messages (sender_id, receiver_id, body) VALUES ($1, $2, $3) RETURNING id, created_at", [me.id, friendId, body]);
    wss.clients.forEach((c) => {
      if (c.user && c.user.id === friendId && c.readyState === 1) c.send(JSON.stringify({ type: "dm", fromId: me.id, fromName: me.username, body, id: r.rows[0].id, at: r.rows[0].created_at }));
    });
    res.json({ ok: true, id: r.rows[0].id, at: r.rows[0].created_at });
  } catch (e) {
    console.log("dm send error", e.message);
    res.status(500).json({ error: "Try again in a moment." });
  }
});
async function inGroup(groupId, userId) {
  const r = await pool.query("SELECT 1 FROM group_chat_members WHERE group_id = $1 AND user_id = $2", [groupId, userId]);
  return r.rowCount > 0;
}

app.get("/api/groups", async (req, res) => {
  const me = await needUser(req, res);
  if (!me) return;
  try {
    const r = await pool.query(
      "SELECT g.id, g.name, g.owner_id FROM group_chats g JOIN group_chat_members m ON m.group_id = g.id WHERE m.user_id = $1 ORDER BY g.created_at DESC",
      [me.id]
    );
    res.json({ groups: r.rows.map((g) => ({ id: g.id, name: g.name, mine: g.owner_id === me.id })) });
  } catch (e) {
    console.log("groups list error", e.message);
    res.status(500).json({ error: "Try again in a moment." });
  }
});

app.post("/api/groups", async (req, res) => {
  const me = await needUser(req, res);
  if (!me) return;
  try {
    const name = String((req.body && req.body.name) || "").trim().slice(0, 30);
    if (!name) return res.status(400).json({ error: "Give your group a name." });
    const count = await pool.query("SELECT COUNT(*) FROM group_chats WHERE owner_id = $1", [me.id]);
    if (Number(count.rows[0].count) >= 10) return res.status(400).json({ error: "You can own up to 10 groups." });
    const g = await pool.query("INSERT INTO group_chats (owner_id, name) VALUES ($1, $2) RETURNING id, name", [me.id, name]);
    await pool.query("INSERT INTO group_chat_members (group_id, user_id) VALUES ($1, $2)", [g.rows[0].id, me.id]);
    res.json({ ok: true, group: { id: g.rows[0].id, name: g.rows[0].name, mine: true } });
  } catch (e) {
    console.log("group create error", e.message);
    res.status(500).json({ error: "Try again in a moment." });
  }
});

app.post("/api/groups/:id/add", async (req, res) => {
  const me = await needUser(req, res);
  if (!me) return;
  try {
    const groupId = Number(req.params.id);
    const friendId = Number(req.body && req.body.friendId);
    if (!Number.isInteger(groupId) || !Number.isInteger(friendId)) return res.status(400).json({ error: "Bad request." });
    const own = await pool.query("SELECT 1 FROM group_chats WHERE id = $1 AND owner_id = $2", [groupId, me.id]);
    if (!own.rowCount) return res.status(403).json({ error: "Only the group owner can add people." });
    if (!(await areFriends(me.id, friendId))) return res.status(403).json({ error: "You can only add friends." });
    await pool.query("INSERT INTO group_chat_members (group_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING", [groupId, friendId]);
    wss.clients.forEach((c) => {
      if (c.user && c.user.id === friendId && c.readyState === 1) c.send(JSON.stringify({ type: "groupadded", fromName: me.username, groupId }));
    });
    res.json({ ok: true });
  } catch (e) {
    console.log("group add error", e.message);
    res.status(500).json({ error: "Try again in a moment." });
  }
});

app.get("/api/groups/:id/messages", async (req, res) => {
  const me = await needUser(req, res);
  if (!me) return;
  try {
    const groupId = Number(req.params.id);
    if (!Number.isInteger(groupId) || !(await inGroup(groupId, me.id))) return res.status(403).json({ error: "You are not in that group." });
    const r = await pool.query(
      "SELECT gm.id, gm.sender_id, gm.body, gm.created_at, u.username FROM group_messages gm JOIN users u ON u.id = gm.sender_id WHERE gm.group_id = $1 ORDER BY gm.created_at DESC LIMIT 100",
      [groupId]
    );
    res.json({ messages: r.rows.reverse().map((m) => ({ id: m.id, mine: m.sender_id === me.id, name: m.username, body: m.body, at: m.created_at })) });
  } catch (e) {
    console.log("group read error", e.message);
    res.status(500).json({ error: "Try again in a moment." });
  }
});

app.post("/api/groups/:id/messages", async (req, res) => {
  const me = await needUser(req, res);
  if (!me) return;
  try {
    const groupId = Number(req.params.id);
    const body = String((req.body && req.body.body) || "").trim().slice(0, 1000);
    if (!body) return res.status(400).json({ error: "Type a message first." });
    if (!Number.isInteger(groupId) || !(await inGroup(groupId, me.id))) return res.status(403).json({ error: "You are not in that group." });
    const r = await pool.query("INSERT INTO group_messages (group_id, sender_id, body) VALUES ($1, $2, $3) RETURNING id, created_at", [groupId, me.id, body]);
    const members = await pool.query("SELECT user_id FROM group_chat_members WHERE group_id = $1", [groupId]);
    const ids = new Set(members.rows.map((x) => x.user_id));
    wss.clients.forEach((c) => {
      if (c.user && c.user.id !== me.id && ids.has(c.user.id) && c.readyState === 1) c.send(JSON.stringify({ type: "groupmsg", groupId, fromName: me.username, body, id: r.rows[0].id }));
    });
    res.json({ ok: true, id: r.rows[0].id });
  } catch (e) {
    console.log("group send error", e.message);
    res.status(500).json({ error: "Try again in a moment." });
  }
});

app.post("/api/groups/:id/leave", async (req, res) => {
  const me = await needUser(req, res);
  if (!me) return;
  try {
    const groupId = Number(req.params.id);
    if (!Number.isInteger(groupId)) return res.status(400).json({ error: "Bad request." });
    await pool.query("DELETE FROM group_chat_members WHERE group_id = $1 AND user_id = $2", [groupId, me.id]);
    res.json({ ok: true });
  } catch (e) {
    console.log("group leave error", e.message);
    res.status(500).json({ error: "Try again in a moment." });
  }
});

app.get("/api/rooms", async (req, res) => {
  const me = await needUser(req, res);
  if (!me) return;
  try {
    const r = await pool.query(
      "SELECT cr.id, cr.name, cr.owner_id FROM custom_rooms cr JOIN custom_room_members m ON m.room_id = cr.id WHERE m.user_id = $1 ORDER BY cr.created_at DESC",
      [me.id]
    );
    res.json({ rooms: r.rows.map((x) => ({ id: x.id, key: "c" + x.id, name: x.name, mine: x.owner_id === me.id })) });
  } catch (e) {
    console.log("rooms list error", e.message);
    res.status(500).json({ error: "Try again in a moment." });
  }
});

app.post("/api/rooms", async (req, res) => {
  const me = await needUser(req, res);
  if (!me) return;
  try {
    const name = String((req.body && req.body.name) || "").trim().slice(0, 30);
    if (!name) return res.status(400).json({ error: "Give your room a name." });
    const count = await pool.query("SELECT COUNT(*) FROM custom_rooms WHERE owner_id = $1", [me.id]);
    if (Number(count.rows[0].count) >= 10) return res.status(400).json({ error: "You can have up to 10 rooms." });
    const r = await pool.query("INSERT INTO custom_rooms (owner_id, name) VALUES ($1, $2) RETURNING id, name", [me.id, name]);
    await pool.query("INSERT INTO custom_room_members (room_id, user_id) VALUES ($1, $2)", [r.rows[0].id, me.id]);
    res.json({ ok: true, room: { id: r.rows[0].id, key: "c" + r.rows[0].id, name: r.rows[0].name, mine: true } });
  } catch (e) {
    console.log("room create error", e.message);
    res.status(500).json({ error: "Try again in a moment." });
  }
});

app.post("/api/rooms/:id/invite", async (req, res) => {
  const me = await needUser(req, res);
  if (!me) return;
  try {
    const roomId = Number(req.params.id);
    const friendId = Number(req.body && req.body.friendId);
    if (!Number.isInteger(roomId) || !Number.isInteger(friendId)) return res.status(400).json({ error: "Bad request." });
    const own = await pool.query("SELECT 1 FROM custom_rooms WHERE id = $1 AND owner_id = $2", [roomId, me.id]);
    if (!own.rowCount) return res.status(403).json({ error: "Only the room owner can invite." });
    if (!(await areFriends(me.id, friendId))) return res.status(403).json({ error: "You can only invite friends." });
    await pool.query("INSERT INTO custom_room_members (room_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING", [roomId, friendId]);
    wss.clients.forEach((c) => {
      if (c.user && c.user.id === friendId && c.readyState === 1) c.send(JSON.stringify({ type: "roominvite", fromName: me.username, roomId }));
    });
    res.json({ ok: true });
  } catch (e) {
    console.log("room invite error", e.message);
    res.status(500).json({ error: "Try again in a moment." });
  }
});

app.delete("/api/rooms/:id", async (req, res) => {
  const me = await needUser(req, res);
  if (!me) return;
  try {
    const roomId = Number(req.params.id);
    if (!Number.isInteger(roomId)) return res.status(400).json({ error: "Bad request." });
    await pool.query("DELETE FROM custom_rooms WHERE id = $1 AND owner_id = $2", [roomId, me.id]);
    res.json({ ok: true });
  } catch (e) {
    console.log("room delete error", e.message);
    res.status(500).json({ error: "Try again in a moment." });
  }
});
const VALID_ROOMS = ["room1", "room2", "room3"];
const ALLOWED_EMOJIS = ["\u{1F44D}", "\u2764\uFE0F", "\u{1F602}", "\u{1F389}", "\u{1F62E}", "\u{1F44F}", "\u{1F525}", "\u{1F384}"];
const MAX_HISTORY = 40;

// ---- saved call settings (bans, mods, Room 3 password) ----
const DATA_FILE = "data.json";
let saved = { room3Code: DEFAULT_ROOM3, banned: [], banLog: [], hunterTokens: [], mods: [] };
try { saved = Object.assign(saved, JSON.parse(fs.readFileSync(DATA_FILE, "utf8"))); } catch (e) {}
if (!Array.isArray(saved.mods)) saved.mods = [];
function saveData() {
  try { fs.writeFileSync(DATA_FILE, JSON.stringify(saved)); } catch (e) { console.log("Could not save data.json"); }
}
function findMod(name) {
  const n = String(name || "").trim().toLowerCase();
  return saved.mods.find((m) => m.name.toLowerCase() === n) || null;
}

const rooms = {};
const history = { room1: [], room2: [], room3: [] };
const typers = { room1: new Map(), room2: new Map(), room3: new Map() };
const newLocks = () => ({ mute: false, cam: false, share: false, chat: false });
const roomLocks = { room1: newLocks(), room2: newLocks(), room3: newLocks() };
const roomStart = { room1: null, room2: null, room3: null };
const polls = { room1: null, room2: null, room3: null };
const watchers = new Set();
let nextId = 1;
let nextMsgId = 1;

// custom rooms get their own space the first time someone joins
function ensureRoomState(key) {
  if (!history[key]) history[key] = [];
  if (!typers[key]) typers[key] = new Map();
  if (!roomLocks[key]) roomLocks[key] = newLocks();
  if (!(key in roomStart)) roomStart[key] = null;
  if (!(key in polls)) polls[key] = null;
}

function send(ws, obj) {
  if (ws.readyState === 1) ws.send(JSON.stringify(obj));
}
function roomMembers(room) {
  return rooms[room] ? [...rooms[room].values()] : [];
}
function roomSummary() {
  const out = {};
  VALID_ROOMS.forEach((r) => {
    out[r] = roomMembers(r).filter((p) => !p.chatOnly).map((p) => p.name);
  });
  return out;
}
function broadcastRooms() {
  const summary = roomSummary();
  watchers.forEach((w) => send(w, { type: "rooms", rooms: summary }));
}
function broadcastTyping(room) {
  roomMembers(room).forEach((p) => {
    const others = [...typers[room].entries()].filter(([id]) => id !== p.id).map(([, n]) => n);
    send(p, { type: "typing", names: others });
  });
}
function pollFor(room, ws) {
  const p = polls[room];
  if (!p) return null;
  const counts = p.options.map(() => 0);
  p.votes.forEach((opt) => { counts[opt]++; });
  return { question: p.question, options: p.options, counts, myVote: p.votes.has(ws.id) ? p.votes.get(ws.id) : null };
}
function broadcastPoll(room) {
  roomMembers(room).forEach((p) => send(p, { type: "poll", poll: pollFor(room, p) }));
}
function sendBansToHosts(room) {
  roomMembers(room).filter((p) => p.isFullHost).forEach((h) => {
    send(h, { type: "bans", banned: saved.banned, log: saved.banLog.slice(-30) });
  });
}

function removeFromRoom(ws) {
  watchers.delete(ws);
  if (ws.room && rooms[ws.room] && rooms[ws.room].has(ws.id)) {
    const room = ws.room;
    rooms[room].delete(ws.id);
    typers[room].delete(ws.id);
    if (polls[room]) { polls[room].votes.delete(ws.id); broadcastPoll(room); }
    for (const p of rooms[room].values()) {
      if (!ws.chatOnly) send(p, { type: "left", id: ws.id });
    }
    if (ws.isHost && !roomMembers(room).some((p) => p.isHost)) {
      roomLocks[room] = newLocks();
      for (const p of roomMembers(room)) send(p, { type: "locks", locks: roomLocks[room] });
    }
    if (roomMembers(room).length === 0) { roomStart[room] = null; polls[room] = null; }
    broadcastTyping(room);
    broadcastRooms();
  }
}

wss.on("connection", (ws, req) => {
  ws.id = String(nextId++);
  ws.room = null;
  ws.chatOnly = false;
  ws.isHost = false;
  ws.isFullHost = false;
  ws.deviceId = "";
  ws.camOff = true;
  ws.micOff = true;
  ws.color = "";
  ws.user = null;
  ws.forced = { mute: false, cam: false, share: false, chat: false };
  ws.isAlive = true;
  ws.on("pong", () => { ws.isAlive = true; });

  // work out who this connection belongs to from the login cookie
  const userReady = userFromRequest(req).then((u) => { ws.user = u; }).catch(() => { ws.user = null; });

  ws.on("message", async (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    await userReady;

    if (msg.type === "watchrooms") {
      watchers.add(ws);
      send(ws, { type: "rooms", rooms: roomSummary() });
      return;
    }

    if (msg.type === "checkmod") {
      send(ws, { type: "modcheck", modded: !!findMod(String(msg.name || "").slice(0, 30)) });
      return;
    }

    if (msg.type === "join") {
      if (ws.room) return;
      if (!ws.user) {
        send(ws, { type: "error", message: "Please log in first." });
        return;
      }
      let roomOk = VALID_ROOMS.includes(msg.room);
      if (!roomOk && /^c\d+$/.test(String(msg.room))) {
        const memberCheck = await pool.query("SELECT 1 FROM custom_room_members WHERE room_id = $1 AND user_id = $2", [Number(String(msg.room).slice(1)), ws.user.id]);
        if (memberCheck.rowCount) { roomOk = true; ensureRoomState(msg.room); }
      }
      if (!roomOk) {
        send(ws, { type: "error", message: "You are not invited to that room." });
        return;
      }
      const deviceId = String(msg.deviceId || "").slice(0, 80);
      if (deviceId && saved.banned.some((b) => b.deviceId === deviceId)) {
        send(ws, { type: "error", message: "You have been banned from Ping Pal." });
        return;
      }
      if (msg.room === "room3" && msg.code !== saved.room3Code) {
        send(ws, { type: "error", message: "Wrong code for Room 3." });
        return;
      }

      // the name in calls is always the account name, so nobody can pretend to be someone else
      const joinName = ws.user.username;
      let newToken = null;
      let newModToken = null;
      let isFullHost = false;
      let isMod = false;

      if (joinName.toLowerCase() === "hunter") {
        const tokenOk = typeof msg.hunterToken === "string" && msg.hunterToken && saved.hunterTokens.includes(msg.hunterToken);
        const codeOk = !!HUNTER_CODE && msg.hunterCode === HUNTER_CODE;
        if (!tokenOk && !codeOk) {
          send(ws, { type: "error", message: "Wrong code for the name Hunter.", clearToken: !!msg.hunterToken });
          return;
        }
        if (codeOk && !tokenOk) {
          newToken = crypto.randomBytes(24).toString("hex");
          saved.hunterTokens.push(newToken);
          if (saved.hunterTokens.length > 20) saved.hunterTokens.shift();
          saveData();
        }
        isFullHost = true;
      } else {
        const mod = findMod(joinName);
        if (mod) {
          const tokenOk = typeof msg.modToken === "string" && msg.modToken && mod.tokens.includes(msg.modToken);
          const typed = String(msg.modCode || "").trim().slice(0, 40);
          if (!mod.code) {
            if (!typed) {
              send(ws, { type: "error", message: "You were made a mod. Type the code you want to use for this name, then join again.", needModCode: true });
              return;
            }
            mod.code = typed;
            newModToken = crypto.randomBytes(24).toString("hex");
            mod.tokens.push(newModToken);
            saveData();
          } else if (!tokenOk) {
            if (!typed || typed !== mod.code) {
              send(ws, { type: "error", message: typed ? "Wrong code for this name." : "This name needs its code.", needModCode: true, clearModToken: !!msg.modToken });
              return;
            }
            newModToken = crypto.randomBytes(24).toString("hex");
            mod.tokens.push(newModToken);
            if (mod.tokens.length > 10) mod.tokens.shift();
            saveData();
          }
          isMod = true;
        }
      }

      ws.room = msg.room;
      ws.chatOnly = !!msg.chatOnly;
      ws.name = joinName;
      ws.deviceId = deviceId;
      ws.isFullHost = isFullHost;
      ws.isHost = isFullHost || isMod;
      rooms[ws.room] = rooms[ws.room] || new Map();
      const room = rooms[ws.room];
      if (!roomStart[ws.room]) roomStart[ws.room] = Date.now();

      const others = ws.chatOnly ? [] : [...room.values()].filter((p) => !p.chatOnly).map((p) => ({ id: p.id, name: p.name, userId: p.user ? p.user.id : null, camOff: p.camOff, micOff: p.micOff, color: p.color }));
      send(ws, { type: "joined", id: ws.id, peers: others, history: history[ws.room], host: ws.isHost, fullHost: ws.isFullHost, locks: roomLocks[ws.room], startedAt: roomStart[ws.room], poll: pollFor(ws.room, ws) });
      room.set(ws.id, ws);
      if (newToken) send(ws, { type: "hunterToken", token: newToken });
      if (newModToken) send(ws, { type: "modToken", token: newModToken });
      if (ws.isFullHost) sendBansToHosts(ws.room);

      if (!ws.chatOnly) {
        for (const p of room.values()) {
          if (p.id !== ws.id) send(p, { type: "peerjoined", id: ws.id, name: ws.name, userId: ws.user ? ws.user.id : null });
        }
      }
      broadcastRooms();
    }

    if (msg.type === "chat" && ws.room) {
      if (!ws.isHost && (ws.forced.chat || roomLocks[ws.room].chat)) return;
      const text = String(msg.text || "").trim().slice(0, 500);
      let image = null;
      if (typeof msg.image === "string" && /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+\/=]+$/.test(msg.image) && msg.image.length < 3 * 1024 * 1024) image = msg.image;
      if (!text && !image) return;
      const entry = { type: "chat", msgId: nextMsgId++, name: ws.name, text, image, reacts: [], color: ws.color || "" };
      history[ws.room].push(entry);
      if (history[ws.room].length > MAX_HISTORY) history[ws.room].shift();
      typers[ws.room].delete(ws.id);
      for (const p of roomMembers(ws.room)) send(p, { ...entry, fromId: ws.id });
      broadcastTyping(ws.room);
    }

    if (msg.type === "msgreact" && ws.room) {
      if (!ALLOWED_EMOJIS.includes(msg.emoji)) return;
      const entry = history[ws.room].find((m) => m.msgId === msg.msgId);
      if (!entry) return;
      let r = entry.reacts.find((x) => x.emoji === msg.emoji);
      if (!r) { r = { emoji: msg.emoji, count: 0 }; entry.reacts.push(r); }
      r.count++;
      for (const p of roomMembers(ws.room)) send(p, { type: "msgreact", msgId: msg.msgId, emoji: msg.emoji, count: r.count });
    }

    if (msg.type === "typing" && ws.room) {
      if (msg.on && !ws.isHost && (ws.forced.chat || roomLocks[ws.room].chat)) return;
      if (msg.on) typers[ws.room].set(ws.id, ws.name);
      else typers[ws.room].delete(ws.id);
      broadcastTyping(ws.room);
    }

    if (msg.type === "camstate" && ws.room && !ws.chatOnly) {
      ws.camOff = !!msg.off;
      for (const p of roomMembers(ws.room)) {
        if (p.id !== ws.id) send(p, { type: "camstate", id: ws.id, off: !!msg.off });
      }
    }

    if (msg.type === "setcolor" && ws.room && !ws.chatOnly) {
      let c = String(msg.color || "").slice(0, 10);
      if (c === "gold") { if (!ws.isHost) return; }
      else if (!/^#[0-9a-fA-F]{6}$/.test(c)) return;
      ws.color = c;
      for (const p of roomMembers(ws.room)) {
        if (p.id !== ws.id) send(p, { type: "setcolor", id: ws.id, color: c });
      }
    }

    if (msg.type === "micstate" && ws.room && !ws.chatOnly) {
      ws.micOff = !!msg.off;
      for (const p of roomMembers(ws.room)) {
        if (p.id !== ws.id) send(p, { type: "micstate", id: ws.id, off: !!msg.off });
      }
    }

    if (msg.type === "speaking" && ws.room && !ws.chatOnly) {
      for (const p of roomMembers(ws.room)) {
        if (p.id !== ws.id) send(p, { type: "speaking", id: ws.id, on: !!msg.on });
      }
    }

    if (msg.type === "react" && ws.room && !ws.chatOnly) {
      if (!ALLOWED_EMOJIS.includes(msg.emoji)) return;
      for (const p of roomMembers(ws.room)) send(p, { type: "react", emoji: msg.emoji, fromId: ws.id });
    }

    if (msg.type === "pollvote" && ws.room && polls[ws.room]) {
      const p = polls[ws.room];
      const opt = Number(msg.option);
      if (!Number.isInteger(opt) || opt < 0 || opt >= p.options.length) return;
      p.votes.set(ws.id, opt);
      broadcastPoll(ws.room);
    }
    // ---- host powers: Hunter (full host) and mods ----
    if (msg.type === "hostkick" && ws.room && ws.isHost) {
      const target = rooms[ws.room] && rooms[ws.room].get(String(msg.target));
      if (target && target.id !== ws.id && !target.isFullHost) {
        send(target, { type: "kicked" });
        setTimeout(() => { removeFromRoom(target); target.terminate(); }, 300);
      }
    }

    if (msg.type === "hostban" && ws.room && ws.isFullHost) {
      const target = rooms[ws.room] && rooms[ws.room].get(String(msg.target));
      if (target && target.id !== ws.id) {
        if (target.deviceId && !saved.banned.some((b) => b.deviceId === target.deviceId)) {
          saved.banned.push({ deviceId: target.deviceId, name: target.name });
        }
        saved.banLog.push({ action: "Banned", name: target.name, at: Date.now() });
        if (saved.banLog.length > 100) saved.banLog.shift();
        saveData();
        audit(ws.name, "ban", target.name);
        send(target, { type: "banned" });
        setTimeout(() => { removeFromRoom(target); target.terminate(); }, 300);
        VALID_ROOMS.forEach(sendBansToHosts);
      }
    }

    if (msg.type === "hostunban" && ws.room && ws.isFullHost) {
      const idx = saved.banned.findIndex((b) => b.deviceId === msg.deviceId);
      if (idx !== -1) {
        const gone = saved.banned.splice(idx, 1)[0];
        saved.banLog.push({ action: "Unbanned", name: gone.name, at: Date.now() });
        if (saved.banLog.length > 100) saved.banLog.shift();
        saveData();
        audit(ws.name, "unban", gone.name);
        VALID_ROOMS.forEach(sendBansToHosts);
      }
    }

    if (msg.type === "hostroomcode" && ws.room && ws.isFullHost) {
      const code = String(msg.code || "").trim().slice(0, 30);
      if (!code) return;
      saved.room3Code = code;
      saveData();
      audit(ws.name, "room3 password changed", "");
    }

    if (msg.type === "hostmod" && ws.room && ws.isFullHost) {
      const name = String(msg.name || "").trim().slice(0, 30);
      if (!name || name.toLowerCase() === "hunter") return;
      if (!findMod(name)) {
        saved.mods.push({ name, code: "", tokens: [] });
        saveData();
        audit(ws.name, "mod added", name);
      }
      send(ws, { type: "modnotice", text: name + " is now a mod. They will set their own code the next time they join." });
    }

    if (msg.type === "hostunmod" && ws.room && ws.isFullHost) {
      const name = String(msg.name || "").trim().toLowerCase();
      const idx = saved.mods.findIndex((m) => m.name.toLowerCase() === name);
      if (idx !== -1) {
        const gone = saved.mods.splice(idx, 1)[0];
        saveData();
        audit(ws.name, "mod removed", gone.name);
        VALID_ROOMS.forEach((r) => roomMembers(r).forEach((p) => {
          if (p.name && p.name.toLowerCase() === gone.name.toLowerCase() && !p.isFullHost) {
            send(p, { type: "kicked" });
            setTimeout(() => { removeFromRoom(p); p.terminate(); }, 300);
          }
        }));
        send(ws, { type: "modnotice", text: gone.name + " is no longer a mod." });
      } else {
        send(ws, { type: "modnotice", text: "No mod with that name." });
      }
    }

    if (msg.type === "hostforce" && ws.room && ws.isHost) {
      if (!["mute", "cam", "share", "chat"].includes(msg.action)) return;
      const target = rooms[ws.room] && rooms[ws.room].get(String(msg.target));
      if (target && target.id !== ws.id && !target.isFullHost) {
        target.forced[msg.action] = !!msg.on;
        send(target, { type: "force", action: msg.action, on: !!msg.on });
      }
    }

    if (msg.type === "hostlock" && ws.room && ws.isHost) {
      if (!["mute", "cam", "share", "chat"].includes(msg.key)) return;
      roomLocks[ws.room][msg.key] = !!msg.on;
      for (const p of roomMembers(ws.room)) send(p, { type: "locks", locks: roomLocks[ws.room] });
    }

    if (msg.type === "hostsanta" && ws.room && ws.isHost) {
      const pool2 = roomMembers(ws.room).filter((p) => !p.chatOnly);
      if (!pool2.length) return;
      const pick = pool2[Math.floor(Math.random() * pool2.length)];
      for (const p of roomMembers(ws.room)) send(p, { type: "santa", name: pick.name });
    }

    if (msg.type === "hostannounce" && ws.room && ws.isHost) {
      const text = String(msg.text || "").trim().slice(0, 200);
      if (!text) return;
      for (const p of roomMembers(ws.room)) send(p, { type: "announce", text });
    }

    if (msg.type === "hostpoll" && ws.room && ws.isHost) {
      const question = String(msg.question || "").trim().slice(0, 120);
      const options = Array.isArray(msg.options) ? msg.options.map((o) => String(o).trim().slice(0, 40)).filter(Boolean).slice(0, 6) : [];
      if (!question || options.length < 2) return;
      polls[ws.room] = { question, options, votes: new Map() };
      broadcastPoll(ws.room);
    }

    if (msg.type === "hostpollclose" && ws.room && ws.isHost) {
      polls[ws.room] = null;
      broadcastPoll(ws.room);
    }

    if (["offer", "answer", "ice"].includes(msg.type) && ws.room) {
      const target = rooms[ws.room] && rooms[ws.room].get(msg.to);
      if (target) send(target, { ...msg, from: ws.id, name: ws.name });
    }
  });

  ws.on("close", () => removeFromRoom(ws));
  ws.on("error", () => removeFromRoom(ws));
});

setInterval(() => {
  wss.clients.forEach((ws) => {
    if (!ws.isAlive) { removeFromRoom(ws); return ws.terminate(); }
    ws.isAlive = false;
    ws.ping();
  });
}, 30000);
const PAGE = String.raw`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <​title>Ping-Pal<​/title>
  <style>
    :root { --bg: #120f2b; --text: #fff; --panel: #1b1740; --panel2: #2d2766; --border: #3a3380; --input-bg: #fff; --input-text: #111; --accent: #7a5cff; --accent2: #4a90ff; }
    body.light { --bg: #eeeaff; --text: #1a1440; --panel: #ffffff; --panel2: #e3dcff; --border: #cdc4f5; --input-bg: #fff; --input-text: #111; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, sans-serif; background: var(--bg); color: var(--text); height: 100vh; overflow: hidden; }

    .logoImg { display: block; width: auto; height: auto; max-width: 220px; max-height: 120px; object-fit: contain; border-radius: 0; box-shadow: none; background: none; }

    #welcome, #authBox { position: fixed; inset: 0; z-index: 50; display: none; align-items: center; justify-content: center; flex-direction: column; gap: 16px; padding: 20px; background: radial-gradient(circle at 30% 20%, #4a2fb8 0%, #1b1a5c 45%, #0d0b24 100%); color: #fff; overflow-y: auto; }
    #welcome h1 { margin: 0; font-size: 34px; }
    #welcome p { margin: 0; opacity: .8; max-width: 340px; text-align: center; line-height: 1.5; }
    .bigBtn { width: 270px; padding: 14px 18px; border: none; border-radius: 30px; font-size: 17px; font-weight: bold; cursor: pointer; color: #fff; background: linear-gradient(135deg, #4a90ff, #7a5cff); transition: transform .15s, filter .15s; }
    .bigBtn:hover { transform: translateY(-2px); filter: brightness(1.1); }
    .bigBtn.alt { background: #2d2766; }
    .authCard { width: 100%; max-width: 340px; display: flex; flex-direction: column; gap: 10px; background: #1b1740; padding: 24px; border-radius: 20px; box-shadow: 0 10px 40px rgba(0,0,0,.45); }
    .authCard h2 { margin: 0 0 4px; text-align: center; }
    .authCard label { font-size: 13px; opacity: .8; }
    .authCard input { width: 100%; padding: 12px; border-radius: 10px; border: none; font-size: 16px; background: #fff; color: #111; }
    .pwRow { position: relative; }
    .pwRow button { position: absolute; right: 6px; top: 6px; border: none; border-radius: 8px; padding: 6px 10px; background: #2d2766; color: #fff; cursor: pointer; font-size: 13px; }
    .hint { font-size: 13px; min-height: 18px; }
    .hint.good { color: #3bff6a; }
    .hint.bad { color: #ff9b9b; }
    .linkBtn { background: none; border: none; color: #9db4ff; cursor: pointer; font-size: 14px; text-decoration: underline; }
    #authError { color: #ff9b9b; min-height: 20px; text-align: center; font-size: 14px; }

    #accountBar { position: fixed; top: 12px; right: 12px; z-index: 25; display: none; align-items: center; gap: 8px; background: var(--panel2); padding: 6px 8px 6px 14px; border-radius: 24px; font-size: 14px; }
    #accountBar button { border: none; border-radius: 16px; padding: 6px 12px; background: #d9435a; color: #fff; cursor: pointer; font-size: 13px; }

    #friendsPanel { display: none; position: fixed; top: 0; left: 0; bottom: 0; width: 280px; z-index: 60; background: var(--panel); color: var(--text); border-right: 1px solid var(--border); flex-direction: column; }
    body.inApp #join, body.inApp #accountBar { margin-left: 280px; }
    body.inApp #join { width: calc(100% - 280px); }
    body.inApp #themeBtn, body.inApp #timer { left: 292px; }
    #sidebarToggle { display: none; position: fixed; bottom: 14px; left: 14px; z-index: 90; border: none; border-radius: 24px; padding: 10px 16px; background: var(--accent); color: #fff; cursor: pointer; font-size: 14px; }
    @media (max-width: 700px) { #friendsPanel { width: 100%; z-index: 80; } body.inApp.sidebarClosed #friendsPanel { display: none; } body.inApp #join, body.inApp #accountBar { margin-left: 0; width: 100%; } #sidebarToggle { display: block !important; } }
    #friendsPanel .fpHead { display: flex; align-items: center; justify-content: space-between; padding: 12px 14px; border-bottom: 1px solid var(--border); font-weight: bold; }
    #friendsPanel .fpBody { flex: 1; overflow-y: auto; padding: 12px 14px; display: flex; flex-direction: column; gap: 10px; }
    #friendsPanel h4 { margin: 8px 0 2px; font-size: 13px; opacity: .8; }
    #friendsPanel .addRow, #friendsPanel .newRoomRow { display: flex; gap: 6px; }
    #friendsPanel .addRow input, #friendsPanel .newRoomRow input { flex: 1; min-width: 0; padding: 10px; border-radius: 8px; border: none; font-size: 15px; background: var(--input-bg); color: var(--input-text); }
    #friendsPanel button.small { border: none; border-radius: 8px; padding: 8px 12px; background: var(--accent); color: #fff; cursor: pointer; font-size: 13px; }
    #friendsPanel button.small.red { background: #d9435a; }
    #friendsPanel button.small.grey { background: var(--panel2); color: var(--text); }
    #friendsPanel .frow, #friendsPanel .roomRow { display: flex; align-items: center; justify-content: space-between; gap: 8px; background: var(--panel2); padding: 8px 10px; border-radius: 10px; }
    #friendsPanel .frow .who { display: flex; align-items: center; gap: 8px; min-width: 0; }
    #friendsPanel .name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    #friendsPanel .status { width: 10px; height: 10px; border-radius: 50%; background: #777; flex-shrink: 0; }
    #friendsPanel .status.on { background: #3bff6a; box-shadow: 0 0 6px #3bff6a; }
    #friendsPanel .btns { display: flex; gap: 4px; flex-shrink: 0; }
    #friendsMsg { font-size: 13px; min-height: 18px; }
    #dmView { display: none; flex-direction: column; flex: 1; min-height: 0; }
    #dmView .dmTop { display: flex; align-items: center; gap: 8px; padding: 10px 14px; border-bottom: 1px solid var(--border); }
    #dmMessages { flex: 1; overflow-y: auto; padding: 10px 14px; display: flex; flex-direction: column; gap: 6px; }
    .dmBubble { max-width: 80%; padding: 7px 11px; border-radius: 14px; word-wrap: break-word; background: var(--panel2); align-self: flex-start; }
    .dmBubble.mine { background: var(--accent); color: #fff; align-self: flex-end; }
    #dmForm { display: flex; gap: 6px; padding: 10px 14px; border-top: 1px solid var(--border); }
    #dmInput { flex: 1; min-width: 0; padding: 10px; border-radius: 8px; border: none; font-size: 15px; background: var(--input-bg); color: var(--input-text); }
    #dmForm button { border: none; border-radius: 8px; padding: 10px 14px; background: var(--accent); color: #fff; cursor: pointer; }

    #themeBtn { position: fixed; top: 52px; left: 12px; z-index: 20; padding: 8px 14px; border: none; border-radius: 20px; background: var(--panel2); color: var(--text); cursor: pointer; font-size: 14px; }
    #timer { position: fixed; top: 14px; left: 12px; z-index: 20; padding: 6px 14px; border-radius: 20px; background: var(--panel2); color: var(--text); font-size: 14px; font-variant-numeric: tabular-nums; display: none; }
    #join { position: relative; height: 100%; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 14px; overflow: hidden; background: linear-gradient(to bottom, #0b0626 0%, #1f1659 55%, #3b3a8f 100%); color: #fff; }
    body.light #join { background: linear-gradient(to bottom, #8fb4e8 0%, #c5daf5 55%, #e8f0fb 100%); color: #14161f; }
    #join > .box { position: relative; z-index: 3; display: flex; flex-direction: column; align-items: center; gap: 12px; padding: 26px 34px; background: rgba(10, 16, 40, 0.72); border-radius: 18px; border: 3px solid transparent; animation: boxGlow 4s linear infinite; backdrop-filter: blur(4px); color: #fff; }
    body.light #join > .box { background: rgba(255, 255, 255, 0.78); color: #14161f; }
    #join h1 { margin: 0; text-shadow: 0 0 14px rgba(255,255,255,.5); }
    body.light #join h1 { text-shadow: none; }
    #join input[type=text], #join input:not([type]), #join select, #join .btn { font-size: 18px; padding: 12px 18px; border-radius: 10px; border: none; width: 270px; }
    #join .btn { background: #7a5cff; color: #fff; cursor: pointer; }
    #join .btn:hover { background: #9378ff; }
    #join .btn.alt { background: #4a6bff; }
    #join label.remember { font-size: 15px; display: flex; gap: 8px; align-items: center; }
    #error { color: #ff9b9b; min-height: 20px; }
    body.light #error { color: #c0222f; }
    #roomList { font-size: 14px; opacity: .9; text-align: center; line-height: 1.5; }
    @keyframes boxGlow {
      0% { box-shadow: 0 0 18px #ff3b3b; border-color: #ff3b3b; }
      25% { box-shadow: 0 0 18px #ffd23b; border-color: #ffd23b; }
      50% { box-shadow: 0 0 18px #3bff6a; border-color: #3bff6a; }
      75% { box-shadow: 0 0 18px #3b9bff; border-color: #3b9bff; }
      100% { box-shadow: 0 0 18px #ff3b3b; border-color: #ff3b3b; }
    }
    .lights { position: absolute; left: 0; right: 0; top: 0; height: 46px; z-index: 4; display: flex; justify-content: space-around; align-items: flex-start; pointer-events: none; }
    .lights::before { content: ""; position: absolute; left: 0; right: 0; top: 6px; height: 3px; background: #0b3d1e; }
    .bulb { position: relative; width: 14px; height: 22px; margin-top: 8px; border-radius: 50% 50% 50% 50% / 40% 40% 60% 60%; animation: twinkle 1.6s ease-in-out infinite; }
    .bulb:nth-child(4n+1) { background: #ff3b3b; color: #ff3b3b; }
    .bulb:nth-child(4n+2) { background: #ffd23b; color: #ffd23b; animation-delay: .4s; }
    .bulb:nth-child(4n+3) { background: #3bff6a; color: #3bff6a; animation-delay: .8s; }
    .bulb:nth-child(4n+4) { background: #3b9bff; color: #3b9bff; animation-delay: 1.2s; }
    @keyframes twinkle { 0%, 100% { opacity: 1; box-shadow: 0 0 14px 4px currentColor; } 50% { opacity: .35; box-shadow: 0 0 4px 1px currentColor; } }
    .snow { position: absolute; inset: 0; z-index: 1; pointer-events: none; }
    .flake { position: absolute; top: -10px; background: #fff; border-radius: 50%; opacity: .85; animation: fall linear infinite; }
    @keyframes fall { to { transform: translateY(105vh) translateX(40px); } }
    .village { position: absolute; left: 0; right: 0; bottom: 0; height: 190px; z-index: 2; pointer-events: none; }
    .ground { position: absolute; left: 0; right: 0; bottom: 0; height: 46px; background: linear-gradient(to bottom, #f4f8ff, #cfdcf2); border-radius: 50% 50% 0 0 / 22px 22px 0 0; }
    .house { position: absolute; bottom: 30px; background: #3a2a3f; }
    .house::before { content: ""; position: absolute; left: -10px; right: -10px; top: -26px; height: 28px; background: #f4f8ff; clip-path: polygon(50% 0, 100% 100%, 0 100%); }
    .house .win { position: absolute; width: 16px; height: 16px; background: #ffcf5a; box-shadow: 0 0 14px 4px rgba(255, 207, 90, .75); animation: glow 3s ease-in-out infinite; }
    @keyframes glow { 0%, 100% { opacity: 1; } 50% { opacity: .65; } }
    .tree { position: absolute; bottom: 36px; width: 0; height: 0; border-left: 18px solid transparent; border-right: 18px solid transparent; border-bottom: 62px solid #0f4d2b; }
    .tree::after { content: ""; position: absolute; left: -6px; top: 62px; width: 12px; height: 12px; background: #4a2e1a; }
    #call { display: none; height: 100%; }
    #main { flex: 1; display: flex; flex-direction: column; min-width: 0; }
    #videos { flex: 1; display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 8px; padding: 8px; overflow: auto; }
    .tile { position: relative; background: #000; border-radius: 10px; overflow: hidden; min-height: 200px; }
    .tile video { width: 100%; height: 100%; object-fit: cover; transform: scaleX(-1); }
    .tile .avatar { display: none; position: absolute; inset: 0; align-items: center; justify-content: center; background: #1b1740; }
    .tile.camoff .avatar { display: flex; }
    .avatar div { width: 96px; height: 96px; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-size: 48px; font-weight: bold; color: #fff; }
    .tile span.label { position: absolute; left: 8px; bottom: 8px; background: rgba(0,0,0,.6); color: #fff; padding: 2px 8px; border-radius: 6px; font-size: 14px; z-index: 2; }
    .tile .micIcon { position: absolute; right: 8px; bottom: 8px; z-index: 2; font-size: 16px; background: rgba(0,0,0,.6); border-radius: 6px; padding: 2px 6px; display: none; }
    .tile.muted .micIcon { display: block; }
    .tile.speaking { outline: 3px solid #3bff6a; box-shadow: 0 0 16px #3bff6a; }
    .thumbWrap { position: relative; width: 64px; height: 48px; }
    .thumb { width: 100%; height: 100%; object-fit: cover; border-radius: 6px; cursor: pointer; }
    #bgPanel .thumbX { position: absolute; top: -6px; right: -6px; width: 18px; height: 18px; padding: 0; border-radius: 50%; background: #d9435a; color: #fff; font-size: 11px; line-height: 1; }
    .leavingBadge { display: none; position: absolute; top: 8px; left: 50%; transform: translateX(-50%); background: rgba(217, 67, 90, .92); color: #fff; padding: 4px 14px; border-radius: 14px; font-size: 14px; font-weight: bold; z-index: 3; }
    .tile.leaving .leavingBadge { display: block; }
    .tile.leaving video { opacity: .55; }
    .float { position: absolute; bottom: 40px; font-size: 44px; pointer-events: none; animation: floatUp 2.4s ease-out forwards; z-index: 10; }
    @keyframes floatUp { 0% { transform: translateY(0) scale(.6); opacity: 1; } 100% { transform: translateY(-190px) scale(1.4); opacity: 0; } }
    #controls { display: flex; gap: 10px; justify-content: center; padding: 10px; flex-wrap: wrap; position: relative; }
    #controls button { font-size: 16px; padding: 10px 18px; border: none; border-radius: 10px; background: var(--panel2); color: var(--text); cursor: pointer; }
    #controls .leave { background: #d9435a; color: #fff; }
    #emojiPicker { display: none; position: absolute; bottom: 62px; background: var(--panel); border: 1px solid var(--border); border-radius: 12px; padding: 8px; gap: 6px; box-shadow: 0 6px 20px rgba(0,0,0,.35); z-index: 15; }
    #emojiPicker button { font-size: 26px; padding: 6px 10px; background: transparent; }
    #chat { display: none; width: 320px; min-width: 0; flex-shrink: 0; overflow: hidden; flex-direction: column; background: var(--panel); border-left: 1px solid var(--border); }
    #chatTitle { position: relative; }
    .xBtn { position: absolute; top: 6px; left: 6px; width: 28px; height: 28px; border: none; border-radius: 50%; background: #d9435a; color: #fff; font-size: 16px; line-height: 1; cursor: pointer; z-index: 5; }
    #chatTitle .xBtn { top: 50%; transform: translateY(-50%); }
    #chatTitle .titleText { margin-left: 36px; }
    #hostPanel .xBtn { position: sticky; align-self: flex-start; flex-shrink: 0; }
    #chatTitle { padding: 12px; font-weight: bold; border-bottom: 1px solid var(--border); }
    #messages { flex: 1; overflow-y: auto; padding: 10px; display: flex; flex-direction: column; gap: 8px; }
    .msg { background: var(--panel2); padding: 6px 10px; border-radius: 8px; word-wrap: break-word; position: relative; }
    .msgReacts { margin-top: 4px; font-size: 14px; }
    .reactBtn { position: absolute; right: 6px; top: 4px; border: none; background: transparent; cursor: pointer; font-size: 14px; opacity: .5; }
    .reactBtn:hover { opacity: 1; }
    .miniPicker { display: none; flex-wrap: wrap; gap: 2px; margin-top: 6px; padding: 4px; background: var(--panel); border: 1px solid var(--border); border-radius: 10px; }
    .miniPicker button { border: none; background: transparent; cursor: pointer; font-size: 20px; padding: 2px 5px; border-radius: 6px; }
    .miniPicker button:hover { background: var(--panel2); }
    #typing { min-height: 18px; padding: 0 12px; font-size: 13px; opacity: .8; }
    #chatForm { display: flex; gap: 6px; padding: 10px; border-top: 1px solid var(--border); }
    #chatInput { flex: 1; min-width: 0; padding: 10px; border-radius: 8px; border: none; font-size: 15px; background: var(--input-bg); color: var(--input-text); }
    #picBtn { display: flex; align-items: center; padding: 0 10px; border-radius: 8px; background: var(--panel2); cursor: pointer; font-size: 18px; }
    .msg img { display: block; max-width: 100%; max-height: 220px; margin-top: 6px; border-radius: 8px; }
    #chatForm button { flex-shrink: 0; padding: 10px 14px; border: none; border-radius: 8px; background: var(--accent); color: #fff; cursor: pointer; }
    #toasts { position: fixed; top: 14px; right: 14px; z-index: 70; display: flex; flex-direction: column; gap: 8px; pointer-events: none; }
    .toast { background: var(--panel); color: var(--text); border: 1px solid var(--border); border-left: 5px solid #7a5cff; padding: 10px 14px; border-radius: 10px; max-width: 280px; box-shadow: 0 6px 20px rgba(0,0,0,.35); animation: toastIn .25s ease-out, toastOut .4s ease-in 3.6s forwards; }
    .toast b { display: block; font-size: 13px; margin-bottom: 2px; }
    @keyframes toastIn { from { transform: translateX(40px); opacity: 0; } to { transform: translateX(0); opacity: 1; } }
    @keyframes toastOut { to { opacity: 0; transform: translateY(-10px); } }
    #bgPanel { display: none; position: absolute; bottom: 62px; background: var(--panel); border: 1px solid var(--border); border-radius: 12px; padding: 10px; gap: 8px; flex-direction: column; box-shadow: 0 6px 20px rgba(0,0,0,.35); z-index: 15; min-width: 220px; max-width: 300px; }
    #bgPanel button, #bgPanel label { font-size: 14px; padding: 8px 12px; border: none; border-radius: 8px; background: var(--panel2); color: var(--text); cursor: pointer; text-align: center; }
    .addFriendTileBtn { position: absolute; top: 8px; left: 8px; z-index: 6; font-size: 12px; padding: 4px 9px; border: none; border-radius: 6px; background: rgba(91,108,255,.9); color: #fff; cursor: pointer; }
    .hostBar { position: absolute; top: 8px; right: 8px; display: none; gap: 4px; z-index: 6; }
    .hostBar button { font-size: 12px; padding: 4px 7px; border: none; border-radius: 6px; background: rgba(0,0,0,.65); color: #fff; cursor: pointer; }
    .hostBar button.on { background: #d9435a; }
    body.isHost .hostBar { display: flex; }
    body:not(.isFullHost) .hostBar button[data-action="ban"] { display: none; }
    #hostPanel { display: none; position: absolute; bottom: 62px; right: 10px; background: var(--panel); border: 1px solid var(--border); border-radius: 12px; padding: 10px; gap: 8px; flex-direction: column; box-shadow: 0 6px 20px rgba(0,0,0,.35); z-index: 15; min-width: 240px; max-height: 70vh; overflow-y: auto; }
    #hostPanel button { font-size: 14px; padding: 8px 12px; border: none; border-radius: 8px; background: var(--panel2); color: var(--text); cursor: pointer; }
    #hostPanel button.on { background: #d9435a; color: #fff; }
    #hostPanel .sectionTitle { font-size: 13px; font-weight: bold; margin-top: 4px; }
    body:not(.isFullHost) .hunterOnly { display: none; }
    #callSnow { position: absolute; inset: 0; z-index: 4; pointer-events: none; overflow: hidden; }
    #callLights { position: absolute; left: 0; right: 0; top: 0; height: 40px; z-index: 5; display: flex; justify-content: space-around; align-items: flex-start; pointer-events: none; }
    #callLights::before { content: ""; position: absolute; left: 0; right: 0; top: 6px; height: 3px; background: #0b3d1e; }
    #main { position: relative; }
    #countdown { display: block; position: absolute; top: 42px; left: 50%; transform: translateX(-50%); z-index: 6; background: repeating-linear-gradient(45deg, #c8283c 0, #c8283c 12px, #ffffff 12px, #ffffff 24px); color: #0f4d2b; padding: 6px 20px; border-radius: 16px; border: 3px solid #0f4d2b; font-size: 15px; font-weight: bold; text-shadow: 0 0 4px #fff, 0 0 6px #fff; pointer-events: none; white-space: nowrap; animation: countGlow 2.4s ease-in-out infinite; }
    @keyframes countGlow { 0%, 100% { box-shadow: 0 0 10px #ffd23b, 0 0 18px rgba(255, 210, 59, .5); } 50% { box-shadow: 0 0 20px #ffd23b, 0 0 34px rgba(255, 210, 59, .9); } }
    #santaBanner { display: none; position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%); z-index: 20; background: rgba(10, 16, 40, .92); color: #fff; border: 3px solid #ffd23b; border-radius: 18px; padding: 24px 36px; font-size: 26px; font-weight: bold; text-align: center; box-shadow: 0 0 30px #ffd23b; pointer-events: none; }
    #announceBanner { display: none; position: absolute; top: 90px; left: 50%; transform: translateX(-50%); z-index: 22; max-width: 80%; background: linear-gradient(135deg, #c8283c, #0f4d2b); color: #fff; border: 3px solid #ffd23b; border-radius: 16px; padding: 16px 28px; font-size: 22px; font-weight: bold; text-align: center; box-shadow: 0 0 26px #ffd23b; pointer-events: none; }
    #pollBox { display: none; position: absolute; top: 90px; right: 12px; z-index: 21; width: 260px; background: var(--panel); color: var(--text); border: 2px solid #ffd23b; border-radius: 14px; padding: 12px; box-shadow: 0 6px 20px rgba(0,0,0,.45); }
    #pollBox .q { font-weight: bold; margin-bottom: 8px; }
    #pollBox .opt { position: relative; display: block; width: 100%; margin-top: 6px; padding: 8px 10px; border: none; border-radius: 8px; background: var(--panel2); color: var(--text); text-align: left; cursor: pointer; overflow: hidden; font-size: 14px; }
    #pollBox .opt .fill { position: absolute; left: 0; top: 0; bottom: 0; background: var(--accent); opacity: .45; z-index: 0; }
    #pollBox .opt .txt { position: relative; z-index: 1; display: flex; justify-content: space-between; gap: 8px; }
    #pollBox .opt.mine { outline: 2px solid #3bff6a; }
    #pollBox .closeP { margin-top: 8px; font-size: 12px; padding: 4px 10px; border: none; border-radius: 8px; background: #d9435a; color: #fff; cursor: pointer; display: none; }
    body.isHost #pollBox .closeP { display: inline-block; }
    #bannedList, #banLogList { display: flex; flex-direction: column; gap: 6px; font-size: 13px; }
    #bannedList .row, #banLogList .row { display: flex; justify-content: space-between; align-items: center; gap: 8px; background: var(--panel2); padding: 4px 8px; border-radius: 8px; }
    #bannedList .row button { font-size: 12px; padding: 3px 8px; }
    #hostBtn { display: none; }
    body.isHost #hostBtn { display: inline-block; }
    #colorPanel { display: none; position: absolute; bottom: 62px; background: var(--panel); border: 1px solid var(--border); border-radius: 12px; padding: 10px; gap: 8px; flex-direction: column; align-items: center; box-shadow: 0 6px 20px rgba(0,0,0,.35); z-index: 15; }
    #colorPanel .swatches { display: flex; gap: 6px; flex-wrap: wrap; justify-content: center; max-width: 200px; }
    .goldText { background: linear-gradient(90deg, #b8860b, #ffd700, #fff6b0, #ffd700, #b8860b); background-size: 200% 100%; -webkit-background-clip: text; background-clip: text; color: transparent !important; -webkit-text-fill-color: transparent; animation: goldSweep 2.2s linear infinite; font-weight: bold; }
    .goldBg { position: relative; overflow: hidden; background: radial-gradient(circle at 30% 30%, #fff6b0 0%, #ffd700 35%, #b8860b 100%) !important; box-shadow: 0 0 18px #ffd700, inset 0 0 12px rgba(255,255,255,.4); animation: goldPulse 2s ease-in-out infinite; }
    .goldBg::after { content: ""; position: absolute; top: -20%; left: -60%; width: 40%; height: 140%; background: linear-gradient(90deg, rgba(255,255,255,0), rgba(255,255,255,.85), rgba(255,255,255,0)); transform: skewX(-20deg); animation: goldGlint 2.2s ease-in-out infinite; }
    @keyframes goldGlint { 0% { left: -60%; } 60%, 100% { left: 130%; } }
    @keyframes goldPulse { 0%, 100% { box-shadow: 0 0 12px #ffd700, inset 0 0 10px rgba(255,255,255,.3); } 50% { box-shadow: 0 0 26px #fff3a0, inset 0 0 16px rgba(255,255,255,.6); } }
    @keyframes goldSweep { 0% { background-position: 0% 0; } 100% { background-position: 200% 0; } }
    #colorPanel .goldBtn { font-size: 14px; padding: 8px 14px; border: none; border-radius: 8px; cursor: pointer; color: #3a2a00; font-weight: bold; background: linear-gradient(90deg, #b8860b, #ffd700, #fff6b0, #ffd700, #b8860b); background-size: 200% 100%; animation: goldSweep 2.2s linear infinite; display: none; }
    body.isHost #colorPanel .goldBtn { display: block; }
    #colorWheel { width: 180px; height: 180px; border-radius: 50%; cursor: crosshair; touch-action: none; }
    #colorPanel button.reset { font-size: 14px; padding: 6px 12px; border: none; border-radius: 8px; background: var(--panel2); color: var(--text); cursor: pointer; }
    #controls button.accented { background: var(--accent); color: #fff; }
    @media (max-width: 700px) { #chat { position: fixed; right: 0; top: 0; bottom: 0; width: 85%; z-index: 5; } .village { height: 150px; } }
  <​/style>
<​/head>
<body>
  <div id="welcome">
    <img class="logoImg" src="/logo.png" alt="Ping Pal" style="max-height:110px">
    <h1>Ping-Pal</h1>
    <p>Welcome! Hang out with your friends in video calls and chat rooms.</p>
    <button class="bigBtn" id="showSignup">Sign Up</button>
    <button class="bigBtn alt" id="showLogin">Log In</button>
  </div>

  <div id="authBox">
    <img class="logoImg" src="/logo.png" alt="Ping Pal" style="max-height:80px">
    <div class="authCard" id="signupCard" style="display:none">
      <h2>Create your account</h2>
      <label for="suUser">Username (required)</label>
      <input id="suUser" autocomplete="username" maxlength="20">
      <div class="hint" id="suUserHint"></div>
      <label for="suBday">Birthday (required)</label>
      <input id="suBday" type="date">
      <label for="suPass">Password (required, at least 8 characters)</label>
      <div class="pwRow"><input id="suPass" type="password" autocomplete="new-password" maxlength="100"><button type="button" id="suPassEye">Show</button></div>
      <label for="suEmail">Email (optional)</label>
      <input id="suEmail" type="email" autocomplete="email" maxlength="200">
      <div id="authError"></div>
      <button class="bigBtn" id="suGo" style="width:100%">Create Account</button>
      <button class="linkBtn" id="suToLogin">I already have an account</button>
      <button class="linkBtn" id="suBack">Back</button>
    </div>
    <div class="authCard" id="loginCard" style="display:none">
      <h2>Welcome back</h2>
      <label for="liUser">Username</label>
      <input id="liUser" autocomplete="username" maxlength="20">
      <label for="liPass">Password</label>
      <div class="pwRow"><input id="liPass" type="password" autocomplete="current-password" maxlength="100"><button type="button" id="liPassEye">Show</button></div>
      <div id="authError2" style="color:#ff9b9b;min-height:20px;text-align:center;font-size:14px"></div>
      <button class="bigBtn" id="liGo" style="width:100%">Log In</button>
      <button class="linkBtn" id="liToSignup">Create an account</button>
      <button class="linkBtn" id="liBack">Back</button>
    </div>
  </div>

  <div id="accountBar"><​span id="accountName"><​/span><button id="logoutBtn">Log out</button></div>

  <div id="friendsPanel">
    <div class="fpHead"><​span id="fpTitle">Friends<​/span></div>
    <div class="fpBody" id="fpBody">
      <div class="addRow"><input id="addFriendInput" placeholder="Add a friend by username" maxlength="20"><button class="small" id="addFriendBtn">Add</button></div>
      <div id="friendsMsg"></div>
      <h4>Your rooms</h4>
      <div class="newRoomRow"><input id="newRoomInput" placeholder="Name a new room" maxlength="30"><button class="small" id="newRoomBtn">Create</button></div>
      <div id="myRoomsList"></div>
      <h4>Group chats</h4>
      <div class="newRoomRow"><input id="newGroupInput" placeholder="Name a new group" maxlength="30"><button class="small" id="newGroupBtn">Create</button></div>
      <div id="myGroupsList"></div>
      <h4>Requests for you</h4>
      <div id="incomingList"></div>
      <h4>Your friends</h4>
      <div id="friendList"></div>
      <h4>Requests you sent</h4>
      <div id="outgoingList"></div>
    </div>
    <div id="dmView">
      <div class="dmTop"><button class="small grey" id="dmBack">Back</button><b id="dmWith"></b></div>
      <div id="dmMessages"></div>
      <form id="dmForm"><input id="dmInput" placeholder="Type a message" autocomplete="off" maxlength="1000"><button type="submit">Send</button></form>
    </div>
  </div>

  <button id="sidebarToggle">Friends</button>
  <div id="timer">Meeting time: 0:00</div>
  <button id="themeBtn">Light mode</button>
  <div id="toasts"></div>
    <div id="join" style="display:none">
    <div class="lights" id="lights"></div>
    <div class="snow" id="snow"></div>
    <div class="village">
      <div class="house" style="left: 6%; width: 70px; height: 54px;"><div class="win" style="left: 10px; top: 14px;"></div><div class="win" style="right: 10px; top: 14px; animation-delay: .7s;"></div></div>
      <div class="tree" style="left: 17%;"></div>
      <div class="house" style="left: 26%; width: 90px; height: 74px;"><div class="win" style="left: 14px; top: 18px; animation-delay: .3s;"></div><div class="win" style="right: 14px; top: 18px; animation-delay: 1.1s;"></div></div>
      <div class="tree" style="left: 40%;"></div>
      <div class="house" style="left: 48%; width: 64px; height: 50px;"><div class="win" style="left: 24px; top: 14px; animation-delay: .9s;"></div></div>
      <div class="tree" style="left: 59%;"></div>
      <div class="house" style="left: 66%; width: 100px; height: 80px;"><div class="win" style="left: 16px; top: 20px; animation-delay: .5s;"></div><div class="win" style="right: 16px; top: 20px; animation-delay: 1.4s;"></div></div>
      <div class="tree" style="left: 82%;"></div>
      <div class="house" style="left: 88%; width: 66px; height: 52px;"><div class="win" style="left: 24px; top: 14px; animation-delay: .2s;"></div></div>
      <div class="ground"></div>
    </div>

    <div class="box">
      <img class="logoImg" src="/logo.png" alt="Ping Pal" style="max-height:90px">
      <h1>Ping Pal</h1>
      <div id="hello" style="font-size:15px;opacity:.9"></div>
      <input id="hunterCode" placeholder="Special code for Hunter" style="display:none">
      <input id="modCode" placeholder="Your mod code" style="display:none">
      <label class="remember"><input type="checkbox" id="remember" checked> Remember me</label>
      <select id="room">
        <option value="room1">Room 1</option>
        <option value="room2">Room 2</option>
        <option value="room3">Room 3 (code needed)</option>
      </select>
      <input id="code" placeholder="Room 3 code" style="display:none">
      <div id="roomList"></div>
      <div id="error"></div>
      <button class="btn" id="go">Join call</button>
      <button class="btn alt" id="chatOnly">Chat only</button>
    </div>
  </div>

  <div id="call">
    <div id="main">
      <div id="callSnow"></div>
      <div id="callLights"></div>
      <div id="countdown"></div>
      <div id="santaBanner"></div>
      <div id="announceBanner"></div>
      <div id="pollBox"><div class="q" id="pollQ"></div><div id="pollOpts"></div><button class="closeP" id="pollClose">Close poll</button></div>
      <div id="videos"></div>
      <div id="controls">
        <div id="emojiPicker"></div>
        <div id="bgPanel">
          <button id="bgNone">No background</button>
          <button id="bgBlur">Blur background</button>
          <label>Upload image<input type="file" id="bgFile" accept="image/*" style="display:none"></label>
          <div id="bgGallery" style="display:flex;flex-wrap:wrap;gap:8px;max-height:180px;overflow-y:auto;padding-top:6px"></div>
        </div>
        <div id="hostPanel">
          <button class="xBtn" id="hostClose" title="Close host controls">X</button>
          <button id="hpMute">Mute everyone</button>
          <button id="hpCam">Turn off everyone's cameras</button>
          <button id="hpShare">Block screen sharing for everyone</button>
          <button id="hpChat">Lock the chat for everyone</button>
          <button id="hpSanta">Pick a secret Santa</button>
          <button id="hpAnnounce">Send an announcement</button>
          <button id="hpPoll">Start a poll</button>
          <button class="hunterOnly" id="hpMod">Mod person</button>
          <button class="hunterOnly" id="hpUnmod">Unmod person</button>
          <button class="hunterOnly" id="hpRoomCode">Change Room 3 password</button>
          <div class="sectionTitle hunterOnly">Banned people</div>
          <div class="hunterOnly" id="bannedList"></div>
          <div class="sectionTitle hunterOnly">Ban log</div>
          <div class="hunterOnly" id="banLogList"></div>
        </div>
        <button id="mute">Mute</button>
        <button id="cam">Camera off</button>
        <div id="colorPanel">
          <canvas id="colorWheel" width="180" height="180"></canvas>
          <input type="range" id="colorLight" min="20" max="80" value="50" style="width:180px">
          <button class="goldBtn" id="goldBtn">Gold</button>
          <button class="reset" id="colorReset">Reset color</button>
        </div>
        <button id="colorBtn">Color</button>
        <button id="bgBtn">Background</button>
        <button id="share">Share screen</button>
        <button id="react">React</button>
        <button id="chatBtn">Chat</button>
        <button id="hostBtn">Host controls</button>
        <button class="leave" id="leave">Leave</button>
      </div>
    </div>
    <div id="chat">
      <div id="chatTitle"><button class="xBtn" id="chatClose" title="Close chat">X</button><​span class="titleText" id="chatTitleText">Chat<​/span></div>
      <div id="messages"></div>
      <div id="typing"></div>
      <form id="chatForm">
        <input id="chatInput" placeholder="Type a message" autocomplete="off" maxlength="500">
        <label id="picBtn" title="Send a picture">📷<input type="file" id="picFile" accept="image/*" style="display:none"></label>
        <button type="submit">Send</button>
      </form>
    </div>
  </div>
  <script src="https://cdn.jsdelivr.net/npm/@mediapipe/selfie_segmentation@0.1/selfie_segmentation.js" crossorigin="anonymous"><​/script>
  <script>
    /* ---- error catcher: shows any problem as red text on the screen ---- */
    window.addEventListener("error", function (e) {
      var d = document.createElement("div");
      d.style.cssText = "position:fixed;left:0;right:0;top:0;z-index:99999;background:#b00020;color:#fff;padding:12px;font:14px monospace;white-space:pre-wrap";
      d.textContent = "PAGE ERROR: " + e.message + " (line " + e.lineno + ")";
      document.body.appendChild(d);
    });
    window.addEventListener("unhandledrejection", function (e) {
      var d = document.createElement("div");
      d.style.cssText = "position:fixed;left:0;right:0;bottom:0;z-index:99999;background:#b00020;color:#fff;padding:12px;font:14px monospace;white-space:pre-wrap";
      d.textContent = "PROMISE ERROR: " + (e.reason && e.reason.message ? e.reason.message : e.reason);
      document.body.appendChild(d);
    });

    /* ---- accounts: decides which screen to show ---- */
    let currentUser = null;
    const nameColors = {};
    const $ = (id) => document.getElementById(id);
    let openFriend = null;
    let openGroup = null;
    function showOnly(which) {
      $("welcome").style.display = which === "welcome" ? "flex" : "none";
      $("authBox").style.display = (which === "signup" || which === "login") ? "flex" : "none";
      $("signupCard").style.display = which === "signup" ? "flex" : "none";
      $("loginCard").style.display = which === "login" ? "flex" : "none";
      $("join").style.display = which === "join" ? "flex" : "none";
      $("accountBar").style.display = which === "join" ? "flex" : "none";
      $("themeBtn").style.display = which === "join" ? "block" : "none";
      $("friendsPanel").style.display = which === "join" ? "flex" : "none";
      document.body.classList.toggle("inApp", which === "join");
      if (which === "join") { openFriend = null; openGroup = null; $("dmView").style.display = "none"; $("fpBody").style.display = "flex"; loadFriends(); loadMyRooms(); loadMyGroups(); }
    }
    function enterApp(user) {
      currentUser = user;
      $("hello").textContent = "Signed in as " + user.username;
      $("accountName").textContent = user.username;
      showOnly("join");
      updateHunterBox();
      connectLive();
    }
    async function api(path, body) {
      const r = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });
      let data = {};
      try { data = await r.json(); } catch (e) {}
      return { ok: r.ok, data };
    }
    async function getJson(path) {
      const r = await fetch(path);
      let data = {};
      try { data = await r.json(); } catch (e) {}
      return { ok: r.ok, data };
    }
    $("showSignup").onclick = () => showOnly("signup");
    $("showLogin").onclick = () => showOnly("login");
    $("suToLogin").onclick = () => showOnly("login");
    $("liToSignup").onclick = () => showOnly("signup");
    $("suBack").onclick = () => showOnly("welcome");
    $("liBack").onclick = () => showOnly("welcome");
    function wireEye(btnId, inputId) {
      $(btnId).onclick = () => {
        const i = $(inputId);
        const show = i.type === "password";
        i.type = show ? "text" : "password";
        $(btnId).textContent = show ? "Hide" : "Show";
      };
    }
    wireEye("suPassEye", "suPass");
    wireEye("liPassEye", "liPass");

    let nameTimer = null;
    $("suUser").addEventListener("input", () => {
      const hint = $("suUserHint");
      const n = $("suUser").value.trim();
      clearTimeout(nameTimer);
      if (!n) { hint.textContent = ""; hint.className = "hint"; return; }
      hint.textContent = "Checking..."; hint.className = "hint";
      nameTimer = setTimeout(async () => {
        try {
          const r = await fetch("/api/username-check?name=" + encodeURIComponent(n));
          const d = await r.json();
          if (d.ok) { hint.textContent = "That name is available."; hint.className = "hint good"; }
          else { hint.textContent = d.reason || "Not available."; hint.className = "hint bad"; }
        } catch (e) { hint.textContent = ""; }
      }, 350);
    });

    $("suGo").onclick = async () => {
      const err = $("authError");
      err.textContent = "";
      const username = $("suUser").value.trim();
      const birthday = $("suBday").value;
      const password = $("suPass").value;
      const email = $("suEmail").value.trim();
      if (!username || !birthday || !password) { err.textContent = "Username, birthday, and password are required."; return; }
      $("suGo").disabled = true;
      const res = await api("/api/signup", { username, birthday, password, email });
      $("suGo").disabled = false;
      if (!res.ok) { err.textContent = res.data.error || "Could not create the account."; return; }
      enterApp(res.data.user);
    };
    $("liGo").onclick = async () => {
      const err = $("authError2");
      err.textContent = "";
      const username = $("liUser").value.trim();
      const password = $("liPass").value;
      if (!username || !password) { err.textContent = "Enter your username and password."; return; }
      $("liGo").disabled = true;
      const res = await api("/api/login", { username, password });
      $("liGo").disabled = false;
      if (!res.ok) { err.textContent = res.data.error || "Could not log in."; return; }
      enterApp(res.data.user);
    };
    ["liUser", "liPass"].forEach((id) => $(id).addEventListener("keydown", (e) => { if (e.key === "Enter") $("liGo").click(); }));
    ["suUser", "suBday", "suPass", "suEmail"].forEach((id) => $(id).addEventListener("keydown", (e) => { if (e.key === "Enter") $("suGo").click(); }));
    $("logoutBtn").onclick = async () => {
      await api("/api/logout");
      location.reload();
    };

    /* ---- friends, rooms, groups, and saved messages ---- */
    let liveSocket = null;
    function connectLive() {
      if (liveSocket) return;
      const proto = location.protocol === "https:" ? "wss" : "ws";
      liveSocket = new WebSocket(proto + "://" + location.host);
      liveSocket.onmessage = (e) => {
        let m; try { m = JSON.parse(e.data); } catch (x) { return; }
        if (m.type === "dm") onIncomingDm(m);
        if (m.type === "roominvite") { showToast(m.fromName, "invited you to a room"); loadMyRooms(); }
        if (m.type === "groupadded") { showToast(m.fromName, "added you to a group chat"); loadMyGroups(); }
        if (m.type === "groupmsg") {
          if (openGroup && openGroup.id === m.groupId && $("dmView").style.display === "flex") addBubble(m.fromName + ": " + m.body, false);
          else showToast(m.fromName, m.body);
        }
      };
      liveSocket.onclose = () => { liveSocket = null; setTimeout(() => { if (currentUser) connectLive(); }, 3000); };
    }
    function addBubble(text, mine) {
      const b = document.createElement("div");
      b.className = "dmBubble" + (mine ? " mine" : "");
      b.textContent = text;
      $("dmMessages").appendChild(b);
      $("dmMessages").scrollTop = $("dmMessages").scrollHeight;
    }
    function onIncomingDm(m) {
      if (openFriend && openFriend.userId === m.fromId && $("friendsPanel").style.display === "flex" && $("dmView").style.display === "flex") {
        addBubble(m.body, false);
        fetch("/api/dm/" + m.fromId);
      } else {
        showToast(m.fromName, m.body);
      }
    }
    function friendRow(item, buttons) {
      const row = document.createElement("div");
      row.className = "frow";
      const who = document.createElement("div");
      who.className = "who";
      const st = document.createElement("span");
      st.className = "status" + (item.online ? " on" : "");
      const nm = document.createElement("span");
      nm.className = "name";
      nm.textContent = item.username;
      who.appendChild(st); who.appendChild(nm);
      const btns = document.createElement("div");
      btns.className = "btns";
      buttons.forEach(([label, cls, fn]) => {
        const b = document.createElement("button");
        b.className = "small " + cls;
        b.textContent = label;
        b.onclick = fn;
        btns.appendChild(b);
      });
      row.appendChild(who); row.appendChild(btns);
      return row;
    }
    async function respond(friendshipId, action) {
      await api("/api/friends/respond", { friendshipId, action });
      loadFriends();
    }
    async function loadFriends() {
      const res = await getJson("/api/friends");
      if (!res.ok) { $("friendsMsg").textContent = res.data.error || "Could not load friends."; return; }
      const inc = $("incomingList"), fr = $("friendList"), out = $("outgoingList");
      inc.innerHTML = ""; fr.innerHTML = ""; out.innerHTML = "";
      res.data.incoming.forEach((i) => inc.appendChild(friendRow(i, [["Accept", "", () => respond(i.friendshipId, "accept")], ["Decline", "red", () => respond(i.friendshipId, "decline")]])));
      res.data.friends.forEach((i) => fr.appendChild(friendRow(i, [["Message", "", () => openDm(i)], ["Remove", "red", () => { if (confirm("Remove " + i.username + " as a friend?")) respond(i.friendshipId, "remove"); }]])));
      res.data.outgoing.forEach((i) => out.appendChild(friendRow(i, [["Cancel", "grey", () => respond(i.friendshipId, "cancel")]])));
      if (!res.data.incoming.length) inc.textContent = "None right now.";
      if (!res.data.friends.length) fr.textContent = "No friends yet. Add one above.";
      if (!res.data.outgoing.length) out.textContent = "None.";
    }
    async function openDm(friend) {
      openFriend = friend;
      openGroup = null;
      $("fpBody").style.display = "none";
      $("dmView").style.display = "flex";
      $("dmWith").textContent = friend.username;
      $("dmMessages").innerHTML = "";
      const res = await getJson("/api/dm/" + friend.userId);
      if (!res.ok) { addBubble(res.data.error || "Could not load messages.", false); return; }
      res.data.messages.forEach((m) => addBubble(m.body, m.mine));
    }
    $("dmBack").onclick = () => { openFriend = null; openGroup = null; $("dmView").style.display = "none"; $("fpBody").style.display = "flex"; loadFriends(); loadMyGroups(); };
    $("dmForm").onsubmit = async (e) => {
      e.preventDefault();
      const text = $("dmInput").value.trim();
      if (!text || (!openFriend && !openGroup)) return;
      $("dmInput").value = "";
      const res = openGroup ? await api("/api/groups/" + openGroup.id + "/messages", { body: text }) : await api("/api/dm/" + openFriend.userId, { body: text });
      if (res.ok) addBubble(text, true); else showToast("Message", res.data.error || "Could not send.");
    };
    $("sidebarToggle").onclick = () => {
      document.body.classList.toggle("sidebarClosed");
      $("friendsPanel").style.display = document.body.classList.contains("sidebarClosed") ? "none" : "flex";
    };
    $("addFriendBtn").onclick = async () => {
      const name = $("addFriendInput").value.trim();
      if (!name) return;
      const res = await api("/api/friends/request", { username: name });
      $("friendsMsg").textContent = res.ok ? (res.data.message || "Done.") : (res.data.error || "Could not add.");
      if (res.ok) { $("addFriendInput").value = ""; loadFriends(); }
    };
    $("addFriendInput").addEventListener("keydown", (e) => { if (e.key === "Enter") $("addFriendBtn").click(); });

    async function loadMyRooms() {
      const box = $("myRoomsList");
      if (!box) return;
      const res = await getJson("/api/rooms");
      box.innerHTML = "";
      if (!res.ok) { box.textContent = res.data.error || "Could not load rooms."; return; }
      const sel = $("room");
      [...sel.querySelectorAll("option[data-custom]")].forEach((o) => o.remove());
      if (!res.data.rooms.length) { box.textContent = "No rooms yet. Make one above."; return; }
      res.data.rooms.forEach((r) => {
        const opt = document.createElement("option");
        opt.value = r.key; opt.textContent = r.name; opt.dataset.custom = "1";
        sel.appendChild(opt);
        const row = document.createElement("div");
        row.className = "roomRow";
        const nm = document.createElement("span");
        nm.className = "name";
        nm.textContent = r.name;
        const btns = document.createElement("div");
        btns.className = "btns";
        const joinB = document.createElement("button");
        joinB.className = "small";
        joinB.textContent = "Join";
        joinB.onclick = () => { sel.value = r.key; codeInput.style.display = "none"; joinCall(); };
        btns.appendChild(joinB);
        if (r.mine) {
          const invB = document.createElement("button");
          invB.className = "small grey";
          invB.textContent = "Invite";
          invB.onclick = () => inviteToRoom(r);
          const delB = document.createElement("button");
          delB.className = "small red";
          delB.textContent = "X";
          delB.onclick = async () => {
            if (!confirm("Delete the room " + r.name + "?")) return;
            await fetch("/api/rooms/" + r.id, { method: "DELETE" });
            loadMyRooms();
          };
          btns.appendChild(invB); btns.appendChild(delB);
        }
        row.appendChild(nm); row.appendChild(btns);
        box.appendChild(row);
      });
    }
    async function inviteToRoom(room) {
      const res = await getJson("/api/friends");
      if (!res.ok || !res.data.friends.length) { showToast("Rooms", "Add a friend first, then you can invite them."); return; }
      const names = res.data.friends.map((f) => f.username);
      const pick = prompt("Who do you want to invite to " + room.name + "?\n" + names.join(", "));
      if (!pick) return;
      const friend = res.data.friends.find((f) => f.username.toLowerCase() === pick.trim().toLowerCase());
      if (!friend) { showToast("Rooms", "That is not one of your friends."); return; }
      const r2 = await api("/api/rooms/" + room.id + "/invite", { friendId: friend.userId });
      showToast("Rooms", r2.ok ? friend.username + " was invited." : (r2.data.error || "Could not invite."));
    }
    $("newRoomBtn").onclick = async () => {
      const name = $("newRoomInput").value.trim();
      if (!name) return;
      const res = await api("/api/rooms", { name });
      if (!res.ok) { showToast("Rooms", res.data.error || "Could not make the room."); return; }
      $("newRoomInput").value = "";
      loadMyRooms();
    };
    $("newRoomInput").addEventListener("keydown", (e) => { if (e.key === "Enter") $("newRoomBtn").click(); });

    async function loadMyGroups() {
      const box = $("myGroupsList");
      if (!box) return;
      const res = await getJson("/api/groups");
      box.innerHTML = "";
      if (!res.ok) { box.textContent = res.data.error || "Could not load groups."; return; }
      if (!res.data.groups.length) { box.textContent = "No groups yet. Make one above."; return; }
      res.data.groups.forEach((g) => {
        const row = document.createElement("div");
        row.className = "roomRow";
        const nm = document.createElement("span");
        nm.className = "name";
        nm.textContent = g.name;
        const btns = document.createElement("div");
        btns.className = "btns";
        const openB = document.createElement("button");
        openB.className = "small";
        openB.textContent = "Open";
        openB.onclick = () => openGroupChat(g);
        btns.appendChild(openB);
        if (g.mine) {
          const addB = document.createElement("button");
          addB.className = "small grey";
          addB.textContent = "Add";
          addB.onclick = () => addToGroup(g);
          btns.appendChild(addB);
        } else {
          const leaveB = document.createElement("button");
          leaveB.className = "small red";
          leaveB.textContent = "Leave";
          leaveB.onclick = async () => {
            if (!confirm("Leave " + g.name + "?")) return;
            await api("/api/groups/" + g.id + "/leave", {});
            loadMyGroups();
          };
          btns.appendChild(leaveB);
        }
        row.appendChild(nm); row.appendChild(btns);
        box.appendChild(row);
      });
    }
    async function addToGroup(group) {
      const res = await getJson("/api/friends");
      if (!res.ok || !res.data.friends.length) { showToast("Groups", "Add a friend first, then you can add them."); return; }
      const names = res.data.friends.map((f) => f.username);
      const pick = prompt("Who do you want to add to " + group.name + "?\n" + names.join(", "));
      if (!pick) return;
      const friend = res.data.friends.find((f) => f.username.toLowerCase() === pick.trim().toLowerCase());
      if (!friend) { showToast("Groups", "That is not one of your friends."); return; }
      const r2 = await api("/api/groups/" + group.id + "/add", { friendId: friend.userId });
      showToast("Groups", r2.ok ? friend.username + " was added." : (r2.data.error || "Could not add."));
    }
    async function openGroupChat(group) {
      openFriend = null;
      openGroup = group;
      $("fpBody").style.display = "none";
      $("dmView").style.display = "flex";
      $("dmWith").textContent = group.name + " (group)";
      $("dmMessages").innerHTML = "";
      const res = await getJson("/api/groups/" + group.id + "/messages");
      if (!res.ok) { addBubble(res.data.error || "Could not load messages.", false); return; }
      res.data.messages.forEach((m) => addBubble(m.mine ? m.body : m.name + ": " + m.body, m.mine));
    }
    $("newGroupBtn").onclick = async () => {
      const name = $("newGroupInput").value.trim();
      if (!name) return;
      const res = await api("/api/groups", { name });
      if (!res.ok) { showToast("Groups", res.data.error || "Could not make the group."); return; }
      $("newGroupInput").value = "";
      loadMyGroups();
    };
    $("newGroupInput").addEventListener("keydown", (e) => { if (e.key === "Enter") $("newGroupBtn").click(); });

    // when someone comes back, stay logged in
    (async function startUp() {
      try {
        const r = await fetch("/api/me");
        const d = await r.json();
        if (d.user) enterApp(d.user); else showOnly("welcome");
      } catch (e) { showOnly("welcome"); }
    })();
        /* ---- call code. Your name comes from your account ---- */
    const roomSelect = document.getElementById("room");
    const codeInput = document.getElementById("code");
    const errorBox = document.getElementById("error");
    const hunterCodeInput = document.getElementById("hunterCode");
    const modCodeInput = document.getElementById("modCode");
    const rememberBox = document.getElementById("remember");
    const videos = document.getElementById("videos");
    const chatPanel = document.getElementById("chat");
    const messagesBox = document.getElementById("messages");
    const typingBox = document.getElementById("typing");
    const shareBtn = document.getElementById("share");
    const themeBtn = document.getElementById("themeBtn");
    const toasts = document.getElementById("toasts");
    const picker = document.getElementById("emojiPicker");
    const bgPanel = document.getElementById("bgPanel");
    const hostPanel = document.getElementById("hostPanel");
    const timerEl = document.getElementById("timer");
    const EMOJIS = ["\u{1F44D}", "\u2764\uFE0F", "\u{1F602}", "\u{1F389}", "\u{1F62E}", "\u{1F44F}", "\u{1F525}", "\u{1F384}"];
    const nameInput = { get value() { return currentUser ? currentUser.username : ""; }, addEventListener() {} };
    const peerUsernames = {};

    function getDeviceId() {
      let d = localStorage.getItem("deviceId");
      if (!d) {
        d = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));
        localStorage.setItem("deviceId", d);
      }
      return d;
    }
    const deviceId = getDeviceId();

    (function theme() {
      if (localStorage.getItem("theme") === "light") document.body.classList.add("light");
      themeBtn.textContent = document.body.classList.contains("light") ? "Dark mode" : "Light mode";
      themeBtn.onclick = () => {
        document.body.classList.toggle("light");
        const isLight = document.body.classList.contains("light");
        localStorage.setItem("theme", isLight ? "light" : "dark");
        themeBtn.textContent = isLight ? "Dark mode" : "Light mode";
      };
    })();

    function saveNameIfWanted() {
      if (!rememberBox.checked) { localStorage.removeItem("hunterToken"); localStorage.removeItem("modToken"); }
    }

    let nameIsModded = false;
    function updateHunterBox() {
      const isH = nameInput.value.trim().toLowerCase() === "hunter";
      const haveToken = !!localStorage.getItem("hunterToken");
      hunterCodeInput.style.display = (isH && !haveToken) ? "block" : "none";
    }
    function updateModBox() {
      const haveToken = !!localStorage.getItem("modToken");
      modCodeInput.style.display = (nameIsModded && !haveToken) ? "block" : "none";
    }
    hunterCodeInput.addEventListener("keydown", (e) => { if (e.key === "Enter") joinCall(); });
    modCodeInput.addEventListener("keydown", (e) => { if (e.key === "Enter") joinCall(); });

    let modCheckTimer = null;
    function checkModName() {
      clearTimeout(modCheckTimer);
      modCheckTimer = setTimeout(() => {
        const n = nameInput.value.trim();
        if (window.__peek && window.__peek.readyState === 1 && n) window.__peek.send(JSON.stringify({ type: "checkmod", name: n }));
        else { nameIsModded = false; updateModBox(); }
      }, 300);
    }

    (function decorate() {
      const lights = document.getElementById("lights");
      for (let i = 0; i < 28; i++) { const b = document.createElement("div"); b.className = "bulb"; lights.appendChild(b); }
      const snow = document.getElementById("snow");
      for (let i = 0; i < 70; i++) {
        const f = document.createElement("div");
        f.className = "flake";
        const size = 2 + Math.random() * 5;
        f.style.width = size + "px"; f.style.height = size + "px";
        f.style.left = Math.random() * 100 + "%";
        f.style.animationDuration = 6 + Math.random() * 9 + "s";
        f.style.animationDelay = -Math.random() * 12 + "s";
        snow.appendChild(f);
      }
    })();

    (function decorateCall() {
      const cl = document.getElementById("callLights");
      for (let i = 0; i < 28; i++) { const b = document.createElement("div"); b.className = "bulb"; cl.appendChild(b); }
      const cs = document.getElementById("callSnow");
      for (let i = 0; i < 50; i++) {
        const f = document.createElement("div");
        f.className = "flake";
        const size = 2 + Math.random() * 4;
        f.style.width = size + "px"; f.style.height = size + "px";
        f.style.left = Math.random() * 100 + "%";
        f.style.animationDuration = 7 + Math.random() * 9 + "s";
        f.style.animationDelay = -Math.random() * 12 + "s";
        cs.appendChild(f);
      }
    })();

    (function countdown() {
      const el = document.getElementById("countdown");
      function tick() {
        const now = new Date();
        let xmas = new Date(now.getFullYear(), 11, 25);
        const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        const days = Math.round((xmas - today) / 86400000);
        if (days === 0) el.textContent = "\u{1F384} Merry Christmas! \u{1F384}";
        else if (days < 0) {
          xmas = new Date(now.getFullYear() + 1, 11, 25);
          const d2 = Math.round((xmas - today) / 86400000);
          el.textContent = "\u{1F384} " + d2 + " days until Christmas";
        } else el.textContent = "\u{1F384} " + days + (days === 1 ? " day" : " days") + " until Christmas";
      }
      tick();
      setInterval(tick, 3600000);
    })();

    let meetingStart = null, timerInterval = null;
    function fmtDuration(ms) {
      const s = Math.max(0, Math.floor(ms / 1000));
      const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
      const mm = (h ? String(m).padStart(2, "0") : String(m));
      return (h ? h + ":" : "") + mm + ":" + String(sec).padStart(2, "0");
    }
    function startTimer(startMs) {
      meetingStart = startMs;
      timerEl.style.display = "block";
      clearInterval(timerInterval);
      const tick = () => { timerEl.textContent = "Meeting time: " + fmtDuration(Date.now() - meetingStart); };
      tick();
      timerInterval = setInterval(tick, 1000);
    }

    function showSanta(name) {
      const banner = document.getElementById("santaBanner");
      banner.textContent = "\u{1F385} Secret Santa: " + name + "! \u{1F381}";
      banner.style.display = "block";
      ding();
      const tiles = [...document.querySelectorAll(".tile")];
      tiles.forEach((t) => {
        const lab = t.querySelector(".label");
        if (lab && lab.textContent.indexOf(name) !== -1) {
          for (let i = 0; i < 5; i++) setTimeout(() => floatEmoji(t.id.replace("tile-", ""), i % 2 ? "\u{1F381}" : "\u{1F384}"), i * 250);
        }
      });
      setTimeout(() => { banner.style.display = "none"; }, 5000);
    }

    let announceTimer = null;
    function showAnnouncement(text) {
      const b = document.getElementById("announceBanner");
      b.textContent = "\u{1F4E2} " + text;
      b.style.display = "block";
      ding();
      clearTimeout(announceTimer);
      announceTimer = setTimeout(() => { b.style.display = "none"; }, 8000);
    }

    roomSelect.onchange = () => {
      codeInput.style.display = roomSelect.value === "room3" ? "block" : "none";
      errorBox.textContent = "";
    };

    const peers = {};
    let ws, rawStream, localStream, myId, myName = "", screenStream = null, chatOnlyMode = false;
    let isHost = false, isFullHost = false;
    let hostForced = { mute: false, cam: false, share: false, chat: false };
    let roomLocks = { mute: false, cam: false, share: false, chat: false };
    const rtcConfig = { iceServers: [{ urls: "stun:stun.l.google.com:19302" }] };

    let audioCtx = null;
    function tone(freqs, vol) {
      try {
        audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
        const now = audioCtx.currentTime;
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = "sine";
        freqs.forEach((f, i) => osc.frequency.setValueAtTime(f, now + i * 0.1));
        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.exponentialRampToValueAtTime(vol, now + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.1 * freqs.length + 0.3);
        osc.connect(gain); gain.connect(audioCtx.destination);
        osc.start(now); osc.stop(now + 0.1 * freqs.length + 0.35);
      } catch (e) {}
    }
    const ding = () => tone([880, 1175], 0.25);
    const joinSound = () => tone([523, 784], 0.2);
    const leaveSound = () => tone([784, 523], 0.2);

    function colorFor(name) {
      let h = 0;
      for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 360;
      return "hsl(" + h + ", 75%, 62%)";
    }

    function showToast(name, text) {
      const t = document.createElement("div");
      t.className = "toast";
      t.style.borderLeftColor = colorFor(name);
      const b = document.createElement("b");
      b.textContent = name; b.style.color = colorFor(name);
      const s = document.createElement("span");
      s.textContent = text.length > 80 ? text.slice(0, 80) + "..." : text;
      t.appendChild(b); t.appendChild(s);
      toasts.appendChild(t);
      setTimeout(() => t.remove(), 4100);
    }

    function floatEmoji(tileId, emoji) {
      const tile = document.getElementById("tile-" + tileId);
      if (!tile) return;
      const f = document.createElement("div");
      f.className = "float";
      f.textContent = emoji;
      f.style.left = 15 + Math.random() * 65 + "%";
      tile.appendChild(f);
      setTimeout(() => f.remove(), 2500);
    }
    function addFriendButton(tile, id) {
      if (id === "me" || tile.querySelector(".addFriendTileBtn")) return;
      const b = document.createElement("button");
      b.className = "addFriendTileBtn";
      b.textContent = "+ Add friend";
      b.onclick = async () => {
        const uname = peerUsernames[id];
        if (!uname) return;
        b.disabled = true;
        const res = await api("/api/friends/request", { username: uname });
        b.textContent = res.ok ? "Request sent" : (res.data.error || "Could not add");
      };
      tile.appendChild(b);
    }
    function addHostBar(tile, id) {
      if (id === "me" || tile.querySelector(".hostBar")) return;
      const bar = document.createElement("div");
      bar.className = "hostBar";
      const defs = [["mute", "Mute"], ["cam", "Cam off"], ["share", "No share"], ["chat", "No chat"], ["kick", "Kick"], ["ban", "Ban"]];
      defs.forEach(([action, label]) => {
        const b = document.createElement("button");
        b.textContent = label;
        b.dataset.action = action;
        b.onclick = () => {
          if (action === "kick") {
            if (confirm("Kick this person?")) ws.send(JSON.stringify({ type: "hostkick", target: id }));
          } else if (action === "ban") {
            if (confirm("Ban this person's device until you unban it?")) ws.send(JSON.stringify({ type: "hostban", target: id }));
          } else {
            const on = !b.classList.contains("on");
            b.classList.toggle("on", on);
            ws.send(JSON.stringify({ type: "hostforce", target: id, action, on }));
          }
        };
        bar.appendChild(b);
      });
      tile.appendChild(bar);
    }

    const camOffState = {};
    const micMutedState = {};
    function addTile(id, name, stream, muted, camOff) {
      let tile = document.getElementById("tile-" + id);
      if (!tile) {
        tile = document.createElement("div");
        tile.className = "tile";
        tile.id = "tile-" + id;
        tile.innerHTML = "<video autoplay playsinline></video><div class='avatar'><div></div></div><​span class='leavingBadge'>Leaving...<​/span><​span class='label'><​/span><​span class='micIcon'>\u{1F507}<​/span>";
        videos.appendChild(tile);
      }
      addHostBar(tile, id);
      addFriendButton(tile, id);
      const v = tile.querySelector("video");
      v.srcObject = stream;
      v.muted = !!muted;
      tile.querySelector(".label").textContent = name;
      const letter = tile.querySelector(".avatar div");
      const baseName = name.replace(" (you)", "").replace("You (sharing screen)", myName);
      letter.textContent = (baseName.trim()[0] || "?").toUpperCase();
      letter.style.background = colorFor(baseName);
      if (camOff !== undefined) camOffState[id] = camOff;
      tile.classList.toggle("camoff", !!camOffState[id]);
      tile.classList.toggle("muted", !!micMutedState[id]);
      applyAvatarColor(id, nameColors[id]);
    }

    function removeTile(id) {
      const t = document.getElementById("tile-" + id);
      if (t) t.remove();
      delete camOffState[id];
      delete micMutedState[id];
      if (peers[id]) { peers[id].close(); delete peers[id]; }
    }

    function makePeer(id, name) {
      const pc = new RTCPeerConnection(rtcConfig);
      peers[id] = pc;
      localStream.getTracks().forEach((t) => pc.addTrack(t, localStream));
      pc.onicecandidate = (e) => {
        if (e.candidate) ws.send(JSON.stringify({ type: "ice", to: id, candidate: e.candidate }));
      };
      pc.ontrack = (e) => addTile(id, name, e.streams[0], false);
      let leavingTimer = null;
      const setLeaving = (on) => {
        const tile = document.getElementById("tile-" + id);
        if (tile) tile.classList.toggle("leaving", on);
      };
      const checkState = () => {
        const s = pc.connectionState || pc.iceConnectionState;
        clearTimeout(leavingTimer);
        if (s === "disconnected" || s === "failed" || s === "closed") {
          leavingTimer = setTimeout(() => setLeaving(true), 800);
        } else {
          setLeaving(false);
        }
      };
      pc.onconnectionstatechange = checkState;
      pc.oniceconnectionstatechange = checkState;
      return pc;
    }

    let meterCtx = null, meterTimer = null, iAmSpeaking = false;
    function startSpeakingMeter() {
      try {
        meterCtx = new (window.AudioContext || window.webkitAudioContext)();
        const src = meterCtx.createMediaStreamSource(new MediaStream([rawStream.getAudioTracks()[0]]));
        const analyser = meterCtx.createAnalyser();
        analyser.fftSize = 512;
        src.connect(analyser);
        const data = new Uint8Array(analyser.fftSize);
        let quietFor = 0;
        meterTimer = setInterval(() => {
          const track = rawStream.getAudioTracks()[0];
          let loud = false;
          if (track && track.enabled) {
            analyser.getByteTimeDomainData(data);
            let peak = 0;
            for (let i = 0; i < data.length; i++) peak = Math.max(peak, Math.abs(data[i] - 128));
            loud = peak > 14;
          }
          if (loud) quietFor = 0; else quietFor += 100;
          const nowSpeaking = loud || (iAmSpeaking && quietFor < 400);
          if (nowSpeaking !== iAmSpeaking) {
            iAmSpeaking = nowSpeaking;
            const t = document.getElementById("tile-me");
            if (t) t.classList.toggle("speaking", iAmSpeaking);
            if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type: "speaking", on: iAmSpeaking }));
          }
        }, 100);
      } catch (e) {}
    }
    function sendMicState() {
      const t = rawStream && rawStream.getAudioTracks()[0];
      if (!t) return;
      micMutedState.me = !t.enabled;
      const tile = document.getElementById("tile-me");
      if (tile) tile.classList.toggle("muted", !t.enabled);
      if (!t.enabled && iAmSpeaking) {
        iAmSpeaking = false;
        if (tile) tile.classList.remove("speaking");
        ws.send(JSON.stringify({ type: "speaking", on: false }));
      }
      ws.send(JSON.stringify({ type: "micstate", off: !t.enabled }));
    }

    let bgMode = "none", bgImage = null, segmenter = null, bgCanvas = null, bgCtx = null, bgVideo = null, bgRunning = false, bgOutStream = null;
    function setOutgoingVideo(track) {
      Object.values(peers).forEach((pc) => {
        const sender = pc.getSenders().find((s) => s.track && s.track.kind === "video");
        if (sender) sender.replaceTrack(track);
      });
    }
    function currentCameraTrack() {
      return bgOutStream ? bgOutStream.getVideoTracks()[0] : rawStream.getVideoTracks()[0];
    }
    async function startBackground(mode) {
      bgMode = mode;
      if (mode === "none") {
        bgRunning = false;
        bgOutStream = null;
        localStream = new MediaStream([rawStream.getVideoTracks()[0], rawStream.getAudioTracks()[0]]);
        if (!screenStream) setOutgoingVideo(rawStream.getVideoTracks()[0]);
        addTile("me", myName + " (you)", localStream, true);
        return;
      }
      if (typeof SelfieSegmentation === "undefined") { showToast("Background", "Background tool could not load."); return; }
      if (!segmenter) {
        segmenter = new SelfieSegmentation({ locateFile: (f) => "https://cdn.jsdelivr.net/npm/@mediapipe/selfie_segmentation@0.1/" + f });
        segmenter.setOptions({ modelSelection: 1 });
        segmenter.onResults(drawBackgroundFrame);
        bgVideo = document.createElement("video");
        bgVideo.muted = true; bgVideo.playsInline = true;
        bgVideo.srcObject = new MediaStream([rawStream.getVideoTracks()[0]]);
        await bgVideo.play();
        bgCanvas = document.createElement("canvas");
        bgCanvas.width = 640; bgCanvas.height = 480;
        bgCtx = bgCanvas.getContext("2d");
      }
      bgOutStream = bgCanvas.captureStream(24);
      localStream = new MediaStream([bgOutStream.getVideoTracks()[0], rawStream.getAudioTracks()[0]]);
      if (!screenStream) setOutgoingVideo(bgOutStream.getVideoTracks()[0]);
      addTile("me", myName + " (you)", localStream, true);
      if (!bgRunning) { bgRunning = true; bgLoop(); }
    }
    async function bgLoop() {
      if (!bgRunning) return;
      try { await segmenter.send({ image: bgVideo }); } catch (e) {}
      requestAnimationFrame(bgLoop);
    }
    function drawBackgroundFrame(results) {
      const w = bgCanvas.width, h = bgCanvas.height;
      bgCtx.save();
      bgCtx.clearRect(0, 0, w, h);
      bgCtx.drawImage(results.segmentationMask, 0, 0, w, h);
      bgCtx.globalCompositeOperation = "source-in";
      bgCtx.drawImage(results.image, 0, 0, w, h);
      bgCtx.globalCompositeOperation = "destination-over";
      if (bgMode === "image" && bgImage) bgCtx.drawImage(bgImage, 0, 0, w, h);
      else { bgCtx.filter = "blur(14px)"; bgCtx.drawImage(results.image, 0, 0, w, h); bgCtx.filter = "none"; }
      bgCtx.restore();
    }

    function openGalleryDb() {
      return new Promise((resolve, reject) => {
        const req = indexedDB.open("friendsCallGallery", 1);
        req.onupgradeneeded = () => req.result.createObjectStore("pics", { keyPath: "id", autoIncrement: true });
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    async function galleryAll() {
      try {
        const db = await openGalleryDb();
        return await new Promise((resolve) => {
          const r = db.transaction("pics").objectStore("pics").getAll();
          r.onsuccess = () => resolve(r.result || []);
          r.onerror = () => resolve([]);
        });
      } catch (e) { return []; }
    }
    async function galleryAdd(dataUrl) {
      try {
        const db = await openGalleryDb();
        await new Promise((resolve) => {
          const tx = db.transaction("pics", "readwrite");
          tx.objectStore("pics").add({ data: dataUrl });
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
        });
      } catch (e) {}
    }
    async function galleryDelete(id) {
      try {
        const db = await openGalleryDb();
        await new Promise((resolve) => {
          const tx = db.transaction("pics", "readwrite");
          tx.objectStore("pics").delete(id);
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
        });
      } catch (e) {}
    }
    function shrinkImage(file) {
      return new Promise((resolve) => {
        const img = new Image();
        img.onload = () => {
          const c = document.createElement("canvas");
          c.width = 640; c.height = 480;
          c.getContext("2d").drawImage(img, 0, 0, 640, 480);
          resolve(c.toDataURL("image/jpeg", 0.8));
        };
        img.src = URL.createObjectURL(file);
      });
    }
    async function renderGallery() {
      const box = document.getElementById("bgGallery");
      box.innerHTML = "";
      const pics = await galleryAll();
      pics.forEach((p) => {
        const wrap = document.createElement("div");
        wrap.className = "thumbWrap";
        const im = document.createElement("img");
        im.src = p.data;
        im.className = "thumb";
        im.onclick = () => {
          const i = new Image();
          i.onload = () => { bgImage = i; startBackground("image"); bgPanel.style.display = "none"; };
          i.src = p.data;
        };
        const x = document.createElement("button");
        x.className = "thumbX";
        x.textContent = "X";
        x.onclick = async (ev) => { ev.stopPropagation(); await galleryDelete(p.id); renderGallery(); };
        wrap.appendChild(im); wrap.appendChild(x);
        box.appendChild(wrap);
      });
    }
    document.getElementById("bgBtn").onclick = () => {
      const opening = bgPanel.style.display !== "flex";
      bgPanel.style.display = opening ? "flex" : "none";
      if (opening) renderGallery();
    };
    document.getElementById("bgNone").onclick = () => { startBackground("none"); bgPanel.style.display = "none"; };
    document.getElementById("bgBlur").onclick = () => { startBackground("blur"); bgPanel.style.display = "none"; };
    document.getElementById("bgFile").onchange = async (e) => {
      const file = e.target.files[0];
      e.target.value = "";
      if (!file) return;
      const small = await shrinkImage(file);
      await galleryAdd(small);
      renderGallery();
    };    const msgEls = {};
    function addMessage(m) {
      const div = document.createElement("div");
      div.className = "msg";
      const who = document.createElement("b");
      who.textContent = m.name + ": ";
      applyNameColor(who, m.color);
      if (!m.color) who.style.color = colorFor(m.name);
      const text = document.createElement("span");
      text.textContent = m.text || "";
      let pic = null;
      if (m.image) {
        pic = document.createElement("img");
        pic.src = m.image;
        pic.onload = () => { messagesBox.scrollTop = messagesBox.scrollHeight; };
      }
      const rb = document.createElement("button");
      rb.className = "reactBtn";
      rb.textContent = "\u{1F642}";
      rb.title = "React";
      const reacts = document.createElement("div");
      reacts.className = "msgReacts";
      const mini = document.createElement("div");
      mini.className = "miniPicker";
      EMOJIS.forEach((em) => {
        const eb = document.createElement("button");
        eb.textContent = em;
        eb.onclick = (ev) => {
          ev.stopPropagation();
          ws.send(JSON.stringify({ type: "msgreact", msgId: m.msgId, emoji: em }));
          mini.style.display = "none";
        };
        mini.appendChild(eb);
      });
      rb.onclick = (ev) => {
        ev.stopPropagation();
        const open = mini.style.display === "flex";
        document.querySelectorAll(".miniPicker").forEach((p) => { p.style.display = "none"; });
        mini.style.display = open ? "none" : "flex";
      };
      div.appendChild(who); div.appendChild(text); if (pic) div.appendChild(pic); div.appendChild(rb); div.appendChild(mini); div.appendChild(reacts);
      messagesBox.appendChild(div);
      messagesBox.scrollTop = messagesBox.scrollHeight;
      msgEls[m.msgId] = { reacts, counts: {} };
      (m.reacts || []).forEach((r) => applyMsgReact(m.msgId, r.emoji, r.count));
    }
    function applyMsgReact(msgId, emoji, count) {
      const entry = msgEls[msgId];
      if (!entry) return;
      entry.counts[emoji] = count;
      entry.reacts.textContent = Object.keys(entry.counts).map((e) => e + " " + entry.counts[e]).join("   ");
    }

    async function startShare() {
      if (roomLocks.share || hostForced.share) { showToast("Host", "Screen sharing is turned off for you."); return; }
      try { screenStream = await navigator.mediaDevices.getDisplayMedia({ video: true }); } catch (e) { return; }
      const screenTrack = screenStream.getVideoTracks()[0];
      setOutgoingVideo(screenTrack);
      addTile("me", "You (sharing screen)", new MediaStream([screenTrack]), true, false);
      shareBtn.textContent = "Stop sharing";
      screenTrack.onended = stopShare;
    }
    function stopShare() {
      if (!screenStream) return;
      screenStream.getTracks().forEach((t) => t.stop());
      screenStream = null;
      setOutgoingVideo(currentCameraTrack());
      addTile("me", myName + " (you)", localStream, true, !rawStream.getVideoTracks()[0].enabled);
      shareBtn.textContent = "Share screen";
    }

    function leaveCall() {
      Object.keys(peers).forEach((id) => { peers[id].close(); delete peers[id]; });
      bgRunning = false;
      clearInterval(meterTimer);
      if (screenStream) screenStream.getTracks().forEach((t) => t.stop());
      if (rawStream) rawStream.getTracks().forEach((t) => t.stop());
      if (ws) { ws.onclose = null; ws.close(); }
      location.reload();
    }

    function connect(name, wantCall) {
      const proto = location.protocol === "https:" ? "wss" : "ws";
      ws = new WebSocket(proto + "://" + location.host);
      ws.onopen = () => {
        ws.send(JSON.stringify({
          type: "join", room: roomSelect.value, name,
          code: codeInput.value.trim(),
          hunterCode: hunterCodeInput.value.trim(),
          hunterToken: localStorage.getItem("hunterToken") || "",
          modCode: modCodeInput.value.trim(),
          modToken: localStorage.getItem("modToken") || "",
          deviceId,
          chatOnly: !wantCall
        }));
      };
      ws.onclose = () => { if (document.getElementById("call").style.display === "flex") location.reload(); };
      ws.onmessage = onServerMessage;
    }

    async function joinCall() {
      if (!currentUser) return;
      const name = currentUser.username;
      myName = name; saveNameIfWanted(); chatOnlyMode = false;
      errorBox.textContent = "";
      try {
        rawStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
      } catch (e) {
        errorBox.textContent = "Allow camera and microphone to join.";
        return;
      }
      localStream = rawStream;
      connect(name, true);
    }

    function joinChatOnly() {
      if (!currentUser) return;
      const name = currentUser.username;
      myName = name; saveNameIfWanted(); chatOnlyMode = true;
      errorBox.textContent = "";
      connect(name, false);
    }

    function showRoomList(rooms) {
      const el = document.getElementById("roomList");
      el.innerHTML = "";
      ["room1", "room2", "room3"].forEach((r, i) => {
        const who = rooms[r] || [];
        const line = document.createElement("div");
        line.textContent = "Room " + (i + 1) + ": " + (who.length ? who.length + " in call (" + who.join(", ") + ")" : "empty");
        el.appendChild(line);
      });
    }
    function applyForce(action, on) {
      hostForced[action] = on;
      if (action === "mute" && rawStream) {
        const t = rawStream.getAudioTracks()[0];
        if (on) { t.enabled = false; document.getElementById("mute").textContent = "Unmute"; sendMicState(); showToast("Host", "You were muted by the host."); }
        else showToast("Host", "You can unmute yourself again.");
      }
      if (action === "cam" && rawStream) {
        const t = rawStream.getVideoTracks()[0];
        if (on) {
          t.enabled = false;
          document.getElementById("cam").textContent = "Camera on";
          addTile("me", myName + " (you)", localStream, true, true);
          ws.send(JSON.stringify({ type: "camstate", off: true }));
          showToast("Host", "Your camera was turned off by the host.");
        } else showToast("Host", "You can turn your camera on again.");
      }
      if (action === "share") {
        if (on && screenStream) stopShare();
        showToast("Host", on ? "Screen sharing is turned off for you." : "You can share your screen again.");
      }
      if (action === "chat") {
        showToast("Host", on ? "Chat is turned off for you." : "You can chat again.");
      }
    }

    function chatBlocked() {
      return !isHost && (hostForced.chat || roomLocks.chat);
    }

    function renderBanned(list) {
      const box = document.getElementById("bannedList");
      box.innerHTML = "";
      if (!list.length) { box.textContent = "Nobody is banned."; return; }
      list.forEach((b) => {
        const row = document.createElement("div");
        row.className = "row";
        const s = document.createElement("span");
        s.textContent = b.name;
        const btn = document.createElement("button");
        btn.textContent = "Unban";
        btn.onclick = () => ws.send(JSON.stringify({ type: "hostunban", deviceId: b.deviceId }));
        row.appendChild(s); row.appendChild(btn);
        box.appendChild(row);
      });
    }
    function renderBanLog(list) {
      const box = document.getElementById("banLogList");
      box.innerHTML = "";
      if (!list.length) { box.textContent = "Nothing yet."; return; }
      list.slice().reverse().forEach((e) => {
        const row = document.createElement("div");
        row.className = "row";
        row.textContent = e.action + ": " + e.name + " (" + new Date(e.at).toLocaleString() + ")";
        box.appendChild(row);
      });
    }

    function renderPoll(p) {
      const box = document.getElementById("pollBox");
      if (!p) { box.style.display = "none"; return; }
      box.style.display = "block";
      document.getElementById("pollQ").textContent = p.question;
      const opts = document.getElementById("pollOpts");
      opts.innerHTML = "";
      const total = p.counts.reduce((a, b) => a + b, 0);
      p.options.forEach((o, i) => {
        const btn = document.createElement("button");
        btn.className = "opt" + (p.myVote === i ? " mine" : "");
        const pct = total ? Math.round((p.counts[i] / total) * 100) : 0;
        const fill = document.createElement("div");
        fill.className = "fill";
        fill.style.width = pct + "%";
        const txt = document.createElement("div");
        txt.className = "txt";
        const a = document.createElement("span"); a.textContent = o;
        const b = document.createElement("span"); b.textContent = p.counts[i] + " (" + pct + "%)";
        txt.appendChild(a); txt.appendChild(b);
        btn.appendChild(fill); btn.appendChild(txt);
        btn.onclick = () => ws.send(JSON.stringify({ type: "pollvote", option: i }));
        opts.appendChild(btn);
      });
    }
    async function onServerMessage(event) {
      const msg = JSON.parse(event.data);

      if (msg.type === "rooms") { showRoomList(msg.rooms); return; }

      if (msg.type === "error") {
        errorBox.textContent = msg.message;
        if (msg.clearToken) { localStorage.removeItem("hunterToken"); updateHunterBox(); }
        if (msg.clearModToken) { localStorage.removeItem("modToken"); updateModBox(); }
        if (msg.needModCode) { nameIsModded = true; updateModBox(); }
        if (rawStream) rawStream.getTracks().forEach((t) => t.stop());
        ws.onclose = null; ws.close();
        return;
      }

      if (msg.type === "kicked") { alert("You were removed from the call by the host."); leaveCall(); return; }
      if (msg.type === "banned") { alert("You have been banned by the host."); leaveCall(); return; }
      if (msg.type === "santa") { showSanta(msg.name); return; }
      if (msg.type === "announce") { showAnnouncement(msg.text); return; }
      if (msg.type === "force") { applyForce(msg.action, !!msg.on); return; }
      if (msg.type === "bans") { renderBanned(msg.banned); renderBanLog(msg.log); return; }
      if (msg.type === "poll") { renderPoll(msg.poll); return; }
      if (msg.type === "hunterToken") { if (rememberBox.checked) localStorage.setItem("hunterToken", msg.token); return; }
      if (msg.type === "modToken") { if (rememberBox.checked) localStorage.setItem("modToken", msg.token); return; }
      if (msg.type === "modcheck") { nameIsModded = !!msg.modded; updateModBox(); return; }
      if (msg.type === "modnotice") { showToast("Host", msg.text); return; }

      if (msg.type === "locks") {
        const before = roomLocks;
        roomLocks = msg.locks;
        if (!isHost) {
          if (roomLocks.mute && !before.mute && rawStream) {
            rawStream.getAudioTracks()[0].enabled = false;
            document.getElementById("mute").textContent = "Unmute";
            sendMicState();
            showToast("Host", "Everyone was muted by the host.");
          }
          if (roomLocks.cam && !before.cam && rawStream) {
            rawStream.getVideoTracks()[0].enabled = false;
            document.getElementById("cam").textContent = "Camera on";
            addTile("me", myName + " (you)", localStream, true, true);
            ws.send(JSON.stringify({ type: "camstate", off: true }));
            showToast("Host", "Everyone's cameras were turned off by the host.");
          }
          if (roomLocks.share && !before.share) {
            if (screenStream) stopShare();
            showToast("Host", "Screen sharing was turned off for everyone.");
          }
          if (roomLocks.chat && !before.chat) showToast("Host", "The chat was locked by the host.");
          if (!roomLocks.chat && before.chat) showToast("Host", "The chat was unlocked.");
        }
        const names = { mute: "hpMute", cam: "hpCam", share: "hpShare", chat: "hpChat" };
        Object.keys(names).forEach((k) => document.getElementById(names[k]).classList.toggle("on", !!roomLocks[k]));
        return;
      }

      if (msg.type === "joined") {
        myId = msg.id;
        isHost = !!msg.host;
        isFullHost = !!msg.fullHost;
        if (isHost) document.body.classList.add("isHost");
        if (isFullHost) document.body.classList.add("isFullHost");
        roomLocks = msg.locks || roomLocks;
        document.getElementById("join").style.display = "none";
        document.getElementById("accountBar").style.display = "none";
        document.getElementById("friendsPanel").style.display = "none";
        document.body.classList.remove("inApp");
        document.getElementById("call").style.display = "flex";
        document.getElementById("chatTitleText").textContent = "Chat - " + roomSelect.options[roomSelect.selectedIndex].text;
        startTimer(msg.startedAt || Date.now());
        if (msg.poll) renderPoll(msg.poll);
        if (chatOnlyMode) {
          chatPanel.style.display = "flex";
          chatPanel.style.width = "100%";
          document.getElementById("main").style.display = "none";
          const back = document.createElement("button");
          back.textContent = "Back";
          back.style.cssText = "margin:10px;padding:8px 14px;border:none;border-radius:8px;background:#d9435a;color:#fff;cursor:pointer;";
          back.onclick = leaveCall;
          chatPanel.insertBefore(back, chatPanel.firstChild);
        } else {
          if (!navigator.mediaDevices.getDisplayMedia) shareBtn.style.display = "none";
          rawStream.getVideoTracks()[0].enabled = false;
          rawStream.getAudioTracks()[0].enabled = false;
          document.getElementById("cam").textContent = "Camera on";
          document.getElementById("mute").textContent = "Unmute";
          micMutedState.me = true;
          addTile("me", myName + " (you)", localStream, true, true);
          ws.send(JSON.stringify({ type: "camstate", off: true }));
          ws.send(JSON.stringify({ type: "micstate", off: true }));
          startSpeakingMeter();
          if (window.__getMyColor && window.__getMyColor()) { setPersonColor("me", window.__getMyColor()); ws.send(JSON.stringify({ type: "setcolor", color: window.__getMyColor() })); }
        }
        (msg.history || []).forEach(addMessage);
        if (!chatOnlyMode) {
          for (const p of msg.peers) {
            if (p.camOff !== undefined) camOffState[p.id] = p.camOff;
            micMutedState[p.id] = p.micOff !== false;
            if (p.color) nameColors[p.id] = p.color;
            peerUsernames[p.id] = p.name;
            const pc = makePeer(p.id, p.name);
            const offer = await pc.createOffer();
            await pc.setLocalDescription(offer);
            ws.send(JSON.stringify({ type: "offer", to: p.id, offer }));
          }
        }
      }

      if (msg.type === "chat") {
        addMessage(msg);
        if (msg.fromId !== myId) {
          ding();
          if (chatPanel.style.display !== "flex") showToast(msg.name, msg.text || "sent a picture");
        }
      }

      if (msg.type === "msgreact") applyMsgReact(msg.msgId, msg.emoji, msg.count);

      if (msg.type === "typing") {
        typingBox.textContent = msg.names.length ? msg.names.join(", ") + (msg.names.length > 1 ? " are typing..." : " is typing...") : "";
      }

      if (msg.type === "camstate") {
        const tile = document.getElementById("tile-" + msg.id);
        camOffState[msg.id] = msg.off;
        if (tile) tile.classList.toggle("camoff", !!msg.off);
      }

      if (msg.type === "micstate") {
        const tile = document.getElementById("tile-" + msg.id);
        micMutedState[msg.id] = !!msg.off;
        if (tile) {
          tile.classList.toggle("muted", !!msg.off);
          if (msg.off) tile.classList.remove("speaking");
        }
      }

      if (msg.type === "speaking") {
        const tile = document.getElementById("tile-" + msg.id);
        if (tile) tile.classList.toggle("speaking", !!msg.on);
      }

      if (msg.type === "setcolor") { setPersonColor(msg.id, msg.color); return; }
      if (msg.type === "peerjoined") joinSound();

      if (msg.type === "react") floatEmoji(msg.fromId === myId ? "me" : msg.fromId, msg.emoji);

      if (msg.type === "offer") {
        peerUsernames[msg.from] = msg.name;
        const pc = makePeer(msg.from, msg.name);
        await pc.setRemoteDescription(msg.offer);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        ws.send(JSON.stringify({ type: "answer", to: msg.from, answer }));
        if (screenStream) setOutgoingVideo(screenStream.getVideoTracks()[0]);
      }
      if (msg.type === "answer" && peers[msg.from]) {
        await peers[msg.from].setRemoteDescription(msg.answer);
        if (screenStream) setOutgoingVideo(screenStream.getVideoTracks()[0]);
      }
      if (msg.type === "ice" && peers[msg.from]) {
        try { await peers[msg.from].addIceCandidate(msg.candidate); } catch {}
      }
      if (msg.type === "left") { removeTile(msg.id); leaveSound(); }
    }

    EMOJIS.forEach((em) => {
      const b = document.createElement("button");
      b.textContent = em;
      b.onclick = () => { ws.send(JSON.stringify({ type: "react", emoji: em })); picker.style.display = "none"; };
      picker.appendChild(b);
    });
    document.getElementById("react").onclick = () => { picker.style.display = picker.style.display === "flex" ? "none" : "flex"; };

    document.getElementById("go").onclick = joinCall;
    document.getElementById("chatOnly").onclick = joinChatOnly;
    codeInput.addEventListener("keydown", (e) => { if (e.key === "Enter") joinCall(); });

    document.getElementById("mute").onclick = (e) => {
      const t = rawStream.getAudioTracks()[0];
      if (!t.enabled && !isHost && (hostForced.mute || roomLocks.mute)) { showToast("Host", "The host has muted you."); return; }
      t.enabled = !t.enabled;
      e.target.textContent = t.enabled ? "Mute" : "Unmute";
      sendMicState();
    };
    document.getElementById("cam").onclick = (e) => {
      const t = rawStream.getVideoTracks()[0];
      if (!t.enabled && !isHost && (hostForced.cam || roomLocks.cam)) { showToast("Host", "The host has turned your camera off."); return; }
      t.enabled = !t.enabled;
      e.target.textContent = t.enabled ? "Camera off" : "Camera on";
      addTile("me", myName + " (you)", localStream, true, !t.enabled);
      ws.send(JSON.stringify({ type: "camstate", off: !t.enabled }));
    };
    shareBtn.onclick = () => { if (screenStream) stopShare(); else startShare(); };
    document.getElementById("chatBtn").onclick = () => {
      chatPanel.style.display = chatPanel.style.display === "flex" ? "none" : "flex";
      if (chatPanel.style.display === "flex") {
        messagesBox.scrollTop = messagesBox.scrollHeight;
        document.getElementById("chatInput").focus();
      }
    };

    document.getElementById("hpSanta").onclick = () => { ws.send(JSON.stringify({ type: "hostsanta" })); hostPanel.style.display = "none"; };
    document.getElementById("hpAnnounce").onclick = () => {
      const text = prompt("What should the announcement say?");
      if (text && text.trim()) ws.send(JSON.stringify({ type: "hostannounce", text: text.trim() }));
      hostPanel.style.display = "none";
    };
    document.getElementById("hpPoll").onclick = () => {
      const q = prompt("Poll question?");
      if (!q || !q.trim()) return;
      const o = prompt("Options, separated by commas (2 to 6). Example: Pizza, Tacos, Burgers");
      if (!o) return;
      const options = o.split(",").map((x) => x.trim()).filter(Boolean).slice(0, 6);
      if (options.length < 2) { showToast("Poll", "A poll needs at least 2 options."); return; }
      ws.send(JSON.stringify({ type: "hostpoll", question: q.trim(), options }));
      hostPanel.style.display = "none";
    };
    document.getElementById("pollClose").onclick = () => ws.send(JSON.stringify({ type: "hostpollclose" }));
    document.getElementById("hpRoomCode").onclick = () => {
      const c = prompt("New Room 3 password (letters or numbers):");
      if (c && c.trim()) { ws.send(JSON.stringify({ type: "hostroomcode", code: c.trim() })); showToast("Host", "Room 3 password changed."); }
    };
    document.getElementById("hpMod").onclick = () => {
      const n = prompt("What name do you want to mod?");
      if (n && n.trim()) ws.send(JSON.stringify({ type: "hostmod", name: n.trim() }));
      hostPanel.style.display = "none";
    };
    document.getElementById("hpUnmod").onclick = () => {
      const n = prompt("What name do you want to unmod?");
      if (n && n.trim()) ws.send(JSON.stringify({ type: "hostunmod", name: n.trim() }));
      hostPanel.style.display = "none";
    };
    document.getElementById("hostBtn").onclick = () => { hostPanel.style.display = hostPanel.style.display === "flex" ? "none" : "flex"; };
    [["hpMute", "mute"], ["hpCam", "cam"], ["hpShare", "share"], ["hpChat", "chat"]].forEach(([btnId, key]) => {
      document.getElementById(btnId).onclick = () => {
        ws.send(JSON.stringify({ type: "hostlock", key, on: !roomLocks[key] }));
      };
    });

    let typingTimer = null, iAmTyping = false;
    document.getElementById("chatInput").addEventListener("input", () => {
      if (chatBlocked()) return;
      if (!iAmTyping) { iAmTyping = true; ws.send(JSON.stringify({ type: "typing", on: true })); }
      clearTimeout(typingTimer);
      typingTimer = setTimeout(() => { iAmTyping = false; ws.send(JSON.stringify({ type: "typing", on: false })); }, 1800);
    });
    document.getElementById("chatForm").onsubmit = (e) => {
      e.preventDefault();
      if (chatBlocked()) { showToast("Host", "Chat is turned off for you."); return; }
      const input = document.getElementById("chatInput");
      const text = input.value.trim();
      if (!text) return;
      ws.send(JSON.stringify({ type: "chat", text }));
      input.value = "";
      iAmTyping = false;
      ws.send(JSON.stringify({ type: "typing", on: false }));
    };
    document.getElementById("picFile").onchange = (e) => {
      const file = e.target.files[0];
      e.target.value = "";
      if (chatBlocked()) { showToast("Host", "Chat is turned off for you."); return; }
      if (!file || !file.type.startsWith("image/")) return;
      if (file.size > 2 * 1024 * 1024) { showToast("Picture", "That picture is over 2 MB. Try a smaller one."); return; }
      const reader = new FileReader();
      reader.onload = () => ws.send(JSON.stringify({ type: "chat", text: "", image: reader.result }));
      reader.readAsDataURL(file);
    };
    document.addEventListener("click", () => {
      document.querySelectorAll(".miniPicker").forEach((p) => { p.style.display = "none"; });
    });
    document.getElementById("leave").onclick = leaveCall;
    document.getElementById("chatClose").onclick = () => {
      if (chatOnlyMode) { leaveCall(); return; }
      chatPanel.style.display = "none";
    };
    document.getElementById("hostClose").onclick = () => { hostPanel.style.display = "none"; };
    window.addEventListener("beforeunload", () => { if (ws) ws.close(); });

    // ---- color wheel: saved with Remember me, shown to everyone ----
    function applyNameColor(el, color) {
      el.classList.remove("goldText");
      el.style.color = "";
      if (color === "gold") el.classList.add("goldText");
      else if (color) el.style.color = color;
    }
    function applyAvatarColor(id, color) {
      const tile = document.getElementById("tile-" + id);
      if (!tile) return;
      const circle = tile.querySelector(".avatar div");
      if (!circle) return;
      circle.classList.remove("goldBg");
      if (color === "gold") { circle.style.background = ""; circle.classList.add("goldBg"); }
      else if (color) circle.style.background = color;
    }
    function setPersonColor(id, color) {
      nameColors[id] = color || "";
      applyAvatarColor(id, color);
    }
    (function colorWheel() {
      const panel = document.getElementById("colorPanel");
      const wheel = document.getElementById("colorWheel");
      const light = document.getElementById("colorLight");
      const btn = document.getElementById("colorBtn");
      const ctx = wheel.getContext("2d");
      const R = 90;
      let myColor = "";

      function drawWheel() {
        const img = ctx.createImageData(180, 180);
        const l = Number(light.value);
        for (let y = 0; y < 180; y++) {
          for (let x = 0; x < 180; x++) {
            const dx = x - R, dy = y - R;
            const dist = Math.sqrt(dx * dx + dy * dy);
            const i = (y * 180 + x) * 4;
            if (dist > R) { img.data[i + 3] = 0; continue; }
            const h = (Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360;
            const s = (dist / R) * 100;
            const rgb = hslToRgb(h, s, l);
            img.data[i] = rgb[0]; img.data[i + 1] = rgb[1]; img.data[i + 2] = rgb[2]; img.data[i + 3] = 255;
          }
        }
        ctx.putImageData(img, 0, 0);
      }
      function hslToRgb(h, s, l) {
        s /= 100; l /= 100;
        const k = (n) => (n + h / 30) % 12;
        const a = s * Math.min(l, 1 - l);
        const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
        return [Math.round(f(0) * 255), Math.round(f(8) * 255), Math.round(f(4) * 255)];
      }
      function toHex(rgb) {
        return "#" + rgb.map((v) => v.toString(16).padStart(2, "0")).join("");
      }

      function chooseColor(c, save) {
        myColor = c;
        if (c === "gold") {
          document.documentElement.style.setProperty("--accent", "#ffd700");
          btn.style.background = "linear-gradient(90deg, #b8860b, #ffd700, #fff6b0, #ffd700, #b8860b)";
          btn.style.color = "#3a2a00";
        } else if (c) {
          document.documentElement.style.setProperty("--accent", c);
          btn.style.background = c;
          btn.style.color = "#fff";
        } else {
          document.documentElement.style.removeProperty("--accent");
          btn.style.background = "";
          btn.style.color = "";
        }
        if (typeof myId !== "undefined" && myId) setPersonColor("me", c);
        if (typeof ws !== "undefined" && ws && ws.readyState === 1) ws.send(JSON.stringify({ type: "setcolor", color: c }));
        if (save) {
          if (rememberBox.checked && c) localStorage.setItem("accentColor", c);
          else if (!c) localStorage.removeItem("accentColor");
        }
      }
      window.__chooseColor = chooseColor;
      window.__getMyColor = () => myColor;

      function pickAt(e) {
        const rect = wheel.getBoundingClientRect();
        const x = (e.clientX - rect.left) * (180 / rect.width);
        const y = (e.clientY - rect.top) * (180 / rect.height);
        const dx = x - R, dy = y - R;
        if (Math.sqrt(dx * dx + dy * dy) > R) return;
        const px = ctx.getImageData(Math.max(0, Math.min(179, Math.round(x))), Math.max(0, Math.min(179, Math.round(y))), 1, 1).data;
        chooseColor(toHex([px[0], px[1], px[2]]), true);
      }
      let dragging = false;
      wheel.addEventListener("pointerdown", (e) => { dragging = true; pickAt(e); });
      wheel.addEventListener("pointermove", (e) => { if (dragging) pickAt(e); });
      window.addEventListener("pointerup", () => { dragging = false; });
      light.addEventListener("input", drawWheel);

      document.getElementById("goldBtn").onclick = () => chooseColor("gold", true);
      document.getElementById("colorReset").onclick = () => chooseColor("", true);
      btn.onclick = () => { panel.style.display = panel.style.display === "flex" ? "none" : "flex"; };

      drawWheel();

      const savedColor = localStorage.getItem("accentColor");
      if (savedColor) chooseColor(savedColor, false);

      function syncSavedColor() {
        if (rememberBox.checked && myColor) localStorage.setItem("accentColor", myColor);
        else if (!rememberBox.checked) localStorage.removeItem("accentColor");
      }
      document.getElementById("go").addEventListener("click", syncSavedColor);
      document.getElementById("chatOnly").addEventListener("click", syncSavedColor);
      rememberBox.addEventListener("change", syncSavedColor);
    })();

    // the small connection that shows who is in each room on the join screen
    (function watchRooms() {
      const proto = location.protocol === "https:" ? "wss" : "ws";
      const peek = new WebSocket(proto + "://" + location.host);
      peek.onopen = () => { peek.send(JSON.stringify({ type: "watchrooms" })); checkModName(); };
      peek.onmessage = (e) => {
        const m = JSON.parse(e.data);
        if (m.type === "rooms") showRoomList(m.rooms);
        if (m.type === "modcheck") { nameIsModded = !!m.modded; updateModBox(); }
      };
      window.__peek = peek;
    })();
  <​/script>
<​/body>
<​/html>`;

app.get("/", (req, res) => res.type("html").send(PAGE));

const PORT = process.env.PORT || 3000;
setupDatabase()
  .then(() => {
    server.listen(PORT, () => console.log("Running on port " + PORT));
  })
  .catch((e) => {
    console.log("Database setup failed:", e.message);
    process.exit(1);
  });
