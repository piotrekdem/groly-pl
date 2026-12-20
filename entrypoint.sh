#!/bin/sh
chown -R node:node /app/data 2>/dev/null || true
# Master key of stored API keys: readable by the app user only.
if [ -d /app/data/secrets ]; then chmod 700 /app/data/secrets 2>/dev/null || true; chmod 600 /app/data/secrets/* 2>/dev/null || true; fi
exec su-exec node node scripts/start-server.mjs
