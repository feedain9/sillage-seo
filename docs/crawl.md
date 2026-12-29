# Régler un crawl

**Par défaut, Sillage part de l’adresse saisie et suit chaque lien du site.** Ces réglages choisissent les pages à lire, la version demandée et les contrôles à ajouter.

Ils arrivent avec [Sillage Native](native.md) 0.5.0-beta.9. Sillage classique ne les propose pas encore.

| Pour | Fenêtre, dans **Options du crawl** | [Agent](mcp.md#outils) | Terminal |
|---|---|---|---|
| [Lire une liste d’adresses](#une-liste-dadresses) | **Pages à lire → Une liste d’adresses** | `urls` | `--list adresses.txt` |
| [Lire certains dossiers](#des-dossiers) | **Pages à lire → Certains dossiers** | `only` | `--only /blog/` |
| [Laisser des dossiers de côté](#des-dossiers) | **Dossiers à exclure** | `exclude` | `--exclude /panier/` |
| [Ignorer un paramètre d’URL](#des-paramètres-à-ignorer) | **Paramètres à ignorer** | `ignore` | `--ignore 'utm_*'` |
| [Recevoir la version pour téléphone](#version-mobile) | **Version mobile** | `mobile` | `--mobile` |
| [Contrôler les liens vers d’autres sites](#liens-vers-dautres-sites) | **Liens vers d’autres sites** | `external` | `--external` |
| [Contrôler les images, CSS et JavaScript](audit.md#images-css-et-javascript) | **Images, CSS et JavaScript** | `resources` | `--resources` |
| [Exécuter les scripts des pages](architecture.md#rendu-javascript) | **Rendu JavaScript** | `javascript` | `--javascript` |
| [Ajouter les pages d’un sitemap](sitemaps.md) | **Sitemap XML** | `sitemap` | `--sitemap /sitemap.xml` |
| [Lire un serveur local ou une préproduction](serveurs.md) | **Serveur à explorer** | `server` | `--server localhost:3000` |
| [Ouvrir un site protégé](#site-protégé-par-un-mot-de-passe) | **Identifiant** et **Mot de passe** | À lancer soi-même | `--login` |

Les réglages actifs se rappellent à côté du bouton **Options du crawl**, puis dans l’audit, les rapports et les réponses aux agents. Dans le terminal, `--only`, `--exclude` et `--ignore` se répètent.

## Choisir les pages

### Une liste d’adresses

Écris une adresse par ligne, entière ou réduite à son chemin, comme `/contact`. La liste en accepte 9 999. Sillage lit la page de départ, puis chaque adresse et la page où elle redirige. **Il ne suit pas leurs liens.** C’est le plus court pour relire les pages que tu viens de corriger.

### Des dossiers

Un motif s’écrit comme dans robots.txt.

| Motif | Désigne |
|---|---|
| `/blog/` | Toutes les adresses qui commencent ainsi |
| `*/page/` | `/page/2`, `/blog/page/2` et leurs suites |
| `/*?tri=` | Les adresses dont le premier paramètre est `tri` |
| `/*.pdf$` | Les adresses qui finissent par `.pdf` |

Une exclusion l’emporte toujours sur un dossier à lire. La page de départ est lue dans tous les cas, car elle mène aux autres.

### Des paramètres à ignorer

Sillage retire ces paramètres de chaque lien avant de le suivre. `/offre` et `/offre?utm_source=lettre` comptent alors pour une seule page. L’étoile se place à la fin. `utm_*` désigne tous les paramètres qui commencent par `utm_`.

## Ce que l’audit peut encore affirmer

Une liste ou des dossiers ne montrent pas tout le site. Une page jamais lue peut contenir le lien ou le titre que Sillage cherche. **Un défaut trouvé reste un défaut, mais une absence devient « inconnue ».** C’est le cas des pages orphelines, des textes et titres uniques, et des pages qui n’ont qu’un seul lien entrant.

Pour comparer deux visites, ou [suivre un site dans le temps](suivi.md), garde les mêmes réglages.

- **Version mobile et rendu JavaScript.** La référence proposée a toujours les mêmes, car la page peut différer.
- **Liste d’adresses.** Elle n’a suivi aucun lien. Elle ne sert de référence qu’à défaut d’un autre audit. Relire trois pages les compare donc au dernier audit qui a exploré le site, même après plusieurs vérifications. Arrêtée avant la fin, elle ne dit plus quelles pages elle devait lire. Celles qui manquent restent alors « inconnues ».
- **Dossiers.** Une page que la nouvelle visite devait laisser de côté n’est ni corrigée, ni nouvelle.
- **Paramètres.** Un lien dont seuls les paramètres ignorés changent reste « non vérifié ».

## Version mobile

Sillage s’annonce comme un téléphone Android, à la façon du robot mobile de Google, et garde le nom `SillageBot`. Avec le rendu JavaScript, l’écran mesure 390 × 844 points. L’option sert quand le serveur envoie un autre HTML aux téléphones. Un site qui adapte seulement sa mise en page envoie le même.

## Liens vers d’autres sites

**Sans cette option, Sillage ne sort jamais du site exploré.** Quand tu l’actives, il demande une fois chaque adresse liée, à son propre site. Le plafond est de 500 liens par crawl.

- **Un lien est cassé** (`broken_external`) s’il répond 404 ou 410, ou si son domaine n’existe plus. Un refus, une panne ou un silence le laisse « inconnu », car beaucoup de sites repoussent les robots.
- **Une connexion perdue n’est pas un domaine disparu.** Quand un domaine manque, Sillage redemande le robots.txt du site exploré. S’il ne répond pas non plus, le lien reste « inconnu ». Un serveur local répond même sans Internet. Il faut alors qu’un autre site ait répondu ensuite.
- **Chaque site garde ses règles.** Sillage lit son robots.txt et attend au moins 500 ms entre deux requêtes. Il contacte six sites à la fois.
- **Seule la réponse compte.** Sillage suit cinq redirections au plus et ne lit pas la page.
- **Le site lié voit passer `SillageBot`**, sans savoir quel site tu explores. Un lien de partage, qui contient l’adresse de ton site, n’est jamais demandé.
- Une adresse IP, un nom de réseau local ou un port particulier ne sont jamais demandés non plus.

## Site protégé par un mot de passe

Sillage ouvre un site protégé par l’authentification HTTP simple, celle où le navigateur affiche sa propre boîte. Une page de connexion, la protection de Vercel et Cloudflare Access ne sont pas prises en charge.

Dans la fenêtre, remplis **Identifiant** et **Mot de passe**, ou clique sur **Indiquer le mot de passe** quand le site le demande. Depuis les sources, le terminal les lit dans une variable, pour qu’ils ne restent pas dans l’historique des commandes :

```sh
read -rs 'SILLAGE_LOGIN?identifiant:mot de passe · ' && export SILLAGE_LOGIN
node src/cli.ts crawl https://www.example.org 100 --server https://preprod.example.org --login > apres.json
```

- **Le mot de passe ne part que vers cette adresse**, et seulement en HTTPS. Un serveur local ou privé l’accepte aussi en HTTP.
- **Il n’est jamais enregistré.** Sillage l’oublie à la fermeture. Une visite en pause le redemande.
- **Un agent ne le reçoit jamais.** Lance cette visite toi-même dans Sillage Native. S’il a accès au site, l’agent lira ensuite l’audit comme les autres.

## Limites

- Une [visite planifiée](automatisation.md) reprend tous ces réglages, sauf le serveur et le mot de passe.
- Un agent écrit les adresses de `urls` sans paramètres, car il les reçoit masqués. Pour ces pages, `only` accepte leur dossier.
