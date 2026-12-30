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
