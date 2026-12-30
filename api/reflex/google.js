// Reflex Google OAuth bridge (single serverless endpoint on machbar.tech)
//   GET ?code&state        ← Google redirect: store code+state briefly, send user back to Telegram
//   GET ?id&key=<secret>   ← bot exchange: return+delete the stored {code,state}
import crypto from 'node:crypto';

const mem = globalThis.__reflexOauthMem || (globalThis.__reflexOauthMem = new Map());
const KV_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '';
const KV_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '';
const BRIDGE_KEY = process.env.REFLEX_OAUTH_BRIDGE_KEY || '';
const BOT = 'cube007_bot';

async function kvCall(path, method = 'GET') {
  const r = await fetch(`${KV_URL.replace(/\/$/, '')}/${path}`, {
    method,
    headers: { Authorization: `Bearer ${KV_TOKEN}` },
  });
  if (!r.ok) throw new Error(`kv ${r.status}`);
  const j = await r.json();
  return j && j.result;
}

async function store(id, value, ttlSec) {
  if (KV_URL && KV_TOKEN) {
    await kvCall(`set/${encodeURIComponent(id)}/${encodeURIComponent(value)}?EX=${ttlSec}`, 'POST');
    return;
  }
  mem.set(id, { v: value, exp: Date.now() + ttlSec * 1000 });
}

async function take(id) {
  if (KV_URL && KV_TOKEN) {
    const v = await kvCall(`get/${encodeURIComponent(id)}`);
    await kvCall(`del/${encodeURIComponent(id)}`, 'POST');
    return v || null;
  }
  const it = mem.get(id); mem.delete(id);
  if (!it || it.exp < Date.now()) return null;
  return it.v;
}

function page(title, tgUrl) {
  const refresh = tgUrl ? `<meta http-equiv="refresh" content="0;url=${tgUrl}">` : '';
  const btnLabel = tgUrl ? 'Open Telegram to finish' : 'Open Telegram';
  const btnHref = tgUrl || `https://t.me/${BOT}`;
  const logo = `<svg width="58" height="58" viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" rx="16" fill="#1B6DE0"/><path d="M17 40.5c0-15.5 30-15.5 30 0" stroke="#FFFFFF" stroke-width="7.2" fill="none" stroke-linecap="round"/><path d="M39.5 34L47 41.5L54.5 34" stroke="#F5B82E" stroke-width="7.2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  const plane = `<svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z"/></svg>`;
  const loader = tgUrl ? `<div class="bar" aria-hidden="true"><span></span></div>` : '';
  const fine = tgUrl ? `<p class="fine">If Telegram doesn't open automatically, tap the button above.</p>` : '';
  const btn = `<a class="btn" href="${btnHref}">${plane}${btnLabel}</a>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="theme-color" content="#FCFBF7">${refresh}
<title>Reflex — Google</title>
<link rel="icon" type="image/svg+xml" href="/images/reflex-icon.svg">
<link rel="alternate icon" type="image/png" sizes="32x32" href="/images/reflex-icon-32.png">
<link rel="apple-touch-icon" sizes="180x180" href="/images/reflex-icon-180.png">
<style>
body{font-family:"Plus Jakarta Sans",-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#FCFBF7;color:#162230;
display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;padding:24px;box-sizing:border-box;-webkit-font-smoothing:antialiased}
.card{max-width:400px;width:100%;text-align:center;background:#fff;border:1px solid #E3E8EF;border-radius:24px;padding:34px 30px 30px;box-shadow:0 24px 48px -28px rgba(22,34,48,.16);display:flex;flex-direction:column;align-items:center;gap:16px}
h1{font-size:25px;font-weight:700;letter-spacing:-.03em;margin:0;color:#162230}
.msg{color:#3E4C5E;font-size:15px;line-height:1.6;margin:0}
.bar{width:140px;height:4px;background:#EAF2FE;border-radius:999px;overflow:hidden;position:relative;margin:2px 0}
.bar span{position:absolute;top:0;left:0;height:100%;width:45%;background:#1B6DE0;border-radius:999px;animation:slide 1.1s ease-in-out infinite}
@keyframes slide{0%{transform:translateX(-110%)}100%{transform:translateX(330%)}}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:9px;background:#1B6DE0;color:#fff;text-decoration:none;font-weight:600;font-size:15px;padding:13px 22px;border-radius:12px;transition:background .15s}
.btn:hover{background:#1457BC}
.fine{color:#6B7787;font-size:12.5px;line-height:1.5;margin:-4px 0 0}
@media (prefers-reduced-motion:reduce){.bar span{animation:none;width:100%}}
</style></head>
<body><div class="card">${logo}<h1>Reflex</h1><p class="msg">${title}</p>${loader}${btn}${fine}</div></body></html>`;
}

export default async function handler(req, res) {
  try {
    const q = req.query || {};
    const first = v => (Array.isArray(v) ? v[0] : v) || '';
    const id = first(q.id);
    const code = first(q.code);
    const state = first(q.state);
    const error = first(q.error);
    const key = first(q.key);

    if (first(q.debug) && (!BRIDGE_KEY || key === BRIDGE_KEY)) {
      res.status(200).json({ kv: !!(KV_URL && KV_TOKEN), bridgeKey: !!BRIDGE_KEY });
      return;
    }

    // 1) bot exchange mode: ?id=...&key=...
    if (id && !code) {
      if (BRIDGE_KEY && key !== BRIDGE_KEY) {
        res.status(403).json({ error: 'forbidden' });
        return;
      }
      const raw = await take(`reflex:oauth:${String(id).replace(/^g_/, '')}`);
      if (!raw) {
        res.status(404).json({ error: 'expired' });
        return;
      }
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json(JSON.parse(raw));
      return;
    }

    // 2) Google redirect mode: ?code=...&state=...
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    if (error) {
      res.status(200).send(page('Google sign-in was cancelled or failed. Go back to Telegram and send /google to try again.', null));
      return;
    }
    if (!code) {
      res.status(400).send(page('Missing sign-in code. Send /google in Telegram to start again.', null));
      return;
    }
    const shortId = crypto.randomBytes(8).toString('hex');
    await store(`reflex:oauth:${shortId}`, JSON.stringify({ code, state, ts: Date.now() }), 600);
    const tg = `https://t.me/${BOT}?start=g_${shortId}`;
    res.status(200).send(page('Google sign-in complete — returning to Telegram…', tg));
  } catch (e) {
    res.status(500).json({ error: String(e && e.message || e).slice(0, 200) });
  }
}
