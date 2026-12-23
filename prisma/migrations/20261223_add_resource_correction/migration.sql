-- 2026-12-23 : corrigés générés par IA (gpt-6-luna) pour les devoirs sans corrigé.
--
-- Une ligne par devoir corrigé. Le PDF est stocké dans R2 sous la clé
-- `corrections/{numericId}.pdf` (bucket PDFS_BUCKET) et servi par
-- /api/file/corrections/{numericId}.pdf — le préfixe "corrections/" est ajouté
-- à l'allow-list de src/app/api/file/[...key]/route.ts.
--
-- Table séparée de Resource (15 422 lignes) pour ne pas la toucher, et pour
-- garder le statut, le modèle, le lot et le coût de chaque correction.
--
-- Pas de modèle Prisma associé : le site lit D1 en SQL direct (voir
-- src/app/[locale]/ressources/[id]/[slug]/viewer/page.tsx). Les dates sont des
-- entiers en millisecondes, comme View / Download.

CREATE TABLE IF NOT EXISTS "ResourceCorrection" (
  "id"           TEXT PRIMARY KEY,
  "resourceId"   TEXT NOT NULL,
  "numericId"    INTEGER NOT NULL,
  "r2Key"        TEXT NOT NULL,
  "model"        TEXT NOT NULL,
  "status"       TEXT NOT NULL DEFAULT 'READY',
  "batchId"      TEXT,
  "inputTokens"  INTEGER,
  "outputTokens" INTEGER,
  "createdAt"    INTEGER NOT NULL,
  "updatedAt"    INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "ResourceCorrection_resourceId_key" ON "ResourceCorrection"("resourceId");
CREATE UNIQUE INDEX IF NOT EXISTS "ResourceCorrection_numericId_key" ON "ResourceCorrection"("numericId");
CREATE INDEX IF NOT EXISTS "ResourceCorrection_r2Key_idx" ON "ResourceCorrection"("r2Key");
