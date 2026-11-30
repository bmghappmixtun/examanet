#!/bin/bash
# 2026-11-30 — Scanner de secrets réutilisable (pre-commit ET CI).
#
# Modes :
#   --staged   (défaut) : fichiers indexés + lignes ajoutées → usage pre-commit
#   --tree               : tous les fichiers SUIVIS par git (HEAD + index)
#   --history            : TOUT l'historique (git log --all -p) → audit
#
# Sortie : 0 = rien trouvé, 1 = secret détecté (bloquant), 2 = erreur d'usage.
#
# Pourquoi ce nouveau script ? Le scanner précédent (check-no-tokens.sh) :
#   - n'avait pas de mode CI (il n'existait que comme hook pre-commit local :
#     absent de .github/workflows, donc contournable avec --no-verify) ;
#   - utilisait `npg_[A-Za-z0-9_-]{20,}` alors que les mots de passe Neon
#     réels n'ont que 12 caractères après `npg_` ⇒ 0 détection (le secret a
#     voyagé dans 699 commits d'un repo PUBLIC) ;
#   - ne bloquait pas `.dev.vars` (fichier de secrets Cloudflare pour le
#     dev local, qui était versionné ET poussé).
#
# Usage : scripts/security/scan-secrets.sh [--staged|--tree|--history]
set -uo pipefail

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PATTERN_FILE="$ROOT/scripts/security/secret-patterns.txt"
MODE="${1:---staged}"

# Valeurs manifestement factices : à ne jamais bloquer.
# (insensible à la casse, appliqué à la VALEUR seule — le nom de variable
#  « BLOB_READ_WRITE_TOKEN » ne doit pas être traité comme un secret)
KNOWN_DUMMIES='fake|dummy|example|placeholder|changeme|your_|xxx|aaaa|aaa1|notreal|localhost|127[.]0[.]0[.]1|stub:stub|colle-ici|change-this'

# Contexte "code" : la ligne RÉFÈRE au motif sans l'incorporer
# (ex: `.replace(/-----BEGIN PRIVATE KEY-----/, '')`). On l'ignore.
# Sans ce filtre, le scanner bloquait sur src/lib/analytics/ga-api.ts.
CODE_CONTEXT='[.]replace(All)?[(]|indexOf[(]|startsWith[(]|includes[(]|new RegExp[(]'

# Le scanner et son fichier de motifs contiennent les REGEX par design :
# on ne les scanne pas (sinon ils se détectent eux-mêmes).
SELF_EXCLUDE='^scripts/security/(scan-secrets\.sh|secret-patterns\.txt|check-no-tokens\.sh)$'

# Fichiers dont le chemin est interdit (regardless of content).
BLOCKED_PATHS='^secrets/|^secrets-test/|^\.dev\.vars|^\.env$|^\.env\.|^\.d1-id$|credentials\.json$|service-account.*\.json$'
# Exceptions : le modèle `.env.example` (sans secret) et les fichiers déjà
# suivis dont le contenu est vérifié par motif.
BLOCKED_PATHS_EXCEPT='^\.env\.example$'

[ -f "$PATTERN_FILE" ] || { echo "motifs introuvables : $PATTERN_FILE" >&2; exit 2; }

# Charge les motifs (ignore les commentaires et lignes vides).
PATTERNS=()
while IFS= read -r line; do
  case "$line" in ''|\#*) continue ;; esac
  PATTERNS+=("$line")
done < "$PATTERN_FILE"

[ ${#PATTERNS[@]} -eq 0 ] && { echo "aucun motif chargé" >&2; exit 2; }

# Regex combinée : 1 seul grep par fichier (au lieu de N) => la CI reste rapide.
PAT_ALL="$(IFS='|'; echo "${PATTERNS[*]}")"

# ⚠️ VALIDATION de la regex : en POSIX ERE, un tiret mal placé dans une classe
# de caractères rend le motif INVALIDE et grep sort en erreur (rc=2). Sans ce
# contrôle, le scanner aurait « détecté 0 secret » alors qu'il ne cherchait
# rien du tout (bug rencontré le 30/11 : motif `[A-Za-z0-9_\-./+=]`).
probe_out=$(printf 'probe\n' | grep -aoE -- "$PAT_ALL" 2>&1)
probe_rc=$?
if [ "$probe_rc" -gt 1 ]; then
  echo "✗ motifs de secrets INVALIDES (grep rc=$probe_rc) — le scanner est inopérant :" >&2
  echo "$probe_out" >&2
  exit 2
fi

echo "→ Scanner de secrets (mode: $MODE)"

ERRORS=0

# ------------------------------------------------------------------ #
# 1. Chemins interdits
# ------------------------------------------------------------------ #
check_paths() {
  local names="$1"
  local hit
  hit=$(echo "$names" | grep -E "$BLOCKED_PATHS" | grep -vE "$BLOCKED_PATHS_EXCEPT" || true)
  if [ -n "$hit" ]; then
    echo -e "${RED}✗ chemin interdit (secret par nature) :${NC}"
    echo "$hit" | head -5 | sed 's/^/    /'
    ERRORS=$((ERRORS + 1))
  fi
}

# ------------------------------------------------------------------ #
# 2. Contenu
# ------------------------------------------------------------------ #
# $1 = liste de fichiers à scanner (contenu), $2 = nom affiché dans le rapport
scan_files() {
  local files="$1" label="$2" f pattern hits=""
  for f in $files; do
    [ -f "$f" ] || continue
    file "$f" 2>/dev/null | grep -qE 'text|JSON|script|source|empty' || continue
    # On ne garde que la VALEUR matchée (jamais la ligne entière : elle pourrait
    # contenir d'autres secrets), et on ignore les valeurs factices + le
    # contexte "code" qui référence le motif sans l'incorporer.
    # grep sans -o : on garde la LIGNE ENTIÈRE, car c'est elle qui porte le
    # contexte (« .replace(/-----BEGIN…/) » = motif référencé, pas embarqué).
    # L'extraction de la valeur matchée est faite par awk (match/substr).
    hits=$(grep -anE -- "$PAT_ALL" "$f" 2>/dev/null | awk -v re="$PAT_ALL" -v dummy="$KNOWN_DUMMIES" -v ctx="$CODE_CONTEXT" '
      { body=$0; sub(/^[0-9]+:/,"",body);
        if (body ~ ctx) next;
        rest=body;
        while (match(rest, re)) {
          m=substr(rest, RSTART, RLENGTH);
          val=m; i=index(val,"="); if (i>0) val=substr(val,i+1);
          if (tolower(val) !~ dummy) print m;
          rest=substr(rest, RSTART+RLENGTH);
        } }' | sort -u || true)
    if [ -n "$hits" ]; then
      echo -e "${RED}✗ secret détecté dans ${label} :${NC} $f"
      # On n'affiche que l'empreinte (8 premiers caractères), jamais la valeur.
      echo "$hits" | sort -u | head -3 | while read -r v; do
        echo "    type=$(printf '%s' "$v" | grep -oE '^[a-zA-Z_]+' || echo '?')  empreinte: ${v:0:8}…  (${#v} caractères)"
      done
      ERRORS=$((ERRORS + 1))
    fi
  done
}

case "$MODE" in
  --staged)
    # 2026-11-30 : on ignore les suppressions (D). Sinon impossible de
    # commiter la SUPPRESSION d'un fichier secret — le scanner la bloquait.
    STAGED=$(git diff --cached --name-status 2>/dev/null | awk '$1!="D"{print $NF}' | grep -vE "$SELF_EXCLUDE" | sort -u)
    check_paths "$STAGED"
    # lignes ajoutées uniquement (on ne bloque pas sur du contenu historique déjà commité)
    ADDED=""
    for f in $STAGED; do
      [ -f "$f" ] || continue
      tmp=$(mktemp)
      git diff --cached -- "$f" 2>/dev/null | grep -aE '^\+[^+]' > "$tmp" || true
      h=$(grep -anE -- "$PAT_ALL" "$tmp" 2>/dev/null | awk -v re="$PAT_ALL" -v dummy="$KNOWN_DUMMIES" -v ctx="$CODE_CONTEXT" '
        { body=$0;
          if (body ~ ctx) next;
          rest=body;
          while (match(rest, re)) {
            m=substr(rest, RSTART, RLENGTH);
            val=m; i=index(val,"="); if (i>0) val=substr(val,i+1);
            if (tolower(val) !~ dummy) print m;
            rest=substr(rest, RSTART+RLENGTH);
          } }' | sort -u || true)
      if [ -n "$h" ]; then
        echo -e "${RED}✗ secret détecté dans les ajouts de :${NC} $f"
        echo "$h" | head -3 | while read -r v; do
          echo "    type=$(printf '%s' "$v" | grep -oE '^[a-zA-Z_]+' || echo '?')  empreinte: ${v:0:8}…  (${#v} caractères)"
        done
        ERRORS=$((ERRORS + 1))
      fi
      rm -f "$tmp"
    done
    ;;

  --tree)
    TRACKED=$(git ls-files 2>/dev/null | grep -vE "$SELF_EXCLUDE")
    check_paths "$TRACKED"
    scan_files "$TRACKED" "versionné"
    ;;

  --history)
    # On ne liste QUE les empreintes : la valeur ne doit jamais sortir d'ici.
    TMPHITS=$(mktemp)
    # ⚠️ Mode « léger » : ici on extrait uniquement les VALEURS matchées
    # (`grep -o`) — le traitement ligne à ligne (awk) sur 700 commits de diffs
    # se faisait tuer par l'OOM killer du sandbox.
    # Conséquence : le motif PEM est exclu de l'historique (l'en-tête
    # `-----BEGIN PRIVATE KEY-----` seul est un faux positif récurrent : il
    # apparaît dans le source de src/lib/analytics/ga-api.ts). Le mode --tree,
    # lui, conserve le motif PEM (avec filtre de contexte).
    PAT_HIST="$(printf '%s\n' "${PATTERNS[@]}" | grep -v -- '-----BEGIN' | IFS='\n' paste -sd '|' -)"
    git log --all -p --no-color --no-textconv 2>/dev/null \
      | grep -aoE -- "$PAT_HIST" 2>/dev/null \
      | grep -aivE -- "$KNOWN_DUMMIES" | sort -u > "$TMPHITS" || true
    # Le PEM literal (-----BEGIN PRIVATE KEY-----) est un motif : on le retire
    # du décompte (il est seul sur sa ligne dans les diffs).
    N=$(wc -l < "$TMPHITS" | tr -d ' ')
    if [ "$N" -gt 0 ]; then
      echo -e "${RED}✗ $N secret(s) distinct(s) présents dans l'HISTORIQUE git :${NC}"
      while read -r v; do
        echo "    type=$(echo "$v" | grep -oE '^[a-z_]+' || echo '?')  empreinte: ${v:0:8}…  (${#v} caractères)"
      done < "$TMPHITS" | head -20
      echo -e "${YELLOW}  → l'historique est public : purger (git filter-repo) ou faire tourner les credentials${NC}"
      ERRORS=$((ERRORS + 1))
    else
      echo -e "${GREEN}  ✓ aucun secret dans l'historique${NC}"
    fi
    rm -f "$TMPHITS"
    ;;

  *)
    echo "usage: $0 [--staged|--tree|--history]" >&2
    exit 2
    ;;
esac

if [ $ERRORS -gt 0 ]; then
  echo -e "${RED}✗ ${ERRORS} problème(s) détecté(s)${NC}"
  exit 1
fi

echo -e "${GREEN}✓ aucun secret détecté${NC}"
exit 0
