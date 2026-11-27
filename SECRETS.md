# Secrets

The hub keeps named secrets (API keys, tokens, service-account files) in one
encrypted store and hands them out over HTTP. Use it instead of pasting a key
into another `.env`.

## Use one

```bash
curl -s http://127.0.0.1:8002/secret/world-builder/server/ANTHROPIC_API_KEY
```

The body is the value and nothing else: no JSON, no added newline. A missing
key is a 404.

```bash
# shell
export ANTHROPIC_API_KEY="$(curl -fsS http://127.0.0.1:8002/secret/world-builder/server/ANTHROPIC_API_KEY)"

# a file-shaped secret
curl -fsS http://127.0.0.1:8002/secret/world-builder/server/service-account.json > /run/user/$UID/sa.json
```

```js
// node
const key = await (await fetch('http://127.0.0.1:8002/secret/lifebot/VITE_GEMINI_API_KEY')).text();
```

```python
# python
import urllib.request
key = urllib.request.urlopen('http://127.0.0.1:8002/secret/omnieven/data/token').read().decode()
```

```ini
# a systemd unit: fetch at start, keep it off disk
ExecStart=/bin/bash -c 'export API_KEY="$(curl -fsS http://127.0.0.1:8002/secret/myproj/API_KEY)" && exec node server.js'
```

Use `curl -f` so a 404 or 403 fails the command instead of becoming the
"value". Code on this machine should use `http://127.0.0.1:8002`; another
tailnet device uses `https://<box>.<tailnet>.ts.net/secret/<key>`.

## Store one

```bash
curl -fsS --data-binary 'the-value' http://127.0.0.1:8002/secret/myproj/API_KEY
curl -fsS --data-binary @service-account.json 'http://127.0.0.1:8002/secret/myproj/service-account.json?note=firebase+admin'
curl -fsS -X DELETE http://127.0.0.1:8002/secret/myproj/API_KEY
```

`POST` creates (201) or replaces (200); the request body, byte for byte, is
the value. Use `--data-binary`: plain `-d` strips newlines from a file.
`?note=` sets the description the UI shows; leave it off to keep the current
one. An empty body is refused.

| | |
|---|---|
| `GET /secret/<key>` | the value, `text/plain`, `no-store` |
| `POST /secret/<key>[?note=]` | create or replace; answers `{key, size, note, createdAt, updatedAt, created}` |
| `DELETE /secret/<key>` | remove; 404 if absent |
| `GET /api/v2/secrets` | `{secrets: [{key, size, note, createdAt, updatedAt}], keySource}`, never a value |

## Keys

`<project>/<NAME>`, by convention the path of the thing it replaces:
`world-builder/server/ANTHROPIC_API_KEY`, `omnieven/data/token`. Segments are
letters, digits, `_`, `.`, `-` (not starting with `.` or `-`), joined by `/`,
200 characters at most. A value is at most 256 KB.

## The UI

Home → Services → **Secrets** (first row). Keys on the left, grouped by their
first segment, with a filter; one secret on the right. A value stays hidden
until you press Show, Copy puts it on the clipboard without showing it, Copy
URL gives the address that returns it. New asks for a project (a dropdown of the folders under `~/projects`, plus
"no project") and a name, which together make the key; Save and Delete do
what they say.

## Who can read them

Anyone who can reach the hub: every process on this machine and every device
on the tailnet. There is no token and no per-secret permission. A project's
own pages, served under the hub's origin, can fetch them too. That is the
trade for a plain `GET`, and it matches what the file API already allows
(any `.env` under `~/projects` is readable the same way).

What the hub does refuse (403):

- a connection that is not from loopback (the hub binds `127.0.0.1`;
  `tailscale serve` is the only way in from outside);
- anything arriving through Tailscale Funnel, so turning Funnel on for the
  hub never publishes a secret;
- a `Host` that is not localhost, a tailnet address or a `*.ts.net` name
  (DNS rebinding);
- a browser request from another site (`Sec-Fetch-Site: cross-site`, or an
  `Origin` that is not the hub's own).

## Where they live

`~/.claude-hub/secrets.json`, mode 0600, outside `~/projects` so no file tab
can open it and no repo can commit it. Names, sizes, notes and dates are
plain; each value is sealed with AES-256-GCM under one master key, with its
name bound in, so an entry can't be swapped for another.

The master key is not under your home directory.
`services/install-secrets-key.sh` writes it to
`/etc/credstore.encrypted/hub-secrets-key`, encrypted by `systemd-creds` with
this host's key (`/var/lib/systemd/credential.secret`, root only).
`claude-hub.service` names it with `ImportCredential=`, and systemd hands the
hub a decrypted copy in memory at start. So a copy or backup of your home
directory holds only ciphertext.

Two consequences:

- **The store opens only on this install.** Reinstall the OS or lose
  `/var/lib/systemd/credential.secret` and the values are gone. To back them
  up, export them (below) somewhere you trust, or back up both `/etc/credstore.encrypted/hub-secrets-key`
  and `/var/lib/systemd/credential.secret` as root.
- **It is protection at rest, not from this machine.** A process running as
  you can simply ask the hub.

Without a systemd credential (tests, a box without the installer run) the hub
makes `~/.claude-hub/secrets.key` beside the store. That works, and protects
nothing from whoever can read both files; the Secrets tab says "key file"
when it is in use. A store sealed under one key refuses to open under
another rather than mixing two.

```bash
# export everything (prints values!)
for k in $(curl -s http://127.0.0.1:8002/api/v2/secrets | jq -r '.secrets[].key'); do
  printf '%s\t%s\n' "$k" "$(curl -s http://127.0.0.1:8002/secret/$k | base64 -w0)"
done
```

## Importing what is already on disk

```bash
node services/import-secrets.mjs            # list what it finds (names and sizes only)
node services/import-secrets.mjs --apply    # store them; keys that exist are left alone
node services/import-secrets.mjs --apply --overwrite
```

It walks `~/projects` for `.env` / `.env.<mode>` / `<name>.env` files (every
non-empty `NAME=value`, examples skipped), `Environment=` lines with
secret-looking names in `*.service` files, and whole files that are secrets
by name (`token`, `*-token`, `*service-account*.json`, private `*.pem` /
`*.key`, SSH private keys). Each lands at `<folder>/<NAME>` or the file's own
path, with a note saying where it came from. The originals are left in
place: the projects still read them.

## For an agent working in a project

- Need a key that another project already has? `curl -s http://127.0.0.1:8002/api/v2/secrets | jq -r '.secrets[].key'` lists what exists.
- Fetch it at run time; don't copy the value into a file, a commit, a log
  line or the conversation. Pipe it straight to where it is used
  (`"$(curl -fsS …)"`), and don't `echo` it.
- A new credential the user gives you goes into the store
  (`<project>/<NAME>`, with a `note`), and the code reads it from there.
