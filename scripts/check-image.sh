#!/usr/bin/env bash
# Runs an image in both ways and asks it what a visitor would: scripts/check-image.sh <image>
set -euo pipefail
export FERMATE_VERSION=check FERMATE_PASSWORD
FERMATE_PASSWORD=$(openssl rand -hex 16)
name=ghcr.io/lucakammerer/fermate
docker tag "$1" "$name:check"
dir=$(mktemp -d)
url=http://127.0.0.1:4747

demo() { docker compose -p fermate-demo-check -f compose.demo.yaml "$@"; }
own() { FERMATE_NOTES="$dir/composed" docker compose -p fermate-own-check -f compose.yaml "$@"; }
clean() {
  docker logs fermate-check 2>&1 | tail -20 || true
  own logs --no-log-prefix | tail -20 || true
  demo logs --no-log-prefix | tail -20 || true
  docker rm -f fermate-check > /dev/null 2>&1 || true
  own down > /dev/null 2>&1 || true
  demo down -v > /dev/null 2>&1 || true
  sudo rm -rf "$dir"
}
trap clean EXIT

ask() { curl -sS --max-time 30 "$@"; }
check() { if [[ $2 == "$3" ]]; then echo "ok   $1"; else echo "FAIL $1: $2 instead of $3"; exit 1; fi; }
status() { check "$1 $2" "$(ask -o /dev/null -w '%{http_code}' "${@:3}" "$url$1")" "$2"; }
healthy() {
  for _ in {1..90}; do [[ $(docker inspect -f '{{.State.Health.Status}}' "$1") == healthy ]] && return; sleep 1; done
  echo "FAIL $1 is not healthy"; exit 1
}
owner() { stat -c %u "$1"; }
serve() {
  docker rm -f fermate-check > /dev/null 2>&1 || true
  docker run -d --name fermate-check -p 127.0.0.1:4747:4747 -v "$1:/vault" -e FERMATE_PASSWORD "${@:2}" "$name:check" > /dev/null
  healthy fermate-check
  check "$1 runs as" "$(docker exec fermate-check stat -c %u /proc/1)" "$want"
}

echo "== one folder with a password"
login=(-u "anyone:$FERMATE_PASSWORD")
want=1000 serve "$dir/missing"
check "a missing folder gets a first note" "$(owner "$dir/missing/Welcome.md")" 1000
status /api/health 200
status / 401
status /api/files 401
status /mcp 401
status /demo/ 401
status / 200 "${login[@]}"
status /note/Welcome.md 200 "${login[@]}"
ask "${login[@]}" -o /dev/null -H 'Content-Type: application/json' -d '{"path":"Kept.md","content":"kept\n"}' "$url/api/file"
want=1000 serve "$dir/missing"
check "a note after a new container" "$(ask "${login[@]}" "$url/api/raw?path=Kept.md")" kept

sudo install -d "$dir/theirs" && echo mine | sudo tee "$dir/theirs/Mine.md" > /dev/null
sudo chown -R 1234:1234 "$dir/theirs"
want=1234 serve "$dir/theirs"
check "a folder with notes stays as it is" "$(sudo ls -A "$dir/theirs" | grep -v '^\.')" Mine.md
check "its owner" "$(sudo stat -c %u "$dir/theirs/Mine.md")" 1234

sudo install -d -m 700 "$dir/roots" && echo root | sudo tee "$dir/roots/Root.md" > /dev/null
want=1000 serve "$dir/roots"
check "a folder of root" "$(ask "${login[@]}" "$url/api/raw?path=Root.md")" root

install -d -m 777 "$dir/open"
want=1500 serve "$dir/open" --user 1500

check "no start without a password" "$(docker run --rm "$name:check" > /dev/null 2>&1 || echo stopped)" stopped
docker rm -f fermate-check > /dev/null

echo "== compose.yaml"
own up -d
id=$(own ps -q fermate)
healthy "$id"
check "runs as" "$(docker exec "$id" stat -c %u /proc/1)" 1000
check "a missing folder gets a first note" "$(owner "$dir/composed/Welcome.md")" 1000
truncate -s 95M "$dir/large.pdf"
status "/api/upload?name=large.pdf" 200 "${login[@]}" --data-binary "@$dir/large.pdf"
check "stopped for its memory" "$(docker inspect -f '{{.State.OOMKilled}} {{.RestartCount}}' "$id")" "false 0"
own down > /dev/null

echo "== website and demo"
demo up -d
id=$(demo ps -q fermate)
healthy "$id"
url=http://$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$id"):4747
check "runs as" "$(docker exec "$id" stat -c %u /proc/1)" 1000
check "volumes" "$(docker inspect -f '{{len .Mounts}}' "$id")" 0
status / 200
status /en 200
status /sitemap.xml 200
status /datenschutz 200
status /api/files 404
status /demo/mcp 404 -X POST
visit() { ask -b "$dir/$1" -c "$dir/$1" "${@:2}"; }
visit one -o "$dir/page" "$url/demo/"
check "the page knows its place" "$(grep -o 'data-base="[^"]*"' "$dir/page")" 'data-base="/demo/"'
check "the cookie is for the server only" "$(grep -c '^#HttpOnly_' "$dir/one")" 1
check "sample notes" "$(visit one "$url/demo/api/files" | grep -c Eigenwerte)" 1
visit english -o /dev/null "$url/en/demo/"
check "sample notes in English" "$(visit english "$url/en/demo/api/files" | grep -c Eigenvalues)" 1
visit one -o /dev/null -H 'Content-Type: application/json' -d '{"path":"Mine.md","content":"mine\n"}' "$url/demo/api/file"
visit two -o /dev/null "$url/demo/"
check "a visitor sees the own note" "$(visit one "$url/demo/api/files" | grep -c 'Mine.md')" 1
check "and nobody else" "$(visit two "$url/demo/api/files" | grep -c 'Mine.md' || true)" 0

docker stats --no-stream --format 'memory {{.MemUsage}}' "$id"
docker image inspect -f 'size {{.Size}}' "$name:check"
