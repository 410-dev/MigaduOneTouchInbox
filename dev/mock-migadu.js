'use strict';
// Minimal fake Migadu API for local development.
// Run: node dev/mock-migadu.js   (listens on :8081)
// Then set the app endpoint to http://localhost:8081/v1 with any admin email / API key.
const http = require('http');

const domains = {
  'example.com': ['hello', 'shop', 'newsletter'],
  'example.org': ['admin'],
};
const aliases = {
  'example.com': { 'news.letters': ['hello@example.com'] },
  'example.org': {},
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
    if (!domains[d]) return send(res, 404, { error: 'Domain not found' });
    if (parts[3] === 'aliases') {
      const al = aliases[d];
      const view = (l) => ({ local_part: l, domain_name: d, address: `${l}@${d}`, is_internal: false, destinations: al[l] });
      if (parts.length === 4 && req.method === 'GET') return send(res, 200, { address_aliases: Object.keys(al).map(view) });
      if (parts.length === 4 && req.method === 'POST') {
        const b = JSON.parse(body || '{}');
        if (al[b.local_part] || domains[d].includes(b.local_part)) return send(res, 422, { error: 'Address already taken' });
        const dest = String(b.destinations || '').split(',').filter(Boolean);
        if (!dest.length || dest.some((x) => !x.endsWith('@' + d))) return send(res, 400, { error: 'Aliases can redirect only on the same domain' });
        al[b.local_part] = dest;
        return send(res, 200, view(b.local_part));
      }
      if (parts.length === 5 && req.method === 'DELETE') {
        if (!al[parts[4]]) return send(res, 404, { error: 'Alias not found' });
        const v = view(parts[4]);
        delete al[parts[4]];
        return send(res, 200, v);
      }
      return send(res, 405, { error: 'Method not allowed' });
    }
    if (parts[3] !== 'mailboxes') return send(res, 404, { error: 'Not found' });
    if (parts.length === 4 && req.method === 'GET') return send(res, 200, { mailboxes: domains[d].map((l) => mb(l, d)) });
    if (parts.length === 4 && req.method === 'POST') {
      const b = JSON.parse(body || '{}');
      if (domains[d].includes(b.local_part) || aliases[d][b.local_part]) return send(res, 422, { error: 'Address already taken' });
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
