#!/bin/bash
# 2026-11-30 — Rétrocompatibilité : le hook appelait ce fichier.
# Le scan réel est désormais scripts/security/scan-secrets.sh (partagé avec la CI).
set -uo pipefail
exec "$(dirname "$0")/scan-secrets.sh" --staged
