#!/bin/sh
# Runs a command of Fermate as the user that owns the mounted folder, and not as root.
set -eu

demo=${FERMATE_DEMO:-0}
as=
if [ "$(id -u)" = 0 ]; then
  as="su-exec node"
  if [ "$demo" = 0 ]; then
    owner=$(stat -c %u:%g "$FERMATE_VAULT")
    if [ "$(awk '{ print $2; exit }' /proc/self/uid_map)" != 0 ]; then
      # In rootless Docker and Podman root is the user who started the container, and the files belong to him.
      as=
    elif [ "${owner%:*}" != 0 ]; then
      as="su-exec $owner"
    elif ! $as test -w "$FERMATE_VAULT"; then
      # Docker on Linux made the folder, or root did. On a Mac everybody may write into it.
      chown -hR node:node "$FERMATE_VAULT"
    fi
  fi
fi

if [ "${1:-}" = serve ] && [ "$demo" = 0 ] && [ -z "$(ls -A "$FERMATE_VAULT")" ]; then
  $as node fermate.js init > /dev/null
fi
exec $as node fermate.js "$@"
