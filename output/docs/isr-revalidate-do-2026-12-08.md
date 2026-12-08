# Revalidation ISR : binding Durable Object manquant

**Date :** 2026-12-08 · **Branche :** `fix/isr-revalidate-do-2026-12-08`

## 1. Le symptome

La nuit du 05/12 au 08/12, l'agent nocturne a signale une Escalade :

- 12 ev / 24 h, ~250 ev / 7 j de `Failed to revalidate stale page /sitemap-*.xml` ;
- 1re source d'erreurs serveur du site ;
- les sitemaps servis en **200** (`x-nextjs-cache: STALE`) -> **aucune panne**,
  uniquement du bruit de log.

## 2. La cause racine (confirmee)

`GET /accounts/{id}/workers/scripts/examanet-prod/settings` -> `migrations: null`
et **aucun binding Durable Object**.

OpenNext invalide une page ISR perimee en envoyant un message a une file de
revalidation hebergee par une Durable Object (`NEXT_CACHE_DO_QUEUE` /
`DOQueueHandler`). Sans binding, l'override `durable-queue` leve
`IgnorableError("No durable object binding for cache revalidation")` et
l'erreur remonte :

```
at Object.send (worker-cron.js:192487:15)
at revalidateIfRequired (worker-cron.js:6467:30)
```

Deux causes cumulees, les deux corrigees ici :

1. **le binding manquait** dans `wrangler*.jsonc` ;
2. **la classe n'etait pas exportee** par le script d'entree deploye. La prod
   ne deploie pas `.open-next/worker.js` mais `worker-cron.js` (wrapper qui
   restore le handler `scheduled` et les metriques KV). Ce wrapper
   n'exportait que `{ fetch, scheduled }` -> meme avec un binding, Cloudflare
   n'aurait pas trouve la classe.

## 3. Le correctif

| Fichier | Changement |
|---|---|
| `wrangler.prod.jsonc` | `durable_objects.bindings` -> `NEXT_CACHE_DO_QUEUE` / `DOQueueHandler` + `migrations` (`new_sqlite_classes`) |
| `wrangler.dev.jsonc` | idem (worker `examanet-dev`) |
| `wrangler.jsonc` | idem (worker `examanet-poc`) |
| `worker-cron.js` | `export { DOQueueHandler } from './.open-next/worker.js';` |
| `worker-with-cache.js` | idem |

### Pourquoi `new_sqlite_classes` et pas `new_classes`

`DOQueueHandler` utilise l'API SQL du DO (`this.sql.exec(...)`). Une classe
declaree en `new_classes` est KV-backed : `ctx.storage.sql` y est
`undefined` et le DO casse. D'ou `new_sqlite_classes`.

### Ce qui n'a pas ete touche

- `NEXT_CACHE_DO_PURGE` (DO de purge du cache edge) : l'override correspondant
  n'est pas dans le chemin actif (0 occurrence de l'erreur associee dans les
  logs) -> aucun binding ajoute.
- `NEXT_TAG_CACHE_DO_SHARDED` : le site utilise son override maison de cache
  de tags (KV), pas le cache sharde.

## 4. Verification

```bash
bash output/docs/measure/verify-do-revalidation.sh examanet-prod
```

-> migrations non nulles + binding `NEXT_CACHE_DO_QUEUE`, et comptage des
erreurs « revalidate stale page » par jour (table `CloudflareLog`).

Baseline avant correctif : 12 ev le 08/12, 6 le 07/12, 84 le 04/12, 126 le
03/12.

## 5. Risque

- La migration ajoute une **nouvelle** classe de DO (tag `v1`) : creation, pas
  de destruction ; aucun stockage existant touche.
- Le deploy prod passe par la CI (`main` -> `deploy.yml`) ; un echec de build
  ou de deploy laisse la prod intacte.
- Si le binding etait declare mais la classe non exportee, le deploy echoue
  explicitement (module introuvable) -> pas de demi-etat en prod.
