'use strict';
// Minimal fake Migadu API for local development.
// Run: node dev/mock-migadu.js   (listens on :8081)
// Then set the app endpoint to http://localhost:8081/v1 with any admin email / API key.
const http = require('http');

const domains = {
  'example.com': ['hello', 'shop', 'newsletter'],
  'example.org': ['admin'],
};

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(body === undefined ? '' : JSON.stringify(body));
}

const mb = (local, domain, name) => ({ local_part: local, domain_name: domain, address: `${local}@${domain}`, name: name || local, may_send: true, may_receive: true });

http.createServer((req, res) => {
  if (!req.headers.authorization?.startsWith('Basic ')) return send(res, 401, { error: 'Unauthorized' });
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const url = new URL(req.url, 'http://x');
    const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent); // v1, domains, d, mailboxes, l
    console.log(req.method, url.pathname, body);
    if (parts[0] !== 'v1' || parts[1] !== 'domains') return send(res, 404, { error: 'Not found' });
    if (parts.length === 2 && req.method === 'GET') return send(res, 200, { domains: Object.keys(domains).map((name) => ({ name })) });
    const d = parts[2];
    if (!domains[d] || parts[3] !== 'mailboxes') return send(res, 404, { error: 'Domain not found' });
    if (parts.length === 4 && req.method === 'GET') return send(res, 200, { mailboxes: domains[d].map((l) => mb(l, d)) });
    if (parts.length === 4 && req.method === 'POST') {
      const b = JSON.parse(body || '{}');
      if (domains[d].includes(b.local_part)) return send(res, 422, { error: 'Address already taken' });
      domains[d].push(b.local_part);
      return send(res, 200, mb(b.local_part, d, b.name));
    }
    if (parts.length === 5 && req.method === 'DELETE') {
      const i = domains[d].indexOf(parts[4]);
      if (i < 0) return send(res, 404, { error: 'Mailbox not found' });
      domains[d].splice(i, 1);
      return send(res, 200, mb(parts[4], d));
    }
    send(res, 405, { error: 'Method not allowed' });
  });
}).listen(Number(process.env.PORT) || 8081, () => console.log('mock migadu on :' + (Number(process.env.PORT) || 8081)));
