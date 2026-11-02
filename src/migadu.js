'use strict';
// Thin client for the Migadu Admin API (https://migadu.com/api/)
// Auth: HTTP Basic with admin email + API key.

class MigaduError extends Error {
  constructor(message, status, data) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

async function call(conn, method, p, body) {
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
      signal: AbortSignal.timeout(20000),
    });
  } catch (e) {
    throw new MigaduError(`Network error: ${e.cause?.code || e.message}`, 0, null);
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

module.exports = { listDomains, listMailboxes, createMailbox, deleteMailbox, MigaduError };
