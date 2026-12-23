-- 2026-12-23 : métadonnées du corrigé généré par IA (carte « Corrigé disponible »).
-- pageCount / fileSize sont renseignés à l'ingestion (rendu PDF local) et servent
-- uniquement à l'affichage ; aucune requête existante ne dépend de ces colonnes.
ALTER TABLE ResourceCorrection ADD COLUMN pageCount INTEGER;
ALTER TABLE ResourceCorrection ADD COLUMN fileSize INTEGER;
