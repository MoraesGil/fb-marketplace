#!/bin/sh
# Manual opt-in. Only the dedicated launch agent is changed.
set -eu
umask 077
cd "$(dirname "$0")/.."
project=$(pwd -P)
label=local.fb-marketplace.assistant
domain="gui/$(id -u)"
agents="$HOME/Library/LaunchAgents"
plist="$agents/$label.plist"
service="$HOME/.local/share/fb-marketplace"

if [ "${1-}" = "--remove" ]; then
    if launchctl print "$domain/$label" >/dev/null 2>&1; then
        launchctl bootout "$domain/$label"
    fi
    if [ -f "$plist" ] && [ "$(plutil -extract Label raw "$plist")" = "$label" ]; then
        /bin/rm -f "$plist"
    fi
    /bin/rm -f "$service/.env" "$service/assistant"
    exit 0
fi
[ "$#" -eq 0 ] || { echo "Uso: scripts/install-assistant.sh [--remove]" >&2; exit 2; }
[ "$(uname -s)" = Darwin ] || { echo "Este agente requer macOS." >&2; exit 1; }
if ! grep -Eq '^MARKETPLACE_AI_TOKEN=.{32,}$' .env; then
    echo "Confira MARKETPLACE_AI_TOKEN no arquivo .env do projeto." >&2
    exit 1
fi
if ! codex login status 2>&1 | grep -qx 'Logged in using ChatGPT'; then
    echo "Entre no Codex CLI com a conta ChatGPT." >&2
    exit 1
fi

cargo build --locked --release --bin assistant --target-dir "$project/target"
mkdir -p "$agents" "$service"
chmod 700 "$service"
# LaunchAgents may not be able to read Documents. Copy only the worker and its own keys.
install -m 700 "$project/target/release/assistant" "$service/assistant.new"
grep -E '^MARKETPLACE_AI_(TOKEN|URL)=' .env > "$service/.env.new"
chmod 600 "$service/.env.new"
mv "$service/.env.new" "$service/.env"
mv "$service/assistant.new" "$service/assistant"
tmp=$(mktemp "$agents/.$label.XXXXXX")
trap '/bin/rm -f "$tmp"' EXIT
cp "scripts/$label.plist" "$tmp"
plutil -insert ProgramArguments.0 -string "$service/assistant" "$tmp"
plutil -replace WorkingDirectory -string "$service" "$tmp"
plutil -lint "$tmp"
if launchctl print "$domain/$label" >/dev/null 2>&1; then
    launchctl bootout "$domain/$label"
fi
mv "$tmp" "$plist"
launchctl bootstrap "$domain" "$plist"
