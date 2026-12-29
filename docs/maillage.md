# Trouver les liens internes à ajouter

**Sillage repère les pages qui en citent une autre sans la lier.** Il montre d’abord celles que Google affiche beaucoup alors que ton site les relie peu. Tout se calcule sur ton Mac, à partir du crawl, sans IA ni demande de plus au site.

L’écran arrive avec [Sillage Native](native.md) 0.5.0-beta.9. Sillage classique ne le propose pas encore.

## Essayer sur la démonstration

1. Ouvre **Démonstration**, puis **Liens à ajouter** sous **Analyse du site**. `/banc-aube` arrive en tête, avec un drapeau.
2. Lis pourquoi. Google l’a affichée 2 765 fois et une seule page du site la lie. Trois autres écrivent « Banc Aube » sans lien, dont `/entretien`.
3. Choisis **Copier en ticket**. Tu obtiens la page à relier, celles à modifier et les mots où poser chaque lien.
4. Ouvre `/nuancier`. Son titre est vide, mais des visiteurs cherchent « nuancier sur mesure » sur Google et `/contact` emploie ces mots.

## Lire la liste

| Ce que tu vois | Ce que ça veut dire |
|---|---|
| Une idée | Une page écrit les mots d’une autre dans son texte, sans aucun lien vers elle. |
| Un drapeau, **Prioritaire** | La page fait partie du quart le plus affiché par Google, et de la moitié la moins bien reliée du site. Elle figure dans la liste même sans idée. Une page que la moitié des autres lient déjà n’est jamais prioritaire. |
| « 13e page sur 15 selon les liens reçus » | Sa place d’après les liens suivis qui mènent à elle. Un lien compte davantage s’il vient d’une page elle-même bien reliée. Des pages reliées pareil sont à égalité. |

Les pages prioritaires passent d’abord, puis les plus affichées par Google. Ces mesures viennent de [Search Console](google.md), une fois chargée dans **Outils → Google**. Sans elles, la moitié la moins bien reliée du site passe d’abord.

**Copier toutes les idées** prépare un tableau à coller dans un tableur, une ligne par lien. Les paramètres des adresses y sont remplacés par `?…`, comme dans le ticket. Si ton site désigne ses pages ainsi, comme `/?p=12`, complète l’adresse avant de l’envoyer.

## Poser les liens

Dans la page qui cite, cherche les mots indiqués et fais-en un lien. **Relis d’abord la phrase.** Sillage compare des mots, pas leur sens. Un titre très général, comme « Valeurs par défaut », peut être cité par hasard.

Relance ensuite le crawl. Un lien posé ne figure plus dans la liste.

**Ignorer** écarte une idée, **Ne plus proposer cette page** toutes celles qui mènent à elle. Ces choix rejoignent le [tri](tri.md) du site. Ils valent donc pour les prochains crawls, et **Rétablir** les annule. Une page ignorée depuis sa fiche, pour tous les contrôles, n’y figure pas non plus. Son bouton devient alors **Rétablir partout**.

## Comment une page est reconnue

Sillage retient les mots du H1, ceux du titre sans le nom du site et ceux de la fin de l’adresse. Avec Search Console, il ajoute les recherches qui affichent la page au moins 10 fois. Il cherche ensuite ces mots, dans cet ordre, dans le texte des autres pages.

- **Il en faut au moins deux.** « Contact » est trop vague. Les mots courants, comme « de » ou « pour », ne comptent pas.
- **Accents, majuscules et pluriels simples ne changent rien.** « Lampes de bureau » désigne la page « Lampe de bureau ».
- **Une partie du titre suffit** si elle garde l’essentiel de son sens et un mot propre à cette page.
- **Un nombre doit toujours s’y trouver.** « Série 16 » ne mène pas à la série 15.
- **Un doute ne donne rien.** Quand deux pages portent le même sujet, aucune n’est proposée.
- **La suite d’une liste, un tri ou un doublon n’est pas une autre page.** `/papier?page=2` compte pour `/papier` si ses titres sont les mêmes. Le lien va à la plus simple des deux adresses, et une même idée n’est donnée qu’une fois.

Une citation ne compte pas dans un titre, un bouton, un menu, un pied de page, un lien ou un passage répété sur quatre pages. Sillage ne propose jamais de lien :

- vers une page déjà liée, même par une redirection, une adresse canonique ou l’un de ses tris, en `noindex` ou jamais lu ;
- vers l’accueil, une page en erreur, en `noindex` ou dont la canonique est ailleurs ;
- entre deux langues ;
- depuis une page en `nofollow`, car il ne transmettrait rien.

## Ce qui reste inconnu

L’écran le dit au-dessus de la liste.

| Situation | Effet |
|---|---|
| Audit d’avant la bêta 9 | Il ne garde pas les mots des pages. Relance un crawl. |
| Crawl partiel, ou limité à [des dossiers](crawl.md#des-dossiers) | Seules les pages lues sont rapprochées. |
| Page de plus de 1 000 liens internes | Sillage ne les connaît pas tous. Il n’y propose rien. |
| Page de plus de 2 000 mots, sans les mots courants | La suite n’est pas cherchée. |
| Texte affiché par un script | Invisible sans [Rendu JavaScript](architecture.md#rendu-javascript). |
| Langue écrite sans espaces, comme le japonais | Presque aucune idée, car les mots ne se séparent pas. |

## Ce que l’audit garde

**Le texte des pages n’est pas enregistré.** Chaque mot devient un code de quatre caractères, dans l’ordre du texte. Il ne se relit pas, mais quelqu’un qui a le fichier peut essayer les mots d’un dictionnaire et en retrouver. Garde donc un audit aussi privé que le site.

Les mots affichés viennent toujours de la page à relier ou d’une recherche Google, jamais de la page qui la cite.

## Ailleurs que dans la fenêtre

| Où | Comment |
|---|---|
| Chat | « Quels liens internes ajouter ? » ou « Quelles pages sont mal reliées ? ». Avec un critère, comme « Quelles pages à plus de 2 clics sont mal reliées ? », il montre ces pages, les moins liées d’abord. Un assistant externe ne reçoit que des nombres. |
| [Agent](mcp.md) | `link_ideas` donne les pages à relier, et `{"page":"/banc-aube"}` toutes celles qui la citent. Ton tri s’applique. Les mesures Google n’y sont pas. |
| Terminal | `node src/cli.ts links audit.json`, avec les adresses entières et sans ton tri. |
