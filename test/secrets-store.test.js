const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { makeSecretStore, isSecretKey, VALUE_MAX_BYTES } = require('../lib/secrets-store');

const scratch = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hub-secrets-'));
const HEX = 'ab'.repeat(32);

test('V104: a value round-trips, and neither it nor the key-file key appears in the store file', () => {
  const dir = scratch();
  const store = makeSecretStore({ dir, credentialsDir: null });
  const out = store.set('proj/API_KEY', 'sk-very-secret-value', { note: 'from a test' });
  assert.equal(out.created, true);
  assert.equal(store.get('proj/API_KEY').toString(), 'sk-very-secret-value');
  const raw = fs.readFileSync(store.file, 'utf8');
  assert.doesNotMatch(raw, /sk-very-secret-value/);
  assert.doesNotMatch(raw, new RegExp(fs.readFileSync(store.keyFile, 'utf8').trim()));
  assert.equal(fs.statSync(store.file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(store.keyFile).mode & 0o777, 0o600);
  assert.deepEqual(store.list().map((s) => [s.key, s.size, s.note]), [['proj/API_KEY', 20, 'from a test']]);
  assert.equal('value' in store.list()[0], false);
});

test('V104: update keeps createdAt and the note unless one is given; remove deletes', () => {
  const store = makeSecretStore({ dir: scratch(), credentialsDir: null });
  const a = store.set('k', 'one', { note: 'n' });
  const b = store.set('k', 'two');
  assert.equal(b.created, false);
  assert.equal(b.createdAt, a.createdAt);
  assert.equal(b.note, 'n');
  assert.equal(store.set('k', 'three', { note: '' }).note, '');
  assert.equal(store.remove('k'), true);
  assert.equal(store.remove('k'), false);
  assert.equal(store.get('k'), null);
});

test('V104: the systemd credential is the master key and no key file is written', () => {
  const dir = scratch(); const cred = scratch();
  fs.writeFileSync(path.join(cred, 'hub-secrets-key'), HEX + '\n');
  const store = makeSecretStore({ dir, credentialsDir: cred });
  store.set('a', 'value');
  assert.equal(store.keySource(), 'systemd-credential');
  assert.equal(fs.existsSync(store.keyFile), false);
  assert.equal(makeSecretStore({ dir, credentialsDir: cred }).get('a').toString(), 'value');
});

test('V104: a store sealed under one key refuses another, and never mints a second key', () => {
  const dir = scratch(); const cred = scratch();
  fs.writeFileSync(path.join(cred, 'hub-secrets-key'), HEX);
  makeSecretStore({ dir, credentialsDir: cred }).set('a', 'value');
  const keyless = makeSecretStore({ dir, credentialsDir: null });
  assert.throws(() => keyless.get('a'), /master key is missing/);
  assert.throws(() => keyless.set('b', 'x'), /master key is missing/);
  assert.equal(fs.existsSync(keyless.keyFile), false);
  const other = scratch();
  fs.writeFileSync(path.join(other, 'hub-secrets-key'), 'cd'.repeat(32));
  assert.throws(() => makeSecretStore({ dir, credentialsDir: other }).get('a'), /does not match/);
  assert.throws(() => makeSecretStore({ dir, credentialsDir: other }).set('a', 'clobber'), /does not match/);
});

test('V104: an entry moved under another name, or edited, fails to open', () => {
  const store = makeSecretStore({ dir: scratch(), credentialsDir: null });
  store.set('a', 'alpha'); store.set('b', 'beta');
  const data = JSON.parse(fs.readFileSync(store.file, 'utf8'));
  data.secrets.b = { ...data.secrets.a };
  fs.writeFileSync(store.file, JSON.stringify(data));
  assert.equal(store.get('a').toString(), 'alpha');
  assert.throws(() => store.get('b'), /failed to decrypt/);
});

test('V104: key names and value limits', () => {
  for (const ok of ['A', 'proj/NAME', 'world-builder/server/service-account.json', '_x', 'a.b-c_d/e']) assert.equal(isSecretKey(ok), true, ok);
  for (const bad of ['', '/a', 'a/', 'a//b', '..', 'a/../b', '.env', 'a b', 'a/.b', 'a?b', 'x'.repeat(201), null]) assert.equal(isSecretKey(bad), false, String(bad));
  const store = makeSecretStore({ dir: scratch(), credentialsDir: null });
  assert.throws(() => store.set('../x', 'v'), (e) => e.statusCode === 400);
  assert.throws(() => store.set('x', ''), (e) => e.statusCode === 400);
  assert.throws(() => store.set('x', Buffer.alloc(VALUE_MAX_BYTES + 1, 1)), (e) => e.statusCode === 413);
  assert.throws(() => store.set('__proto__', 'v', { note: 'x'.repeat(501) }), (e) => e.statusCode === 400);
  store.set('__proto__', 'v');
  assert.equal(store.get('__proto__').toString(), 'v');
  assert.equal(store.get('constructor'), null);
});
