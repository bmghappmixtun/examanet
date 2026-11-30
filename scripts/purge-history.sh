#!/bin/bash
# 2026-09-07: Purge secrets/ + _screenshots/ + .d1-id from git history
# 2026-11-30: Réécrit — (a) la liste des secrets à purger n'est PLUS en clair
#              dans ce fichier (elle était versionnée avec 4 mots de passe Neon
#              en clair — c'est-à-dire que le script de purge exposait lui-même
#              les secrets qu'il était censé effacer) ; (b) le remote est
#              paramétrable, car le dépôt public est sur GitHub et non GitLab.
#
# Usage:
#   bash scripts/purge-history.sh [REMOTE_URL]
#   bash scripts/purge-history.sh https://github.com/bmghappmixtun/examanet.git
#
# ⚠️ ACTION IRREVERSIBLE : réécrit tout l'historique et force-push.
#    Prérequis : un clone complet (pas --depth), et `git-filter-repo` installé.

set -e

REMOTE="${1:-https://github.com/bmghappmixtun/examanet.git}"
WORKDIR="/tmp/examanet-purge"

echo "=== 1. Clone frais pour réécrire l'historique ==="
rm -rf "$WORKDIR"
git clone --no-checkout "$REMOTE" "$WORKDIR"
cd "$WORKDIR"

echo "=== 2. Récupérer toutes les branches ==="
git fetch --all --tags --prune
for branch in $(git branch -r | grep -v HEAD | sed 's|.*origin/||'); do
  echo "  adding $branch"
  git branch "$branch" "origin/$branch" 2>/dev/null || true
done

echo "=== 3. Supprimer les chemins sensibles de TOUS les commits ==="
git filter-repo --invert-paths \
  --path secrets/ \
  --path _screenshots/ \
  --path .d1-id \
  --path .dev.vars \
  --path .env \
  --force

echo "=== 4. Extraire la liste des secrets À PURGER (depuis l'historique) ==="
# La liste est calculée à partir de l'historique — elle n'est JAMAIS écrite
# en clair dans le dépôt (c'était la fuite corrigée ci-dessus).
SCRUB_LIST=/tmp/secrets-to-scrub.txt
git log --all -p --no-color --no-textconv 2>/dev/null \
  | grep -aoE 'npg_[A-Za-z0-9_-]{12,}|napi_[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9_-]{20,}|sk-ant-[A-Za-z0-9-]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|xox[baprs]-[A-Za-z0-9-]{10,}|vercel_blob_rw_[A-Za-z0-9_-]{20,}' \
  | sort -u > "$SCRUB_LIST" || true
echo "  $(wc -l < "$SCRUB_LIST" | tr -d ' ') secret(s) distinct(s) trouvé(s) — liste écrite dans $SCRUB_LIST (hors dépôt)"

if [ -s "$SCRUB_LIST" ]; then
  echo "=== 5. Remplacer chaque secret par ***REMOVED*** dans tous les commits ==="
  git filter-repo --replace-text "$SCRUB_LIST" --force
else
  echo "=== 5. Aucun secret trouvé dans l'historique — rien à remplacer ==="
fi

echo "=== 6. Force-push des branches ==="
git push --force --all origin
echo "=== 7. Force-push des tags ==="
git push --force --tags origin 2>/dev/null || true

echo "=== 8. Nettoyage ==="
rm -f "$SCRUB_LIST"

echo "=== Terminé ! ==="
echo "Vérification :"
echo "  bash scripts/security/scan-secrets.sh --history"
