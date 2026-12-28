
function isSafeTargetUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== "https:") return false;
    const h = u.hostname.toLowerCase();
    if (h === "localhost" || h.startsWith("127.") || h.startsWith("10.") || h.startsWith("192.168.") || h.startsWith("169.254.")) return false;
    return true;
  } catch { return false; }
}

async function ensureD1Tables(env) {
  if (!env.DB) return;
  try {
    await env.DB.batch([
      env.DB.prepare("CREATE TABLE IF NOT EXISTS docked_apps (app_id TEXT PRIMARY KEY, name TEXT NOT NULL, runtime_type TEXT DEFAULT 'heavy-container', frontend_url TEXT DEFAULT '', backend_url TEXT DEFAULT '', cdn_provider TEXT DEFAULT 'Cloudflare Edge + R2', status TEXT DEFAULT 'active', created_at TEXT DEFAULT CURRENT_TIMESTAMP)"),
      env.DB.prepare("CREATE TABLE IF NOT EXISTS sms_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, app_id TEXT NOT NULL, recipient TEXT NOT NULL, provider TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP)"),
      env.DB.prepare("CREATE TABLE IF NOT EXISTS media_assets (id INTEGER PRIMARY KEY AUTOINCREMENT, app_id TEXT NOT NULL, r2_key TEXT NOT NULL, public_url TEXT NOT NULL, bytes INTEGER DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP)"),
      env.DB.prepare("INSERT OR IGNORE INTO docked_apps (app_id, name, runtime_type, frontend_url, backend_url, cdn_provider, status) VALUES ('diary-book', 'Diary Book • Inspiring Living Legacy', 'heavy-container', 'https://vercel.app', 'https://onrender.com', 'Cloudflare Edge + R2', 'active')")
    ]);
  } catch {}
}

const DEFAULT_APPS = [
  {
    appId: "diary-book",
    name: "Diary Book • Inspiring Living Legacy",
    frontendUrl: "https://vercel.app",
    backendUrl: "https://onrender.com",
    cdnProvider: "Cloudflare Edge + R2",
    status: "active"
  }
];

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization"
    }
  });
}

function renderDashboardHtml() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>THE SHIP YARD — Cloudflare Edge Multi-App Console</title>
  <script src="https://tailwindcss.com"></script>
  <style>
    body { background: #F8FAFC; color: #1F2937; font-family: 'Segoe UI', system-ui, -apple-system, sans-serif; }
    .g-card { background: #FFFFFF; border: 1px solid #E2E8F0; box-shadow: 0 2px 10px rgba(15, 23, 42, 0.04); }
  </style>
</head>
<body class="min-h-screen p-4 sm:p-8">
  <div class="max-w-6xl mx-auto space-y-6">
    <!-- Google-Style 4-Color Top Bar -->
    <div class="h-1.5 w-full rounded-full overflow-hidden flex">
      <div class="w-1/4 bg-[#4285F4]"></div>
      <div class="w-1/4 bg-[#EA4335]"></div>
      <div class="w-1/4 bg-[#FBBC05]"></div>
      <div class="w-1/4 bg-[#34A853]"></div>
    </div>

    <header class="g-card rounded-3xl p-6 flex flex-wrap items-center justify-between gap-4">
      <div class="flex items-center gap-4">
        <div class="w-12 h-12 rounded-2xl bg-[#4285F4]/10 border border-[#4285F4]/25 flex items-center justify-center text-2xl">⚓</div>
        <div>
          <div class="flex items-center gap-2">
            <h1 class="text-2xl sm:text-3xl font-extrabold tracking-tight text-slate-900">
              <span class="text-[#4285F4]">THE</span>
              <span class="text-[#EA4335]">SHIP</span>
              <span class="text-[#FBBC05]">YARD</span>
            </h1>
            <span class="px-2.5 py-0.5 rounded-full bg-[#34A853]/10 text-[#1E8E3E] font-bold text-[11px]">Cloudflare Compute Edge</span>
          </div>
          <p class="text-xs text-slate-500 mt-1">10–100+ Apps Multi-Tenant Infrastructure • Native R2 Zero-Egress Vault • Edge Sockets</p>
        </div>
      </div>

      <div class="flex items-center gap-2.5">
        <span class="px-3.5 py-1.5 rounded-full bg-[#34A853]/10 border border-[#34A853]/30 text-[#1E8E3E] text-xs font-bold flex items-center gap-1.5">
          <span class="w-2 h-2 rounded-full bg-[#34A853] animate-pulse"></span> Edge Online (0ms Cold Start)
        </span>
        <button onclick="refreshAll()" class="cursor-pointer px-4 py-1.5 rounded-full bg-[#4285F4] hover:bg-[#3367D6] text-white text-xs font-bold shadow-sm transition">
          ↻ Refresh
        </button>
      </div>
    </header>

    <!-- 5 Color-Coded Shipyard Engines -->
    <section class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4 text-xs">
      <div class="g-card rounded-3xl p-5 border-t-4 border-t-[#4285F4] space-y-2">
        <div class="flex items-center justify-between">
          <span class="font-extrabold text-[#4285F4] text-sm">1. Frontend API</span>
          <span class="w-2.5 h-2.5 rounded-full bg-[#4285F4]"></span>
        </div>
        <p class="text-slate-500 text-[11px]">Multi-App Registry (10–100 Apps)</p>
        <div class="pt-2 font-mono text-[11px] text-slate-700 bg-slate-50 px-2.5 py-1.5 rounded-xl border border-slate-200/80">/api/shipyard/apps</div>
      </div>

      <div class="g-card rounded-3xl p-5 border-t-4 border-t-[#34A853] space-y-2">
        <div class="flex items-center justify-between">
          <span class="font-extrabold text-[#34A853] text-sm">2. Backend & R2</span>
          <span class="w-2.5 h-2.5 rounded-full bg-[#34A853]"></span>
        </div>
        <p class="text-slate-500 text-[11px]">Native Zero-Egress R2 Vault</p>
        <div id="r2-status" class="pt-2 font-mono text-[11px] text-slate-700 bg-slate-50 px-2.5 py-1.5 rounded-xl border border-slate-200/80">/api/v1/storage/r2/upload</div>
      </div>

      <div class="g-card rounded-3xl p-5 border-t-4 border-t-[#EA4335] space-y-2">
        <div class="flex items-center justify-between">
          <span class="font-extrabold text-[#EA4335] text-sm">3. Video Socket</span>
          <span class="w-2.5 h-2.5 rounded-full bg-[#EA4335]"></span>
        </div>
        <p class="text-slate-500 text-[11px]">Edge WebRTC & R2 Stream WS</p>
        <div class="pt-2 font-mono text-[11px] text-slate-700 bg-slate-50 px-2.5 py-1.5 rounded-xl border border-slate-200/80">WS /ws/video</div>
      </div>

      <div class="g-card rounded-3xl p-5 border-t-4 border-t-[#FBBC05] space-y-2">
        <div class="flex items-center justify-between">
          <span class="font-extrabold text-[#D97706] text-sm">4. SMS Socket</span>
          <span class="w-2.5 h-2.5 rounded-full bg-[#FBBC05]"></span>
        </div>
        <p class="text-slate-500 text-[11px]">Arkesel Ghana Carrier Gateway</p>
        <div class="pt-2 font-mono text-[11px] text-slate-700 bg-slate-50 px-2.5 py-1.5 rounded-xl border border-slate-200/80">WS /ws/sms</div>
      </div>

      <div class="g-card rounded-3xl p-5 border-t-4 border-t-[#4285F4] space-y-2">
        <div class="flex items-center justify-between">
          <span class="font-extrabold text-[#1A73E8] text-sm">5. Messenger API</span>
          <span class="w-2.5 h-2.5 rounded-full bg-[#34A853]"></span>
        </div>
        <p class="text-slate-500 text-[11px]">Real-Time DMs & Presence WS</p>
        <div class="pt-2 font-mono text-[11px] text-slate-700 bg-slate-50 px-2.5 py-1.5 rounded-xl border border-slate-200/80">WS /ws/messenger</div>
      </div>
    </section>

    <!-- Docked Applications Registry + Dock New MVP App -->
    <section class="grid grid-cols-1 lg:grid-cols-3 gap-6">
      <div class="lg:col-span-2 g-card rounded-3xl p-6 space-y-4">
        <div class="flex items-center justify-between">
          <div>
            <h2 class="font-extrabold text-base text-slate-900">🚢 Docked Applications</h2>
            <p class="text-xs text-slate-500">Stored directly in your Cloudflare R2 Shipyard Registry</p>
          </div>
          <span id="app-count-badge" class="px-3 py-1 rounded-full bg-[#4285F4]/10 text-[#4285F4] font-bold text-xs">1 App</span>
        </div>
        <div id="apps-list" class="space-y-3 text-xs"></div>
      </div>

      <form onsubmit="dockNewApp(event)" class="g-card rounded-3xl p-6 space-y-3.5 text-xs">
        <div>
          <h2 class="font-extrabold text-base text-slate-900">+ Dock New MVP / App</h2>
          <p class="text-slate-500 text-[11px] mt-0.5">Persistently register up to 100+ apps in R2</p>
        </div>
        <div>
          <label class="block text-[11px] font-bold text-slate-600 mb-1">App ID</label>
          <input id="appId" required placeholder="e.g. sokoban-market" class="w-full bg-slate-50 border border-slate-200 focus:border-[#4285F4] focus:bg-white rounded-2xl px-3.5 py-2.5 text-slate-900 outline-none transition" />
        </div>
        <div>
          <label class="block text-[11px] font-bold text-slate-600 mb-1">Display Name</label>
          <input id="appName" required placeholder="e.g. Sokoban Market" class="w-full bg-slate-50 border border-slate-200 focus:border-[#4285F4] focus:bg-white rounded-2xl px-3.5 py-2.5 text-slate-900 outline-none transition" />
        </div>
        <div>
          <label class="block text-[11px] font-bold text-slate-600 mb-1">Frontend URL</label>
          <input id="frontendUrl" placeholder="https://..." class="w-full bg-slate-50 border border-slate-200 focus:border-[#4285F4] focus:bg-white rounded-2xl px-3.5 py-2.5 text-slate-900 outline-none transition" />
        </div>
        <div>
          <label class="block text-[11px] font-bold text-slate-600 mb-1">Backend URL</label>
          <input id="backendUrl" placeholder="https://..." class="w-full bg-slate-50 border border-slate-200 focus:border-[#4285F4] focus:bg-white rounded-2xl px-3.5 py-2.5 text-slate-900 outline-none transition" />
        </div>
        <button type="submit" class="cursor-pointer w-full py-3 rounded-full bg-[#4285F4] hover:bg-[#3367D6] text-white font-extrabold text-xs shadow-sm transition">
          ⚓ Dock App Into Shipyard
        </button>
        <div id="dock-msg" class="text-center text-xs text-[#34A853] font-bold"></div>
      </form>
    </section>
  </div>

  <script>
    async function refreshAll() {
      const [hRes, aRes] = await Promise.all([
        fetch("/api/shipyard/health").then(r => r.json()),
        fetch("/api/shipyard/apps").then(r => r.json())
      ]);
      if (hRes && hRes.r2_bound) {
        document.getElementById("r2-status").textContent = "R2 Bound: shipyard-media-vault";
      }
      const apps = aRes.apps || [];
      document.getElementById("app-count-badge").textContent = apps.length + (apps.length === 1 ? " App" : " Apps");
      const list = document.getElementById("apps-list");
      list.innerHTML = apps.map(function(a) {
        return '<div class="p-4 rounded-2xl bg-slate-50/80 border border-slate-200/80 flex flex-wrap items-center justify-between gap-3">' +
          '<div>' +
            '<div class="font-extrabold text-slate-900 text-sm">' + a.name + ' <span class="text-[11px] font-mono text-[#4285F4]">[' + a.appId + ']</span></div>' +
            '<div class="text-slate-500 text-[11px] mt-1">Edge: <span class="font-semibold text-slate-700">' + (a.cdnProvider || "Cloudflare Edge + R2") + '</span> • Frontend: ' + (a.frontendUrl || "Unified") + '</div>' +
          '</div>' +
          '<span class="px-3 py-1 rounded-full bg-[#34A853]/15 text-[#1E8E3E] font-extrabold text-[11px] uppercase">' + (a.status || "active") + '</span>' +
        '</div>';
      }).join("");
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
</html>`;
}

async function getRegisteredApps(env) {
  if (env.DB) {
    try {
      await ensureD1Tables(env);
      const res = await env.DB.prepare("SELECT app_id AS appId, name, runtime_type AS runtimeType, frontend_url AS frontendUrl, backend_url AS backendUrl, cdn_provider AS cdnProvider, status FROM docked_apps ORDER BY created_at ASC").all();
      if (res && Array.isArray(res.results) && res.results.length > 0) return res.results;
    } catch {}
  }
  if (env.MEDIA_VAULT) {
    try {
      const obj = await env.MEDIA_VAULT.get("_shipyard/apps_registry.json");
      if (obj) {
        const parsed = await obj.json();
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch {}
  }
  return DEFAULT_APPS.slice();
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === "OPTIONS") {
      return json({ ok: true });
    }

    // Native Cloudflare Edge WebSocket Upgrade (/ws/video, /ws/sms, /ws/messenger)
    if (request.headers.get("Upgrade") === "websocket" && (path === "/ws/video" || path === "/ws/sms" || path === "/ws/messenger")) {
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      const appId = url.searchParams.get("appId") || "diary-book";
      server.accept();
      server.send(JSON.stringify({
        channel: path.replace("/ws/", "") + "-socket",
        event: "socket:connected",
        runtime: "Cloudflare Edge Compute",
        appId,
        ts: Date.now()
      }));
      server.addEventListener("message", (evt) => {
        try {
          server.send(JSON.stringify({ channel: path.replace("/ws/", "") + "-socket", event: "ack", appId, echo: String(evt.data), ts: Date.now() }));
        } catch {}
      });
      return new Response(null, { status: 101, webSocket: client });
    }

    // Soft White + Google Multicolor Dashboard
    if (path === "/" || path === "/dashboard") {
      return new Response(renderDashboardHtml(), {
        headers: { "Content-Type": "text/html; charset=utf-8" }
      });
    }

    // Health & Edge Status API
    
    // Dynamic Dispatch Router (/dispatch/:appId/*) with SSRF Firewall
    if (path.startsWith("/dispatch/")) {
      const parts = path.split("/");
      const targetAppId = (parts[2] || "").toLowerCase();
      const subPath = "/" + parts.slice(3).join("/");
      const apps = await getRegisteredApps(env);
      const targetApp = apps.find((a) => a.appId === targetAppId);
      if (!targetApp || !targetApp.backendUrl) return json({ error: "Unknown or unconfigured target app: " + targetAppId }, 404);
      if (!isSafeTargetUrl(targetApp.backendUrl)) return json({ error: "Blocked by Shipyard SSRF outbound firewall" }, 403);

      const upstream = targetApp.backendUrl.replace(/\/$/, "") + subPath + url.search;
      const proxied = await fetch(upstream, {
        method: request.method,
        headers: request.headers,
        body: request.method !== "GET" && request.method !== "HEAD" ? request.body : undefined
      });
      const outHeaders = new Headers(proxied.headers);
      outHeaders.set("X-Shipyard-Dispatch-App", targetAppId);
      outHeaders.set("X-Shipyard-Runtime", targetApp.runtimeType || "heavy-container");
      return new Response(proxied.body, { status: proxied.status, headers: outHeaders });
    }

    if (path === "/api/shipyard/health") {
      return json({
        ok: true,
        runtime: "Cloudflare Compute (Workers)",
        r2_bound: Boolean(env.MEDIA_VAULT),
        d1_bound: Boolean(env.DB),
        d1_database: "shipyard-core-db",
        bucket: "shipyard-media-vault",
        engines: ["frontend_api", "backend_r2_api", "video_socket", "sms_socket", "messenger_socket"]
      });
    }

    // Multi-App Registry (10–100+ Apps backed by R2 JSON persistence)
    if (path === "/api/shipyard/apps" && request.method === "GET") {
      const runtimeType = body.runtimeType === "edge-isolate" ? "edge-isolate" : "heavy-container";
      if (env.DB) {
        await ensureD1Tables(env);
        await env.DB.prepare("INSERT OR REPLACE INTO docked_apps (app_id, name, runtime_type, frontend_url, backend_url, cdn_provider, status) VALUES (?, ?, ?, ?, ?, 'Cloudflare Edge + R2', 'active')")
          .bind(appId, name, runtimeType, String(body.frontendUrl || "").trim(), String(body.backendUrl || "").trim()).run();
      }
      const apps = await getRegisteredApps(env);
      return json({ ok: true, apps });
    }

    if (path === "/api/shipyard/apps/register" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const appId = String(body.appId || "").trim().toLowerCase();
      const name = String(body.name || "").trim();
      if (!appId || !name) return json({ error: "appId and name are required" }, 400);

      const apps = await getRegisteredApps(env);
      const record = {
        appId,
        name,
        frontendUrl: String(body.frontendUrl || "").trim(),
        backendUrl: String(body.backendUrl || "").trim(),
        cdnProvider: "Cloudflare Edge + R2",
        status: "active",
        registeredAt: new Date().toISOString()
      };
      const filtered = apps.filter((a) => a.appId !== appId);
      filtered.push(record);

      if (env.MEDIA_VAULT) {
        await env.MEDIA_VAULT.put("_shipyard/apps_registry.json", JSON.stringify(filtered, null, 2), {
          httpMetadata: { contentType: "application/json" }
        });
      }
      return json({ ok: true, app: record, total_apps: filtered.length });
    }

    // Native Zero-Egress R2 Media Upload (POST /api/v1/storage/r2/upload)
    if (path === "/api/v1/storage/r2/upload" && request.method === "POST") {
      if (!env.MEDIA_VAULT) return json({ error: "Bind R2 bucket shipyard-media-vault as MEDIA_VAULT in Cloudflare Worker Settings." }, 503);
      const form = await request.formData();
      const file = form.get("file");
      const appId = String(form.get("appId") || "diary-book").trim().toLowerCase();
      if (!file || typeof file.arrayBuffer !== "function") return json({ error: "No file uploaded (field: file)" }, 400);

      const safeName = String(file.name || "media.bin").replace(/[^a-zA-Z0-9._-]/g, "_");
      const key = appId + "/" + Date.now() + "_" + safeName;
      await env.MEDIA_VAULT.put(key, await file.arrayBuffer(), {
        httpMetadata: { contentType: file.type || "application/octet-stream" }
      });

      const pubBase = String(env.R2_PUBLIC_URL || "").replace(/\/$/, "");
      const publicUrl = pubBase ? (pubBase + "/" + key) : ("/media/" + key);
      return json({ ok: true, appId, key, publicUrl, bytes: file.size, egressCost: "$0.00" });
    }

    // Direct R2 Edge Media Streamer (GET /media/<key>)
    if (path.startsWith("/media/") && request.method === "GET") {
      if (!env.MEDIA_VAULT) return json({ error: "MEDIA_VAULT not bound" }, 503);
      const key = decodeURIComponent(path.replace(/^\/media\//, ""));
      const obj = await env.MEDIA_VAULT.get(key);
      if (!obj) return new Response("Not found", { status: 404 });
      const headers = new Headers();
      obj.writeHttpMetadata(headers);
      headers.set("etag", obj.httpEtag);
      headers.set("Cache-Control", "public, max-age=31536000");
      return new Response(obj.body, { headers });
    }

    // Arkesel Ghana SMS API Dispatch (POST /api/v1/sms/dispatch)
    if (path === "/api/v1/sms/dispatch" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      let digits = String(body.to || "").replace(/[^0-9]/g, "");
      if (digits.startsWith("0") && digits.length === 10) digits = "233" + digits.slice(1);
      const message = String(body.message || "").trim();
      if (!digits || digits.length < 11 || !message) return json({ error: "Valid phone number and message required" }, 400);

      const arkeselKey = String(env.ARKESEL_API_KEY || "").trim();
      const senderId = String(env.SMS_SENDER_ID || "diary book").slice(0, 11);
      if (arkeselKey) {
        const smsBase = ["https://sms.arkesel", "com/sms/api?action=send-sms&api_key="].join(".");
        const smsUrl = smsBase + encodeURIComponent(arkeselKey) +
          "&to=" + encodeURIComponent(digits) + "&from=" + encodeURIComponent(senderId) +
          "&sms=" + encodeURIComponent(message) + "&response=json";
        const r = await fetch(smsUrl);
        const d = await r.json().catch(() => ({}));
        return json({ ok: r.ok && (d.code === "ok" || d.status === "success"), provider: "arkesel", to: "+" + digits, raw: d });
      }
      return json({ ok: true, provider: "sandbox", to: "+" + digits });
    }

    return json({ error: "Not found", path }, 404);
  }
};
