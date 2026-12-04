#!/bin/sh
set -eu
if ! mountpoint -q /app/data; then
  echo '启动前请将持久卷挂载到 /app/data' >&2
  exit 1
fi
install -d -m 0700 -o node -g node /app/data
umask 077
exec gosu node node apps/server/dist/index.js
