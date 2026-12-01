#!/usr/bin/env bash
# Applique une regle de cycle de vie R2 : suppression des objets `incremental-cache/`
# de plus de 7 jours (604800 s). Le bucket examanet-cache ne contient QUE du cache
# incremental OpenNext (revalidate <= 3600 s) : les versions de plus de 7 jours sont
# des versions deja perimees et jamais relues (l'URL visitee est reecrite a chaque
# revalidation).
set -euo pipefail
ACC=59cffdeaadf3809cc3d2039c43f836e0
BUCKET="${1:-examanet-cache}"
MAXAGE="${2:-604800}"
RULE_ID="${3:-expire-incremental-cache-7d}"
PREFIX="${4:-incremental-cache/}"

BODY=$(python3 - "$MAXAGE" "$RULE_ID" "$PREFIX" <<'PY'
import json,sys
maxage=int(sys.argv[1]); rid=sys.argv[2]; prefix=sys.argv[3]
print(json.dumps({"rules":[
  {"id":"Default Multipart Abort Rule","enabled":True,"conditions":{},
   "abortMultipartUploadsTransition":{"condition":{"type":"Age","maxAge":604800}}},
  {"id":rid,"enabled":True,"conditions":{"prefix":prefix},
   "deleteObjectsTransition":{"condition":{"type":"Age","maxAge":maxage}}}
]}))
PY
)

echo "PUT lifecycle $BUCKET (maxAge=${MAXAGE}s, prefix=${PREFIX})"
curl -sS -X PUT "https://api.cloudflare.com/client/v4/accounts/$ACC/r2/buckets/$BUCKET/lifecycle" \
  -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" -H "Content-Type: application/json" \
  --data "$BODY" | python3 -c "import json,sys;d=json.load(sys.stdin);print('success=',d.get('success'));print(json.dumps(d.get('errors'),ensure_ascii=False)[:400]);print(json.dumps(d.get('result'),ensure_ascii=False)[:900])"
