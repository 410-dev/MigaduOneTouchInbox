'use strict';
const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const store = require('./store');
const migadu = require('./migadu');
const { version } = require('../package.json');

const PORT = Number(process.env.PORT) || 8080;
const SETUP_TOKEN = process.env.SETUP_TOKEN || '';
const COOKIE = 'mot_session';
const LOCAL_RE = /^[a-z0-9](?:[a-z0-9._+-]{0,62}[a-z0-9])?$/i;
const DOMAIN_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

store.load();
if (/^(1|true|yes)$/i.test(process.env.RESET_PASSWORD || '')) {
  store.update((c) => {
    c.passwordHash = null;
    c.sessionVersion += 1;
  });
  console.warn('[migadu-onetouch] RESET_PASSWORD set: app password cleared. Remove the variable after setup.');
}

// ---------- helpers ----------
class HttpError extends Error {
  constructor(status, code, message, extra) {
    super(message || code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function getCookie(req, name) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

function sign(data) {
  return crypto.createHmac('sha256', store.get().sessionSecret).update(data).digest('base64url');
}

function issueSession(req, res) {
  const cfg = store.get();
  const maxAge = Math.max(1, Number(cfg.prefs.sessionHours) || 168) * 3600 * 1000;
  const payload = `${Date.now() + maxAge}.${cfg.sessionVersion}.${crypto.randomBytes(9).toString('base64url')}`;
  res.cookie(COOKIE, `${payload}.${sign(payload)}`, {
    httpOnly: true,
    sameSite: 'strict',
    secure: req.secure,
    maxAge,
    path: '/',
  });
}

function isAuthed(req) {
  const cfg = store.get();
  if (!cfg.passwordHash) return false;
  const tok = getCookie(req, COOKIE);
  if (!tok) return false;
  const parts = tok.split('.');
  if (parts.length !== 4) return false;
  const payload = parts.slice(0, 3).join('.');
  const a = Buffer.from(parts[3]);
  const b = Buffer.from(sign(payload));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  return Number(parts[0]) > Date.now() && Number(parts[1]) === cfg.sessionVersion;
}

function clientIp(req) {
  return req.headers['cf-connecting-ip'] || req.ip || 'unknown';
}

// Simple login throttling: after 5 failures, lock out with growing delay.
const failures = new Map();
function checkLock(req) {
  const f = failures.get(clientIp(req));
  if (f && f.until > Date.now()) {
    throw new HttpError(429, 'locked', 'Too many attempts', { retryAfter: Math.ceil((f.until - Date.now()) / 1000) });
  }
}
function recordFailure(req) {
  const ip = clientIp(req);
  const f = failures.get(ip) || { count: 0, until: 0 };
  f.count += 1;
  if (f.count >= 5) f.until = Date.now() + Math.min(60, 2 ** (f.count - 5)) * 60 * 1000;
  failures.set(ip, f);
}
function clearFailures(req) {
  failures.delete(clientIp(req));
}

function validatePassword(pw) {
  if (typeof pw !== 'string' || pw.length < 8) throw new HttpError(400, 'weak_password', 'Password must be at least 8 characters');
}

function connOf(cfg) {
  return cfg.migadu;
}
function isConfigured(cfg) {
  return Boolean(cfg.migadu.adminEmail && cfg.migadu.apiKey && cfg.migadu.endpoint);
}

function migaduErr(e) {
  return { status: e.status || 0, message: e.message };
}

function slimMailbox(m, domain) {
  const local = m.local_part || String(m.address || '').split('@')[0];
  return {
    localPart: local,
    domain,
    address: m.address || `${local}@${domain}`,
    name: m.name || '',
    isInternal: Boolean(m.is_internal),
    maySend: m.may_send !== false,
    mayReceive: m.may_receive !== false,
  };
}

function slimAlias(a, domain) {
  const local = a.local_part || String(a.address || '').split('@')[0];
  const dest = Array.isArray(a.destinations) ? a.destinations : String(a.destinations || '').split(',');
  return {
    localPart: local,
    domain,
    address: a.address || `${local}@${domain}`,
    destinations: dest.map((x) => String(x).trim()).filter(Boolean),
    isInternal: Boolean(a.is_internal),
  };
}

const byLocal = (a, b) => a.localPart.localeCompare(b.localPart);

// ---------- Migadu sync ----------
let lastSync = null;

async function syncAll() {
  const cfg = store.get();
  if (!isConfigured(cfg)) throw new HttpError(400, 'not_configured', 'Migadu API is not configured');
  const conn = connOf(cfg);
  let autoDomains = [];
  let autoError = null;
  try {
    autoDomains = await migadu.listDomains(conn);
    if (JSON.stringify(autoDomains) !== JSON.stringify(cfg.knownDomains)) store.update((c) => { c.knownDomains = autoDomains; });
  } catch (e) {
    autoError = migaduErr(e);
    autoDomains = cfg.knownDomains; // last successful GET /domains
  }
  const all = [...new Set([...autoDomains, ...cfg.manualDomains].map((d) => d.toLowerCase()))].sort();
  const domains = await Promise.all(
    all.map(async (domain) => {
      const manual = !autoDomains.includes(domain);
      const [mbRes, alRes] = await Promise.allSettled([migadu.listMailboxes(conn, domain), migadu.listAliases(conn, domain)]);
      if (mbRes.status === 'rejected') {
        return { domain, manual, mailboxes: [], aliases: [], error: migaduErr(mbRes.reason), aliasError: null };
      }
      return {
        domain,
        manual,
        mailboxes: mbRes.value.map((m) => slimMailbox(m, domain)).sort(byLocal),
        aliases: alRes.status === 'fulfilled' ? alRes.value.map((a) => slimAlias(a, domain)).sort(byLocal) : [],
        error: null,
        aliasError: alRes.status === 'rejected' ? migaduErr(alRes.reason) : null,
      };
    }),
  );
  lastSync = { syncedAt: new Date().toISOString(), autoError, domains };
  return lastSync;
}

function findDomain(sync, domain) {
  const d = sync.domains.find((x) => x.domain === domain);
  if (!d) throw new HttpError(400, 'invalid_domain', 'Unknown domain', { sync });
  if (d.error) throw new HttpError(502, 'sync_domain_error', d.error.message, { sync });
  return d;
}

// An address is taken if it is a mailbox or an alias. Without the alias list we cannot be sure.
function assertFree(sync, d, localPart) {
  if (d.mailboxes.some((m) => m.localPart.toLowerCase() === localPart)) {
    throw new HttpError(409, 'exists', 'Mailbox already exists', { sync });
  }
  if (d.aliasError) throw new HttpError(502, 'sync_domain_error', d.aliasError.message, { sync });
  if (d.aliases.some((a) => a.localPart.toLowerCase() === localPart)) {
    throw new HttpError(409, 'exists_alias', 'Alias already exists', { sync });
  }
}

function hasAddr(sync, domain, kind, localPart) {
  const d = sync.domains.find((x) => x.domain === domain);
  return Boolean(d && !d.error && d[kind].some((x) => x.localPart.toLowerCase() === localPart));
}

// ---------- app ----------
const app = express();
app.set('trust proxy', true);
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy':
      "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  });
  next();
});
app.use(express.json({ limit: '32kb' }));

app.get('/healthz', (req, res) => res.json({ ok: true }));

const api = express.Router();
api.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  // CSRF guard: state-changing requests must carry our custom header (not settable cross-site without CORS).
  if (req.method !== 'GET' && req.get('X-Requested-With') !== 'mot') {
    return next(new HttpError(403, 'csrf', 'Missing request header'));
  }
  next();
});

api.get('/status', (req, res) => {
  const cfg = store.get();
  res.json({
    setup: Boolean(cfg.passwordHash),
    needToken: !cfg.passwordHash && Boolean(SETUP_TOKEN),
    authed: isAuthed(req),
    lang: cfg.prefs.lang || '',
    version,
  });
});

api.post('/setup', wrap(async (req, res) => {
  const cfg = store.get();
  if (cfg.passwordHash) throw new HttpError(409, 'setup_done', 'Already set up');
  checkLock(req);
  if (SETUP_TOKEN) {
    const given = Buffer.from(String(req.body.token || ''));
    const want = Buffer.from(SETUP_TOKEN);
    if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) {
      recordFailure(req);
      throw new HttpError(403, 'bad_token', 'Invalid setup token');
    }
  }
  validatePassword(req.body.password);
  store.update((c) => {
    c.passwordHash = store.hashPassword(req.body.password);
    if (['ko', 'en'].includes(req.body.lang)) c.prefs.lang = req.body.lang;
  });
  issueSession(req, res);
  res.json({ ok: true });
}));

api.post('/login', wrap(async (req, res) => {
  checkLock(req);
  const cfg = store.get();
  if (!cfg.passwordHash) throw new HttpError(409, 'not_setup', 'Not set up');
  if (!store.verifyPassword(req.body.password, cfg.passwordHash)) {
    recordFailure(req);
    throw new HttpError(401, 'bad_password', 'Wrong password');
  }
  clearFailures(req);
  issueSession(req, res);
  res.json({ ok: true });
}));

api.post('/logout', (req, res) => {
  res.clearCookie(COOKIE, { path: '/' });
  res.json({ ok: true });
});

// Everything below requires auth
api.use((req, res, next) => {
  if (!isAuthed(req)) return next(new HttpError(401, 'unauthorized', 'Login required'));
  next();
});

function settingsView() {
  const cfg = store.get();
  const key = cfg.migadu.apiKey;
  return {
    adminEmail: cfg.migadu.adminEmail,
    apiKeySet: Boolean(key),
    apiKeyHint: key ? `…${key.slice(-4)}` : '',
    endpoint: cfg.migadu.endpoint,
    defaultEndpoint: store.DEFAULT_ENDPOINT,
    manualDomains: cfg.manualDomains,
    lastDestinations: cfg.lastDestinations,
    prefs: cfg.prefs,
    configured: isConfigured(cfg),
    version,
  };
}

function normalizeConn(body, current) {
  const out = { ...current };
  if (body.adminEmail !== undefined) {
    const v = String(body.adminEmail).trim();
    if (!EMAIL_RE.test(v)) throw new HttpError(400, 'invalid_email', 'Invalid admin email');
    out.adminEmail = v;
  }
  if (body.apiKey !== undefined && String(body.apiKey).trim() !== '') out.apiKey = String(body.apiKey).trim();
  if (body.endpoint !== undefined) {
    const v = String(body.endpoint).trim() || store.DEFAULT_ENDPOINT;
    let u;
    try {
      u = new URL(v);
    } catch {
      throw new HttpError(400, 'invalid_endpoint', 'Invalid endpoint URL');
    }
    if (!['http:', 'https:'].includes(u.protocol)) throw new HttpError(400, 'invalid_endpoint', 'Invalid endpoint URL');
    out.endpoint = v.replace(/\/+$/, '');
  }
  return out;
}

api.get('/settings', (req, res) => res.json(settingsView()));

api.put('/settings', wrap(async (req, res) => {
  const b = req.body || {};
  const conn = normalizeConn(b, store.get().migadu);
  let manual;
  if (b.manualDomains !== undefined) {
    if (!Array.isArray(b.manualDomains)) throw new HttpError(400, 'invalid_domain', 'Invalid domains');
    manual = [...new Set(b.manualDomains.map((d) => String(d).trim().toLowerCase()).filter(Boolean))];
    if (manual.some((d) => !DOMAIN_RE.test(d))) throw new HttpError(400, 'invalid_domain', 'Invalid domain');
  }
  const prefs = {};
  if (b.prefs) {
    const p = b.prefs;
    if (['ko', 'en', ''].includes(p.lang)) prefs.lang = p.lang;
    if (['alnum', 'words', 'letters'].includes(p.randomStyle)) prefs.randomStyle = p.randomStyle;
    if (p.randomLength !== undefined) prefs.randomLength = Math.min(32, Math.max(4, parseInt(p.randomLength, 10) || 10));
    if (['password', 'invitation'].includes(p.defaultPasswordMethod)) prefs.defaultPasswordMethod = p.defaultPasswordMethod;
    if (['mailbox', 'alias'].includes(p.defaultInboxMode)) prefs.defaultInboxMode = p.defaultInboxMode;
    if (typeof p.autoSync === 'boolean') prefs.autoSync = p.autoSync;
    if (p.sessionHours !== undefined) prefs.sessionHours = Math.min(24 * 365, Math.max(1, parseInt(p.sessionHours, 10) || 168));
  }
  store.update((c) => {
    c.migadu = conn;
    if (manual) c.manualDomains = manual;
    Object.assign(c.prefs, prefs);
  });
  res.json(settingsView());
}));

api.post('/settings/test', wrap(async (req, res) => {
  const conn = normalizeConn(req.body || {}, store.get().migadu);
  if (!conn.adminEmail || !conn.apiKey) throw new HttpError(400, 'not_configured', 'Missing credentials');
  try {
    const domains = await migadu.listDomains(conn);
    res.json({ ok: true, domains });
  } catch (e) {
    res.json({ ok: false, error: migaduErr(e) });
  }
}));

api.post('/settings/password', wrap(async (req, res) => {
  checkLock(req);
  const cfg = store.get();
  if (!store.verifyPassword(req.body.current, cfg.passwordHash)) {
    recordFailure(req);
    throw new HttpError(401, 'bad_password', 'Wrong password');
  }
  validatePassword(req.body.next);
  store.update((c) => {
    c.passwordHash = store.hashPassword(req.body.next);
    c.sessionVersion += 1; // log out other devices
  });
  issueSession(req, res);
  res.json({ ok: true });
}));

api.post('/settings/reset', wrap(async (req, res) => {
  checkLock(req);
  if (!store.verifyPassword(req.body.password, store.get().passwordHash)) {
    recordFailure(req);
    throw new HttpError(401, 'bad_password', 'Wrong password');
  }
  store.reset();
  lastSync = null;
  res.clearCookie(COOKIE, { path: '/' });
  res.json({ ok: true });
}));

api.get('/sync', wrap(async (req, res) => {
  res.json(await syncAll());
}));

api.post('/mailboxes', wrap(async (req, res) => {
  const b = req.body || {};
  const domain = String(b.domain || '').toLowerCase();
  const localPart = String(b.localPart || '').trim().toLowerCase();
  const name = String(b.name || '').trim().slice(0, 100);
  const method = b.passwordMethod === 'invitation' ? 'invitation' : 'password';
  if (!LOCAL_RE.test(localPart) || /\.\./.test(localPart)) throw new HttpError(400, 'invalid_local', 'Invalid address');
  let password;
  let invitationEmail;
  if (method === 'password') {
    password = String(b.password || '');
    if (password.length < 8) throw new HttpError(400, 'weak_mailbox_password', 'Password too short');
  } else {
    invitationEmail = String(b.invitationEmail || '').trim();
    if (!EMAIL_RE.test(invitationEmail)) throw new HttpError(400, 'invalid_email', 'Invalid invitation email');
  }

  // Always refresh from Migadu before mutating.
  const before = await syncAll();
  const d = findDomain(before, domain);
  assertFree(before, d, localPart);
  const cfg = store.get();
  let created;
  try {
    created = await migadu.createMailbox(connOf(cfg), domain, { localPart, name, password, invitationEmail });
  } catch (e) {
    // A retried request may fail even though an earlier attempt went through; trust Migadu's state.
    const check = await syncAll().catch(() => before);
    if (!hasAddr(check, domain, 'mailboxes', localPart)) {
      throw new HttpError(502, 'migadu', e.message, { sync: check });
    }
  }
  const after = await syncAll();
  res.json({ created: slimMailbox(created || { local_part: localPart, name }, domain), method, sync: after });
}));

api.delete('/mailboxes/:domain/:local', wrap(async (req, res) => {
  const domain = String(req.params.domain).toLowerCase();
  const localPart = String(req.params.local).toLowerCase();
  const before = await syncAll();
  const d = findDomain(before, domain);
  if (!d.mailboxes.some((m) => m.localPart.toLowerCase() === localPart)) {
    throw new HttpError(404, 'not_found', 'Mailbox no longer exists', { sync: before });
  }
  try {
    await migadu.deleteMailbox(connOf(store.get()), domain, localPart);
  } catch (e) {
    const check = await syncAll().catch(() => before);
    const now = check.domains.find((x) => x.domain === domain);
    if (!now || now.error || now.mailboxes.some((m) => m.localPart.toLowerCase() === localPart)) {
      throw new HttpError(502, 'migadu', e.message, { sync: check });
    }
  }
  const after = await syncAll();
  res.json({ deleted: `${localPart}@${domain}`, sync: after });
}));

// Routing mode: an alias on the same domain that forwards to an existing mailbox.
api.post('/aliases', wrap(async (req, res) => {
  const b = req.body || {};
  const domain = String(b.domain || '').toLowerCase();
  const localPart = String(b.localPart || '').trim().toLowerCase();
  const destination = String(b.destination || '').trim().toLowerCase();
  if (!LOCAL_RE.test(localPart) || /\.\./.test(localPart)) throw new HttpError(400, 'invalid_local', 'Invalid address');
  if (!destination) throw new HttpError(400, 'invalid_destination', 'Choose a destination inbox');

  const before = await syncAll();
  const d = findDomain(before, domain);
  assertFree(before, d, localPart);
  const target = d.mailboxes.find((m) => m.address.toLowerCase() === destination);
  if (!target) throw new HttpError(400, 'invalid_destination', 'Destination must be a mailbox on the same domain', { sync: before });

  let created;
  try {
    created = await migadu.createAlias(connOf(store.get()), domain, { localPart, destinations: [target.address] });
  } catch (e) {
    const check = await syncAll().catch(() => before);
    if (!hasAddr(check, domain, 'aliases', localPart)) {
      throw new HttpError(502, 'migadu', e.message, { sync: check });
    }
  }
  store.update((c) => { c.lastDestinations = { ...c.lastDestinations, [domain]: target.address }; });
  const after = await syncAll();
  res.json({ created: slimAlias(created || { local_part: localPart, destinations: [target.address] }, domain), sync: after });
}));

api.delete('/aliases/:domain/:local', wrap(async (req, res) => {
  const domain = String(req.params.domain).toLowerCase();
  const localPart = String(req.params.local).toLowerCase();
  const before = await syncAll();
  const d = findDomain(before, domain);
  if (d.aliasError) throw new HttpError(502, 'sync_domain_error', d.aliasError.message, { sync: before });
  if (!d.aliases.some((a) => a.localPart.toLowerCase() === localPart)) {
    throw new HttpError(404, 'not_found', 'Alias no longer exists', { sync: before });
  }
  try {
    await migadu.deleteAlias(connOf(store.get()), domain, localPart);
  } catch (e) {
    const check = await syncAll().catch(() => before);
    const now = check.domains.find((x) => x.domain === domain);
    if (!now || now.error || now.aliasError || hasAddr(check, domain, 'aliases', localPart)) {
      throw new HttpError(502, 'migadu', e.message, { sync: check });
    }
  }
  const after = await syncAll();
  res.json({ deleted: `${localPart}@${domain}`, sync: after });
}));

api.use((req, res, next) => next(new HttpError(404, 'not_found_route', 'Not found')));

app.use('/api', api);
// Cloudflare may override Cache-Control on .js/.css (Browser Cache TTL), so a fresh index.html could load
// stale scripts after a deploy. Tag asset URLs with a content hash so every change gets a new URL.
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const ASSET_RE = /(href|src)="((?:style\.css|i18n\.js|app\.js|icon\.svg|manifest\.webmanifest))"/g;
function buildIndex() {
  const hash = crypto.createHash('sha256');
  for (const f of fs.readdirSync(PUBLIC_DIR).sort()) hash.update(f).update(fs.readFileSync(path.join(PUBLIC_DIR, f)));
  const v = hash.digest('hex').slice(0, 10);
  return fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8').replace(ASSET_RE, `$1="$2?v=${v}"`);
}
const INDEX_HTML = buildIndex();
const sendIndex = (req, res) => res.set('Cache-Control', 'no-cache').type('html').send(INDEX_HTML);

app.get(['/', '/index.html'], sendIndex);
app.use(express.static(PUBLIC_DIR, {
  index: false,
  cacheControl: false,
  // Versioned URLs can be cached for a long time; unversioned ones must revalidate.
  setHeaders: (res, file, stat) => res.set('Cache-Control', res.req.query.v ? 'public, max-age=31536000, immutable' : 'no-cache'),
}));
app.get('*', sendIndex);

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err.type === 'entity.parse.failed') err = new HttpError(400, 'bad_json', 'Invalid JSON');
  const status = err.status || 500;
  if (status >= 500 && !(err instanceof HttpError)) console.error(err);
  res.status(status).json({ error: err.code || 'internal', message: err.message, ...(err.extra || {}) });
});

app.listen(PORT, () => console.log(`[migadu-onetouch] v${version} listening on :${PORT} (data: ${store.DATA_DIR})`));
