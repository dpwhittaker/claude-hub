// HTTP surface of the secrets store (SPEC §I, V104, V105):
//
//   GET    /secret/<key>     the value, raw, as the whole body
//   POST   /secret/<key>     body = the value (create or replace); ?note= optional
//   DELETE /secret/<key>
//   GET    /api/v2/secrets   names + metadata for the UI, never a value
//
// There is no login, by request: whoever can reach the hub can read a
// secret. So the guard's whole job is "can reach the hub" staying equal to
// "is on this machine or this tailnet", including against a browser being
// steered here by a page from somewhere else.
'use strict';

const { makeSecretStore, VALUE_MAX_BYTES } = require('./secrets-store');

const LOOPBACK_RE = /^(?:127\.\d+\.\d+\.\d+|::1|::ffff:127\.\d+\.\d+\.\d+)$/;

function hostnameOf(hostHeader) {
  const h = String(hostHeader || '').trim().toLowerCase();
  if (!h) return '';
  if (h.startsWith('[')) { const end = h.indexOf(']'); return end < 0 ? '' : h.slice(1, end); }
  const colon = h.lastIndexOf(':');
  return colon < 0 ? h : h.slice(0, colon);
}

// A name this hub answers to: loopback, the tailnet's MagicDNS names and
// addresses. Anything else in `Host` means a foreign DNS name was pointed at
// us (DNS rebinding), which would make the attacker's page same-origin.
function isHubHostname(name) {
  if (!name) return false;
  if (name === 'localhost' || name === '::1' || name.endsWith('.ts.net')) return true;
  const ip = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(name);
  if (ip) return ip[1] === '127' || (ip[1] === '100' && Number(ip[2]) >= 64 && Number(ip[2]) <= 127);   // CGNAT = tailnet
  if (/^fd7a:115c:a1e0:/.test(name)) return true;                                                        // tailnet ULA
  return /^[a-z0-9-]+$/.test(name);                                                                      // bare machine name
}

// → null when the request may touch secrets, else a reason for the 403.
function secretsGuard(req) {
  const remote = (req.socket && req.socket.remoteAddress) || '';
  if (!LOOPBACK_RE.test(remote)) return 'secrets are served to loopback only';
  const h = req.headers || {};
  if (h['tailscale-funnel-request']) return 'secrets are not served over Tailscale Funnel';
  const host = hostnameOf(h.host);
  if (!isHubHostname(host)) return 'unrecognised Host';
  if (h['sec-fetch-site'] === 'cross-site') return 'cross-site request';
  if (h.origin !== undefined) {
    let origin = '';
    try { origin = new URL(h.origin).hostname.replace(/^\[|\]$/g, ''); } catch {}
    if (origin !== host) return 'cross-origin request';
  }
  return null;
}

function readRawBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = []; let bytes = 0; let over = false;
    req.on('data', (c) => { bytes += c.length; if (bytes > maxBytes) over = true; else chunks.push(c); });
    req.on('end', () => (over
      ? reject(Object.assign(new Error('value too large (max ' + maxBytes + ' bytes)'), { statusCode: 413 }))
      : resolve(Buffer.concat(chunks))));
    req.on('error', reject);
  });
}

function makeSecretsRouter({ hubDir, sendJson, store = makeSecretStore({ dir: hubDir }) }) {
  const text = (res, status, body) => {
    res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(body);
  };

  // → true when the request was ours. `query` is a URLSearchParams.
  async function handle(req, res, urlPath, query) {
    const isList = urlPath === '/api/v2/secrets';
    if (!isList && !urlPath.startsWith('/secret/') && urlPath !== '/secret') return false;
    const m = req.method;
    try {
      const denied = secretsGuard(req);
      if (denied) { sendJson(res, 403, { error: denied }); return true; }

      if (isList) {
        if (m !== 'GET') { sendJson(res, 405, { error: 'method not allowed' }); return true; }
        sendJson(res, 200, { secrets: store.list(), keySource: store.keySource() });
        return true;
      }

      let key;
      try { key = decodeURIComponent(urlPath.slice('/secret/'.length)); } catch { key = ''; }

      if (m === 'GET' || m === 'HEAD') {
        const value = store.get(key);
        if (value === null) { text(res, 404, 'no such secret\n'); return true; }
        res.writeHead(200, {
          'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': value.length,
          'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
        });
        res.end(m === 'HEAD' ? undefined : value);
        return true;
      }
      if (m === 'POST' || m === 'PUT') {
        const value = await readRawBody(req, VALUE_MAX_BYTES);
        const note = query.has('note') ? query.get('note') : undefined;
        const out = store.set(key, value, { note });
        sendJson(res, out.created ? 201 : 200, out);
        return true;
      }
      if (m === 'DELETE') {
        if (!store.remove(key)) { sendJson(res, 404, { error: 'no such secret' }); return true; }
        sendJson(res, 200, { key, deleted: true });
        return true;
      }
      sendJson(res, 405, { error: 'method not allowed' });
      return true;
    } catch (e) {
      if (!res.headersSent) sendJson(res, Number.isInteger(e && e.statusCode) ? e.statusCode : 500, { error: e.message });
      return true;
    }
  }

  return { handle, store };
}

module.exports = { makeSecretsRouter, secretsGuard, isHubHostname, hostnameOf };
