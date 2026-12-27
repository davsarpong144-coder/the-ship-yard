const http = require("http");
const express = require("express");
const cors = require("cors");
const { WebSocketServer } = require("ws");

const app = express();
app.use(cors({ origin: true }));
app.use(express.json({ limit: "25mb" }));

// Multi-App Tenant Registry (Diary Book + unlimited future MVPs & standard apps)
const hostedApps = new Map([
  ["diary-book", {
    appId: "diary-book",
    name: "Diary Book • Inspiring Living Legacy",
    frontendUrl: "https://vercel.app",
    backendUrl: "https://onrender.com",
    cdnProvider: "Cloudflare + R2",
    status: "active",
    registeredAt: new Date().toISOString()
  }]
]);

const server = http.createServer(app);

// Dedicated WebSocket Servers (noServer mode for clean path routing)
const videoWss = new WebSocketServer({ noServer: true });
const smsWss = new WebSocketServer({ noServer: true });
const messengerWss = new WebSocketServer({ noServer: true });

function attachChannelHandlers(wss, channelName) {
  wss.on("connection", (ws, req) => {
    const u = new URL(req.url, "http://localhost");
    ws.appId = u.searchParams.get("appId") || "diary-book";
    ws.userId = u.searchParams.get("userId") || "guest";

    ws.send(JSON.stringify({
      channel: channelName,
      event: "socket:connected",
      appId: ws.appId,
      active_peers: wss.clients.size,
      ts: Date.now()
    }));

    ws.on("message", (raw) => {
      try {
        const msg = JSON.parse(String(raw));
        broadcastToApp(wss, ws.appId, channelName, msg.event || "relay", msg.data || msg, ws);
      } catch {}
    });
  });
}

function broadcastToApp(wss, appId, channel, event, data, excludeWs = null) {
  const payload = JSON.stringify({ channel, appId, event, data, ts: Date.now() });
  let count = 0;
  for (const client of wss.clients) {
    if (client !== excludeWs && client.readyState === 1 && (!appId || client.appId === appId)) {
      client.send(payload);
      count++;
    }
  }
  return count;
}

attachChannelHandlers(videoWss, "video-socket");
attachChannelHandlers(smsWss, "sms-socket");
attachChannelHandlers(messengerWss, "messenger-socket");

server.on("upgrade", (req, socket, head) => {
  const pathname = new URL(req.url, "http://localhost").pathname;
  if (pathname === "/ws/video") {
    videoWss.handleUpgrade(req, socket, head, (ws) => videoWss.emit("connection", ws, req));
  } else if (pathname === "/ws/sms") {
    smsWss.handleUpgrade(req, socket, head, (ws) => smsWss.emit("connection", ws, req));
  } else if (pathname === "/ws/messenger") {
    messengerWss.handleUpgrade(req, socket, head, (ws) => messengerWss.emit("connection", ws, req));
  } else {
    socket.destroy();
  }
});

// ============================================================================
// 1. FRONTEND & MULTI-APP REGISTRY API
// ============================================================================
app.get("/", (req, res) => {
  res.json({
    platform: "THE SHIP YARD",
    tagline: "All-in-One Multi-App Infrastructure (Frontend API, Backend API, Video Socket, SMS Socket, Messenger Socket)",
    edge: "Cloudflare CDN + R2 Zero-Egress Ready",
    hosted_apps_count: hostedApps.size,
    endpoints: {
      health: "/api/shipyard/health",
      apps_registry: "/api/shipyard/apps",
      video_socket: "WS /ws/video?appId=<appId>",
      sms_socket: "WS /ws/sms?appId=<appId>",
      messenger_socket: "WS /ws/messenger?appId=<appId>"
    }
  });
});

app.get("/api/shipyard/apps", (req, res) => {
  res.json({ ok: true, apps: Array.from(hostedApps.values()) });
});

app.post("/api/shipyard/apps/register", (req, res) => {
  const { appId, name, frontendUrl = "", backendUrl = "" } = req.body || {};
  if (!appId || !name) return res.status(400).json({ error: "appId and name are required" });
  const record = {
    appId: String(appId).trim().toLowerCase(),
    name: String(name).trim(),
    frontendUrl,
    backendUrl,
    cdnProvider: "Cloudflare + R2",
    status: "active",
    registeredAt: new Date().toISOString()
  };
  hostedApps.set(record.appId, record);
  res.json({ ok: true, app: record, total_apps: hostedApps.size });
});

// ============================================================================
// 2. BACKEND HEALTH & TELEMETRY API
// ============================================================================
app.get("/api/shipyard/health", (req, res) => {
  res.json({
    ok: true,
    shipyard: "online",
    hosted_apps: hostedApps.size,
    sockets: {
      video_peers: videoWss.clients.size,
      sms_peers: smsWss.clients.size,
      messenger_peers: messengerWss.clients.size
    }
  });
});

// ============================================================================
// 3. VIDEO SOCKET API (WebRTC Signaling & Live Stream Events)
// ============================================================================
app.post("/api/v1/video/signal", (req, res) => {
  const { appId = "diary-book", roomId = "main", event = "video:signal", payload = {} } = req.body || {};
  const delivered = broadcastToApp(videoWss, appId, "video-socket", event, { roomId, ...payload });
  res.json({ ok: true, channel: "video-socket", appId, delivered });
});

// ============================================================================
// 4. SMS SOCKET API (Arkesel / Hubtel Ghana Carrier Dispatch + Live WS Status)
// ============================================================================
app.post("/api/v1/sms/dispatch", async (req, res) => {
  const { appId = "diary-book", to = "", message = "" } = req.body || {};
  let digits = String(to).replace(/[^0-9]/g, "");
  if (digits.startsWith("0") && digits.length === 10) digits = "233" + digits.slice(1);
  if (!digits || digits.length < 11 || !message) {
    return res.status(400).json({ error: "Valid phone number and message are required" });
  }

  broadcastToApp(smsWss, appId, "sms-socket", "sms:queued", { to: "+" + digits });

  const arkeselKey = (process.env.ARKESEL_API_KEY || "").trim();
  const senderId = (process.env.SMS_SENDER_ID || "diary book").slice(0, 11);

  if (arkeselKey) {
    try {
      const url = "https://sms.arkesel.com/sms/api?action=send-sms&api_key=" + encodeURIComponent(arkeselKey) +
        "&to=" + encodeURIComponent(digits) + "&from=" + encodeURIComponent(senderId) +
        "&sms=" + encodeURIComponent(message) + "&response=json";
      const r = await fetch(url);
      const d = await r.json().catch(() => ({}));
      const ok = r.ok && (d.code === "ok" || d.status === "success");
      broadcastToApp(smsWss, appId, "sms-socket", ok ? "sms:delivered" : "sms:failed", { to: "+" + digits, raw: d });
      return res.json({ ok, provider: "arkesel", to: "+" + digits, raw: d });
    } catch (e) {
      broadcastToApp(smsWss, appId, "sms-socket", "sms:failed", { to: "+" + digits, error: e.message });
      return res.status(502).json({ ok: false, error: e.message });
    }
  }

  broadcastToApp(smsWss, appId, "sms-socket", "sms:sandbox", { to: "+" + digits, message });
  return res.json({ ok: true, provider: "sandbox", to: "+" + digits });
});

// ============================================================================
// 5. MESSENGER SOCKET API (Multi-App DMs, Typing, Reactions, Read Receipts)
// ============================================================================
app.post("/api/v1/messenger/emit", (req, res) => {
  const { appId = "diary-book", event = "message:new", payload = {} } = req.body || {};
  const delivered = broadcastToApp(messengerWss, appId, "messenger-socket", event, payload);
  res.json({ ok: true, channel: "messenger-socket", appId, delivered });
});

const PORT = process.env.PORT || 8080;
server.listen(PORT, () => {
  console.log("THE SHIP YARD — 5-Engine Multi-App Infrastructure running on port " + PORT);
});
