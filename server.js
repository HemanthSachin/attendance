// server.js
const path = require("path");
const express = require("express");
const cors = require("cors");

const app = express();
const PORT = process.env.PORT || 3000;

// --- Middleware ---
app.use(express.json());
app.use(cors()); // allow cross-origin requests (OK for LAN/dev)

// Serve static website from /public (put attendance.html here)
app.use(express.static(path.join(__dirname, "public")));

// --- In-memory store (simple) ---
/** @type {Array<{name:string, uid:string, action:'login'|'logout', deviceId:string, serverTime:string}>} */
const events = [];

// --- SSE clients set ---
/** @type {Set<import('http').ServerResponse>} */
const sseClients = new Set();

/**
 * Helper: broadcast one record to all SSE clients
 */
function broadcast(record) {
  const payload = `data: ${JSON.stringify(record)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(payload);
    } catch {
      // ignore broken pipe, client will be removed on 'close'
    }
  }
}

// --- SSE endpoint for live updates ---
app.get("/attendance/stream", (req, res) => {
  // SSE headers
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  // For proxies/heroku (optional):
  // res.setHeader("X-Accel-Buffering", "no");

  // Flush headers if available
  if (typeof res.flushHeaders === "function") res.flushHeaders();

  // Initial comment (keeps some proxies happy)
  res.write(": connected\n\n");

  // Add to client set
  sseClients.add(res);

  // Keepalive ping every 25s (prevents idle timeouts)
  const ping = setInterval(() => {
    try { res.write(": ping\n\n"); } catch {}
  }, 25000);

  // Cleanup when client disconnects
  req.on("close", () => {
    clearInterval(ping);
    sseClients.delete(res);
    try { res.end(); } catch {}
  });
});

// --- POST: receive attendance event from ESP32 ---
/**
 * Body JSON example:
 * { "name":"Sandhiya", "uid":"A2:DD:10:01", "action":"login", "deviceId":"esp32-entrance-1" }
 */
app.post("/attendance", (req, res) => {
  const { name, uid, action, deviceId } = req.body || {};
  if (!name || !uid || !action) {
    return res
      .status(400)
      .json({ ok: false, error: "name, uid, action are required" });
  }
  if (action !== "login" && action !== "logout") {
    return res
      .status(400)
      .json({ ok: false, error: "action must be 'login' or 'logout'" });
  }

  const record = {
    name: String(name),
    uid: String(uid),
    action,
    deviceId: deviceId ? String(deviceId) : "esp32-1",
    serverTime: new Date().toISOString(),
  };

  events.push(record);
  console.log("[ATTENDANCE]", record);

  // push to live clients
  broadcast(record);

  return res.json({ ok: true });
});

// --- GET: list all events (simple feed) ---
app.get("/attendance", (req, res) => {
  res.json({ count: events.length, events });
});

// Optional: redirect root to your page
app.get("/", (req, res) => {
  res.redirect("/attendance.html");
});

// --- Start server ---
app.listen(PORT, "0.0.0.0", () => {
  console.log(`Attendance server running on http://0.0.0.0:${PORT}`);
  console.log(`Open http://localhost:${PORT}/attendance.html`);
});
