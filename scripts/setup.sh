#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
umask 077
if [ ! -e .env ]; then
  set -C
  for key in DB_PASS ROOT_PASS MARKETPLACE_TOKEN MARKETPLACE_BRIDGE_TOKEN MARKETPLACE_AI_TOKEN; do
    printf '%s=%s\n' "$key" "$(openssl rand -hex 32)"
  done >.env
fi
mkdir -p data/mysql data/media
chmod 700 data
chmod 600 .env
docker compose build app
docker compose run --no-deps --rm --user root --cap-add CHOWN --entrypoint chown app 10001:10001 /media
docker compose up -d
