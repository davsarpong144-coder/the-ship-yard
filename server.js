const { S3Client, PutObjectCommand } = require("@aws-sdk/client-s3");
const { getSignedUrl } = require("@aws-sdk/s3-request-presigner");
const multer = require("multer");
const uploadMem = multer({ storage: multer.memoryStorage(), limits: { fileSize: 100 * 1024 * 1024 } });

function getR2Client() {
  const endpoint = (process.env.R2_S3_ENDPOINT || "https://cloudflarestorage.com").trim();
  const accessKeyId = (process.env.R2_ACCESS_KEY_ID || "").trim();
  const secretAccessKey = (process.env.R2_SECRET_ACCESS_KEY || "").trim();
  if (!accessKeyId || !secretAccessKey) return null;
  return new S3Client({
    region: "auto",
    endpoint,
    credentials: { accessKeyId, secretAccessKey }
  });
}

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


// ============================================================================
// 6. VISUAL SHIPYARD COMMAND DASHBOARD (GET /dashboard)
// ============================================================================
app.get("/dashboard", (req, res) => {
  res.type("html").send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>THE SHIP YARD — Multi-App Infrastructure & 5-Socket Hub</title>
  <script src="https://tailwindcss.com"></script>
</head>
<body class="bg-zinc-950 text-zinc-100 min-h-screen font-sans p-6">
  <div class="max-w-5xl mx-auto space-y-6">
    <header class="flex flex-wrap items-center justify-between gap-4 border-b border-white/10 pb-5">
      <div>
        <div class="text-xs font-black uppercase tracking-widest text-amber-400">Cloudflare Edge + R2 + Multi-App VPS</div>
        <h1 class="text-3xl font-black tracking-tight mt-1">⚓ THE SHIP YARD</h1>
        <p class="text-xs text-zinc-400 mt-1">All-in-One Multi-App Infrastructure • Frontend API • Backend API • Video Socket • SMS Socket • Messenger Socket</p>
      </div>
      <div id="status-pill" class="px-4 py-2 rounded-full bg-emerald-500/20 border border-emerald-400/40 text-emerald-300 text-xs font-black">
        ● 5 Engines Online
      </div>
    </header>

    <!-- 5 Shipyard Engines Grid -->
    <section class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 text-xs">
      <div class="p-4 rounded-2xl bg-zinc-900 border border-white/10">
        <div class="text-amber-400 font-black">1. Frontend API</div>
        <div class="text-zinc-400 mt-1">Multi-App Host & CDN</div>
        <div class="mt-3 font-mono text-[11px] text-emerald-300">/api/shipyard/apps</div>
      </div>
      <div class="p-4 rounded-2xl bg-zinc-900 border border-white/10">
        <div class="text-sky-400 font-black">2. Backend API</div>
        <div class="text-zinc-400 mt-1">REST & Data Gateway</div>
        <div class="mt-3 font-mono text-[11px] text-emerald-300">/api/shipyard/health</div>
      </div>
      <div class="p-4 rounded-2xl bg-zinc-900 border border-white/10">
        <div class="text-purple-400 font-black">3. Video Socket</div>
        <div class="text-zinc-400 mt-1">WebRTC & Stream WS</div>
        <div id="vid-peers" class="mt-3 font-mono text-[11px] text-emerald-300">WS /ws/video (0 peers)</div>
      </div>
      <div class="p-4 rounded-2xl bg-zinc-900 border border-white/10">
        <div class="text-emerald-400 font-black">4. SMS Socket</div>
        <div class="text-zinc-400 mt-1">Arkesel / Hubtel WS</div>
        <div id="sms-peers" class="mt-3 font-mono text-[11px] text-emerald-300">WS /ws/sms (0 peers)</div>
      </div>
      <div class="p-4 rounded-2xl bg-zinc-900 border border-white/10">
        <div class="text-rose-400 font-black">5. Messenger Socket</div>
        <div class="text-zinc-400 mt-1">DMs, Typing & Receipts</div>
        <div id="msg-peers" class="mt-3 font-mono text-[11px] text-emerald-300">WS /ws/messenger (0 peers)</div>
      </div>
    </section>

    <!-- Hosted Apps Registry + Quick Dock New App -->
    <section class="grid grid-cols-1 lg:grid-cols-3 gap-6">
      <div class="lg:col-span-2 p-5 rounded-3xl bg-zinc-900 border border-white/10 space-y-4">
        <div class="flex items-center justify-between">
          <h2 class="font-black text-sm text-amber-300">🚢 Docked Applications</h2>
          <button onclick="refreshAll()" class="px-3 py-1 rounded-lg bg-white/10 hover:bg-white/15 text-xs font-bold">↻ Refresh</button>
        </div>
        <div id="apps-list" class="space-y-3 text-xs"></div>
      </div>

      <form onsubmit="dockNewApp(event)" class="p-5 rounded-3xl bg-zinc-900 border border-amber-400/30 space-y-3 text-xs">
        <h2 class="font-black text-sm text-amber-300">+ Dock New MVP / App</h2>
        <input id="appId" required placeholder="App ID (e.g. sokoban-market)" class="w-full bg-black/50 border border-white/15 rounded-xl px-3 py-2 text-white" />
        <input id="appName" required placeholder="Display Name (e.g. Sokoban Market)" class="w-full bg-black/50 border border-white/15 rounded-xl px-3 py-2 text-white" />
        <input id="frontendUrl" placeholder="Frontend URL (https://...)" class="w-full bg-black/50 border border-white/15 rounded-xl px-3 py-2 text-white" />
        <input id="backendUrl" placeholder="Backend URL (https://...)" class="w-full bg-black/50 border border-white/15 rounded-xl px-3 py-2 text-white" />
        <button type="submit" class="w-full py-2.5 rounded-xl bg-amber-400 hover:bg-amber-300 text-zinc-950 font-black">⚓ Dock App Into Shipyard</button>
        <div id="dock-msg" class="text-[11px] text-emerald-300 font-bold"></div>
      </form>
    </section>
  </div>

  <script>
    async function refreshAll() {
      const [hRes, aRes] = await Promise.all([
        fetch("/api/shipyard/health").then(r => r.json()),
        fetch("/api/shipyard/apps").then(r => r.json())
      ]);
      if (hRes && hRes.sockets) {
        document.getElementById("vid-peers").textContent = "WS /ws/video (" + hRes.sockets.video_peers + " peers)";
        document.getElementById("sms-peers").textContent = "WS /ws/sms (" + hRes.sockets.sms_peers + " peers)";
        document.getElementById("msg-peers").textContent = "WS /ws/messenger (" + hRes.sockets.messenger_peers + " peers)";
      }
      const list = document.getElementById("apps-list");
      list.innerHTML = (aRes.apps || []).map(function(a) { return '<div class="p-4 rounded-2xl bg-black/40 border border-white/10 flex flex-wrap items-center justify-between gap-2"><div><div class="font-black text-white text-sm">' + a.name + ' <span class="text-[10px] font-mono text-amber-300">[' + a.appId + ']</span></div><div class="text-zinc-400 text-[11px] mt-0.5">CDN: ' + a.cdnProvider + ' • Frontend: ' + (a.frontendUrl || "Unified") + ' • Backend: ' + (a.backendUrl || "Unified") + '</div></div><span class="px-2.5 py-1 rounded-full bg-emerald-500/20 text-emerald-300 font-black text-[10px] uppercase">' + a.status + '</span></div>'; }).join("");
    }
    async function dockNewApp(e) {
      e.preventDefault();
      const body = {
        appId: document.getElementById("appId").value,
        name: document.getElementById("appName").value,
        frontendUrl: document.getElementById("frontendUrl").value,
        backendUrl: document.getElementById("backendUrl").value
      };
      const r = await fetch("/api/shipyard/apps/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
      });
      const d = await r.json();
      if (d.ok) {
        document.getElementById("dock-msg").textContent = "✓ Docked " + d.app.name + "!";
        e.target.reset();
        refreshAll();
      }
    }
    refreshAll();
  </script>
</body>
</html>`);
});


// ============================================================================
// 5B. CLOUDFLARE R2 ZERO-EGRESS MEDIA & VIDEO STORAGE ENGINE (shipyard-media-vault)
// ============================================================================
app.post("/api/v1/storage/r2/presign", async (req, res) => {
  try {
    const r2 = getR2Client();
    if (!r2) return res.status(503).json({ error: "R2 credentials not configured yet (set R2_ACCESS_KEY_ID & R2_SECRET_ACCESS_KEY)." });
    const appId = String(req.body.appId || "diary-book").trim().toLowerCase();
    const fileName = String(req.body.fileName || "media.bin").replace(/[^a-zA-Z0-9._-]/g, "_");
    const contentType = String(req.body.contentType || "application/octet-stream");
    const bucket = (process.env.R2_BUCKET_NAME || "shipyard-media-vault").trim();
    const key = appId + "/" + Date.now() + "_" + fileName;

    const cmd = new PutObjectCommand({ Bucket: bucket, Key: key, ContentType: contentType });
    const uploadUrl = await getSignedUrl(r2, cmd, { expiresIn: 900 });
    const publicBase = (process.env.R2_PUBLIC_URL || "").replace(/\/$/, "");
    const publicUrl = publicBase ? (publicBase + "/" + key) : key;

    res.json({ ok: true, bucket, key, uploadUrl, publicUrl, egressCost: "$0.00" });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post("/api/v1/storage/r2/upload", uploadMem.single("file"), async (req, res) => {
  try {
    const r2 = getR2Client();
    if (!r2) return res.status(503).json({ error: "R2 credentials not configured yet." });
    if (!req.file) return res.status(400).json({ error: "No file uploaded (field name: file)." });

    const appId = String(req.body.appId || "diary-book").trim().toLowerCase();
    const safeName = String(req.file.originalname || "upload.bin").replace(/[^a-zA-Z0-9._-]/g, "_");
    const bucket = (process.env.R2_BUCKET_NAME || "shipyard-media-vault").trim();
    const key = appId + "/" + Date.now() + "_" + safeName;

    await r2.send(new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: req.file.buffer,
      ContentType: req.file.mimetype || "application/octet-stream"
    }));

    const publicBase = (process.env.R2_PUBLIC_URL || "").replace(/\/$/, "");
    const publicUrl = publicBase ? (publicBase + "/" + key) : key;
    broadcastToApp(videoWss, appId, "video-socket", "media:uploaded", { key, publicUrl, bytes: req.file.size });

    res.json({ ok: true, appId, bucket, key, publicUrl, bytes: req.file.size, egressCost: "$0.00" });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

const PORT = process.env.PORT || 8080;
server.listen(PORT, () => {
  console.log("THE SHIP YARD — 5-Engine Multi-App Infrastructure running on port " + PORT);
});
