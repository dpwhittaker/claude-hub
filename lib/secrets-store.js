// The secrets store (SPEC V104): named values, each sealed with AES-256-GCM
// under one master key, in a single 0600 file in the hub's state dir —
// outside the projects tree, so no file tab can browse into it and no repo
// can commit it.
//
// The master key comes from systemd when the unit provides one
// ($CREDENTIALS_DIRECTORY/hub-secrets-key — decrypted by PID 1 from
// /etc/credstore.encrypted, which only root can read and only this host can
// open), else from `secrets.key` beside the store. The second is for tests
// and boxes without systemd: a key next to its ciphertext protects nothing
// from whoever can read both.
//
// The key NAME is the GCM additional data, so an entry copied under another
// name fails to open; the file records a fingerprint of the key that wrote
// it, so starting under a different key is an error, never a second key
// silently mixed into the same file.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const CREDENTIAL_NAME = 'hub-secrets-key';
const KEY_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_][A-Za-z0-9_.-]*)*$/;
const KEY_MAX = 200;
const VALUE_MAX_BYTES = 256 * 1024;
const NOTE_MAX = 500;

function httpError(statusCode, message) { return Object.assign(new Error(message), { statusCode }); }

function isSecretKey(key) {
  return typeof key === 'string' && key.length <= KEY_MAX && KEY_RE.test(key);
}

// 64 hex chars (what the installer writes) or 32 raw bytes.
function parseMasterKey(buf) {
  const text = buf.toString('utf8').trim();
  if (/^[0-9a-fA-F]{64}$/.test(text)) return Buffer.from(text, 'hex');
  if (buf.length === 32) return Buffer.from(buf);
  throw httpError(500, 'secrets master key must be 32 bytes (or 64 hex characters)');
}

function fingerprint(key) {
  return crypto.createHmac('sha256', key).update('claude-hub secrets key id').digest('hex').slice(0, 16);
}

function makeSecretStore({ dir, credentialsDir = process.env.CREDENTIALS_DIRECTORY } = {}) {
  if (!dir) throw new Error('makeSecretStore: dir required');
  const file = path.join(dir, 'secrets.json');
  const keyFile = path.join(dir, 'secrets.key');
  let master = null;   // { key, id, source }

  function readFile() {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); }
    catch (e) { if (e.code === 'ENOENT') return { version: 1, keyId: null, secrets: Object.create(null) }; throw e; }
    const data = JSON.parse(text);
    if (!data || typeof data !== 'object' || typeof data.secrets !== 'object' || !data.secrets) throw httpError(500, 'secrets store is malformed');
    // No prototype: a secret may be named `__proto__` or `constructor`.
    data.secrets = Object.assign(Object.create(null), data.secrets);
    return data;
  }

  function writeFile(data) {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = file + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 1) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, file);
  }

  // `create`: a write may mint the fallback key file; a read never does.
  function masterKey(storeKeyId, create) {
    if (!master) {
      const cred = credentialsDir ? path.join(credentialsDir, CREDENTIAL_NAME) : null;
      if (cred && fs.existsSync(cred)) {
        const key = parseMasterKey(fs.readFileSync(cred));
        master = { key, id: fingerprint(key), source: 'systemd-credential' };
      } else if (fs.existsSync(keyFile)) {
        const key = parseMasterKey(fs.readFileSync(keyFile));
        master = { key, id: fingerprint(key), source: 'key-file' };
      } else if (storeKeyId) {
        throw httpError(500, 'secrets master key is missing: the store was sealed with a key this process was not given');
      } else if (create) {
        const key = crypto.randomBytes(32);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(keyFile, key.toString('hex') + '\n', { mode: 0o600, flag: 'wx' });
        master = { key, id: fingerprint(key), source: 'key-file' };
      } else return null;
    }
    if (storeKeyId && storeKeyId !== master.id) {
      throw httpError(500, 'secrets master key does not match the one that sealed the store');
    }
    return master;
  }

  function seal(key, name, value) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(name, 'utf8'));
    const data = Buffer.concat([cipher.update(value), cipher.final()]);
    return { iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
  }

  function open(key, name, rec) {
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(rec.iv, 'base64'));
      decipher.setAAD(Buffer.from(name, 'utf8'));
      decipher.setAuthTag(Buffer.from(rec.tag, 'base64'));
      return Buffer.concat([decipher.update(Buffer.from(rec.data, 'base64')), decipher.final()]);
    } catch {
      throw httpError(500, 'secret "' + name + '" failed to decrypt (store edited or damaged)');
    }
  }

  function checkKey(name) {
    if (!isSecretKey(name)) throw httpError(400, 'bad secret key: letters, digits, _ . - in /-separated segments, at most ' + KEY_MAX + ' characters');
  }

  const meta = (name, rec) => ({ key: name, size: rec.size, note: rec.note || '', createdAt: rec.createdAt, updatedAt: rec.updatedAt });

  // Names and metadata only — never a value.
  function list() {
    const data = readFile();
    return Object.keys(data.secrets).sort((a, b) => a.localeCompare(b)).map((k) => meta(k, data.secrets[k]));
  }

  // → Buffer, or null when there is no such secret.
  function get(name) {
    checkKey(name);
    const data = readFile();
    const rec = Object.hasOwn(data.secrets, name) ? data.secrets[name] : null;
    if (!rec) return null;
    return open(masterKey(data.keyId, false).key, name, rec);
  }

  // `note` undefined keeps the existing note.
  function set(name, value, { note } = {}) {
    checkKey(name);
    const buf = Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'utf8');
    if (!buf.length) throw httpError(400, 'empty value');
    if (buf.length > VALUE_MAX_BYTES) throw httpError(413, 'value too large (max ' + VALUE_MAX_BYTES + ' bytes)');
    if (note !== undefined && (typeof note !== 'string' || note.length > NOTE_MAX)) throw httpError(400, 'bad note (max ' + NOTE_MAX + ' characters)');
    const data = readFile();
    const m = masterKey(data.keyId, true);
    const prev = Object.hasOwn(data.secrets, name) ? data.secrets[name] : null;
    const now = new Date().toISOString();
    data.version = 1;
    data.keyId = m.id;
    data.secrets[name] = {
      ...seal(m.key, name, buf), size: buf.length,
      note: note !== undefined ? note : (prev && prev.note) || '',
      createdAt: prev ? prev.createdAt : now, updatedAt: now,
    };
    writeFile(data);
    return { ...meta(name, data.secrets[name]), created: !prev };
  }

  function remove(name) {
    checkKey(name);
    const data = readFile();
    if (!Object.hasOwn(data.secrets, name)) return false;
    delete data.secrets[name];
    writeFile(data);
    return true;
  }

  // Where the key comes from, without creating one.
  function keySource() {
    try { const m = masterKey(readFile().keyId, false); return m ? m.source : 'none'; }
    catch { return 'error'; }
  }

  return { list, get, set, remove, keySource, file, keyFile };
}

module.exports = { makeSecretStore, isSecretKey, parseMasterKey, fingerprint, CREDENTIAL_NAME, VALUE_MAX_BYTES, NOTE_MAX, KEY_MAX };
