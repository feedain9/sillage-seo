# Trier les problèmes d’un site

**Écarte ce que tu acceptes, coche ce que tu as corrigé et ajoute tes propres contrôles.** L’audit technique, la santé, le suivi, les alertes et les rapports en tiennent compte tout de suite, pour tous les audits du site. Aucun audit n’est modifié et chaque choix s’annule.

Le tri arrive avec [Sillage Native](native.md) 0.5.0-beta.9. Sillage classique ne le propose pas encore.

## Essayer sur la démonstration

1. Ouvre **Démonstration**, puis **Outils → Audit technique** et **Lien interne en erreur**. Quatre pages ont un lien cassé.
2. Pour `/collection`, choisis **Ignorer**, puis **Cette cible partout**. Les deux liens vers `/lampe-iris` ne comptent plus. Dans **Suivi**, la santé passe de 61 à 70 %.
3. Reviens à l’audit technique et coche **Fait** pour `/atelier`. Sillage attend le prochain crawl pour le confirmer.
4. Choisis **Créer un contrôle** et écris `Maison Orme` dans **Valeur**. Avant même sa création, Sillage annonce 16 pages sur 17 dont le titre ne contient pas ce nom.

Le tri de la démonstration disparaît à la fermeture.

## Ignorer

Ignore un faux problème ou un choix assumé. **Ignorer** se trouve à droite de chaque constat, et dans la fiche d’une page pour l’écarter en entier.

| Choix | Ce qui ne compte plus |
|---|---|
| **Ce constat** | Ce lien ou ce fichier, sur cette page |
| **Cette cible partout** | Ce lien, ce fichier ou cette redirection, sur toutes les pages |
| **Cette page**, pour ce contrôle | La page, pour ce contrôle seulement |
| **Le dossier /archives/** | Toutes ses pages pour ce contrôle, même celles à venir |
| **Cette page**, pour tous les contrôles | La page, partout. Un lien cassé vers elle reste un défaut de la page qui le contient. |
| **Ignorer ce contrôle** | Le contrôle, sur tout le site |

Les deux premiers choix ne s’affichent que si la cible est elle-même le défaut. Un titre en double, par exemple, cite une autre page pour comparer. L’ignorer cacherait tout le groupe.

Au-dessus du tableau, une ligne compte ce que tu ignores. **Voir** ouvre la liste de tes décisions, chacune avec **Rétablir**. Dans un contrôle ouvert, **Voir** montre ses constats ignorés. Les rapports donnent le nombre de constats ignorés.

Tes décisions comprennent aussi les [liens à ajouter](maillage.md#poser-les-liens) que tu ignores depuis leur écran. Ce ne sont pas des constats, donc aucun nombre ne les compte.

## Cocher ce qui est fait

**Une case cochée ne change aucun compte.** Elle annonce une correction, que seul un crawl plus récent peut confirmer. Coche une preuve, ou tout le contrôle avec **Marquer comme fait**.

| Sillage affiche | Quand |
|---|---|
| Fait | Aucun crawl lancé après ta coche n’a encore relu la page. |
| Corrigé | Un audit plus récent a refait le contrôle et ne trouve plus ce constat. |
| Encore signalé | Un crawl lancé après ta coche le trouve encore. |
| Non vérifié | Un audit plus récent n’a pas pu conclure, par exemple sans avoir relu la page. |

Pour vérifier une preuve sans refaire tout le crawl, relis seulement sa page avec [une liste d’adresses](crawl.md#une-liste-dadresses). Un contrôle marqué en entier demande un crawl complet.

## Copier en ticket

**Copier en ticket** prépare un texte en Markdown pour GitHub, Linear ou un courriel. Il donne le problème, sa gravité, quoi faire, les 20 premières pages et comment vérifier. Les constats ignorés n’y sont pas. Les paramètres des adresses sont masqués. Dans **Suivi**, le bouton reprend seulement ce qui est apparu depuis la visite précédente.

## Créer ses propres contrôles

Un contrôle signale les pages où une donnée remplit une condition, comme un titre sans le nom de la marque. Rien n’est redemandé au site. Le contrôle s’applique donc aussi aux audits déjà enregistrés.

| Donnée | Conditions |
|---|---|
| Titre, méta-description, H1, chemin, canonique | ne contient pas, contient, commence par, finit par, absent, présent |
| Données structurées | ne contient pas, contient, absent, présent. Le type s’écrit en entier, comme `Product`. |
| Noindex | présent, absent |
| Nombre de mots, longueur du titre ou de la méta-description, liens entrants, liens internes, profondeur, images, temps de réponse, poids du HTML | moins de, plus de |

- **Seules les pages HTML qui répondent 200 sont examinées.** Une donnée absente de l’audit donne « inconnu », comme pour les autres contrôles.
- **Dossiers** limite le contrôle à une partie du site. Les motifs s’écrivent comme dans les [réglages du crawl](crawl.md#des-dossiers).
- **Quoi faire** s’affiche avec les pages signalées, dans le ticket et dans le plan d’action des rapports.
- **Une erreur compte dans la santé et déclenche une alerte.** Le nom du contrôle s’affiche alors dans la [notification du Mac](automatisation.md#être-prévenu).
- Ni les majuscules, ni la forme des apostrophes ne comptent.
- Un site accepte 50 contrôles. Chacun a un code, `own_1` pour le premier.

## Ce que le tri ne change pas

Le tri porte sur les problèmes, pas sur les faits. Restent complets les filtres à gauche du tableau, les réponses du chat sur les pages, les pages ajoutées, retirées ou modifiées du [suivi](suivi.md), **Comparer**, l’[audit GEO](geo.md), les mesures Google et les exports. Dans le terminal, les commandes qui lisent un fichier l’ignorent aussi.

## Avec un agent

Un [agent autorisé](mcp.md#autoriser-le-site-dun-projet) sur ce site voit le même audit que toi. Il lit tes contrôles, ce que tu as coché et combien de constats tu ignores. **Il ne peut rien y changer.**

L’accord d’un serveur ne suffit pas. Un même port local sert souvent à plusieurs projets, et le tri de l’un n’a pas à être lu depuis l’autre.

## Où il est enregistré

Le tri de tous tes sites tient dans `tri.json`, à côté de l’historique de chaque application. Toi seul peux lire ce fichier. Il contient des adresses entières, paramètres compris.

- **Un site, un tri.** `https://exemple.org` et `https://www.exemple.org` ont chacun le leur. Un [serveur local](serveurs.md) qui annonce l’adresse de ton site partage le sien.
- **Supprimer un audit garde le tri.** Le prochain crawl du site le retrouve.
- **Un fichier illisible n’est jamais remplacé.** Sillage le dit et montre les résultats sans ton tri. Renomme `tri.json` pour repartir de zéro.
- **Importer les audits** de Sillage classique copie aussi son tri, sauf pour un site que tu as déjà trié ici.
