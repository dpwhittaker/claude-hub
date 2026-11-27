#!/usr/bin/env bash
# Gives the hub's secrets store a master key that systemd holds (SECRETS.md).
#
# Writes 32 random bytes, encrypted with this host's credential key, to
# /etc/credstore.encrypted/hub-secrets-key. claude-hub.service names it with
# ImportCredential=, so PID 1 decrypts it into the unit's credentials
# directory at start; nothing under $HOME ever holds the key.
#
# Run once, BEFORE the first secret is stored. Refuses to replace an existing
# key: every stored secret is sealed with it.
set -euo pipefail
dest=/etc/credstore.encrypted/hub-secrets-key
if sudo test -e "$dest"; then
  echo "$dest already exists; leaving it alone" >&2
  exit 1
fi
sudo install -d -m 700 /etc/credstore.encrypted
head -c 32 /dev/urandom | od -An -vtx1 | tr -d ' \n' \
  | sudo systemd-creds encrypt --with-key=host --name=hub-secrets-key - "$dest"
sudo chmod 600 "$dest"
echo "installed $dest — now: sudo systemctl restart claude-hub.service"
