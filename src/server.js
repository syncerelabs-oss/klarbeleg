import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseAndValidateInvoice } from './validator.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const SRC_DIR = path.join(ROOT_DIR, 'src');
const DATA_DIR = process.env.DATA_DIR || '/tmp/klarbeleg-data';
const METRICS_FILE = path.join(DATA_DIR, 'metrics.json');
const FEEDBACK_FILE = path.join(DATA_DIR, 'feedback.jsonl');

const ALLOWED_SRC_FILES = new Set(['xml-utils.js', 'validator.js', 'generator.js']);
const ALLOWED_EVENTS = new Set([
  'page_view', 'validate_xml', 'validate_pdf', 'validate_sample',
  'validate_valid', 'validate_warn', 'validate_invalid',
  'generate_xml', 'batch_csv', 'print_pdf', 'pro_click', 'pro_waitlist'
]);
const BOT_UA_RE = /bot|crawler|spider|slurp|bingpreview|lighthouse|headless|curl|wget|python-requests|go-http-client|uptime|healthcheck|googlehc/i;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.pdf': 'application/pdf'
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'"
};

function defaultMetrics() {
  return {
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    totals: {},
    humanTotals: {},
    formats: { ubl: 0, cii: 0, unknown: 0 },
    feedbackCount: 0
  };
}

function loadMetricsSync() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    if (fs.existsSync(METRICS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(METRICS_FILE, 'utf8'));
      return { ...defaultMetrics(), ...parsed };
    }
  } catch {
    // Fallback to in-memory metrics if DATA_DIR is unavailable.
  }
  return defaultMetrics();
}

function saveMetricsAsync(metrics) {
  metrics.updatedAt = new Date().toISOString();
  fsp.mkdir(DATA_DIR, { recursive: true })
    .then(() => fsp.writeFile(METRICS_FILE, JSON.stringify(metrics, null, 2), 'utf8'))
    .catch(() => {});
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
    ...extraHeaders
  });
  res.end(body);
}

function getClientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    return xff.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

function createRateLimiter(maxPerMinute = 60) {
  const buckets = new Map();
  return (ip) => {
    const now = Date.now();
    const entry = buckets.get(ip);
    if (!entry || now - entry.windowStart >= 60000) {
      if (buckets.size > 5000) buckets.clear();
      buckets.set(ip, { windowStart: now, count: 1 });
      return true;
    }
    entry.count += 1;
    return entry.count <= maxPerMinute;
  };
}

function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    req.on('data', (chunk) => {
      if (done) return;
      size += chunk.length;
      if (size > maxBytes) {
        done = true;
        reject(Object.assign(new Error('Payload too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!done) {
        done = true;
        resolve(Buffer.concat(chunks));
      }
    });
    req.on('error', (err) => {
      if (!done) {
        done = true;
        reject(err);
      }
    });
  });
}

async function serveFile(res, filePath, cacheControl, downloadName = '') {
  try {
    const stat = await fsp.stat(filePath);
    if (!stat.isFile()) return false;
    const ext = path.extname(filePath).toLowerCase();
    const content = await fsp.readFile(filePath);
    const headers = {
      ...SECURITY_HEADERS,
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Content-Length': content.length,
      'Cache-Control': cacheControl
    };
    if (downloadName) {
      headers['Content-Disposition'] = `inline; filename="${downloadName}"`;
    }
    res.writeHead(200, headers);
    res.end(content);
    return true;
  } catch {
    return false;
  }
}

export function createServer(options = {}) {
  const metrics = options.metrics || loadMetricsSync();
  const allowRequest = createRateLimiter(options.rateLimitPerMin || 90);

  return http.createServer(async (req, res) => {
    const method = req.method || 'GET';
    const url = new URL(req.url || '/', 'http://localhost');
    const pathname = decodeURIComponent(url.pathname);
    const ua = String(req.headers['user-agent'] || '');
    const isBot = !ua || BOT_UA_RE.test(ua);

    try {
      if ((pathname === '/healthz' || pathname === '/api/health') && (method === 'GET' || method === 'HEAD')) {
        const payload = { ok: true, service: 'klarbeleg', uptimeSec: Math.round(process.uptime()) };
        if (method === 'HEAD') {
          res.writeHead(200, { ...SECURITY_HEADERS, 'Cache-Control': 'no-store' });
          res.end(); return;
        }
        return sendJson(res, 200, payload);
      }

      if (pathname === '/api/metrics/summary' && method === 'GET') {
        return sendJson(res, 200, {
          ok: true,
          startedAt: metrics.startedAt,
          updatedAt: metrics.updatedAt,
          humanValidations: (metrics.humanTotals.validate_xml || 0) + (metrics.humanTotals.validate_pdf || 0),
          totalValidations: (metrics.totals.validate_xml || 0) + (metrics.totals.validate_pdf || 0),
          humanTotals: metrics.humanTotals,
          totals: metrics.totals,
          formats: metrics.formats,
          feedbackCount: metrics.feedbackCount
        });
      }

      if (pathname.startsWith('/api/') && method === 'POST') {
        if (!allowRequest(getClientIp(req))) {
          return sendJson(res, 429, { ok: false, error: 'Zu viele Anfragen. Bitte kurz warten.' });
        }
      }

      if (pathname === '/api/metrics' && method === 'POST') {
        const raw = await readBody(req, 4096);
        const body = JSON.parse(raw.toString('utf8') || '{}');
        const event = String(body.event || '');
        if (!ALLOWED_EVENTS.has(event)) {
          return sendJson(res, 400, { ok: false, error: 'Unbekanntes Ereignis.' });
        }
        metrics.totals[event] = (metrics.totals[event] || 0) + 1;
        if (!isBot) metrics.humanTotals[event] = (metrics.humanTotals[event] || 0) + 1;
        const fmt = String(body.format || '').toLowerCase();
        if (fmt === 'ubl' || fmt === 'cii' || fmt === 'unknown') {
          metrics.formats[fmt] = (metrics.formats[fmt] || 0) + 1;
        }
        saveMetricsAsync(metrics);
        return sendJson(res, 200, { ok: true });
      }

      if (pathname === '/api/validate' && method === 'POST') {
        const raw = await readBody(req, 2 * 1024 * 1024);
        const ctype = String(req.headers['content-type'] || '').toLowerCase();
        let xml = '';
        if (ctype.includes('application/json')) {
          const parsed = JSON.parse(raw.toString('utf8') || '{}');
          xml = typeof parsed.xml === 'string' ? parsed.xml : '';
        } else {
          xml = raw.toString('utf8');
        }
        if (!xml.trim()) {
          return sendJson(res, 400, { ok: false, error: 'Kein XML-Inhalt uebermittelt.' });
        }
        const result = parseAndValidateInvoice(xml);
        metrics.totals.validate_xml = (metrics.totals.validate_xml || 0) + 1;
        if (!isBot) metrics.humanTotals.validate_xml = (metrics.humanTotals.validate_xml || 0) + 1;
        saveMetricsAsync(metrics);
        return sendJson(res, 200, result);
      }

      if (pathname === '/api/feedback' && method === 'POST') {
        const raw = await readBody(req, 8192);
        const body = JSON.parse(raw.toString('utf8') || '{}');
        if (body.website) return sendJson(res, 200, { ok: true });
        const message = String(body.message || '').trim().slice(0, 1500);
        const contact = String(body.contact || '').trim().slice(0, 160);
        const kind = String(body.kind || 'feedback').trim().slice(0, 40);
        if (message.length < 5) {
          return sendJson(res, 400, { ok: false, error: 'Bitte mindestens 5 Zeichen eingeben.' });
        }
        const record = { ts: new Date().toISOString(), kind, message, contact, isBot };
        await fsp.mkdir(DATA_DIR, { recursive: true }).catch(() => {});
        await fsp.appendFile(FEEDBACK_FILE, JSON.stringify(record) + '\n', 'utf8').catch(() => {});
        metrics.feedbackCount += 1;
        saveMetricsAsync(metrics);
        return sendJson(res, 200, { ok: true, message: 'Vielen Dank fuer Ihr Feedback!' });
      }

      if (method !== 'GET' && method !== 'HEAD') {
        return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
      }

      if (pathname.startsWith('/src/')) {
        const fname = pathname.slice(5);
        if (ALLOWED_SRC_FILES.has(fname)) {
          const target = path.join(SRC_DIR, fname);
          if (await serveFile(res, target, 'public, max-age=3600')) return;
        }
        return sendJson(res, 404, { ok: false, error: 'Not Found' });
      }

      const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const resolved = path.resolve(PUBLIC_DIR, rel);
      if (resolved.startsWith(PUBLIC_DIR + path.sep) || resolved === PUBLIC_DIR) {
        const cache = rel === 'index.html' ? 'public, max-age=300' : 'public, max-age=3600';
        const dl = rel.startsWith('samples/') ? path.basename(resolved) : '';
        if (await serveFile(res, resolved, cache, dl)) return;
      }

      res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 - Seite nicht gefunden');
    } catch (err) {
      const status = err?.status || (err instanceof SyntaxError ? 400 : 500);
      const msg = status === 413 ? 'Datei zu gross (max. 2 MB).' : status === 400 ? 'Ungueltige JSON-Anfrage.' : 'Interner Serverfehler.';
      sendJson(res, status, { ok: false, error: msg });
    }
  });
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const port = Number(process.env.PORT || 8080);
  const server = createServer();
  server.listen(port, '0.0.0.0', () => {
    console.log(`KlarBeleg server listening on http://0.0.0.0:${port}`);
  });
}
