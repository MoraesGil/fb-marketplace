#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
mode=${1-}
if [ -z "$mode" ]; then
  printf 'Copiar chave de acesso  [1] Vitrine   [2] Extensão Chrome\n'
  read -r mode
fi
case "$mode" in
  1|web) field=MARKETPLACE_TOKEN; label=Vitrine ;;
  2|chrome) field=MARKETPLACE_BRIDGE_TOKEN; label=Chrome ;;
  *) echo 'Escolha 1 ou 2.' >&2; exit 2 ;;
esac
grep -Eq "^${field}=[0-9a-f]{64}$" .env || { echo 'Verifique a configuração local.' >&2; exit 1; }
awk -F= -v field="$field" '$1==field {printf "%s",$2; exit}' .env | /usr/bin/pbcopy
printf 'Chave copiada para %s. Cole só no destino indicado.\n' "$label"
