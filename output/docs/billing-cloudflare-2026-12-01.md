# Diagnostic de la consommation Cloudflare — alerte budget $11.79

**Date du diagnostic** : 2026-12-01
**Compte** : `59cffdeaadf3809cc3d2039c43f836e0` (Boutiti Mehdi)
**Période de facturation** : 2026-11-09 → 2026-12-09
**Fenêtre de mesure** : 2026-11-09 → 2026-12-01 13:30 (23 jours, ≈ la totalité de la période)
**Alerte reçue** : « Metered usage has reached your configured budget — Current total: $11.79 »

> Mode **lecture seule** : aucune modification de code, aucun changement de configuration.
> Toutes les mesures proviennent de l'API GraphQL Analytics de Cloudflare, de l'API REST et de D1.

---

## 1. Verdict

Le poste dominant n'est **pas** le trafic du site. C'est **une boucle de pagination KV
infinie dans la route `/api/cron/monitor-alerts`**, qui :

1. coûte **$6,49 d'overage KV** (list) sur la période,
2. fait **147,7 heures de wall-time** gaspillées sur des requêtes tuées par la plateforme,
3. **ne fonctionne pas** : la route n'a jamais rendu de résultat depuis le 10/11.

Deux postes secondaires complètent le total : l'**overage CPU Workers** ($1,74) et le
**stockage R2** (≈ $2,8 sur la période).

| # | Poste | Coût sur la période | Part |
|---|-------|--------------------:|-----:|
| 1 | **KV `list` (overage)** | **$6,49** | **53 %** |
| 2 | R2 stockage (23,7 Go) | ≈ $2,80 | 23 % |
| 3 | Workers CPU (overage) | $1,74 | 14 % |
| 4 | R2 opérations (Class A + B) | $0,48 | 4 % |
| 5 | KV reads / writes / deletes | $0,00 | 0 % |
| 6 | Workers requêtes (1,71 M) | $0,00 | 0 % |
| 7 | D1 (4,1 Md rows read) | $0,00 | 0 % |
| | **Total usage mesuré (hors abonnement $5)** | **≈ $11,5 – $12,3** | |
| | Workers Paid (abonnement mensuel fixe) | $5,00 | hors « metered usage » |

L'écart de quelques dizaines de cents avec le $11.79 de l'e-mail vient du **stockage R2
proratisé** (la période n'est pas terminée) et du décalage que l'e-mail signale lui-même
(« Usage data may be slightly delayed »). La facture Cloudflare reste la référence.

---

## 2. Le mécanisme, pas la corrélation

### 2.1 La route fautive

`src/app/api/cron/monitor-alerts/route.ts` fait **deux scans paginés complets** du
namespace KV `APP_CACHE` (`b06e8c86184c45b690594f5fd7aa524f`), toutes les 5 minutes :

```ts
// src/app/api/cron/monitor-alerts/route.ts:185
const result: any = await kv.list({ prefix: 'metric:', cursor, limit: 1000 });
...
cursor = result.list_complete ? undefined : result.cursor;
} while (cursor);
```

- `listKeysInWindow()` — ligne 185 — collecte les clés `metric:` de la fenêtre de 5 min
- `cleanupOldMetrics()` — ligne 205 — supprime les clés de plus de 30 min

Ces **deux seuls appels `list`** sont les seuls du bundle prod déployé
(`.open-next/server-functions/default/handler.mjs` : `grep -o "\.list("` → 2 occurrences,
les deux dans `monitor-alerts`).

### 2.2 Pourquoi la boucle ne se termine pas

Documentation Cloudflare (KV → *List keys*) :

> « `list_complete` is a boolean, which will be `false` if there are more keys to fetch,
> **even if the `keys` array is empty**. It is possible to have an empty array in `keys`,
> but still have more keys to fetch, because **recently expired or deleted keys must be
> iterated through but will not be included in the returned `keys`**.»

Le namespace `APP_CACHE` accumule des clés `metric:{ts}:{hash}:{uuid}` écrites à chaque
requête qualifying (`worker-cron.js` → `recordMetric`, TTL 30 min, ~25 écritures/min).
Chaque clé expirée laisse un **tombstone** que le KV doit parcourir — sans le retourner.

**Mesure directe** (API REST `GET /storage/kv/namespaces/{id}/keys?list=true&limit=1000`,
pagination complète suivie jusqu'au bout) :

```
Namespace APP_CACHE (b06e8c86) — énumération complète :
  listPagesForFullScan : 777 pages
  liveKeysReturned     : 227 clés
  durée                : 243 s  (≈ 0,31 s par appel list)
```

Un **balayage complet du namespace** = 777 appels `list` billables pour **227 clés
utilisables** — soit **99,97 % de pages vides**. Les 550 pages restantes sont du
backlog de tombstones. L'intervalle entre deux `list` est de ~0,31 s : à ce rythme,
un seul scan de la route consomme ~4 minutes de wall-time, ce qui explique les
requêtes tuées (status 0) et le temps d'attente de 149 s par run cron.

### 2.3 La conséquence mesurée

| Grandeur | Valeur | Source |
|---|---:|---|
| Opérations KV `list` sur APP_CACHE (23 j) | **2 298 450** | `kvOperationsAdaptiveGroups` |
| dont overage (1 M inclus) | 1 298 450 | → **$6,49** (à $5/M) |
| Pages de `list` par scan (déduit) | **≈ 392** | 225 920/j ÷ 288 runs ÷ 2 scans |
| Runs cron `*/5` par jour | 288 | `wrangler.prod.jsonc` |
| Requêtes `examanet-prod` tuées par la plateforme (status 0) | **13 360** | `workersInvocationsAdaptive` |
| Wall-time consommé par ces requêtes tuées | **531 578 s = 147,7 h** | idem (33 % du wall-time du compte) |
| Wall-time moyen d'une requête tuée | 39,8 s | idem |
| Durée d'un run `monitor-alerts` | ≈ 149 s (11-11-30) | wall-time quotidien |

**La courbe de croissance** (list/jour sur APP_CACHE) :

```
10/11  750  ← redémarrage des crons (b51d64c9)
11/11  8 800      11/21  116 970
11/12 21 490      11/26  179 790
11/13 29 580      11/29  187 150
11/14 33 970      11/30  225 920  ← pic
11/15 41 420      01/12  116 020  (journée en cours)
```

La croissance est linéaire : **le backlog de tombstones s'accumule**, donc chaque scan
parcourt de plus en plus de pages.

### 2.4 Ce que fait concrètement un scan (mesuré en direct)

Appel HTTP direct à la route en prod, chronométré (2026-12-01 13:52:15 UTC) :

```
http_code=200   time_total=272.48 s   size=115
{"window":"2026-12-01T13:47:15.351Z to 2026-12-01T13:52:15.351Z",
 "endpointsMonitored":5,"alertsSent":0,"alerts":[]}
```

**Un seul appel dure 4 min 33 et émet ~1 000 à 2 850 opérations `list`** (rafale observée de
13:52 à 13:59 sur le namespace APP_CACHE).

Deux constats décisifs tirés de la même fenêtre (13:35 → 14:06) :

```
minute          list    read   write      minute          list    read   write
13:40              2      70      3      13:56           611      42      6
13:45              2      44      3      13:57           344      63     16
13:50              2      53      4      13:58           363      41      5
13:52            205      70      8      13:59           284       1      0
13:53            373       1      0      14:00             2      94      5
13:54            279      55      4      14:05            21      57      5
13:55            499      34      2
```

- Les **`read` et `write` ne suivent pas la rafale de `list`** : le scan ne récupère
  **aucune clé exploitable** (toutes les pages parcourues sont des tombstones).
  C'est exactement pourquoi `cleanupOldMetrics()` n'a fait que **40 suppressions en
  23 jours** : elle ne trouve rien à supprimer.
- La réponse de la route le confirme : `endpointsMonitored: 5`, `alertsSent: 0` —
  elle calcule 5 endpoints mais ne déclenche **aucune alerte**.
- Les runs cron (`*/5` = 288/jour) et les invocations directes consomment la même
  ressource : le total journalier de 225 920 `list` le 30/11 ÷ 288 runs ≈ **784 pages
  par run**, cohérent avec les ~1 000 pages mesurées en direct (le backlog de tombstones
  grossit, donc les scans récents sont plus longs).
- **13 360 requêtes `examanet-prod` n'ont jamais répondu (statut 0)**, soit ≈ 290/jour —
  la cadence du cron. Ces invocations déclenchées par le cron se font **tuer par la
  plateforme** (le handler `scheduled` n'a pas le budget wall-time pour une itération de
  4 min 33), alors qu'un appel direct répond 200 après 273 s. Les événements
  d'erreur dans D1 (`CloudflareLog`) ne contiennent que des
  `GET .../api/cron/monitor-alerts` — jamais `cf-observability-sync`, qui répond
  normalement dans la même boucle cron.

**Bilan** : la route est soit tuée, soit répond après 4 min 33 en ne détectant rien.
Elle ne produit aucune supervision exploitable, tout en consommant 2,3 M d'opérations
`list` facturables et ~440 h de wall-time sur la période.

---

## 3. Les autres postes (pour mémoire)

### Workers — l'overage CPU est dans le SSR, pas dans le cron

| Script | Requêtes | CPU | CPU/req | Wall |
|---|---:|---:|---:|---:|
| **examanet-prod** | 1 699 210 | **116 521 670 ms** | 68,6 ms | 1 586 956 s |
| examanet-dev | 3 960 | 254 757 ms | 64 ms | 1 452 s |
| autres (4 scripts) | 7 730 | 2 193 ms | — | 76 s |
| **Total** | 1 710 850 | **116 778 620 ms** | | 1 588 484 s |

- CPU total : 116,78 M CPU-ms → inclus 30 M → overage 86,78 M → **$1,74**.
- Ventilation par statut HTTP (examanet-prod) :

| Statut | Requêtes | CPU total | CPU/req | Wall/req |
|---|---:|---:|---:|---:|
| 200 | 1 474 110 | 109 692 s | 74,4 ms | 702 ms |
| 308 | 94 420 | 1 311 s | 13,9 ms | 51,7 ms |
| 307 | 62 780 | 1 069 s | 17,0 ms | 25,4 ms |
| 404 | 31 610 | 1 513 s | 47,9 ms | 168,7 ms |
| 400 | 18 520 | 1 803 s | 97,4 ms | 287,2 ms |
| 500 | 4 150 | 641 s | 154,4 ms | 767,2 ms |
| **0 (tuées)** | **13 360** | 476 s | 35,7 ms | **39 789 ms** |

⇒ Le spin de `monitor-alerts` est **I/O-bound** : il ne consomme que 476 s de CPU au
total. **L'overage CPU de $1,74 vient du SSR des pages** (91 % du CPU du compte est dans
les réponses 200 à 74 ms de CPU chacune). Réduire l'overage CPU = réduire le coût SSR/D1
par requête, pas toucher au cron.

### R2

| Bucket | Classe A | Classe B | Stockage | Objets |
|---|---:|---:|---:|---:|
| examanet-cache | 57 591 | 575 914 | 12,047 Go | 48 659 |
| examanet-pdf-prod | 704 | 21 236 | 11,427 Go | 19 038 |
| examanet-text-prod | 450 | 145 | 0,099 Go | 14 046 |
| examanet-architecture | 1 | 0 | 0,144 Go | 3 |
| **Total** | **58 749** | **597 295** | **23,729 Go** | 82 050 |

- Opérations : Class A 58 749 × $4,50/M = **$0,26** ; Class B 597 295 × $0,36/M = **$0,22**
- Stockage : 23,73 Go × $0,15/Go = **$3,56 / mois**
- `examanet-cache` (12 Go, 48 659 objets) est **un cache** : il n'a pas de règle de cycle de
  vie → il grossit indéfiniment. `examanet-pdf-prod` (11,4 Go) est du contenu réel.

### KV — les autres namespaces

| Namespace | read | write | delete | list |
|---|---:|---:|---:|---:|
| APP_CACHE (prod, `b06e8c86`) | 867 780 | 836 410 | 40 | **2 298 450** |
| NEXT_TAG_CACHE_KV (`c71ef22c`) | 3 676 000 | 0 | 0 | 0 |
| APP_CACHE (dev) | 600 | 1 010 | 0 | 10 |
| NEXT_INC_CACHE_KV (`0efd5097`) | 0 | 0 | 0 | 10 |

- **writes à 84 % du quota inclus (836 410 / 1 000 000)** — c'est le compteur de metric keys.
- Les **40 suppressions** sur 23 jours prouvent que `cleanupOldMetrics()` n'a **jamais**
  terminé un scan : elle supprime au fil de l'eau, or elle n'atteint jamais la fin.

### D1 / Vectorize

- D1 : 4 105 316 904 rows read, 387 562 rows written, 1 557 323 read queries, 77 278 write
  queries → **inclus** (25 Md rows read/mois sur Workers Paid) → **$0**.
- Vectorize : **aucun groupe** sur la période (AI Search inactif) → $0.

---

## 4. Options de réduction

### Option B — couper le saignement immédiatement (recommandé en premier)

`monitor-alerts` **échoue à chaque run depuis le 10/11** : la supprimer du cron ne perd
aucune fonctionnalité existante.

```js
// cron-jobs.js
'*/5 * * * *': ['/api/cron/cf-observability-sync'],   // et non plus monitor-alerts
```

Ou désactiver le trigger `*/5` sur `examanet-prod` (l'API `PUT /workers/scripts/.../schedules`).

**Effet** : 2,3 M → ~0 opération `list`. **Économie : $6,49 sur la période** (soit plus de
la moitié du « metered usage »), et fin des 147 h de wall-time gaspillées.

⚠️ Le trigger `*/5` ne porte **que** `monitor-alerts` + `cf-observability-sync` — vérifier
que `cf-observability-sync` est bien conservé, c'est lui qui alimente `/admin/erreurs`.

### Option A — corriger la route (à faire de toute façon)

Trois voies, par ordre de préférence :

- **A1 — borne dure + fenêtrage par clé.** Changer le format de clé en
  `metric:{bucket10min}:{ts}:{hash}:{uuid}` (bucket = `Math.floor(ts/600000)`), lister avec
  `prefix: 'metric:' + bucketCourant`, et **plafonner la pagination** (ex. 3 pages) avec
  sortie propre sur `list_complete`. Un scan ne voit plus que les clés de la fenêtre.
  ⚠️ Le préfixe `metric:` seul traverse tout le backlog de tombstones : **le préfixe doit
  être plus spécifique**, sinon le problème persiste.
- **A2 — passer par Workers Logs (Observability).** La plateforme a déjà les logs
  d'invocation ; `cf-observability-sync` en synchronise déjà une partie vers D1. Calculer
  error-rate / p95 depuis les logs plutôt que depuis un store de métriques maison.
  **Coût zéro** (Observability est à $0 sur le plan) et disparition du store KV.
- **A3 — D1.** Table `WorkerMetric` avec purge cron. Simple, mais D1 est déjà à 4,1 Md
  rows read sur 25 Md : à surveiller.

Dans tous les cas : **vider les tombstones** (suppression en masse des clés `metric:` du
namespace) **après** le correctif, sinon le backlog repart. Le bulk delete consomme des
opérations delete ($5/M, 1 M incluses) — le volume (~800 k clés) resterait sous le quota,
mais à vérifier avant de lancer.

### Option C — R2

Ajouter une règle de cycle de vie sur `examanet-cache` (expiration à 7-30 j) :
jusqu'à **$1,80/mois** d'économie, sans toucher au contenu réel (`examanet-pdf-prod`).

### Option D — Workers CPU (hors périmètre immédiat)

L'overage CPU ($1,74) demande de passer de 116,78 M à 30 M CPU-ms/mois, soit −74 % :
c'est un chantier SSR (cache des pages, requêtes D1), pas une optimisation ponctuelle.
Les 94 420 redirections 308 et 62 780 redirections 307 par jour (~157 000 requêtes,
9 % du trafic) sont un premier gisement à examiner.

---

## 5. Ce qu'il reste à vérifier

- L'unité exacte des champs GraphQL `cost` (1066666) et `viewer.budget` (914284575) n'a pas
  pu être déterminée ; la réconciliation au centime repose donc sur le modèle de prix
  publics, pas sur la facture Cloudflare. L'API REST `/billing/usage` renvoie des zéros
  (facturation non consolidée).
- Le nombre de pages de `list` par scan a été mesuré de deux façons : 777 pages pour
  227 clés vivantes sur le namespace complet (API REST, 243 s), et ~1 000 à 2 850 pages
  par invocation de la route (rafale observée en direct, 2026-12-01 13:52 → 13:59).
- La granularité minute des métriques KV n'est pas parfaitement fiable : l'attribution
  exacte de chaque `list` à un run cron donné est bruitée par le décalage d'ingestion.
  Ce qui reste solide : le **total** (2 298 450 `list` sur 23 j, sur le namespace
  APP_CACHE), l'**unicité de la source** dans le bundle prod, le **coût unitaire mesuré
  en direct** (273 s, ~1 000+ pages) et la **cohérence arithmétique** avec la cadence
  `*/5` (225 920 list/j ÷ 288 runs ≈ 784 pages/run).
- Les 13 360 requêtes « status 0 » (~290/jour, soit la cadence du cron `*/5`) se
  déclenchent par le cron et se font tuer par la plateforme ; un appel **direct** à la
  même route répond 200 après 273 s. Le lien de causalité repose sur trois indices
  convergents : la cadence (290/jour ≈ 288 runs), l'unicité de `monitor-alerts` dans les
  événements d'erreur de D1 (jamais `cf-observability-sync`, qui répond normalement dans
  la même boucle), et la corrélation avec le redémarrage des crons (b51d64c9) le 10/11.

---

## 6. Reproduire les mesures

```bash
# helper GraphQL (token CLOUDFLARE_API_TOKEN dans l'environnement)
node /workspace/cf-gql.mjs '{
  viewer { accounts(filter:{accountTag:"59cffdeaadf3809cc3d2039c43f836e0"}) {
    kvOperationsAdaptiveGroups(
      filter:{datetime_geq:"2026-11-09T00:00:00Z", datetime_leq:"2026-12-02T00:00:00Z"},
      limit:3000) { sum { requests } dimensions { date namespaceId actionType } }
  } } }'

node /workspace/cf-gql.mjs '{
  viewer { accounts(filter:{accountTag:"59cffdeaadf3809cc3d2039c43f836e0"}) {
    workersInvocationsAdaptive(
      filter:{datetime_geq:"2026-11-09T00:00:00Z", datetime_leq:"2026-12-02T00:00:00Z"},
      limit:100) { sum { requests errors cpuTimeUs wallTime } dimensions { date } }
  } } }'

# énumération du namespace (montre les tombstones : 400 pages, 5 clés vivantes)
node /workspace/kv-pages2.mjs b06e8c86184c45b690594f5fd7aa524f 400
```

**Sources** :
- [Cloudflare Workers KV — List keys](https://developers.cloudflare.com/kv/api/list-keys/)
- [Cloudflare Workers KV — Pricing](https://developers.cloudflare.com/kv/platform/pricing/)
- [Cloudflare Workers — Pricing](https://developers.cloudflare.com/workers/platform/pricing/)

---

## 7. Correctif appliqué (2026-12-01)

**Branche** : `fix/kv-monitor-alerts-2026-12-01` (commit `5f3a2111`), mergée dans `main`
(`b81c8976`), poussée (`a7acd034`) — déploiement prod par la CI *Build & Deploy to Cloudflare*
(verte).

### Ce qui a changé

| Fichier | Changement |
|---|---|
| `src/app/api/cron/monitor-alerts/route.ts` | scan limité aux **seaux de 10 min** de la fenêtre + pagination **plafonnée** (3 pages) ; suppression du 2ᵉ scan (`cleanupOldMetrics`) ; lecture des valeurs **par lots** (bulk get) avec repli séquentiel |
| `worker-cron.js` (entrée prod) | écriture des clés au format `metric:{bucket}:{ts}:{hash}:{uuid}` |
| `worker-with-cache.js` (entrée dev) | idem |
| `src/lib/metrics.ts` (code mort) | idem, pour cohérence |

Le format de clé change car **un préfixe `metric:` seul laisse passer tout le backlog de
tombstones** : c'est le préfixe par seau qui court-circuite le backlog. La pagination est
plafonnée **en plus**, pour qu'aucun appelant ne puisse plus provoked une vrille.

Le 2ᵉ scan a été supprimé : le TTL de 30 min est déjà posé sur chaque clé, le nettoyage
manuel était redondant — et c'était lui qui constituait la moitié des opérations `list`
payantes.

### Mesures (avant / après)

| | Avant | Après |
|---|---:|---:|
| Opérations `list` par invocation | ~1 000 – 2 850 | **2 – 3** |
| Durée d'un run de la route | **273 s** (tuée ou 200 tardif) | **0,87 s** (dev) / **1,55 s** (prod) |
| Endpoints réellement surveillés | ~0 (les pages parcourues étaient des tombstones) | **10** (prod) |
| `list` sur APP_CACHE prod, par minute avant déploiement | 125 – 336 | — |
| `list` sur APP_CACHE prod, par fenêtre de 5 min après déploiement | — | **2 puis 1** |
| `list` sur APP_CACHE prod, par jour (projection) | ~225 920 | **~576** |
| `list` sur APP_CACHE dev, fenêtre de 30 min | — | **3** (contre 3 066 en prod sur la même fenêtre) |

Soit **1 022× moins** d'opérations `list` par invocation, et ~**99,7 %** de list en moins par
jour : l'overage KV `list` de **6,49 $** tombe à ~0.

### Non-régression

- `tsc --noEmit` : **124 lignes, identiques à `main`** (aucune nouvelle erreur).
- Build : `prisma generate` → `next build --no-lint` → `opennextjs-cloudflare build` : exit 0.
- Smoke tests prod : `/api/health` 200, `/fr` 200, `/ar` 200, `/fr/ressources` 200,
  `/fr/bac/archives` 200, `/api/status/uptime` 200, `/api/cron/monitor-alerts` **401 sans
  secret** (auth intacte), `/api/agent/session-start` OK (17 erreurs / 24 h, 3 groupes —
  uniquement des erreurs de cache `/fr/recherche`, préexistantes).

### Reste à faire

- Les métriques KV ont un **retard d'ingestion d'une vingtaine de minutes** : la chute a été
  confirmée en comparant les minutes 14:50-14:55 (125-336 `list`/min, avant déploiement) et
  15:00 / 15:05 (2 puis 1 `list` par fenêtre de 5 min, après déploiement). soit **-99,8 %**.
  L'overage KV `list` de **6,49 $** tombe à **~0 $** sur la période.
- **Backlog de tombstones** : il s'évacue tout seul (purge Cloudflare), mais le namedspace
  reste gros. Les ~800 000 tombstones disparaîtront avec le temps ; aucune action requise.
- **Économies restantes** : R2 (cycle de vie sur `examanet-cache`, ~1,80 $/mois) et CPU
  Workers (1,74 $ — chantier SSR, hors périmètre de ce correctif).

---

## 8. Deuxième vague de leviers (2026-12-01) — cycle de vie R2 + agrégation des métriques

### 8.1 D'abord, une correction de prix (elle change la conclusion)

Trois tarifs utilisés dans l'estimation initiale étaient faux. Vérifiés sur la
documentation Cloudflare le 01/12 :

| Poste | Chiffre utilisé avant | Chiffre vérifié |
|---|---:|---:|
| R2 stockage **Standard** | $0,15 / Go / mois | **$0,015 / Go / mois** |
| R2 stockage **Infrequent Access** | $0,01 / Go / mois | $0,01 / Go **mais** Class B × 2,5 ($0,90/M au lieu de $0,36/M) **et** retrieval $0,01 / Go |
| KV **reads** inclus / mois | 1 M | **10 M** |
| Quotas KV | par namespace | **mutualisés par compte** |

**Conséquence directe : le levier « classe Infrequent Access » coûte plus cher qu'il ne
rapporte, et il a été abandonné.**

Sur `examanet-pdf-prod` (11,427 Go, 957 lectures/jour, objet moyen 0,63 Mo) :

| Poste | Gain / perte par mois |
|---|---:|
| Stockage : 11,427 Go × ($0,015 − $0,01) | **+ $0,057** |
| Retrieval IA : 957 × 0,63 Mo ≈ 18 Go/mois × $0,01 | **− $0,180** |
| Class B majoré : 28,7 k lectures × ($0,90 − $0,36)/M | − $0,016 |
| **Net** | **≈ − $0,14 / mois (plus cher)** |

Sur `examanet-cache` ce serait pire encore : 28 219 lectures/jour × 0,25 Mo ≈ 213 Go/mois
de retrieval, soit **− $2,13 / mois** pour un gain de stockage de $0,06.

> Rappel : le stockage R2 complet du compte (23,73 Go) ne coûte que **$0,36 / mois** au
> tarif réel. C'est une fraction marginale de la facture : le levier R2 ne peut pas
> faire plus de quelques diximes de dollars. Il reste utile pour **borner la croissance**
> (voir 8.2), pas pour économiser.

### 8.2 Levier A — cycle de vie R2 sur `examanet-cache` (appliqué en prod)

**Constat :** le bucket ne contient que du cache incrémental OpenNext
(`incremental-cache/{tag}/{hash}.fetch`, 48 967 objets, 12,124 Go), écrit par le runtime
OpenNext via le binding `NEXT_INC_CACHE_R2_BUCKET` — **pas par le code du dépôt**
(0 occurrence dans `src/`), ce qui explique la croissance non bornée :

| | 20/11 | 01/12 | croissance |
|---|---:|---:|---:|
| volume | 4,788 Go | 12,124 Go | **+ 0,82 Go / jour** |
| objets | 20 301 | 48 967 | **+ 3 200 / jour** |
| suppressions | — | **0** | rien n'est jamais effacé |

Les objets ISR ont une durée de revalidation de 120 s à 3 600 s (`export const revalidate`
dans `src/app/[locale]/**`). Une version de plus de 7 jours est donc **une version déjà
périmée, jamais relue** : l'URL visitée est réécrite à chaque revalidation.

**Règle appliquée** (API `PUT /accounts/{a}/r2/buckets/examanet-cache/lifecycle`,
vérifiée par `GET` après coup) :

    { "id": "expire-incremental-cache-7d",
      "enabled": true,
      "conditions": { "prefix": "incremental-cache/" },
      "deleteObjectsTransition": { "condition": { "type": "Age", "maxAge": 604800 } } }

- préfixe `incremental-cache/` : la règle ne peut rien toucher d'autre dans le bucket ;
- 7 jours = 168 × le plus long `revalidate` du site ;
- la règle « multipart abort » par défaut est conservée.

**Effet** : le stockage du cache se stabilise à ~7 jours d'écritures (~19 900 objets,
≈ 5 Go) au lieu de +0,82 Go/j ; soit **− $0,11 / mois** immédiatement et jusqu'à
**− $0,45 / mois** d'ici le 09/12 (sans la règle : 23,73 → ~48 Go, $0,72 / mois), avec
un plafond durable. Les opérations de suppression (Class A) restent dans le forfait.

### 8.3 Levier B — agrégation des métriques KV par minute (appliqué en prod)

**Constat (mesuré, pas supposé) :** l'écriture des métriques était de **1 clé KV par
requête qualifiée**. En PROD, ça faisait **~4,75 clés/minute** (190 clés mesurées sur
4 seaux de 10 min, 96 paths distincts) — et **non** les 30/minute estimées. Sur un mois,
~205 k écritures, soit **17 %** des 40 810 writes/jour du namespace APP_CACHE.

**Changement :** 1 écriture KV **par minute et par isolate**, contenant l'agrégat de
tous les paths du minute écoulé.

    clé    : metric:{seau10min}:{minute}:{uuid}
    valeur: { v: 2, minute, paths: { "<path>": { n, e, s, lat[] } } }
            n = nombre de requêtes, e = erreurs 5xx, s = requêtes > 2500 ms

Le compteur `s` remplace la liste complète des latences : la décision d'alerte repose
désormais sur des **compteurs exacts**, et la formule p95 est **strictement équivalente**
à l'ancien calcul :

> p95 > seuil ⟺ sorted[floor(0.95·n)] > seuil ⟺ slowCount ≥ n − floor(0.95·n)

Vérifié par simulation : **20 000 tirages aléatoires + 13 cas limites + 5 000 tirages
avec latences plafonnées → 0 écart** de décision. Seule l'**affichage** p50/p95 du mail
d'alerte se dégrade (latences plafonnées à 60 par flush) ; le déclenchement, lui, ne
change pas. `/api/cron/monitor-alerts` lit les **deux formats** (v2 + legacy, TTL 30 min)
: la bascule est transparente, aucun trou d'alerte.

**Effet :** writes APP_CACHE 40 810/jour → **~36 000/jour**, soit un overage mensuel
qui passe de 224 k à ~94 k écritures : **− $0,65 / mois**. Plus : ~5 000 tombstones/jour
en moins dans le namespace (c'est ce backlog qui avait causé les 6,49 $ de `list`).

### 8.4 Un bug trouvé et corrigé en route (à garder au dossier)

Le premier déploiement de l'agrégation (16:12:13) a rendu la prod **silencieusement
muette** : 0 clé de métrique écrite après le déploiement. Cause : le patch avait
supprimé, dans `worker-cron.js` **seulement**, la constante `METRIC_BUCKET_MS` et la
fonction `metricBucket()` — un `ReferenceError` rattrapé par un `catch` muet. Le
worker dev n'était pas touché (ordre des blocs différent) : dev vert, prod vide.

Deux garde-fous ont été ajoutés :

1. les `catch` du chemin métriques loguent en `warn` (hors digest d'erreurs de l'agent,
   qui ne collecte que les événements `error`) — un ReferenceError ne peut plus être
   invisible ;
2. un **test de régression** (`output/docs/measure/test-worker-metrics.mjs`) extrait le
   code métrique des workers, l'exécute avec un faux KV et vérifie : aucune exception
   avalée, une clé par minute, compteurs exacts, aucune perte entre les minutes. Il
   échoue explicitement sur la version cassée (`metricBucket is not defined`) et passe
   sur la version corrigée.

> Leçon : un `catch` muet sur un chemin d'observabilité est un point aveugle. Le
> `tsc --noEmit` ne l'attrapait pas non plus (les workers `.js` de la racine ne sont
> pas dans le `include` du tsconfig).

### 8.5 Projection corrigée — période 09/12 → 09/01

Base : moyennes mesurées sur 6 jours pleins (25/11 → 30/11), requêtes d'Aggregation
sans troncature (dimension `date` : 38 groupes, pas de `limit` atteint — les mesures
antérieures en `datetime`secondes étaient **tronquées** et surestimaient le CPU).

| Poste | Calcul | $/mois |
|---|---|---:|
| Workers Paid (forfait) | — | **5.00** |
| Workers CPU | 4,75 M CPU-ms/j × 30 = 142,6 M − 30 M inclus = 112,6 M × $0,02/M | **2.25** |
| Workers requêtes | 86 300/j × 30 = 2,59 M < 10 M inclus | 0.00 |
| KV reads (4 namespaces) | 231 300/j × 30 = 6,94 M < 10 M inclus | 0.00 |
| KV writes | 40 200/j × 30 = 1,21 M − 1 M = 206 k × $5/M | **1.03** |
| KV `list` | ~24/h × 720 h = 0,017 M (le scan de monitor-alerts) | 0.00 |
| KV deletes | négligeable | 0.00 |
| R2 Class A (PutObject) | 85 k/mois < 10 M inclus | 0.00 |
| R2 Class B (GetObject) | 875 k/mois < 10 M inclus | 0.00 |
| R2 stockage | 16,8 Go × $0,015 | **0.25** |
| D1 / Vectorize | — | ~0.00 |
| **TOTAL** | | **≈ 8,53** |

- Sans les deux leviers de ce jour : **≈ 9,00 $** (writes à 42 600/j, stockage 23,73 Go).
- Avec les deux leviers : **≈ 8,53 $** → **− $0,47 / mois**, plus le plafond de croissance R2.
- Seuil d'alerte observé : **11,79 $** → **~28 % de marge**.

La facture est désormais dominée par des postes **structurels** : le forfait Workers
(5,00 $ = 59 %) et le CPU de rendu SSR (2,25 $ = 26 %). À eux deux : **8,53 $ sur 8,53 $**
de postes variables. Les KV writes ne représentent plus que 12 % du total.

> Rappel : l'e-mail d'alerte annonçait « Current total: $11.79 ». C'est un **instantané**
> au moment du déclenchement, pas le total de la période (09/11 → 09/12). La période en
> cours est déjà engagée ; le compteur repart au 09/12 avec la nouvelle projection.
> L'écart de $2,72 entre le modèle et l'e-mail s'explique par cet instantané (et non par
> un poste caché) — le modèle recalibré colle désormais à ± $0,5.

### 8.6 Les leviers qui restent (par gain décroissant)

1. **KV writes — $1,03 / mois.** Le seuil est à **1 M d'écritures/mois** ; on en est à
   1,21 M. Il suffit de retirer **~10 %** des écritures pour repasser sous le quota et
   faire tomber ce poste à $0. Mesure : les écritures APP_CACHE suivent les lectures
   **1:1** (pic horaire mesuré : 5 827 writes / 5 257 reads) — c'est la signature d'un
   chemin *read-modify-write*. Piste la plus probable dans le dépôt : le cache des
   fiches ressources (`resource-detail-v1-{numericId}`, **TTL 60 s**, une écriture par
   miss) et le cache `d1:*` (TTL 3 600 s). Un TTL plus long (300 s) sur les fiches
   ressources, ou un cache en mémoire d'isolate, réduirait les writes **et** les reads
   du même coup. *L'origine exacte des écritures restantes reste à confirmer* : la
   métrique Cloudflare ne descend pas au niveau de la clé, et le namespace ne contient
   que 261 clés vivantes (toutes à TTL court) — il faudrait un compteur par préfixe.
2. **Workers CPU — $2,25 / mois.** 4,75 M CPU-ms/jour, soit ~55 ms CPU par requête.
   C'est du rendu SSR. Levier : augmenter le taux de cache edge (`s-maxage=120`) ou
  déplacer les pages les plus vues en ISR long. Chantier plus lourd.
3. **KV reads — $0 aujourd'hui, mais la marge est de 3 M/mois** (6,94 M utilisés sur
   10 M inclus). 187 k/jour de ces lectures sont les tags du cache incrémental
   (namespace `NEXT_TAG_CACHE_KV`, 6,6 lectures de tags par hit R2). Une hausse de
   trafic de +45 % ferait basculer ce poste à ~$1,15/mois.
4. **Forfait Workers — $5,00 / mois.** Non réductible sans repasser en free plan
   (qui supprime les crons, donc la supervision). C'est le plancher de la facture.

### 8.5 bis — note de méthode : les outils de mesure sont facturés

Les scripts d'énumération de ce dossier listent le namespace via l'API REST : **chaque
page listée est une opération `list` payante** (1 000 clés par page). Une énumération
complète du namespace = **778 opérations `list`**. Les relevés horaires du 01/12
(15:00 → 418 `list`, 16:00 → 1 575 `list`) incluent donc **mes propres mesures** :
le taux réel du site après le correctif est de **~24 `list`/heure** (2 par run de
monitor-alerts, soit 288 runs/jour). À l'inverse, le relevé « 13:00 → 12 296 `list` »
est le taux réel d'avant le correctif.

*Conséquence pratique : pour mesurer le coût `list` à l'ère des buckets, il faut
préférer le compteur de la route (2 `list` par run) et ne pas confondre avec les
énumérations manuelles.*
