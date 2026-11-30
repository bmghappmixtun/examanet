#!/bin/bash
# 2026-11-30 — Suppression du projet Neon legacy (décommissionnement).
#
# Le projet `little-silence-94324724` a été créé dans l'org Vercel
# (org-calm-snow-35151529). Il n'est plus utilisé : la base de prod est D1
# (Cloudflare) depuis le 24/08/2026. Les endpoints compute tournent toujours
# (≈ 130 $/mois de compute 24/7) et la base contient de la PII (élèves, profs).
#
# PRÉREQUIS : une clé API Neon ayant les droits sur l'org Vercel.
#   La clé présente dans .env.local (compte « boutiti.mehdi ») répond
#   "not an organization member" sur l'org Vercel → elle NE SUFFIT PAS.
#   → Créer une clé depuis l'org Neon qui possède le projet, puis :
#       export NEON_API_KEY=<nouvelle clé>
#
# USAGE :
#   bash scripts/decommission/purge-neon-project.sh            # dry-run (défaut)
#   bash scripts/decommission/purge-neon-project.sh --apply    # suppression réelle
#
# IRREVERSIBLE : la suppression d'un projet Neon supprime TOUTES ses branches,
# bases et snapshots. Le runbook vérifie au préalable que R2 porte bien les
# fichiers (cf. output/docs/decommission-vercel-neon-2026-11-30.md).

set -uo pipefail

PROJECT_ID="little-silence-94324724"
ORG_ID="org-calm-snow-35151529"
API="https://console.neon.tech/api/v2"

# Endpoints compute à sonder AVANT (vivants) et APRÈS (morts) la suppression.
ENDPOINTS=(
  "ep-round-art-asyh88wq-pooler.c-4.eu-central-1.aws.neon.tech"
  "ep-round-art-asyh88wq.aws.neon.tech"
  "ep-morning-salad-asfgyfxf.aws.neon.tech"
)

APPLY=0
[ "${1:-}" = "--apply" ] && APPLY=1

red()   { printf '\033[0;31m%s\033[0m\n' "$*"; }
green() { printf '\033[0;32m%s\033[0m\n' "$*"; }
yellow(){ printf '\033[1;33m%s\033[0m\n' "$*"; }

if [ -z "${NEON_API_KEY:-}" ]; then
  red "✗ NEON_API_KEY absent. Créez une clé ayant les droits sur l'org $ORG_ID puis :"
  echo "    export NEON_API_KEY=<clé>"
  exit 2
fi

echo "== 1. Le projet est-il visible avec cette clé ? =="
CODE=$(curl -sS -m 30 -o /tmp/neon_project.json -w '%{http_code}' \
  -H "Authorization: Bearer $NEON_API_KEY" \
  "$API/projects/$PROJECT_ID")
echo "   HTTP $CODE"
if [ "$CODE" = "404" ]; then
  red "   ✗ projet introuvable / accès refusé pour cette clé."
  yellow "   → La clé n'a pas les droits sur l'org $ORG_ID (erreur « not an organization member »)."
  yellow "   → Créer la clé depuis le compte qui POSSÈDE le projet (console Neon)."
  exit 3
fi
if [ "$CODE" != "200" ]; then
  red "   ✗ réponse inattendue"; head -c 400 /tmp/neon_project.json; echo; exit 3
fi
green "   ✓ projet accessible"

# On n'affiche jamais de valeur de secret : seulement des métadonnées.
python3 - <<'PY' 2>/dev/null || true
import json
try:
    d = json.load(open('/tmp/neon_project.json'))
except Exception:
    raise SystemExit
p = d.get('project') or d
print(f"   name      : {p.get('name')}")
print(f"   id        : {p.get('id')}")
br = p.get('branches') or []
print(f"   branches  : {len(br)}")
PY

echo "== 2. Sonde des endpoints compute (avant) =="
for host in "${ENDPOINTS[@]}"; do
  if timeout 15 bash -c "cat < /dev/null > /dev/tcp/$host/5432" 2>/dev/null; then
    echo "   ● $host : TCP 5432 JOUVANT (compute allumé)"
  else
    echo "   ○ $host : injoignable"
  fi
done

if [ "$APPLY" -ne 1 ]; then
  echo
  yellow "── DRY-RUN : aucune suppression effectuée."
  yellow "   Relance avec --apply quand la clé a les bons droits."
  exit 0
fi

echo
yellow "== 3. SUPPRESSION du projet $PROJECT_ID =="
CODE=$(curl -sS -m 60 -o /tmp/neon_del.json -w '%{http_code}' -X DELETE \
  -H "Authorization: Bearer $NEON_API_KEY" \
  "$API/projects/$PROJECT_ID")
echo "   HTTP $CODE"
if [ "$CODE" = "200" ] || [ "$CODE" = "204" ]; then
  green "   ✓ projet supprimé"
else
  red "   ✗ suppression refusée"; head -c 600 /tmp/neon_del.json; echo
  exit 4
fi

echo "== 4. Vérification (les endpoints doivent être morts) =="
sleep 20
for host in "${ENDPOINTS[@]}"; do
  if timeout 15 bash -c "cat < /dev/null > /dev/tcp/$host/5432" 2>/dev/null; then
    echo "   ✗ $host : ENCORE JOUVANT (propagation en cours, revérifier dans 5 min)"
  else
    echo "   ✓ $host : injoignable"
  fi
done
echo
green "✔ Décommissionnement Neon terminé."
