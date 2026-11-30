#!/bin/bash
# 2026-11-30 — Suppression du projet Vercel + du store Blob (décommissionnement).
#
# Cibles :
#   - projet  prj_tTEX1jjkXZo7XcCyFH6IU6DxuI0B ("edutunisie") sur la team
#     team_x2z4rSkMuGML1sYXcVIjE611
#   - store  Vercel Blob kmy1h6us8l7bg7bg (tous les PDF sont déjà dans R2)
#
# PRÉREQUIS : un token Vercel valide avec les droits sur la team.
#   Le token présent dans l'environnement (prefixe vcp_) renvoie
#   403 {"invalidToken": true} → révoqué. Créer un nouveau token :
#   Vercel → Account Settings → Tokens → Create (scope = team).
#       export VERCEL_TOKEN=<nouveau token>
#
# USAGE :
#   bash scripts/decommission/purge-vercel-project.sh          # dry-run (défaut)
#   bash scripts/decommission/purge-vercel-project.sh --apply  # suppression réelle
#
# IRREVERSIBLE : le store Blob contient ~15 000 fichiers. La vérification
# préalable (R2 complet) est documentée dans
# output/docs/decommission-vercel-neon-2026-11-30.md.

set -uo pipefail

PROJECT_ID="prj_tTEX1jjkXZo7XcCyFH6IU6DxuI0B"
TEAM_ID="team_x2z4rSkMuGML1sYXcVIjE611"
API="https://api.vercel.com"
BLOB_HOST="kmy1h6us8l7bg7bg.public.blob.vercel-storage.com"

APPLY=0
[ "${1:-}" = "--apply" ] && APPLY=1

red()   { printf '\033[0;31m%s\033[0m\n' "$*"; }
green() { printf '\033[0;32m%s\033[0m\n' "$*"; }
yellow(){ printf '\033[1;33m%s\033[0m\n' "$*"; }

if [ -z "${VERCEL_TOKEN:-}" ]; then
  red "✗ VERCEL_TOKEN absent. Créez un token (scope team) puis :"
  echo "    export VERCEL_TOKEN=<token>"
  exit 2
fi

echo "== 1. Le token est-il valide ? =="
CODE=$(curl -sS -m 30 -o /tmp/v_user.json -w '%{http_code}' \
  -H "Authorization: Bearer $VERCEL_TOKEN" "$API/v2/user")
echo "   HTTP $CODE"
if [ "$CODE" = "403" ]; then
  red "   ✗ token invalide/révoqué."
  yellow "   → Vercel → Account Settings → Tokens → Create (scope = team $TEAM_ID)"
  exit 3
fi
if [ "$CODE" != "200" ]; then
  red "   ✗ réponse inattendue"; head -c 300 /tmp/v_user.json; echo; exit 3
fi
green "   ✓ token valide"

echo "== 2. Le projet est-il visible ? =="
CODE=$(curl -sS -m 30 -o /tmp/v_proj.json -w '%{http_code}' \
  -H "Authorization: Bearer $VERCEL_TOKEN" "$API/v9/projects/$PROJECT_ID")
echo "   HTTP $CODE"
if [ "$CODE" = "404" ]; then
  green "   ✓ projet déjà supprimé (ou invisible pour ce token)"
else
  python3 - <<'PY' 2>/dev/null || true
import json
try:
    d = json.load(open('/tmp/v_proj.json'))
except Exception:
    raise SystemExit
p = d.get('project') or d
print(f"   name    : {p.get('name')}")
print(f"   id      : {p.get('id')}")
print(f"   team    : {(p.get('team') or {}).get('id')}")
PY
fi

echo "== 3. Stores de stockage rattachés (Blob) =="
curl -sS -m 30 -o /tmp/v_stores.json \
  -H "Authorization: Bearer $VERCEL_TOKEN" "$API/v1/storage/stores?teamId=$TEAM_ID"
python3 - <<'PY' 2>/dev/null || true
import json
try:
    d = json.load(open('/tmp/v_stores.json'))
except Exception:
    raise SystemExit
stores = d.get('stores') or []
if not stores:
    print("   (aucun store listé)")
for s in stores:
    print(f"   • {s.get('name')} | id={s.get('id')} | type={s.get('type')} | state={s.get('state')}")
PY

echo "== 4. Le Blob Vercel est-il encore servi ? =="
BLOB_CODE=$(curl -sS -o /dev/null -m 25 -w '%{http_code}' \
  "https://$BLOB_HOST/concours-9eme/officials/2003/general/sujets/arabe.pdf")
echo "   HTTP $BLOB_CODE sur un PDF sample"
if [ "$BLOB_CODE" = "200" ]; then
  yellow "   ⚠ le Blob sert encore des fichiers (les PDF sont pourtant déjà dans R2)"
fi

if [ "$APPLY" -ne 1 ]; then
  echo
  yellow "── DRY-RUN : aucune suppression effectuée."
  yellow "   Relance avec --apply quand le token a les bons droits."
  exit 0
fi

echo
yellow "== 5. SUPPRESSION du projet $PROJECT_ID =="
CODE=$(curl -sS -m 60 -o /tmp/v_del.json -w '%{http_code}' -X DELETE \
  -H "Authorization: Bearer $VERCEL_TOKEN" "$API/v9/projects/$PROJECT_ID")
echo "   HTTP $CODE"
case "$CODE" in
  200|204) green "   ✓ projet supprimé" ;;
  404)     green "   ✓ projet déjà absent" ;;
  *)       red "   ✗ suppression refusée"; head -c 600 /tmp/v_del.json; echo; exit 4 ;;
esac

echo "== 6. Suppression des stores Blob restants =="
STORES=$(python3 - <<'PY' 2>/dev/null || true
import json
try:
    d = json.load(open('/tmp/v_stores.json'))
except Exception:
    raise SystemExit
for s in (d.get('stores') or []):
    print(s.get('id') or '')
PY
)
for sid in $STORES; do
  [ -z "$sid" ] && continue
  CODE=$(curl -sS -m 60 -o /tmp/v_st_del.json -w '%{http_code}' -X DELETE \
    -H "Authorization: Bearer $VERCEL_TOKEN" "$API/v1/storage/stores/$sid")
  echo "   store $sid → HTTP $CODE"
done

echo "== 7. Vérification finale =="
sleep 15
BLOB_CODE=$(curl -sS -o /dev/null -m 25 -w '%{http_code}' \
  "https://$BLOB_HOST/concours-9eme/officials/2003/general/sujets/arabe.pdf")
if [ "$BLOB_CODE" = "200" ]; then
  yellow "   ⚠ Blob encore joignable (propagation en cours, revérifier dans 5 min)"
else
  green "   ✓ Blob injoignable (HTTP $BLOB_CODE)"
fi
echo "   site  : $(curl -sS -o /dev/null -m 20 -w '%{http_code}' https://examanet.com/api/health)"
echo
green "✔ Décommissionnement Vercel terminé."
