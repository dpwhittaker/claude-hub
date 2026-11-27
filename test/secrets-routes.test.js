const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { startFixture } = require('./helpers/fixture');
const { secretsGuard, isHubHostname } = require('../lib/secrets-routes');
const { RESERVED_PROJECT_NAMES } = require('../lib/project-name');

// fetch() refuses to set Host; the guard tests need to.
function raw(base, method, p, headers = {}, body) {
  const u = new URL(base);
  return new Promise((resolve, reject) => {
    const req = http.request({ host: u.hostname, port: u.port, method, path: p, headers }, (res) => {
      let text = ''; res.on('data', (c) => { text += c; }); res.on('end', () => resolve({ status: res.statusCode, text, headers: res.headers }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

test('V104: /secret/<key> — POST stores the raw body, GET returns it raw, DELETE removes it', async () => {
  delete process.env.CREDENTIALS_DIRECTORY;
  const fx = await startFixture();
  try {
    assert.equal((await fetch(fx.url + '/secret/proj/API_KEY')).status, 404);
    let r = await fetch(fx.url + '/secret/proj/API_KEY?note=first', { method: 'POST', body: 'line one\nline two\n' });
    assert.equal(r.status, 201);
    assert.deepEqual((({ key, size, note, created }) => ({ key, size, note, created }))(await r.json()), { key: 'proj/API_KEY', size: 18, note: 'first', created: true });
    r = await fetch(fx.url + '/secret/proj/API_KEY');
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /^text\/plain/);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.equal(await r.text(), 'line one\nline two\n');
    r = await fetch(fx.url + '/secret/proj/API_KEY', { method: 'POST', body: '{"json":"is just bytes"}', headers: { 'Content-Type': 'application/json' } });
    assert.equal(r.status, 200);
    assert.equal(await (await fetch(fx.url + '/secret/proj/API_KEY')).text(), '{"json":"is just bytes"}');

    const list = await (await fetch(fx.url + '/api/v2/secrets')).json();
    assert.deepEqual(list.secrets.map((s) => [s.key, s.size, s.note]), [['proj/API_KEY', 24, 'first']]);
    assert.equal(JSON.stringify(list).includes('just bytes'), false, 'the list carries no value');
    assert.equal(list.keySource, 'key-file');
    assert.doesNotMatch(fs.readFileSync(path.join(fx.hubStateDir, 'secrets.json'), 'utf8'), /just bytes/);

    assert.equal((await fetch(fx.url + '/secret/proj/API_KEY', { method: 'DELETE' })).status, 200);
    assert.equal((await fetch(fx.url + '/secret/proj/API_KEY', { method: 'DELETE' })).status, 404);
    assert.equal((await fetch(fx.url + '/secret/proj/API_KEY')).status, 404);

    assert.equal((await fetch(fx.url + '/secret/a%2F..%2Fb')).status, 400);
    assert.equal((await fetch(fx.url + '/secret/')).status, 400);
    assert.equal((await fetch(fx.url + '/secret/x', { method: 'POST', body: '' })).status, 400);
    assert.equal((await fetch(fx.url + '/secret/x', { method: 'PATCH', body: 'v' })).status, 405);
    assert.equal(RESERVED_PROJECT_NAMES.has('secret'), true);
  } finally { await fx.close(); }
});

test('V105: secrets answer only to this machine and tailnet — foreign Host, cross-origin and Funnel are refused', async () => {
  delete process.env.CREDENTIALS_DIRECTORY;
  const fx = await startFixture();
  try {
    await fetch(fx.url + '/secret/k', { method: 'POST', body: 'v' });
    const port = new URL(fx.url).port;
    const ok = { host: '127.0.0.1:' + port };
    assert.equal((await raw(fx.url, 'GET', '/secret/k', ok)).text, 'v');
    assert.equal((await raw(fx.url, 'GET', '/secret/k', { host: 'box.tail1234.ts.net' })).text, 'v');
    assert.equal((await raw(fx.url, 'POST', '/secret/k', { host: 'box.tail1234.ts.net', origin: 'https://box.tail1234.ts.net' }, 'v')).status, 200);
    for (const [name, headers, method = 'GET', p = '/secret/k'] of [
      ['rebound DNS name', { host: 'evil.example.com' }],
      ['rebound name, list', { host: 'evil.example.com' }, 'GET', '/api/v2/secrets'],
      ['funnel', { ...ok, 'tailscale-funnel-request': '?1' }],
      ['cross-site fetch', { ...ok, 'sec-fetch-site': 'cross-site' }],
      ['cross-origin write', { ...ok, origin: 'https://evil.example.com' }, 'POST'],
      ['opaque origin write', { ...ok, origin: 'null' }, 'POST'],
      ['cross-origin delete', { ...ok, origin: 'https://evil.example.com' }, 'DELETE'],
    ]) {
      const r = await raw(fx.url, method, p, headers, method === 'POST' ? 'pwned' : undefined);
      assert.equal(r.status, 403, name);
      assert.doesNotMatch(r.text, /^v$/, name);
    }
    assert.equal((await raw(fx.url, 'GET', '/secret/k', ok)).text, 'v', 'nothing above changed it');
  } finally { await fx.close(); }
});

test('V105: the guard is pure — non-loopback peers and odd hosts', () => {
  const req = (remoteAddress, headers) => ({ socket: { remoteAddress }, headers });
  assert.equal(secretsGuard(req('127.0.0.1', { host: 'localhost:8002' })), null);
  assert.equal(secretsGuard(req('::ffff:127.0.0.1', { host: '[::1]:8002' })), null);
  assert.match(secretsGuard(req('192.168.200.7', { host: 'localhost:8002' })), /loopback/);
  assert.match(secretsGuard(req('127.0.0.1', {})), /Host/);
  for (const h of ['localhost', '127.0.0.1', '100.64.0.1', '100.127.9.9', 'box.tailnet.ts.net', 'my-box', 'fd7a:115c:a1e0::1']) assert.equal(isHubHostname(h), true, h);
  for (const h of ['', 'example.com', 'ts.net.evil.com', '100.128.0.1', '192.168.1.5', '8.8.8.8', 'evilts.net.']) assert.equal(isHubHostname(h), false, h);
});
