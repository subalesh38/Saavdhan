#!/bin/sh
# Container start for the API: migrate, seed (once), then run. No secrets are baked into the image:
# ENCRYPTION_KEY comes from the environment, or is generated once and kept in the /data volume.
set -e
cd /app/apps/api

if [ -z "$ENCRYPTION_KEY" ]; then
  if [ ! -f /data/encryption.key ]; then
    mkdir -p /data
    node -e "process.stdout.write(require('crypto').randomBytes(32).toString('base64'))" > /data/encryption.key
    echo "[saavdhan] generated a new ENCRYPTION_KEY in the saavdhan-data volume"
  fi
  ENCRYPTION_KEY="$(cat /data/encryption.key)"
  export ENCRYPTION_KEY
fi

npx prisma migrate deploy
npx tsx prisma/seed.ts

cat <<EOF

  ┌──────────────────────────────────────────────────────────────┐
  │  Saavdhan is starting                                          │
  │  Web app:  http://localhost:5173                               │
  │  Officer:  officer@sahyadri.test                               │
  │  Password: ${OFFICER_PASSPHRASE:-(set OFFICER_PASSPHRASE)}
  │  Voice:    ${OPENAI_API_KEY:+Whisper (OpenAI)}${OPENAI_API_KEY:-test mode – type or use the keypad}
  └──────────────────────────────────────────────────────────────┘

EOF

exec node --import tsx src/server.ts
