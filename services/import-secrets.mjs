#!/usr/bin/env node
// Finds likely secrets under ~/projects and stores them in the hub
// (SECRETS.md). Prints key names and sizes, never a value.
//
//   node services/import-secrets.mjs               what it would import
//   node services/import-secrets.mjs --apply       import; existing keys are left alone
//   node services/import-secrets.mjs --apply --overwrite
//
// What counts:
//   .env, .env.<mode>, <name>.env   every non-empty NAME=value → <folder>/NAME
//                                   (.env.local beats .env; another mode becomes
//                                   <folder>/<mode>/NAME; examples are skipped)
//   *.service                       Environment=NAME=value when NAME looks secret
//   whole files                     token, *-token, *.token, *service-account*.json,
//                                   private *.pem / *.key, id_rsa, id_ed25519
//                                   → the file's path as the key
// The originals stay where they are: the projects still read them.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = process.env.PROJECTS_ROOT || path.join(os.homedir(), 'projects');
const HUB = (process.env.CLAUDE_HUB_URL || 'http://127.0.0.1:8002').replace(/\/+$/, '');
const APPLY = process.argv.includes('--apply');
const OVERWRITE = process.argv.includes('--overwrite');
const SKIP_DIRS = new Set(['node_modules', '.git', 'vendor', 'dist', 'build', '.venv', 'venv', 'site-packages', '.cache', '__pycache__', '.next', 'target', 'templates']);
const EXAMPLE_RE = /\.(example|sample|template|dist|defaults?)$/i;
const SECRET_NAME_RE = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|PRIVATE|AUTH|DSN)/i;
const WHOLE_FILE_RE = /^(token|.+[-_.]token|.*service[-_]?account.*\.json|.+\.pem|.+\.key|id_rsa|id_ed25519|id_ecdsa)$/i;
const MAX_FILE = 64 * 1024;
const MAX_DEPTH = 6;

const found = new Map();   // key → { value: Buffer, from, rank }
function add(key, value, from, rank = 0) {
  const k = key.split('/').map((seg) => seg.replace(/[^A-Za-z0-9_.-]/g, '_').replace(/^[.-]+/, '')).filter(Boolean).join('/');
  if (!k || !value.length) return;
  const prev = found.get(k);
  if (prev && prev.rank > rank) return;
  found.set(k, { value: Buffer.isBuffer(value) ? value : Buffer.from(value, 'utf8'), from, rank });
}

export function parseEnv(text) {
  const out = [];
  for (const raw of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(raw);
    if (!m) continue;
    let v = m[2].trim();
    const q = /^(["'])(.*)\1\s*(?:#.*)?$/.exec(v);
    if (q) v = q[1] === '"' ? q[2].replace(/\\n/g, '\n').replace(/\\(["\\])/g, '$1') : q[2];
    else v = v.replace(/\s+#.*$/, '');
    out.push([m[1], v]);
  }
  return out;
}

function walk(dir, depth) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  const rel = path.relative(ROOT, dir).split(path.sep).join('/');
  const under = (name) => (rel ? rel + '/' : '') + name;
  for (const e of entries) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name) && depth < MAX_DEPTH) walk(abs, depth + 1);
      continue;
    }
    if (!e.isFile() || EXAMPLE_RE.test(e.name)) continue;
    let size;
    try { size = fs.statSync(abs).size; } catch { continue; }
    if (!size || size > MAX_FILE) continue;
    const env = /^\.env(?:\.(.+))?$/.exec(e.name) || (/\.env$/.test(e.name) ? [null, e.name.slice(0, -4)] : null);
    if (env) {
      const mode = env[1] && env[1] !== 'local' ? env[1] : '';
      for (const [name, value] of parseEnv(fs.readFileSync(abs, 'utf8'))) {
        add(under((mode ? mode + '/' : '') + name), value, under(e.name), env[1] === 'local' ? 1 : 0);
      }
    } else if (/\.service$/.test(e.name)) {
      for (const line of fs.readFileSync(abs, 'utf8').split('\n')) {
        const m = /^Environment="?([A-Za-z_][A-Za-z0-9_]*)=([^"]*)"?\s*$/.exec(line.trim());
        if (m && SECRET_NAME_RE.test(m[1])) add(under(e.name.replace(/\.service$/, '') + '/' + m[1]), m[2], under(e.name));
      }
    } else if (WHOLE_FILE_RE.test(e.name) && !/pub/i.test(e.name)) {
      const buf = fs.readFileSync(abs);
      if (buf.includes(0)) continue;
      const text = buf.toString('utf8');
      // A one-line token loses its trailing newline; a structured file is kept as is.
      add(under(e.name), /^[^\n]*\n?$/.test(text) ? text.trim() : buf, under(e.name));
    }
  }
}

async function main() {
  walk(ROOT, 0);
  const keys = [...found.keys()].sort();
  if (!keys.length) { console.log('nothing found under ' + ROOT); return; }
  let existing = new Set();
  if (APPLY) {
    const r = await fetch(HUB + '/api/v2/secrets');
    if (!r.ok) throw new Error('hub answered ' + r.status + ' at ' + HUB);
    existing = new Set((await r.json()).secrets.map((s) => s.key));
  }
  for (const key of keys) {
    const { value, from } = found.get(key);
    let what = 'would import';
    if (APPLY) {
      if (existing.has(key) && !OVERWRITE) what = 'kept (exists)';
      else {
        const url = HUB + '/secret/' + key.split('/').map(encodeURIComponent).join('/') + '?note=' + encodeURIComponent('imported from ' + from);
        const r = await fetch(url, { method: 'POST', body: value });
        what = r.ok ? (r.status === 201 ? 'imported' : 'replaced') : 'FAILED ' + r.status;
      }
    }
    console.log(what.padEnd(14) + key + '  (' + value.length + ' bytes, ' + from + ')');
  }
  if (!APPLY) console.log('\n' + keys.length + ' found. Re-run with --apply to store them.');
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url).pathname)) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
