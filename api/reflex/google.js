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
  const btn = tgUrl
    ? `<a class="btn" href="${tgUrl}">Open Telegram to finish</a>`
    : `<a class="btn" href="https://t.me/${BOT}">Open Telegram</a>`;
  return `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">${refresh}
<title>Reflex — Google</title>
<style>body{font-family:system-ui,-apple-system,Segoe UI,sans-serif;background:#0f172a;color:#e2e8f0;
display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;padding:24px}
.card{max-width:420px;text-align:center;background:#1e293b;border:1px solid #334155;border-radius:16px;padding:28px}
h1{font-size:20px;margin:0 0 10px}p{color:#94a3b8;line-height:1.5;margin:0 0 20px}
.btn{display:inline-block;background:#38bdf8;color:#0f172a;text-decoration:none;font-weight:600;
padding:12px 20px;border-radius:10px}</style></head>
<body><div class="card"><h1>Reflex</h1><p>${title}</p>${btn}</div></body></html>`;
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
