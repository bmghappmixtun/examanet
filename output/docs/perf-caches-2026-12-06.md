# Correctifs des 3 escalades de la nuit du 05/12 -> 06/12

**Date :** 2026-12-06 · **Branche :** `fix/perf-caches-2026-12-06`

## Contexte

La nuit #48 (DEFER ALL, 0 commit) a fait remonter 3 escalades. Les trois sont
traitees ici, avec un test de regression pour chacune.

## 1. Recherche : 75 % du CPU D1 du site

**Constat** : `cachedSearchV2` (`src/lib/search-v2-d1.ts`) cache la reponse
entiere 60 s, mais chaque (q, filtres) = un plein scan. Mesure 24 h :

| Requete | Exec/j | Temps | Rows lues |
|---|---|---|---|
| `COUNT(*)` | 1 732 | 328 s | 26,7 M |
| `SELECT` resultats | 1 624 | 261 s | 22,2 M |

Soit ~49 M rows/jour pour la seule recherche.

**Correctif** : le `COUNT(*)` et le `GROUP BY` des facettes partagent le meme
WHERE et ne dependent que de (q, filtres) — ni de la page, ni du tri. Ils
passent maintenant par un cache KV dedie (`src/lib/search-meta-cache.ts`),
**10 min**. Le TTL de 60 s du cache de reponse ne suffisait pas : les
requetes revenaient ~toutes les minutes, le cache expirait a chaque appel.

TTL 10 min et non 30-60 s : le nombre de ressources publiees bouge de
quelques unites par jour, et 30-60 s n'aurait rien change.

## 2. `/api/health` : 4,7 M rows/jour

**Constat** : `src/app/api/health/route.ts` faisait 2 `COUNT(*)` + 1
`SELECT` a chaque appel (~303/jour), soit 4,7 M rows/jour pour un simple
health check.

**Correctif** : payload mis en cache KV 15 min (`src/lib/health-db.ts`).
Une requete `SELECT 1` (1 ligne) reste executee a chaque appel : le cache
ne peut jamais faire dire « ok » a un health check alors que D1 est tombee
(si D1 est morte, la requete leve -> la route repond 503, comme avant).

TTL 15 min : il doit depasser l'intervalle d'appel de 5 min, sinon le cache
expire a chaque appel.

## 3. OAuth `www` -> apex

**Constat** : `www.examanet.com` sert le site sans rediriger vers l'apex. Le
`redirect_uri` Google est epingle sur l'apex sur les deux hotes. Un flux
Google demarre sur `www` pose donc `__Secure-next-auth.state` avec le scope
`www`, et le callback (sur l'apex) ne le recoit pas -> **« State cookie was
missing. »** (erreur interne, prouvee).

**Correctif** : redirection `www.examanet.com` -> `examanet.com` (308) dans le
middleware (`src/lib/canonical-host.ts`), **avant** le middleware next-intl.

Raison : toute l'app declare deja l'apex comme hote canonique
(`metadataBase`, `robots.txt`, les 9 sitemaps, `NEXT_PUBLIC_SITE_URL`).
`www` servait un doublon du site. Comme la page de connexion est servie sur
l'apex, le clic sur « Google » poste `/api/auth/signin` sur l'apex : le cookie
d'etat est pose sur l'apex et le callback le retrouve.

Alternative ecartee : donner un `Domain=.examanet.com` aux cookies NextAuth
(`state`, `pkceCodeVerifier`) — possible, mais elargit la portee de cookies a
tous les sous-domaines (R2, etc.) pour un probleme qui est en realite un
doublon d'hote.

## Tests

`output/docs/measure/test-perf-caches-2026-12-06.ts` — 13 assertions :

- le meta de recherche n'est plus re-ecute en D1 au 2e appel ;
- la cle KV est courte, stable et differente selon (q, filtres) ;
- `/api/health` ne re-execute plus les `COUNT(*)` mais verifie toujours D1 ;
- la redirection www -> apex conserve chemin et query, et ne touche ni
  l'apex, ni les hotes de dev.

TypeScript : 0 nouvelle erreur (117 erreurs preexistantes hors perimetre).

## Verification en production

- `https://www.examanet.com/fr` -> 308 vers `https://examanet.com/fr`.
- `/api/health` renvoie `cached: true` au 2e appel.
- `/fr/recherche` et `/api/search/v2` renvoient toujours des resultats.
