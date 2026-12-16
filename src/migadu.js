'use strict';
// Thin client for the Migadu Admin API (https://migadu.com/api/)
// Auth: HTTP Basic with admin email + API key.
const net = require('net');

// Node's IPv6/IPv4 fallback gives each address only 250ms to connect by default.
// Migadu (EU) is often farther than that from the host, which surfaces as ETIMEDOUT.
net.setDefaultAutoSelectFamilyAttemptTimeout(2000);

const RETRIES = 3;
const RETRY_DELAY_MS = 3000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class MigaduError extends Error {
  constructor(message, status, data) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

// Retry network errors, timeouts, 429 and 5xx. Other 4xx responses (bad key, address taken, ...)
// will not change on retry, so they fail immediately.
function retryable(e) {
  return e.status === 0 || e.status === 429 || e.status >= 500;
}

// Migadu drops every new connection from an IP for a while after a burst of parallel connections.
// Run one request at a time so undici reuses a single keep-alive socket.
let queue = Promise.resolve();
function call(conn, method, p, body) {
  const run = queue.then(() => callWithRetry(conn, method, p, body));
  queue = run.catch(() => {});
  return run;
}

async function callWithRetry(conn, method, p, body) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await callOnce(conn, method, p, body);
    } catch (e) {
      if (attempt >= RETRIES || !retryable(e)) throw e;
      console.warn(`[migadu] ${method} ${p} failed (${e.message}), retry ${attempt + 1}/${RETRIES} in ${RETRY_DELAY_MS / 1000}s`);
      await sleep(RETRY_DELAY_MS);
    }
  }
}

async function callOnce(conn, method, p, body) {
  const url = conn.endpoint.replace(/\/+$/, '') + p;
  const auth = Buffer.from(`${conn.adminEmail}:${conn.apiKey}`).toString('base64');
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: {
        Authorization: `Basic ${auth}`,
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15000),
    });
  } catch (e) {
    const cause = e.cause?.code || e.cause?.errors?.[0]?.code || e.cause?.message || e.message;
    throw new MigaduError(`Network error: ${cause}`, 0, null);
  }
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const msg =
      (data && typeof data === 'object' && (data.error || data.message || data.errors && JSON.stringify(data.errors))) ||
      (typeof data === 'string' && data.slice(0, 200)) ||
      res.statusText;
    throw new MigaduError(String(msg), res.status, data);
  }
  return data;
}

const enc = encodeURIComponent;

async function listDomains(conn) {
  const data = await call(conn, 'GET', '/domains');
  const list = Array.isArray(data) ? data : data?.domains || [];
  return list.map((d) => (typeof d === 'string' ? d : d.name)).filter(Boolean);
}

async function listMailboxes(conn, domain) {
  const data = await call(conn, 'GET', `/domains/${enc(domain)}/mailboxes`);
  return Array.isArray(data) ? data : data?.mailboxes || [];
}

async function createMailbox(conn, domain, { localPart, name, password, invitationEmail }) {
  const body = { local_part: localPart, name: name || localPart };
  if (invitationEmail) {
    body.password_method = 'invitation';
    body.password_recovery_email = invitationEmail;
  } else {
    body.password = password;
  }
  return call(conn, 'POST', `/domains/${enc(domain)}/mailboxes`, body);
}

async function deleteMailbox(conn, domain, localPart) {
  return call(conn, 'DELETE', `/domains/${enc(domain)}/mailboxes/${enc(localPart)}`);
}

// Aliases forward mail inside Migadu. Migadu only allows destinations on the alias's own domain.
async function listAliases(conn, domain) {
  const data = await call(conn, 'GET', `/domains/${enc(domain)}/aliases`);
  return Array.isArray(data) ? data : data?.address_aliases || data?.aliases || [];
}

async function createAlias(conn, domain, { localPart, destinations }) {
  return call(conn, 'POST', `/domains/${enc(domain)}/aliases`, {
    local_part: localPart,
    destinations: destinations.join(','),
  });
}

async function deleteAlias(conn, domain, localPart) {
  return call(conn, 'DELETE', `/domains/${enc(domain)}/aliases/${enc(localPart)}`);
}

module.exports = { listDomains, listMailboxes, createMailbox, deleteMailbox, listAliases, createAlias, deleteAlias, MigaduError };
