#!/usr/bin/env bash
# Runs the first command of the README word for word, as on an empty computer.
set -euo pipefail
command=$(awk '/^```sh$/ { on = 1; next } /^```$/ { if (on) exit } on' README.md)
echo "$command"
[[ ! -e ~/Notizen ]]
bash -c "$command"
trap 'docker logs fermate; docker rm -f fermate' EXIT
for _ in {1..90}; do curl -sf http://localhost:4747/api/health > /dev/null && break; sleep 1; done
files=$(curl -sSf -u "irgendwer:dein-passwort" http://localhost:4747/api/files)
[[ $files == *Welcome.md* && -s ~/Notizen/Welcome.md ]]
echo "ok   the command of the README"
