#!/usr/bin/env bash
# Verifie qu'un worker deploye a bien le binding Durable Object de la file de
# revalidation ISR (NEXT_CACHE_DO_QUEUE / DOQueueHandler), et compte les
# erreurs « Failed to revalidate stale page » par jour (table CloudflareLog,
# alimentee par /api/cron/cf-observability-sync).
#
# 2026-12-08 : l API /workers/scripts/{name}/settings n expose PAS de cle
# « migrations » (absente de la reponse, pas null). La preuve du correctif
# est donc la PRESENCE du binding DO (namespace cree par le deploy quand la
# migration « new_sqlite_classes » est declaree dans wrangler*.jsonc).
#
# Usage : bash output/docs/measure/verify-do-revalidation.sh [worker]
set -u
WORKER=${1:-examanet-prod}
ACC=59cffdeaadf3809cc3d2039c43f836e0

echo "=== settings $WORKER ==="
curl -sS --max-time 40 \
  "https://api.cloudflare.com/client/v4/accounts/$ACC/workers/scripts/$WORKER/settings" \
  -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" -o /tmp/worker-settings.json
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
python3 "$SCRIPT_DIR/check-do-binding.py" /tmp/worker-settings.json

echo "=== erreurs « revalidate stale page » par jour (CloudflareLog) ==="
cd /workspace/edutunisie && bash output/docs/measure/d1q.sh \
  "SELECT date(createdAt/1000,'unixepoch') AS jour, COUNT(*) AS n FROM CloudflareLog WHERE message LIKE '%revalidate stale page%' GROUP BY jour ORDER BY jour DESC LIMIT 6"
