#!/bin/sh
set -eu
if [ -n "${DART_RELAY_SECRET:-}" ]; then
  node /app/src/relay.mjs &
fi
exec node --import ./src/view.mjs src/server.js
