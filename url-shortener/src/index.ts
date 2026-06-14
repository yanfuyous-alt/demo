/**
 * URL Shortener — Cloudflare Workers + D1
 *
 * Routes:
 *   GET  /              → Serve frontend HTML
 *   GET  /:slug         → Redirect to original URL
 *   POST /api/shorten   → Create a short link
 *   GET  /api/links     → List recent links
 */

export interface Env {
  DB: D1Database;
  KV: KVNamespace;
}

function generateSlug(length: number = 6): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let result = '';
  for (let i = 0; i < length; i++) {
    result += chars[bytes[i] % chars.length];
  }
  return result;
}

function isUrl(str: string): boolean {
  try {
    const url = new URL(str);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function json(data: unknown, status: number = 200): Response {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function html(content: string, status: number = 200): Response {
  return new Response(content, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
}

async function handleCreateShortLink(request: Request, db: D1Database): Promise<Response> {
  let body: { url?: string; slug?: string };
  try {
    body = await request.json();
  } catch {
    return json({ error: 'Invalid JSON body' }, 400);
  }

  const originalUrl = body.url?.trim();
  if (!originalUrl) {
    return json({ error: 'Missing "url" field' }, 400);
  }
  if (!isUrl(originalUrl)) {
    return json({ error: 'Invalid URL — must start with http:// or https://' }, 400);
  }

  // Use custom slug or generate one
  let slug = body.slug?.trim();
  if (slug) {
    // Validate custom slug
    if (slug.length < 3 || slug.length > 32) {
      return json({ error: 'Slug must be 3-32 characters' }, 400);
    }
    if (!/^[a-zA-Z0-9_-]+$/.test(slug)) {
      return json({ error: 'Slug can only contain letters, numbers, dashes and underscores' }, 400);
    }
  } else {
    // Generate a unique slug
    for (let i = 0; i < 10; i++) {
      slug = generateSlug(6);
      const exists = await db.prepare('SELECT id FROM links WHERE slug = ?').bind(slug).first();
      if (!exists) break;
      slug = generateSlug(8); // fallback: longer slug
    }
  }

  if (!slug) {
    return json({ error: 'Failed to generate unique slug, please try again' }, 500);
  }

  // Check for duplicate custom slug
  const existing = await db.prepare('SELECT id FROM links WHERE slug = ?').bind(slug).first();
  if (existing) {
    return json({ error: `Slug "${slug}" is already taken` }, 409);
  }

  await db.prepare('INSERT INTO links (slug, original_url) VALUES (?, ?)').bind(slug, originalUrl).run();

  const shortUrl = new URL(request.url);
  shortUrl.pathname = `/${slug}`;
  shortUrl.search = '';

  return json({
    slug,
    original_url: originalUrl,
    short_url: shortUrl.toString(),
    created_at: new Date().toISOString(),
  }, 201);
}

async function handleRedirect(slug: string, db: D1Database): Promise<Response> {
  const link = await db
    .prepare('SELECT id, original_url, slug FROM links WHERE slug = ?')
    .bind(slug)
    .first<{ id: number; original_url: string; slug: string }>();

  if (!link) {
    return html(`<!DOCTYPE html>
<html lang="zh-CN">
<head><meta charset="UTF-8"><title>404 - Link Not Found</title>
<style>body{font-family:system-ui;display:flex;justify-content:center;align-items:center;height:100vh;margin:0;background:#f5f5f5}
.card{text-align:center;padding:48px;background:#fff;border-radius:16px;box-shadow:0 2px 16px rgba(0,0,0,.08)}
h1{font-size:64px;margin:0;color:#e74c3c}p{color:#666}a{color:#3498db}</style></head>
<body><div class="card"><h1>404</h1><p>短链接不存在或已被删除</p><a href="/">← 返回首页</a></div></body></html>`, 404);
  }

  // Increment click count asynchronously — don't block the redirect
  db.prepare('UPDATE links SET clicks = clicks + 1 WHERE id = ?').bind(link.id).run().catch(() => {});

  return Response.redirect(link.original_url, 302);
}

async function handleListLinks(db: D1Database): Promise<Response> {
  const links = await db
    .prepare('SELECT slug, original_url, clicks, created_at FROM links ORDER BY created_at DESC LIMIT 50')
    .all();

  return json(links.results);
}

// ─── Frontend HTML (inline) ───────────────────────────────────────────
const FRONTEND = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>🔗 URL Shortener — Cloudflare Workers + D1</title>
  <style>
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: system-ui, -apple-system, sans-serif;
      min-height: 100vh;
      background: linear-gradient(135deg, #0f172a 0%, #1e293b 100%);
      color: #e2e8f0;
      display: flex;
      justify-content: center;
      align-items: center;
      padding: 24px;
    }
    .container { width: 100%; max-width: 640px; }
    .header {
      text-align: center;
      margin-bottom: 40px;
    }
    .header h1 { font-size: 2.5rem; font-weight: 800; margin-bottom: 8px; }
    .header p { color: #94a3b8; font-size: 1.05rem; }
    .badge {
      display: inline-block;
      background: rgba(59, 130, 246, 0.15);
      color: #60a5fa;
      padding: 4px 12px;
      border-radius: 20px;
      font-size: 0.8rem;
      font-weight: 600;
      margin-top: 8px;
    }
    .card {
      background: rgba(255,255,255,0.03);
      border: 1px solid rgba(255,255,255,0.08);
      border-radius: 16px;
      padding: 28px;
      backdrop-filter: blur(10px);
    }
    .form-group { display: flex; gap: 10px; }
    input {
      flex: 1;
      padding: 14px 18px;
      border: 1px solid rgba(255,255,255,0.12);
      border-radius: 10px;
      background: rgba(0,0,0,0.3);
      color: #e2e8f0;
      font-size: 1rem;
      outline: none;
      transition: border-color 0.2s;
    }
    input:focus { border-color: #3b82f6; }
    input::placeholder { color: #64748b; }
    button {
      padding: 14px 28px;
      border: none;
      border-radius: 10px;
      background: #3b82f6;
      color: white;
      font-size: 1rem;
      font-weight: 600;
      cursor: pointer;
      white-space: nowrap;
      transition: background 0.2s, transform 0.1s;
    }
    button:hover { background: #2563eb; }
    button:active { transform: scale(0.97); }
    .custom-slug {
      margin-top: 12px;
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .custom-slug label { color: #94a3b8; font-size: 0.85rem; white-space: nowrap; }
    .custom-slug .prefix { color: #64748b; font-size: 0.85rem; }
    .custom-slug input { flex: 1; padding: 10px 14px; font-size: 0.9rem; }
    .result {
      margin-top: 20px;
      padding: 16px;
      background: rgba(34, 197, 94, 0.08);
      border: 1px solid rgba(34, 197, 94, 0.2);
      border-radius: 10px;
      display: none;
    }
    .result.show { display: block; animation: fadeIn 0.3s ease; }
    .result .label { font-size: 0.8rem; color: #64748b; margin-bottom: 4px; }
    .result .url-box {
      display: flex;
      align-items: center;
      gap: 10px;
      background: rgba(0,0,0,0.3);
      padding: 10px 14px;
      border-radius: 8px;
      margin-top: 6px;
    }
    .result .short-url { flex: 1; color: #4ade80; font-weight: 600; word-break: break-all; font-size: 1rem; }
    .copy-btn {
      padding: 8px 16px;
      font-size: 0.8rem;
      border-radius: 6px;
      background: rgba(255,255,255,0.1);
      color: #e2e8f0;
      cursor: pointer;
      border: none;
    }
    .copy-btn:hover { background: rgba(255,255,255,0.2); }
    .error {
      margin-top: 14px;
      padding: 12px;
      background: rgba(239, 68, 68, 0.1);
      border: 1px solid rgba(239, 68, 68, 0.25);
      border-radius: 8px;
      color: #fca5a5;
      font-size: 0.9rem;
      display: none;
    }
    .error.show { display: block; }
    .links-section { margin-top: 28px; }
    .links-section h2 {
      font-size: 1.2rem;
      font-weight: 600;
      margin-bottom: 14px;
      color: #cbd5e1;
    }
    .link-row {
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 12px 0;
      border-bottom: 1px solid rgba(255,255,255,0.05);
      font-size: 0.9rem;
    }
    .link-row .slug-text { color: #60a5fa; font-weight: 600; min-width: 80px; cursor: pointer; }
    .link-row .slug-text:hover { text-decoration: underline; }
    .link-row .orig-url { flex: 1; color: #94a3b8; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .link-row .clicks { color: #64748b; font-size: 0.8rem; white-space: nowrap; }
    .empty { text-align: center; color: #64748b; padding: 24px; }
    @keyframes fadeIn { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: translateY(0); } }
    .footer { text-align: center; margin-top: 36px; color: #475569; font-size: 0.8rem; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <h1>🔗 短链接服务</h1>
      <p>输入长链接，生成短链接</p>
      <span class="badge">Cloudflare Workers + D1</span>
    </div>

    <div class="card">
      <div class="form-group">
        <input type="url" id="urlInput" placeholder="https://example.com/your-very-long-url" autocomplete="off" />
        <button id="submitBtn" onclick="shorten()">缩短</button>
      </div>
      <div class="custom-slug">
        <label for="slugInput">自定义后缀（可选）：</label>
        <span class="prefix">s.xyz/</span>
        <input type="text" id="slugInput" placeholder="my-link" maxlength="32" pattern="[a-zA-Z0-9_-]+" />
      </div>

      <div id="result" class="result">
        <div class="label">✅ 短链接已生成</div>
        <div class="url-box">
          <span class="short-url" id="shortUrl"></span>
          <button class="copy-btn" onclick="copyUrl()">📋 复制</button>
        </div>
      </div>

      <div id="error" class="error"></div>
    </div>

    <div class="links-section">
      <h2>📋 最近创建的链接</h2>
      <div id="linksList"><div class="empty">加载中...</div></div>
    </div>

    <div class="footer">
      Powered by Cloudflare Workers & D1 · 数据存储在边缘网络
    </div>
  </div>

  <script>
    async function shorten() {
      const urlInput = document.getElementById('urlInput');
      const slugInput = document.getElementById('slugInput');
      const resultDiv = document.getElementById('result');
      const errorDiv = document.getElementById('error');
      const shortUrlSpan = document.getElementById('shortUrl');
      const submitBtn = document.getElementById('submitBtn');

      resultDiv.classList.remove('show');
      errorDiv.classList.remove('show');

      const url = urlInput.value.trim();
      if (!url) { showError('请输入 URL'); return; }

      submitBtn.disabled = true;
      submitBtn.textContent = '处理中...';

      try {
        const body = { url };
        const customSlug = slugInput.value.trim();
        if (customSlug) body.slug = customSlug;

        const res = await fetch('/api/shorten', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });

        const data = await res.json();
        if (!res.ok) { showError(data.error || '请求失败'); return; }

        shortUrlSpan.textContent = data.short_url;
        resultDiv.classList.add('show');
        slugInput.value = '';
        loadLinks();
      } catch (err) {
        showError('网络错误，请重试');
      } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = '缩短';
      }
    }

    function showError(msg) {
      const errorDiv = document.getElementById('error');
      errorDiv.textContent = msg;
      errorDiv.classList.add('show');
    }

    async function copyUrl() {
      const url = document.getElementById('shortUrl').textContent;
      try {
        await navigator.clipboard.writeText(url);
        const btn = event.target;
        btn.textContent = '✅ 已复制';
        setTimeout(() => btn.textContent = '📋 复制', 2000);
      } catch {
        // Fallback
        const input = document.createElement('input');
        input.value = url;
        document.body.appendChild(input);
        input.select();
        document.execCommand('copy');
        document.body.removeChild(input);
      }
    }

    async function loadLinks() {
      const list = document.getElementById('linksList');
      try {
        const res = await fetch('/api/links');
        const links = await res.json();
        if (!links.length) {
          list.innerHTML = '<div class="empty">还没有链接，创建第一个吧！</div>';
          return;
        }
        list.innerHTML = links.map(l => \`
          <div class="link-row">
            <span class="slug-text" onclick="navigator.clipboard.writeText('\${location.origin}/\${l.slug}')" title="点击复制">/\${l.slug}</span>
            <span class="orig-url" title="\${l.original_url}">\${l.original_url}</span>
            <span class="clicks">\${l.clicks || 0} 次点击</span>
          </div>\`
        ).join('');
      } catch {
        list.innerHTML = '<div class="empty">加载失败</div>';
      }
    }

    // Enter key to submit
    document.getElementById('urlInput').addEventListener('keydown', e => {
      if (e.key === 'Enter') shorten();
    });
    document.getElementById('slugInput').addEventListener('keydown', e => {
      if (e.key === 'Enter') shorten();
    });

    loadLinks();
  </script>
</body>
</html>`;

// ─── Router ───────────────────────────────────────────────────────────
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    // POST /api/shorten
    if (path === '/api/shorten' && request.method === 'POST') {
      return handleCreateShortLink(request, env.DB);
    }

    // GET /api/links
    if (path === '/api/links' && request.method === 'GET') {
      return handleListLinks(env.DB);
    }

    // GET / — serve frontend
    if (path === '/' && request.method === 'GET') {
      return html(FRONTEND);
    }

    // GET /favicon.ico
    if (path === '/favicon.ico') {
      return new Response(null, { status: 204 });
    }

    // GET /:slug — redirect (must be last to not shadow API routes)
    const slug = path.slice(1);
    if (slug && request.method === 'GET') {
      return handleRedirect(slug, env.DB);
    }

    return json({ error: 'Not found' }, 404);
  },
};
