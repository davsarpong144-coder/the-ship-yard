
let _clerkJwksCache = null;
let _clerkJwksAt = 0;

async function verifyClerkToken(request, env) {
  try {
    const auth = request.headers.get("Authorization") || "";
    const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    if (!token) return null;
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const b64d = (s) => {
      const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
      const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
      const u = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
      return u;
    };
    const header = JSON.parse(new TextDecoder().decode(b64d(parts[0])));
    const claims = JSON.parse(new TextDecoder().decode(b64d(parts[1])));
    if (claims.exp && claims.exp < Math.floor(Date.now() / 1000)) return null;

    if (!_clerkJwksCache || Date.now() - _clerkJwksAt > 3600000) {
      const res = await fetch(String(env.CLERK_JWKS_URL || "https://key-crow-5406.clerk.accounts.dev/.well-known/jwks.json"));
      if (!res.ok) return null;
      _clerkJwksCache = await res.json();
      _clerkJwksAt = Date.now();
    }
    const jwk = (_clerkJwksCache.keys || []).find((k) => k.kid === header.kid) || (_clerkJwksCache.keys || [])[0];
    if (!jwk) return null;

    const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64d(parts[2]), new TextEncoder().encode(parts[0] + "." + parts[1]));
    return ok ? claims : null;
  } catch { return null; }
}

async function ensureClerkProjectsD1(env) {
  if (!env.DB) return;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS clerk_projects (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, owner_clerk_id TEXT NOT NULL, slug TEXT NOT NULL, name TEXT NOT NULL, runtime_type TEXT DEFAULT 'edge-isolate', frontend_url TEXT DEFAULT '', backend_url TEXT DEFAULT '', api_key_prefix TEXT DEFAULT '', status TEXT DEFAULT 'active', created_at INTEGER NOT NULL)").run().catch(() => {});
}


// ============================================================================
// TWO-TIER EDGE USER CORE:
// Tier 1: Private Auth Account (accounts) + Stateless HMAC-SHA256 Edge JWT
// Tier 2: Public Edge Profile (profiles)
// Tier 3: Owned Apps / Workspaces (docked_apps linked by owner_account_id)
// ============================================================================
function b64urlEncode(buf) {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlDecode(str) {
  const pad = str.length % 4 === 0 ? "" : "=".repeat(4 - (str.length % 4));
  const bin = atob(str.replace(/-/g, "+").replace(/_/g, "/") + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function hashSecret(raw, salt = "shipyard_edge_v1") {
  const data = new TextEncoder().encode(salt + ":" + raw);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function signEdgeJwt(payload, secret) {
  const header = b64urlEncode(new TextEncoder().encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const body = b64urlEncode(new TextEncoder().encode(JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + 86400 * 14 })));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(header + "." + body));
  return header + "." + body + "." + b64urlEncode(sig);
}

async function verifyEdgeJwt(token, secret) {
  try {
    const parts = String(token || "").split(".");
    if (parts.length !== 3) return null;
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    const ok = await crypto.subtle.verify("HMAC", key, b64urlDecode(parts[2]), new TextEncoder().encode(parts[0] + "." + parts[1]));
    if (!ok) return null;
    const claims = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[1])));
    if (claims.exp && claims.exp < Math.floor(Date.now() / 1000)) return null;
    return claims;
  } catch { return null; }
}

async function getAuthClaims(request, env) {
  const auth = request.headers.get("Authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!token) return null;
  const secret = String(env.JWT_SECRET || "shipyard_default_edge_secret_2026");
  return await verifyEdgeJwt(token, secret);
}

async function ensureUserCoreTables(env) {
  if (!env.DB) return;
  try {
    await env.DB.batch([
      env.DB.prepare("CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, phone_number TEXT DEFAULT '', password_hash TEXT NOT NULL, email_verified INTEGER DEFAULT 0, role TEXT DEFAULT 'user', plan_tier TEXT DEFAULT 'free-edge', billing_country TEXT DEFAULT 'Ghana', api_key_prefix TEXT DEFAULT '', api_key_hash TEXT DEFAULT '', status TEXT DEFAULT 'active', created_at INTEGER NOT NULL)"),
      env.DB.prepare("CREATE TABLE IF NOT EXISTS profiles (id TEXT PRIMARY KEY, account_id TEXT UNIQUE NOT NULL, username TEXT UNIQUE NOT NULL, display_name TEXT NOT NULL, avatar_url TEXT DEFAULT '', bio TEXT DEFAULT '', location TEXT DEFAULT 'Sokoban, Kumasi, Ghana', updated_at INTEGER NOT NULL)"),
      env.DB.prepare("ALTER TABLE docked_apps ADD COLUMN owner_account_id TEXT DEFAULT 'acc_founder_root'").run ? env.DB.prepare("SELECT 1") : env.DB.prepare("SELECT 1")
    ]);
    try { await env.DB.prepare("ALTER TABLE docked_apps ADD COLUMN owner_account_id TEXT DEFAULT 'acc_founder_root'").run(); } catch {}
  } catch {}
}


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

    
    // ========================================================================
    // TIER 1 & TIER 2 USER CORE ROUTES (Auth, Account, Public Profile)
    // ========================================================================
    if (path === "/api/auth/signup" && request.method === "POST") {
      if (!env.DB) return json({ error: "D1 database (DB) not bound." }, 503);
      await ensureUserCoreTables(env);
      const b = await request.json().catch(() => ({}));
      const email = String(b.email || "").trim().toLowerCase();
      const password = String(b.password || "");
      const displayName = String(b.displayName || b.name || email.split("@")[0] || "Builder").trim();
      const rawHandle = String(b.username || displayName).toLowerCase().replace(/[^a-z0-9_]/g, "").slice(0, 20) || "builder";
      if (!email.includes("@") || password.length < 6) return json({ error: "Valid email and password (6+ chars) required" }, 400);

      const existing = await env.DB.prepare("SELECT id FROM accounts WHERE email = ?").bind(email).first();
      if (existing) return json({ error: "Account already exists for this email. Please sign in." }, 409);

      const randHex = crypto.randomUUID().replace(/-/g, "").slice(0, 10);
      const accountId = "acc_" + randHex;
      const profileId = "prof_" + crypto.randomUUID().replace(/-/g, "").slice(0, 10);
      const username = rawHandle + "_" + randHex.slice(0, 4);
      const pwHash = await hashSecret(password, accountId);
      const apiKeyPlain = "sy_live_" + crypto.randomUUID().replace(/-/g, "");
      const apiKeyHash = await hashSecret(apiKeyPlain);
      const now = Date.now();

      await env.DB.batch([
        env.DB.prepare("INSERT INTO accounts (id, email, phone_number, password_hash, role, plan_tier, billing_country, api_key_prefix, api_key_hash, status, created_at) VALUES (?, ?, ?, ?, 'user', 'free-edge', ?, ?, ?, 'active', ?)")
          .bind(accountId, email, String(b.phone || ""), pwHash, String(b.country || "Ghana"), apiKeyPlain.slice(0, 14) + "...", apiKeyHash, now),
        env.DB.prepare("INSERT INTO profiles (id, account_id, username, display_name, avatar_url, bio, location, updated_at) VALUES (?, ?, ?, ?, '', ?, ?, ?)")
          .bind(profileId, accountId, username, displayName, String(b.bio || "Building on THE SHIP YARD"), String(b.location || "Ghana"), now)
      ]);

      const secret = String(env.JWT_SECRET || "shipyard_default_edge_secret_2026");
      const token = await signEdgeJwt({ sub: accountId, prof: profileId, usr: username, role: "user" }, secret);
      return json({
        ok: true,
        token,
        apiKeyOnce: apiKeyPlain,
        account: { id: accountId, email, planTier: "free-edge", status: "active" },
        profile: { id: profileId, accountId, username, displayName, bio: "Building on THE SHIP YARD" }
      });
    }

    if (path === "/api/auth/login" && request.method === "POST") {
      if (!env.DB) return json({ error: "D1 database (DB) not bound." }, 503);
      await ensureUserCoreTables(env);
      const b = await request.json().catch(() => ({}));
      const email = String(b.email || "").trim().toLowerCase();
      const password = String(b.password || "");
      const acc = await env.DB.prepare("SELECT * FROM accounts WHERE email = ?").bind(email).first();
      if (!acc) return json({ error: "Invalid email or password" }, 401);
      const pwHash = await hashSecret(password, acc.id);
      if (pwHash !== acc.password_hash) return json({ error: "Invalid email or password" }, 401);
      const prof = await env.DB.prepare("SELECT * FROM profiles WHERE account_id = ?").bind(acc.id).first();

      const secret = String(env.JWT_SECRET || "shipyard_default_edge_secret_2026");
      const token = await signEdgeJwt({ sub: acc.id, prof: prof?.id || "", usr: prof?.username || "", role: acc.role }, secret);
      return json({
        ok: true,
        token,
        account: { id: acc.id, email: acc.email, phoneNumber: acc.phone_number, planTier: acc.plan_tier, billingCountry: acc.billing_country, apiKeyPrefix: acc.api_key_prefix, status: acc.status },
        profile: prof || null
      });
    }

    // Private Account & Credentials Overview (JWT Verified in < 2ms)
    if (path === "/api/account/me" && request.method === "GET") {
      const claims = await getAuthClaims(request, env);
      if (!claims) return json({ error: "Unauthorized" }, 401);
      await ensureUserCoreTables(env);
      const acc = await env.DB.prepare("SELECT id, email, phone_number, email_verified, role, plan_tier, billing_country, api_key_prefix, status, created_at FROM accounts WHERE id = ?").bind(claims.sub).first();
      const prof = await env.DB.prepare("SELECT * FROM profiles WHERE account_id = ?").bind(claims.sub).first();
      const appsRes = await env.DB.prepare("SELECT app_id AS appId, name, runtime_type AS runtimeType, frontend_url AS frontendUrl, backend_url AS backendUrl, status FROM docked_apps WHERE owner_account_id = ?").bind(claims.sub).all();
      return json({ ok: true, account: acc, profile: prof, ownedApps: appsRes?.results || [] });
    }

    // Rotate Private Account API Key
    if (path === "/api/account/rotate-key" && request.method === "POST") {
      const claims = await getAuthClaims(request, env);
      if (!claims) return json({ error: "Unauthorized" }, 401);
      const apiKeyPlain = "sy_live_" + crypto.randomUUID().replace(/-/g, "");
      const apiKeyHash = await hashSecret(apiKeyPlain);
      const prefix = apiKeyPlain.slice(0, 14) + "...";
      await env.DB.prepare("UPDATE accounts SET api_key_prefix = ?, api_key_hash = ? WHERE id = ?").bind(prefix, apiKeyHash, claims.sub).run();
      return json({ ok: true, apiKeyOnce: apiKeyPlain, apiKeyPrefix: prefix });
    }

    // Update Public Profile (Tier 2)
    if (path === "/api/profile" && request.method === "PATCH") {
      const claims = await getAuthClaims(request, env);
      if (!claims) return json({ error: "Unauthorized" }, 401);
      const b = await request.json().catch(() => ({}));
      const now = Date.now();
      await env.DB.prepare("UPDATE profiles SET display_name = COALESCE(?, display_name), bio = COALESCE(?, bio), avatar_url = COALESCE(?, avatar_url), location = COALESCE(?, location), updated_at = ? WHERE account_id = ?")
        .bind(b.displayName ?? null, b.bio ?? null, b.avatarUrl ?? null, b.location ?? null, now, claims.sub).run();
      const updated = await env.DB.prepare("SELECT * FROM profiles WHERE account_id = ?").bind(claims.sub).first();
      return json({ ok: true, profile: updated });
    }

    // Fast Edge-Cached Public Profile Lookup (GET /api/users/:username)
    if (path.startsWith("/api/users/") && request.method === "GET") {
      const uname = decodeURIComponent(path.replace("/api/users/", "")).replace(/^@/, "").toLowerCase();
      if (!env.DB) return json({ error: "DB not bound" }, 503);
      await ensureUserCoreTables(env);
      const prof = await env.DB.prepare("SELECT id, account_id AS ownerAccountId, username, display_name AS displayName, avatar_url AS avatarUrl, bio, location, updated_at AS updatedAt FROM profiles WHERE LOWER(username) = ?").bind(uname).first();
      if (!prof) return json({ error: "Profile not found" }, 404);
      const apps = await env.DB.prepare("SELECT app_id AS appId, name, runtime_type AS runtimeType, frontend_url AS frontendUrl, status FROM docked_apps WHERE owner_account_id = ?").bind(prof.ownerAccountId).all();
      return new Response(JSON.stringify({ ok: true, profile: prof, publicApps: apps?.results || [] }), {
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
          "Cache-Control": "public, max-age=30, s-maxage=60"
        }
      });
    }

    
    if (path === "/api/clerk/projects" && request.method === "GET") {
      const claims = await verifyClerkToken(request, env);
      if (!claims) return json({ error: "Unauthorized Clerk session" }, 401);
      if (!env.DB) return json({ ok: true, projects: [] });
      await ensureClerkProjectsD1(env);
      const wsId = String(url.searchParams.get("workspaceId") || claims.org_id || claims.sub).trim();
      const r = await env.DB.prepare("SELECT id, workspace_id AS workspaceId, slug, name, runtime_type AS runtimeType, frontend_url AS frontendUrl, backend_url AS backendUrl, api_key_prefix AS apiKeyPrefix, status FROM clerk_projects WHERE workspace_id = ? ORDER BY created_at DESC").bind(wsId).all();
      return json({ ok: true, workspaceId: wsId, projects: r?.results || [] });
    }

    if (path === "/api/clerk/projects" && request.method === "POST") {
      const claims = await verifyClerkToken(request, env);
      if (!claims) return json({ error: "Unauthorized Clerk session" }, 401);
      if (!env.DB) return json({ error: "D1 database not bound" }, 503);
      await ensureClerkProjectsD1(env);
      const b = await request.json().catch(() => ({}));
      const wsId = String(b.workspaceId || claims.org_id || claims.sub).trim();
      const name = String(b.name || "").trim();
      const slug = String(b.slug || name).toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-|-$/g, "");
      if (!wsId || !name || !slug) return json({ error: "workspaceId, name, and slug are required" }, 400);
      const prjId = "prj_" + crypto.randomUUID().replace(/-/g, "").slice(0, 10);
      const keyPlain = "sy_prj_" + crypto.randomUUID().replace(/-/g, "");
      const prefix = keyPlain.slice(0, 15) + "...";
      const rt = b.runtimeType === "heavy-container" ? "heavy-container" : "edge-isolate";
      await env.DB.prepare("INSERT INTO clerk_projects (id, workspace_id, owner_clerk_id, slug, name, runtime_type, frontend_url, backend_url, api_key_prefix, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)")
        .bind(prjId, wsId, claims.sub, slug, name, rt, String(b.frontendUrl || "").trim(), String(b.backendUrl || "").trim(), prefix, Date.now()).run();
      return json({ ok: true, apiKeyOnce: keyPlain, project: { id: prjId, workspaceId: wsId, slug, name, runtimeType: rt, apiKeyPrefix: prefix, status: "active" } });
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
      const claims = await getAuthClaims(request, env);
      const ownerId = claims ? claims.sub : (String(body.ownerAccountId || "acc_founder_root").trim());
      const runtimeType = body.runtimeType === "edge-isolate" ? "edge-isolate" : "heavy-container";
      if (env.DB) {
        await ensureD1Tables(env);
        await env.DB.prepare("INSERT OR REPLACE INTO docked_apps (app_id, name, runtime_type, frontend_url, backend_url, cdn_provider, status, owner_account_id) VALUES (?, ?, ?, ?, ?, 'Cloudflare Edge + R2', 'active', ?)")
          .bind(appId, name, runtimeType, String(body.frontendUrl || "").trim(), String(body.backendUrl || "").trim(), ownerId).run();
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
