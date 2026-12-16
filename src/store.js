'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const FILE = path.join(DATA_DIR, 'config.json');

const DEFAULT_ENDPOINT = 'https://api.migadu.com/v1';

function defaults() {
  return {
    passwordHash: null,
    sessionSecret: crypto.randomBytes(32).toString('base64url'),
    sessionVersion: 1,
    migadu: { adminEmail: '', apiKey: '', endpoint: DEFAULT_ENDPOINT },
    manualDomains: [],
    knownDomains: [],
    lastDestinations: {}, // domain -> mailbox address last used as a routing destination
    prefs: {
      lang: '',
      randomStyle: 'alnum',
      randomLength: 10,
      defaultPasswordMethod: 'password',
      defaultInboxMode: 'mailbox',
      sessionHours: 168,
      autoSync: true,
    },
  };
}

let cfg = null;

function load() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const base = defaults();
  if (fs.existsSync(FILE)) {
    const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    cfg = {
      ...base,
      ...raw,
      migadu: { ...base.migadu, ...(raw.migadu || {}) },
      prefs: { ...base.prefs, ...(raw.prefs || {}) },
      manualDomains: Array.isArray(raw.manualDomains) ? raw.manualDomains : [],
      knownDomains: Array.isArray(raw.knownDomains) ? raw.knownDomains : [],
      lastDestinations: raw.lastDestinations && typeof raw.lastDestinations === 'object' ? raw.lastDestinations : {},
    };
  } else {
    cfg = base;
  }
  save();
  return cfg;
}

function save() {
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, FILE);
}

function get() {
  return cfg || load();
}

function update(mutator) {
  mutator(get());
  save();
  return cfg;
}

function reset() {
  cfg = defaults();
  save();
  return cfg;
}

// Password hashing (scrypt)
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('base64url')}$${hash.toString('base64url')}`;
}

function verifyPassword(pw, stored) {
  if (!stored || typeof pw !== 'string') return false;
  const [algo, saltB64, hashB64] = stored.split('$');
  if (algo !== 'scrypt') return false;
  const expected = Buffer.from(hashB64, 'base64url');
  const actual = crypto.scryptSync(pw, Buffer.from(saltB64, 'base64url'), expected.length, { N: 16384, r: 8, p: 1 });
  return crypto.timingSafeEqual(expected, actual);
}

module.exports = { load, get, update, reset, hashPassword, verifyPassword, DEFAULT_ENDPOINT, DATA_DIR };
