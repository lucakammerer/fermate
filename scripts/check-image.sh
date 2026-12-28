#!/usr/bin/env bash
# Runs an image like a server does and asks it what a visitor would: scripts/check-image.sh <version>
set -euo pipefail
export FERMATE_VERSION=$1 FERMATE_DEMO=1 SERVICE_PASSWORD_FERMATE
SERVICE_PASSWORD_FERMATE=$(openssl rand -hex 16)
login=(-u "fermate:$SERVICE_PASSWORD_FERMATE")

compose() { docker compose -p fermate-check -f compose.server.yaml "$@"; }
image=$(compose config --images)
trap 'compose logs --no-log-prefix | tail -20; compose down -v' EXIT
start() {
  compose up -d --wait --wait-timeout 90 --force-recreate
  url=http://$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$(compose ps -q fermate)"):4747
}
ask() { curl -sS --max-time 10 "$@"; }
check() { if [[ $2 == "$3" ]]; then echo "ok   $1"; else echo "FAIL $1: $2 instead of $3"; exit 1; fi; }
status() { check "$1 $2" "$(ask -o /dev/null -w '%{http_code}' "${@:3}" "$url$1")" "$2"; }
count() { ask "${login[@]}" "$url/app/api/files" | grep -o '"path"' | wc -l | tr -d ' '; }

start
check health "$(ask "$url/api/health")" '{"ok":true}'
status / 200
for path in /app /app/ /app/api/files /app/api/events /app/mcp /app/sw.js; do status "$path" 401; done
for path in /api/files /mcp; do status "$path" 404 "${login[@]}"; done
status /app/note/Inbox.md 200 "${login[@]}"
check "page below /app/" "$(ask "${login[@]}" "$url/app/" | grep -o 'data-base="[^"]*"')" 'data-base="/app/"'
check "not root" "$(compose exec -T fermate id -u)" 1000

ask "${login[@]}" -o /dev/null -H 'Content-Type: application/json' -d '{"path":"Kept.md","content":"kept\n"}' "$url/app/api/file"
notes=$(count)
check "demo notes" "$((notes > 5))" 1
start
check "a note after a restart" "$(ask "${login[@]}" "$url/app/api/raw?path=Kept.md")" kept
check "the number of files after a restart" "$(count)" "$notes"

check "no start without a password" "$(docker run --rm "$image" > /dev/null 2>&1 || echo stopped)" stopped
docker stats --no-stream --format 'memory {{.MemUsage}}' "$(compose ps -q fermate)"
docker image inspect -f 'size {{.Size}}' "$image"
