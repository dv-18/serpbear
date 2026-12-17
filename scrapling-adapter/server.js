// Scrapling adapter for SerpBear.
// GET /serp?q=...&gl=AE&hl=en&start=0&device=desktop  (header: Authorization: Bearer <ADAPTER_KEY>)
// -> renders Google Search through the Scrapling MCP stealth browser and returns { data: "<html>" }.
import http from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const PORT = parseInt(process.env.PORT || '8080', 10);
const ADAPTER_KEY = process.env.ADAPTER_KEY || '';
const MCP_URL = process.env.SCRAPLING_MCP_URL || 'https://scrapling-mcp-wdzg.onrender.com/mcp';
const MCP_TOKEN = process.env.SCRAPLING_MCP_TOKEN || '';
const FETCH_TIMEOUT_MS = parseInt(process.env.FETCH_TIMEOUT_MS || '45000', 10);
const MIN_GAP_MS = parseInt(process.env.MIN_GAP_MS || '3000', 10);
const MOBILE_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

let client = null;

async function getClient() {
  if (client) return client;
  const transport = new StreamableHTTPClientTransport(new URL(MCP_URL), {
    requestInit: { headers: MCP_TOKEN ? { Authorization: `Bearer ${MCP_TOKEN}` } : {} },
  });
  const c = new Client({ name: 'serpbear-scrapling-adapter', version: '1.0.0' });
  await c.connect(transport);
  client = c;
  return client;
}

async function resetClient() {
  const c = client;
  client = null;
  if (c) { try { await c.close(); } catch { /* ignore */ } }
}

// One Google fetch at a time, with a small gap, so the Scrapling instance is not flooded.
let chain = Promise.resolve();
let lastRun = 0;
const JITTER_MS = parseInt(process.env.JITTER_MS || '0', 10);
function enqueue(task) {
  const run = chain.then(async () => {
    // Random extra spacing so the search rhythm looks less like a bot.
    const wait = lastRun + MIN_GAP_MS + Math.floor(Math.random() * JITTER_MS) - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    try { return await task(); } finally { lastRun = Date.now(); }
  });
  chain = run.catch(() => {});
  return run;
}

function parseToolResult(result) {
  let payload = result?.structuredContent;
  if (!payload) {
    const text = (result?.content || []).filter((p) => p.type === 'text').map((p) => p.text).join('');
    try { payload = JSON.parse(text); } catch { payload = { content: [text] }; }
  }
  if (payload && payload.result && !payload.content) payload = payload.result;
  const parts = Array.isArray(payload?.content) ? payload.content : [payload?.content || ''];
  return { status: payload?.status, html: parts.filter(Boolean).join('\n') };
}

async function callFetch(args) {
  const c = await getClient();
  const result = await c.callTool(
    { name: 'browser_fetch_once', arguments: args },
    undefined,
    { timeout: FETCH_TIMEOUT_MS + 15000 },
  );
  if (result?.isError) {
    const text = (result.content || []).map((p) => p.text || '').join(' ');
    throw new Error(`Scrapling error: ${text.slice(0, 300)}`);
  }
  return parseToolResult(result);
}

// After a Google block, stop sending searches for a while instead of hitting a blocked IP.
const BLOCK_COOLDOWN_MS = parseInt(process.env.BLOCK_COOLDOWN_MS || '1800000', 10);
let blockedUntil = 0;

async function fetchSerp({ q, gl, hl, start, device, uule }) {
  if (Date.now() < blockedUntil) {
    const mins = Math.ceil((blockedUntil - Date.now()) / 60000);
    const err = new Error(`Cooling down after a Google block (${mins} min left)`);
    err.code = 429;
    throw err;
  }
  const params = new URLSearchParams({ q, gl, hl, pws: '0' });
  if (start > 0) params.set('start', String(start));
  // uule goes in raw: Google expects the literal "w+CAIQICI..." form.
  const url = `https://www.google.com/search?${params.toString()}${uule ? `&uule=${uule}` : ''}`;
  const base = {
    url,
    extraction_type: 'html',
    main_content_only: false,
    disable_resources: true,
    fresh: true,
    timeout: FETCH_TIMEOUT_MS,
    locale: `${hl}-${gl}`,
  };
  if (device === 'mobile') base.useragent = MOBILE_UA;

  let attempt = 0;
  for (;;) {
    attempt += 1;
    try {
      // Only the results block, to keep the payload small.
      const scoped = await callFetch({ ...base, css_selector: '#search' });
      if (scoped.html && scoped.html.includes('<')) return scoped.html;
      // Nothing matched: look at the full page to tell a block from an empty SERP.
      const full = await callFetch(base);
      const lower = (full.html || '').toLowerCase();
      if (lower.includes('unusual traffic') || lower.includes('/sorry/') || lower.includes('captcha')) {
        blockedUntil = Date.now() + BLOCK_COOLDOWN_MS;
        const err = new Error('Google blocked this request (CAPTCHA / unusual traffic)');
        err.code = 429;
        throw err;
      }
      return '<div id="search"><div id="rso"></div></div>';
    } catch (e) {
      if (e.code === 429 || attempt >= 2) throw e;
      await resetClient(); // stale MCP session (e.g. Scrapling restarted): reconnect and retry once
    }
  }
}

function send(res, code, body) {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://localhost');
  if (u.pathname === '/health') return send(res, 200, { ok: true });
  if (u.pathname !== '/serp') return send(res, 404, { error: 'not found' });

  const auth = req.headers.authorization || '';
  if (!ADAPTER_KEY || auth !== `Bearer ${ADAPTER_KEY}`) return send(res, 401, { error: 'unauthorized' });
  if (!MCP_TOKEN) return send(res, 500, { error: 'SCRAPLING_MCP_TOKEN is not set' });

  const q = (u.searchParams.get('q') || '').trim();
  if (!q) return send(res, 400, { error: 'q is required' });
  const gl = (u.searchParams.get('gl') || 'US').toUpperCase().slice(0, 2);
  const hl = (u.searchParams.get('hl') || 'en').toLowerCase().slice(0, 5);
  const start = Math.max(0, Math.min(90, parseInt(u.searchParams.get('start') || '0', 10) || 0));
  const device = u.searchParams.get('device') === 'mobile' ? 'mobile' : 'desktop';
  const uuleRaw = u.searchParams.get('uule') || '';
  const uule = /^[A-Za-z0-9+/=_-]{8,200}$/.test(uuleRaw) ? uuleRaw : '';

  if (Date.now() < blockedUntil) {
    const mins = Math.ceil((blockedUntil - Date.now()) / 60000);
    return send(res, 429, { error: `Cooling down after a Google block (${mins} min left)` });
  }

  const t0 = Date.now();
  try {
    const html = await enqueue(() => fetchSerp({ q, gl, hl, start, device, uule }));
    console.log(`[serp] ok q="${q}" gl=${gl} start=${start} ${device} ${Date.now() - t0}ms ${html.length}b`);
    return send(res, 200, { data: html });
  } catch (e) {
    console.log(`[serp] fail q="${q}" gl=${gl} start=${start}: ${e.message}`);
    return send(res, e.code === 429 ? 429 : 502, { error: e.message });
  }
});

// Listen on IPv6 (Railway private network); fall back to IPv4 where IPv6 is unavailable.
server.on('error', (e) => {
  if (e.code === 'EAFNOSUPPORT' && !server.listening) {
    server.listen(PORT, '0.0.0.0', () => console.log(`scrapling-adapter listening on 0.0.0.0:${PORT}`));
  } else { throw e; }
});
server.listen(PORT, '::', () => console.log(`scrapling-adapter listening on [::]:${PORT}`));
