#!/usr/bin/env bash
# Verification prod du deploiement de l'agregation par minute.
set -uo pipefail
cd /workspace/edutunisie
echo "=== 1) cles de metriques dans le namespace PROD (APP_CACHE) ==="
node output/docs/measure/verify-metric-v2.mjs b06e8c86184c45b690594f5fd7aa524f PROD

echo
echo "=== 2) route /api/cron/monitor-alerts (avec secret) ==="
node -e "
const fs=require('fs');
const secret=fs.readFileSync('.env.local','utf8').match(/^CRON_SECRET=(.*)$/m)[1].trim();
(async()=>{
  const t0=Date.now();
  const r=await fetch('https://examanet-prod.examanet-poc.workers.dev/api/cron/monitor-alerts?secret='+encodeURIComponent(secret));
  const t=await r.text();
  console.log('HTTP',r.status,'en',Date.now()-t0,'ms');
  console.log(t.slice(0,400));
  const r2=await fetch('https://examanet-prod.examanet-poc.workers.dev/api/cron/monitor-alerts');
  console.log('sans secret -> HTTP',r2.status);
})();
"

echo
echo "=== 3) smoke tests prod ==="
for p in /api/health /fr /ar /fr/ressources /fr/bac/archives /api/status/uptime /fr/professeurs; do
  code=$(curl -sS -o /dev/null -w "%{http_code}" --max-time 25 "https://examanet-prod.examanet-poc.workers.dev$p")
  echo "$p -> $code"
done

echo
echo "=== 4) digest d'erreurs (session-start) ==="
curl -sS --max-time 25 https://examanet-prod.examanet-poc.workers.dev/api/agent/session-start | python3 -c "import json,sys;d=json.load(sys.stdin);print('totalErrors',d.get('totalErrors'),'| groups',d.get('uniqueGroups'));[print(' -',g.get('count'),'x',(g.get('message') or '')[:110]) for g in d.get('groups',[])[:6]]"
