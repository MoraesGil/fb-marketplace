#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
umask 077
mkdir -p .temp
for key in DB_PASS ROOT_PASS MARKETPLACE_TOKEN MARKETPLACE_BRIDGE_TOKEN MARKETPLACE_AI_TOKEN; do
  printf '%s=%s\n' "$key" "$(openssl rand -hex 32)"
done >.temp/test.env
stack() { docker compose --env-file .temp/test.env -f compose.test.yaml -p "$PROJECT" "$@"; }
PROJECT="fb-marketplace-test-$$"
trap 'stack down --volumes' EXIT
docker compose build app
docker run --rm --entrypoint magick fb-marketplace-app -size 128x128 xc:red png:- > .temp/fixture.png
wait_server() {
 for i in $(seq 1 45);do
   if curl -fsS http://127.0.0.1:38472/health >/dev/null 2>&1; then return;fi
   sleep 1
 done
 exit 1
}
stack up -d
wait_server
node tests/api.mjs
stack down
stack up -d
wait_server
node tests/api.mjs --verify
