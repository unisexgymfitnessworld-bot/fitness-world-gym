#!/bin/sh
set -eu

mkdir -p /app/auth_info /data
chown -R node:node /app/auth_info /data
chmod 0700 /app/auth_info /data

if [ "$#" -eq 0 ]; then
  set -- node /app/index.js
fi

exec su-exec node:node "$@"
