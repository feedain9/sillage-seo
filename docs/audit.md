# Audit technique

**Sillage applique 126 contrôles à chaque crawl.** Ils reprennent ce qu’un crawler peut constater seul sur un site, comme les audits d’Ahrefs, de Semrush, de Sitebulb ou de Screaming Frog. Les données propres à ces services, comme le trafic, les positions et les backlinks, restent hors du périmètre.

Les mêmes résultats s’affichent dans **Outils → Audit technique**, dans la fiche de chaque page, dans le [serveur MCP](mcp.md) et en ligne de commande. Le [tri](tri.md) permet d’en écarter, de suivre une correction et d’ajouter tes propres contrôles. Pour essayer sur la démonstration, sans réseau, depuis la racine du dépôt :

```sh
node src/cli.ts mcp call audit_overview
node src/cli.ts mcp call audit_findings '{"code":"broken_link"}'
```

## Lire un résultat

| Champ | Sens |
|---|---|
| `checked` | URL que le contrôle a pu évaluer. |
| `affected` | URL avec au moins un constat. |
| `unknown` | URL dont une donnée manque. Elle n’est présentée ni comme correcte, ni comme corrigée. |
| Gravité | **Erreur** pour ce qui est cassé, **avertissement** pour ce qui gêne la lecture du site par un moteur, **information** pour ce qui dépend du contexte. |
| `health` | Part des pages lues sans aucune erreur. Les avertissements et les informations n’y comptent pas, [comme chez Ahrefs](https://ahrefs.com/academy/how-to-use-ahrefs/site-audit/sa-overview). Une seule erreur la garde sous 100. Une erreur [ignorée](tri.md) n’y compte plus. Le [suivi](suivi.md) la montre d’un audit à l’autre. |

Sur un serveur local ou une préproduction, les contrôles qui dépendent de l’hébergement restent [« inconnus »](serveurs.md#ce-quun-serveur-ne-permet-pas-daffirmer).

Une preuve cite l’URL, la cible éventuelle et la mesure. Elle ne recopie jamais le texte du site. Un constat ne prouve ni désindexation, ni perte de trafic.

## Contrôles par thème

Le code entre parenthèses filtre `audit_findings`, `audit_changes` et la recherche de la fenêtre. `audit_rules` donne le périmètre exact et la correction de chaque contrôle.

### Exploration et liens

- **Exploration** · erreurs 4xx (`http_4xx`) et 5xx (`http_5xx`), lecture impossible (`crawl_failed`), refus de robots.txt (`robots_blocked`), robots.txt absent (`robots_missing`) ou avec des lignes ignorées (`robots_invalid`), sitemap non déclaré (`robots_sitemap_missing`).
- **Liens** · lien interne en erreur (`broken_link`), vers une redirection (`redirected_link`), en HTTP (`link_insecure`), mal formé (`link_malformed`), vers une adresse locale (`local_url`), en nofollow (`nofollow_link`, `nofollow_only_incoming`), sans texte (`anchor_empty`) ou au texte générique (`anchor_generic`), ancre sans cible (`fragment_missing`), page profonde (`deep_page`), un seul lien entrant (`single_incoming_link`), aucun lien sortant (`no_outgoing_links`). Lien cassé vers un autre site (`broken_external`), si son contrôle est demandé.
- **Adresses** · longueur (`url_long`), majuscules (`url_uppercase`), tirets bas (`url_underscore`), double barre (`url_double_slash`), espace (`url_space`), paramètres nombreux (`url_params`) ou de suivi (`url_tracking`), segment répété (`url_repeated`).
- **Redirections** · sans cible (`redirect_missing_target`), boucle (`redirect_loop`), chaîne (`redirect_chain`), vers une erreur (`redirect_target_error`), temporaire (`redirect_temporary`), par balise meta (`meta_refresh`).

### Indexation

- **Indexabilité** · noindex (`noindex`), noindex avec une autre canonique (`noindex_canonical`), nofollow de page (`page_nofollow`), Googlebot ou Bingbot refusés (`search_engine_blocked`), page introuvable servie en 200 (`soft_404`).
- **Canoniques** · absente (`canonical_missing`), multiple (`canonical_multiple`), vers un autre domaine (`canonical_external`), en HTTP (`canonical_insecure`), vers l’accueil (`canonical_homepage`), vers une erreur (`canonical_target_error`), une redirection (`canonical_target_redirect`), une page en noindex (`canonical_target_noindex`) ou une autre canonique (`canonical_chain`).
- **Sitemap** · URL en erreur (`sitemap_http_error`), redirigée (`sitemap_redirect`), bloquée (`sitemap_blocked`), en noindex (`sitemap_noindex`), avec une autre canonique (`sitemap_noncanonical`), sans lien entrant (`sitemap_unlinked`), page absente du sitemap (`sitemap_missing`), fichier illisible (`sitemap_unreadable`), entrées ignorées (`sitemap_skipped`).
- **International** · langue de la page absente (`html_lang_missing`) ou invalide (`html_lang_invalid`), hreflang invalide (`hreflang_invalid`), sans référence à soi-même (`hreflang_self_missing`), en conflit (`hreflang_conflict`), partagé entre langues (`hreflang_shared`), différent de la langue HTML (`hreflang_lang_mismatch`), sans x-default (`hreflang_x_default_missing`), sans lien de retour (`hreflang_return_missing`), vers une erreur (`hreflang_target_error`), une redirection (`hreflang_target_redirect`), une page en noindex (`hreflang_target_noindex`) ou une autre canonique (`hreflang_noncanonical`).
- **Moteurs IA** · recherche IA (`search_bot_blocked`) ou visite demandée par une personne à son assistant (`user_bot_blocked`) restreintes par robots.txt. L’[audit GEO](geo.md) détaille chaque robot.

### Contenu et balises

- **Métadonnées** · titre absent (`title_missing`), multiple (`title_multiple`), identique sur plusieurs pages (`duplicate_title`), long (`title_long`) ou court (`title_short`). Mêmes contrôles pour la description (`description_missing`, `description_multiple`, `duplicate_description`, `description_long`, `description_short`). Balise placée hors de `head` (`head_misplaced`), doctype (`doctype_missing`) et jeu de caractères (`charset_missing`) absents.
- **Contenu** · texte identique (`duplicate_content`) ou très proche (`near_duplicate`), page courte (`content_thin`), contenu absent sans JavaScript (`js_dependent`), texte de remplissage (`placeholder_text`), H1 absent (`h1_missing`), multiple (`h1_multiple`) ou répété d’une page à l’autre (`duplicate_h1`), niveau de titre sauté (`heading_skipped`).
- **Données structurées** · syntaxe JSON-LD (`jsonld_invalid`) et propriétés que [Google demande](https://developers.google.com/search/docs/appearance/structured-data/search-gallery) pour les types courants (`jsonld_incomplete`).
- **Partage social** · titre (`og_title_missing`) et image (`og_image_missing`) Open Graph, balises incomplètes (`og_incomplete`), adresse différente (`og_url_mismatch`), carte Twitter (`twitter_card_missing`).

### Affichage et sécurité

- **Images** · texte alternatif (`image_alt_missing`), dimensions (`image_dimensions_missing`), image introuvable (`image_broken`) ou lourde (`image_heavy`).
- **Fichiers** · CSS ou JavaScript introuvable (`asset_broken`), lourd (`asset_heavy`), sans compression (`asset_uncompressed`), sans cache (`asset_uncached`), fichier redirigé (`resource_redirected`) ou refusé aux moteurs (`resource_blocked`).
- **Performances** · réponse lente (`slow_response`), HTML lourd (`html_large`) ou sans compression (`html_uncompressed`).
- **Mobile** · viewport absent (`viewport_missing`) ou sans largeur (`viewport_width_missing`), zoom bloqué (`zoom_blocked`).
- **HTTPS** · page en HTTP (`http_page`), ressource HTTP dans une page HTTPS (`mixed_content`), formulaire en HTTP (`form_insecure`), redirection vers HTTP (`redirect_downgrade`), en-têtes HSTS (`hsts_missing`), CSP (`csp_missing`), `nosniff` (`nosniff_missing`) et protection contre l’affichage dans un autre site (`frame_missing`) absents.

## Images, CSS et JavaScript

Ce contrôle est facultatif, car il ajoute une requête par fichier. Il s’active dans **Options du crawl → Images, CSS et JavaScript**, avec `resources` dans `crawl_site`, ou avec `--resources` en ligne de commande.

- Chaque fichier du même site est demandé une seule fois, juste après la première page qui l’appelle. Le plafond est de **500 fichiers par crawl**, avec le même délai entre deux requêtes et le même respect de robots.txt que pour les pages.
- Sillage relève le code HTTP, la redirection, le poids transféré, la compression, le cache et le type. **Le contenu n’est jamais conservé.** Si le serveur n’annonce pas la taille, Sillage compte les octets reçus, jusqu’à 2 Mio.
- Un fichier d’un autre domaine, CDN compris, est compté mais jamais demandé.
- Un fichier en panne n’arrête pas la visite. Si le serveur demande de ralentir (429) ou répond trois fois de suite 503, Sillage laisse les fichiers restants et continue les pages.
- Sans l’option, les huit contrôles concernés restent « inconnus ». Une comparaison n’annonce donc ni panne, ni correction. Garde le même réglage entre deux visites à comparer.

## Liens vers d’autres sites

Ce contrôle est facultatif lui aussi, car il sort du site exploré. Chaque adresse liée est demandée une fois à son site, 500 au plus. `broken_external` signale une réponse 404 ou 410 et un domaine introuvable. Tout le reste est « inconnu », y compris un refus, car beaucoup de sites repoussent les robots. Le [guide des réglages](crawl.md#liens-vers-dautres-sites) dit comment l’activer et ce que les autres sites voient.

## Repères chiffrés

Aucun de ces repères n’est un critère de classement publié. Ils servent à trier ce qui mérite une lecture.

| Mesure | Repère | Origine |
|---|---|---|
| Titre | 11 à 70 caractères | [Seuils de Semrush](https://www.semrush.com/kb/542-site-audit-issues-list). Google [ne fixe aucune limite](https://developers.google.com/search/docs/appearance/title-link) et tronque à l’affichage. |
| Méta-description | 70 à 160 caractères | Usage courant. Google [ne fixe aucune limite](https://developers.google.com/search/docs/appearance/snippet). |
| Page courte | Moins de 200 mots | Seuil de Semrush. Google [ne donne aucune longueur idéale](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide). |
| Adresse | Plus de 200 caractères ou de 4 paramètres | Seuils de Semrush |
| Profondeur | Plus de 3 | Seuil de Semrush |
| Réponse du serveur | Plus de 1,8 s | Seuil « médiocre » du [TTFB selon web.dev](https://web.dev/articles/ttfb) |
| Document HTML | 1 Mio ou plus | Marge avant les [2 premiers Mo lus par Googlebot](https://developers.google.com/search/docs/crawling-indexing/googlebot) |
| Image, CSS ou JavaScript | Plus de 500 Kio | 2,5 s de transfert sur la [connexion mobile lente de Lighthouse](https://github.com/GoogleChrome/lighthouse/blob/main/docs/throttling.md), à 1,6 Mbit/s |

## Couverture face aux autres outils

Relevé du 26 décembre 2026 sur les listes publiques des éditeurs, complété avec les contrôles ajoutés depuis à Sillage. Il compare des intitulés, pas la qualité des résultats sur un même site.

| Liste publique | Équivalent dans Sillage | En partie | Absent |
|---|---:|---:|---:|
| [Semrush](https://www.semrush.com/kb/542-site-audit-issues-list), 100 contrôles nommés | 64 | 7 | 29 |
| [Centre d’aide d’Ahrefs](https://help.ahrefs.com/en/collections/1539899-issues), 54 fiches de problèmes | 47 | 2 | 5 |

Ces listes sont incomplètes. Semrush annonce plus de 140 contrôles et Ahrefs plus de 180 dans leurs outils. Les [conseils de Sitebulb](https://sitebulb.com/hints/), plus de 300, ont surtout inspiré les contrôles d’adresses, de canoniques et de balises mal placées. La liste de Screaming Frog refuse la lecture automatique et n’a pas été comparée.

**Couverts en partie**

| Contrôle | Ce que fait Sillage |
|---|---|
| Certificat expiré ou au mauvais nom | La page est signalée illisible (`crawl_failed`), sans la cause précise ni la date d’expiration à venir. |
| Sitemap trop volumineux | Lecture limitée à 2 Mio et 10 000 URL. Au-delà, `sitemap_unreadable`. |
| `sitemap.xml` introuvable | Contrôlé si robots.txt le déclare ou si tu l’indiques. Sillage ne devine pas son adresse. |
| Chargement lent | Temps de réponse du serveur, sans mesure dans un navigateur. |
| Données structurées invalides | JSON-LD seulement, pour les types courants. Microdonnées et RDFa sont ignorés. |
| Poids total du CSS et du JavaScript | Poids de chaque fichier, sans total par page. |
| Page redirigée sans lien entrant, liens entrants suivis et nofollow mélangés | Les deux constats existent séparément (`sitemap_redirect`, `nofollow_link`). |

**Absents**

| Contrôle | Raison |
|---|---|
| Trafic, positions et requêtes du site, pages que Google connaît hors du crawl | [**Outils → Google**](google.md) les tire de Search Console et de GA4. |
| Backlinks, mots-clés et trafic d’un concurrent | Données propres à ces services. |
| Images et scripts d’autres sites | Ils sont comptés, jamais demandés. |
| Versions `http` et `www`, autres sous-domaines | Sillage visite une seule origine. Lance un crawl pour chacune. |
| Protocoles TLS, algorithmes de chiffrement, SNI | La connexion refuse un certificat invalide. Le détail du chiffrement n’est pas relevé. |
| Core Web Vitals, ressources bloquantes, code inutilisé ou non minifié | Demandent un navigateur. [**Outils → Google**](google.md) donne les Core Web Vitals d’une page, avec PageSpeed Insights. |
| Accessibilité complète | Seuls le texte alternatif, le zoom, la langue et l’ordre des titres sont contrôlés. |
| `llms.txt`, contenu « optimisé pour l’IA » | Google Search [ignore `llms.txt`](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide) et ne demande aucune écriture particulière. |
| AMP, cadres, plugins | Formats en fin de vie, rares sur un site maintenu. |
| Rapport texte/HTML, H1 identique au titre, nombre de liens ou de fichiers par page | Aucune correction utile à proposer à partir de ce seul constat. |

## Limites

- Un crawl partiel ne prouve pas une absence, ni une visite limitée à [une liste ou à des dossiers](crawl.md#ce-que-laudit-peut-encore-affirmer). Les contrôles d’unicité et de liens entrants passent alors en « inconnu ».
- Le HTML initial est analysé par défaut. `js_dependent` signale les pages presque vides avant l’exécution des scripts. Le [rendu JavaScript](serveurs.md#applications-en-javascript) permet de les lire.
- Un seul sitemap est lu, index compris. Si robots.txt en déclare plusieurs, `sitemap_missing` reste « inconnu ».
- Les textes proches sont comparés par une [empreinte SimHash](../src/similarity.ts) de 64 bits. Vérifie chaque paire avant de regrouper deux pages.
