# Mission MiniMax — ajout du logo Examanet
Tu reçois un manifeste de documents publiés (ID unique, titre, URL publique, SHA-256). Ta mission est uniquement de créer une copie de chaque PDF avec le logo officiel d’examanet.com, fourni par Mehdi ou récupéré de son site avec son accord.

- Télécharger le fichier à partir de `pdf_url`, contrôler le SHA-256 contre `source_sha256`. Si l’empreinte diffère, signaler le document et ne pas traiter une version inconnue.
- Conserver le sujet, la correction, toutes les pages, les figures, le texte, les réserves et les crédits. Ne pas refaire la correction ni modifier son contenu.
- Ajouter le logo Examanet au pied de chaque page, dans une zone libre, sans recouvrir un texte ou une figure. Conserver le logo Devoirat et la mention IA, sauf instruction séparée de Mehdi. Sur une page sans espace disponible, signaler les cas à traiter manuellement.
- Enregistrer la copie sous `<ID>_examanet.pdf`, séparée de l’original. Ne jamais remplacer un fichier sur Devoirat.net.
- Vérifier le nombre de pages, la lisibilité de toutes les pages et l’intégrité des zones hors ajout du logo. En cas de réserve, ne pas inventer de contenu.
- Retourner un reçu par document : ID, SHA-256 d’entrée, SHA-256 de sortie, statut, et lien ou fichier final. Ne pas refaire un couple (ID, SHA-256 d’entrée) déjà traité.
- Ne transmettre aucun secret de connexion. N’effectuer aucune publication sur Examanet.com sans instruction distincte de Mehdi.

Priorité : les nouveaux documents, à prendre dans le manifeste actualisé au fur et à mesure des publications Devoirat.

## Récupération automatique
Lire `minimax-transfer/queue.json` sur la branche `minimax-corrections` du dépôt `bmghappmixtun/examanet`. Une nouvelle version de la file sera alimentée par Dot au fur et à mesure des corrections publiées et vérifiées. Consulter régulièrement (par exemple toutes les 30 minutes), traiter uniquement les paires (id, source_sha256) nouvelles, conserver un journal de traitement dans ton propre espace. Si une URL ne renvoie pas le PDF attendu, ne pas substituer d'autre document.

Le dépôt et cette branche sont publics. N'y déposer aucun fichier de connexion, secret, journal privé ou PDF de sortie sans accord spécifique. Ne pas fusionner cette branche dans main.


## Correspondance Devoirat ↔ Examanet (obligatoire avant le traitement)

Les PDF sont déjà présents sur Examanet : il faut retrouver **la ressource existante**, pas créer un doublon. Les ID Jimdo dans la file ne sont pas les numericId Examanet. Dot enrichit chaque entrée de `queue.json` avec `titre`, `notions` et `devoirat_page` pour faciliter le rapprochement.

1. Utiliser les archives d'import Devoirat disponibles dans ton environnement ou le catalogue Examanet autorisé. Dans le schéma Prisma, `Resource.numericId` et `Resource.id` identifient la ressource ; `importedFrom`, `title`, `year`, `homeworkSubtype`, `homeworkNumber`, `classId`, `sectionId`, `subjectId`, `fileUrl`, `pageCount`, `headerData` facilitent le rapprochement. Le nom de l'uploader n'est pas nécessairement celui écrit sur le devoir. Les identifiants Jimdo ne sont pas conservés comme champ dédié dans ce schéma ; l'ancien import a pu attribuer un identifiant aléatoire. Utiliser une table historique d'URL uniquement si elle est disponible et si le lien est explicite. Aucun accès DB en écriture ne doit être accordé pour cette phase.
2. Pré-sélectionner les candidats mathématiques Bac par section, année, contrôle/synthèse/série, numéro, professeur imprimé ou titre normalisé ; retirer les mots `avec correction`, `corrigé` et `partielle` du titre pour la comparaison. Les champs de catalogue sont des indices, et non une preuve : une catégorie ou année a pu être corrigée par Dot.
3. Télécharger le PDF corrigé Devoirat et les fichiers PDF Examanet candidats, via leurs accès autorisés. Identifier les pages du **sujet original**, qui précèdent le corrigé Dot. Comparer leur texte normalisé (accents, espaces, en-têtes et filigranes), les énoncés, chiffres, formules et figures. Tester d'abord l'identité exacte des pages sources ; si Examanet a retiré un filigrane ou compressé le PDF, comparer les images recadrées sans logos et confirme visuellement les formules et exercices sur plusieurs pages. Ne pas comparer l'empreinte SHA-256 du PDF corrigé complet avec un sujet seul : elle diffère nécessairement.
4. Déclarer `matched` uniquement lorsqu'une ressource unique est confirmée par le contenu du sujet (pas juste par le titre). Si plusieurs ressources correspondent, si une variante change une question, ou si le document reste introuvable : `ambiguous` ou `not_found`. Ne jamais modifier un fichier sur une simple ressemblance. Confirmer les variantes avec le contenu et l'ID exact ; ne fusionner ni supprimer aucune ressource.
5. Enregistrer dans ton espace de traitement un tableau de correspondance avec `devoirat_id`, `source_sha256`, `examanet_numeric_id`, `examanet_resource_id`, `examanet_page_url`, `examanet_original_sha256`, `match_status`, `match_evidence`. Pas de clés API, données personnelles ou accès DB dans le dépôt public. Le couple `devoirat_id + source_sha256` évite le retraitement d'une version. 
6. Pour les entrées `matched`, créer la copie du PDF corrigé avec le logo Examanet, et la nommer en incluant le numericId Examanet. Le fichier source Examanet reste intact tant qu'une consigne explicite de remplacement de Mehdi n'a pas été donnée. Remettre une liste des matches, ambiguïtés et absences ; commencer par un lot test de 5 ressources avant industrialisation.

Si tu n'as pas accès au catalogue/DB via ton environnement autorisé, demande à Mehdi/exportateur un export en lecture seule des ressources mathématiques Bac (ID, titre, section, année, type, numéro, URL PDF, nombre de pages et provenance), sans identifiants de connexion ni informations privées. Ne pas exposer un nouveau point d'accès public pour cela.
