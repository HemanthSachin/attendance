const path = require("path");
const fs = require("fs");
const express = require("express");
const cors = require("cors");
const multer = require("multer");
const Database = require("better-sqlite3");

const app = express();
const PORT = process.env.PORT || 3000;

// ---------- Paths ----------
const ROOT_DIR   = __dirname;
const DATA_DIR   = path.join(ROOT_DIR, "data");
const PUBLIC_DIR = path.join(ROOT_DIR, "public");
const AVATAR_DIR = path.join(PUBLIC_DIR, "avatars");
const DB_FILE    = path.join(DATA_DIR, "attendance.db");

// Ensure directories
for (const dir of [DATA_DIR, PUBLIC_DIR, AVATAR_DIR]) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

// ---------- SQLite ----------
const db = new Database(DB_FILE);
db.pragma("journal_mode = WAL");

db.exec(`
CREATE TABLE IF NOT EXISTS users(
  uid    TEXT PRIMARY KEY,
  name   TEXT NOT NULL,
  avatar INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS events(
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  uid        TEXT,
  name       TEXT,
  action     TEXT CHECK(action IN ('login','logout')) NOT NULL,
  deviceId   TEXT,
  serverTime TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS devices(
  id       TEXT PRIMARY KEY,
  lastSeen TEXT NOT NULL,
  rssi     INTEGER
);
CREATE TABLE IF NOT EXISTS meta(
  key   TEXT PRIMARY KEY,
  value TEXT
);
`);

const getMeta = db.prepare(`SELECT value FROM meta WHERE key=?`);
const setMeta = db.prepare(`
  INSERT INTO meta(key,value) VALUES(?,?)
  ON CONFLICT(key) DO UPDATE SET value=excluded.value
`);

function getUsersVersion() {
  const row = getMeta.get("usersVersion");
  return row ? Number(row.value) : 1;
}
function bumpUsersVersion() {
  const v = getUsersVersion() + 1;
  setMeta.run("usersVersion", String(v));
  return v;
}

// Seed initial users once
if (db.prepare(`SELECT COUNT(*) AS n FROM users`).get().n === 0) {
  const seed = db.prepare(`INSERT INTO users(uid,name,avatar) VALUES(?,?,0)`);
  const init = [
    ["2F:0A:9D:DA","Mohamed Arsath"],
    ["6F:A0:97:DA","Dharsini J"],
    ["42:59:0D:01","Mohamed Ilham Khan"],
    ["A2:DD:10:01","Sandhiya"],
    ["9F:8B:9E:DA","Vignesh Pandiyan"],
    ["D2:33:13:01","Osama Rahmani"],
    ["F2:06:0F:01","Rishi Ram"],
    ["CF:5B:A2:DA","Hemanth Sachin M"],
    ["0F:81:9D:DA","Priyadharsini"],
    ["12:6A:23:01","Ajmeer Kaja Mohideen"]
  ];
  const tx = db.transaction(() => init.forEach(([u,n]) => seed.run(u,n)));
  tx();
  setMeta.run("usersVersion", "1");
}

// ---------- Middleware ----------
app.use(cors());
app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: true }));
app.use(express.static(PUBLIC_DIR)); // serves /attendance.html, /avatars/*, etc.

// ---------- Helpers ----------
const UID_RX   = /^([0-9A-Fa-f]{2}:){3,9}[0-9A-Fa-f]{2}$/; // 4–10 bytes "AA:BB:.."
const normUID  = (u) => String(u).toUpperCase().trim();
const nowISO   = () => new Date().toISOString();
const safeUID  = (uid) => normUID(uid).replace(/:/g, "-").replace(/[^0-9A-F\-]/g,"");
const avatarFsPath = (uid) => path.join(AVATAR_DIR, `${safeUID(uid)}.jpg`);
const avatarUrl    = (uid) => `/avatars/${safeUID(uid)}.jpg`;

// ---------- SSE ----------
const sseClients = new Set();
function sseBroadcast(record) {
  const payload = `data: ${JSON.stringify(record)}\n\n`;
  for (const res of sseClients) { try { res.write(payload); } catch {} }
}
app.get("/attendance/stream", (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.write(": connected\n\n");
  sseClients.add(res);
  const ping = setInterval(() => { try { res.write(": ping\n\n"); } catch {} }, 25000);
  req.on("close", () => { clearInterval(ping); sseClients.delete(res); try { res.end(); } catch {} });
});

// ---------- Attendance ----------
const stmtInsertEvent  = db.prepare(`INSERT INTO events(uid,name,action,deviceId,serverTime) VALUES(?,?,?,?,?)`);
const stmtUsersByUID   = db.prepare(`SELECT uid,name,avatar FROM users WHERE uid=?`);
const stmtAllEvents    = db.prepare(`SELECT * FROM events ORDER BY serverTime ASC`);
const stmtEventsByName = db.prepare(`SELECT * FROM events WHERE name=? ORDER BY serverTime ASC`);

app.post("/attendance", (req, res) => {
  const { uid, action } = req.body || {};
  let { name, deviceId } = req.body || {};
  if (!uid || !action) return res.status(400).json({ ok:false, error:"uid and action required" });
  if (!["login","logout"].includes(action)) return res.status(400).json({ ok:false, error:"Invalid action" });

  const uidN = normUID(uid);
  if (!name) {
    const u = stmtUsersByUID.get(uidN);
    if (u) name = u.name;
  }
  if (!name) name = "Unknown";

  const rec = { uid: uidN, name, action, deviceId: deviceId || "esp32-1", serverTime: nowISO() };
  stmtInsertEvent.run(rec.uid, rec.name, rec.action, rec.deviceId, rec.serverTime);
  upsertDevice(rec.deviceId, null);
  sseBroadcast(rec);
  res.json({ ok:true });
});

app.get("/attendance", (req, res) => {
  res.json({ events: stmtAllEvents.all() });
});

// CSV export (?name= optional)
app.get("/attendance/export", (req, res) => {
  const name = req.query.name ? String(req.query.name) : null;
  const rows = name ? stmtEventsByName.all(name) : stmtAllEvents.all();
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${name ? name.replace(/\s+/g,'_')+'_' : ''}attendance.csv"`);
  res.write("id,uid,name,action,deviceId,serverTime\r\n");
  for (const r of rows) {
    const line = [
      r.id,
      `"${r.uid||""}"`,
      `"${(r.name||"").replace(/"/g,'""')}"`,
      r.action,
      `"${(r.deviceId||"").replace(/"/g,'""')}"`,
      `"${r.serverTime}"`
    ].join(",");
    res.write(line + "\r\n");
  }
  res.end();
});

// ---------- Users ----------
const stmtAllUsers          = db.prepare(`SELECT uid,name,avatar FROM users ORDER BY name ASC`);
const stmtInsertUser        = db.prepare(`INSERT INTO users(uid,name,avatar) VALUES(?,?,0)`);
const stmtUpdateUser        = db.prepare(`UPDATE users SET name=? WHERE uid=?`);
const stmtDeleteUser        = db.prepare(`DELETE FROM users WHERE uid=?`);
const stmtDeleteEventsByUID = db.prepare(`DELETE FROM events WHERE uid=?`);

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, AVATAR_DIR),
  filename:    (req, file, cb) => cb(null, `${safeUID(req.params.uid)}.jpg`)
});
const upload = multer({ storage, limits:{ fileSize: 2 * 1024 * 1024 } }); // 2MB

app.get("/users", (req, res) => {
  const list = stmtAllUsers.all();
  const users = list.map(u => ({ uid: u.uid, name: u.name, avatarUrl: u.avatar ? avatarUrl(u.uid) : null }));
  res.json({ version: getUsersVersion(), users });
});

app.get("/users/version", (req, res) => {
  res.json({ version: getUsersVersion() });
});

app.post("/users", (req, res) => {
  let { uid, name } = req.body || {};
  if (!uid || !name) return res.status(400).json({ ok:false, error:"uid and name required" });
  uid = normUID(uid);
  if (!UID_RX.test(uid)) return res.status(400).json({ ok:false, error:"UID must be AA:BB:CC:DD (4–10 bytes)" });
  if (stmtUsersByUID.get(uid)) return res.status(409).json({ ok:false, error:"UID already exists" });
  stmtInsertUser.run(uid, String(name).trim());
  res.json({ ok:true, version: bumpUsersVersion() });
});

app.put("/users/:uid", (req, res) => {
  const uid = normUID(req.params.uid);
  const { name } = req.body || {};
  if (!name) return res.status(400).json({ ok:false, error:"name required" });
  stmtUpdateUser.run(String(name).trim(), uid);
  res.json({ ok:true, version: bumpUsersVersion() });
});

app.delete("/users/:uid", (req, res) => {
  const uid = normUID(req.params.uid);
  // remove avatar if exists
  const p = avatarFsPath(uid);
  if (fs.existsSync(p)) { try { fs.unlinkSync(p); } catch {} }
  stmtDeleteUser.run(uid);
  stmtDeleteEventsByUID.run(uid);
  res.json({ ok:true, version: bumpUsersVersion() });
});

app.post("/users/:uid/avatar", upload.single("avatar"), (req, res) => {
  db.prepare(`UPDATE users SET avatar=1 WHERE uid=?`).run(normUID(req.params.uid));
  res.json({ ok:true, version: bumpUsersVersion(), avatarUrl: avatarUrl(req.params.uid) });
});

// ---------- Devices ----------
const stmtUpsertDevice = db.prepare(`
  INSERT INTO devices(id,lastSeen,rssi) VALUES(?,?,?)
  ON CONFLICT(id) DO UPDATE SET lastSeen=excluded.lastSeen, rssi=excluded.rssi
`);
const stmtAllDevices = db.prepare(`SELECT id,lastSeen,rssi FROM devices ORDER BY id ASC`);

function upsertDevice(id, rssi) {
  stmtUpsertDevice.run(String(id), nowISO(), rssi == null ? null : Number(rssi));
}

app.post("/device/heartbeat", (req, res) => {
  const { deviceId, rssi } = req.body || {};
  if (!deviceId) return res.status(400).json({ ok:false, error:"deviceId required" });
  upsertDevice(deviceId, rssi);
  res.json({ ok:true });
});

app.get("/devices", (req, res) => {
  const now = Date.now();
  const devices = stmtAllDevices.all().map(d => {
    const ts = Date.parse(d.lastSeen);
    const online = Number.isFinite(ts) ? (now - ts) < 20000 : false;
    return { id: d.id, lastSeen: d.lastSeen, rssi: d.rssi, online };
  });
  res.json({ devices });
});

// ---------- Root ----------
app.get("/", (req, res) => res.redirect("/attendance.html"));

// ---------- Start ----------
app.listen(PORT, "0.0.0.0", () => {
  console.log(`Server running → http://10.18.210.168:${PORT}/attendance.html`);
});
