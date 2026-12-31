#!/bin/sh
set -eu

if [ "$(id -u)" = "0" ]; then
  if [ -d /app/data ]; then
    chown -R node:node /app/data
  fi
  DB_PATH="${DATABASE_PATH:-/app/data/taskcheck.sqlite}"
  if [ "$DB_PATH" != ":memory:" ]; then
    DATA_DIR="$(dirname "$DB_PATH")"
    mkdir -p "$DATA_DIR"
    chown -R node:node "$DATA_DIR"
  fi
  exec setpriv --reuid=node --regid=node --init-groups -- "$@"
fi

exec "$@"
