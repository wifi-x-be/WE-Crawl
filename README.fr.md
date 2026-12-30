<div align="center">

<img src="assets/banner-fr.png" alt="WE-CRAWL par WIFI·X" width="100%">

# WE-CRAWL

**Un lecteur du web gratuit, qui tourne sur ta machine. Il transforme n'importe quelle page web en Markdown propre pour un agent IA, avec un reçu.**

<a href="https://wifi-x.be/we-crawl/"><img src="https://raw.githubusercontent.com/wifi-x-be/WE-Crawl/total/total.fr.svg" alt="Pages lues par WE-Crawl" height="56"></a>

<a href="https://github.com/wifi-x-be/WE-Crawl"><img src="assets/buttons/star-fr.svg" alt="Mettre une étoile à WE-Crawl" height="40"></a>
<a href="https://www.paypal.com/donate/?hosted_button_id=MFCNS3XNCWWT8"><img src="assets/buttons/donate-fr.svg" alt="Faire un don à WE-Crawl avec PayPal" height="40"></a>
<a href="https://github.com/wifi-x-be"><img src="assets/buttons/follow-fr.svg" alt="Suivre WIFI-X sur GitHub" height="40"></a>
<a href="https://www.linkedin.com/company/wifi-x"><img src="assets/buttons/linkedin.svg" alt="WIFI-X sur LinkedIn" height="40"></a>
<a href="https://wifi-x.be"><img src="assets/buttons/site.svg" alt="wifi-x.be" height="40"></a>

[Versions](https://github.com/wifi-x-be/WE-Crawl/releases) &nbsp;·&nbsp; [AGPL-3.0](LICENSE) &nbsp;·&nbsp; Node 18.19 ou plus récent &nbsp;·&nbsp; aucune dépendance npm

[![WE-Crawl on Glama](https://glama.ai/mcp/servers/wifi-x-be/WE-Crawl/badges/score.svg)](https://glama.ai/mcp/servers/wifi-x-be/WE-Crawl)

```bash
npx -y github:wifi-x-be/WE-Crawl scrape https://en.wikipedia.org/wiki/Web_scraping --outline
```

par <img src="assets/wifix-logo.png" alt="WIFI·X" height="20"> **WIFI·X** &nbsp;·&nbsp; Fabriqué en Belgique &nbsp;·&nbsp; [English](README.md)

**we care, we manage**

</div>

---

## Ce que tu obtiens

Gratuit, sur ton ordinateur, sans compte ni clé : un seul outil qui lit les pages web, et qui te donne aussi les mots d'une vidéo avec leur minute, l'image à cette minute, les épisodes de podcast et le texte des documents scannés. Tous les sites ne le permettent pas ; quand un site refuse, la réponse le dit.

Tu lances la ligne ci-dessus. Tu reçois le sommaire de la page, avec la taille de chaque section, et un reçu :

```text
URL: https://en.wikipedia.org/wiki/Web_scraping
Title: Web scraping - Wikipedia
Status: HTTP 200
Receipt: read 2026-12-15T22:24:41Z; fingerprint sha256:e7053b46ab3f8c1c; 46,469 characters; robots.txt allows it; 8 hidden blocks checked, nothing set aside

## Outline (19 sections)

1. Web scraping (46,469)
  2. History (1,557)
  3. Techniques (7,019)
  ...
  12. Legal issues (13,045)
  ...
```

(La sortie de l'outil est en anglais.) Ensuite, tu ne lis que la partie utile :

```bash
npx -y github:wifi-x-be/WE-Crawl scrape https://en.wikipedia.org/wiki/Web_scraping --section "Legal issues"
```

Ton agent IA a accès aux mêmes fonctions sous forme d'outils, via MCP (voir [Brancher ton agent IA](#brancher-ton-agent-ia)).

---

## Pourquoi c'est gratuit et local

- **Gratuit.** Pas de paiement, pas d'offre payante, aucune fonction mise de côté.
- **Local.** Il tourne sur ta machine. Pas de compte WE-CRAWL, pas de clé d'API, aucun serveur à nous au milieu : il se connecte directement au site qu'il lit. Il garde un petit cache dans `~/.wecrawl`. La seule autre chose qu'il contacte de lui-même est le [compte public des utilisateurs et des pages](#le-compte-des-utilisateurs-et-des-pages), que tu peux couper.
- **Aucune dépendance npm.** Les pages qui demandent du JavaScript, les captures d'écran et certains moteurs de recherche utilisent un navigateur que tu as déjà (Chrome, Edge, Brave ou Chromium). Sans navigateur, les pages simples fonctionnent quand même.
- **Poli et prudent par défaut.** Tout ce qui parcourt ou liste des pages respecte `robots.txt`. Une page que tu demandes par son adresse est lue comme ton navigateur la lirait, sauf si le site la ferme à WECRAWL en le nommant ; `WECRAWL_ROBOTS=strict` y applique aussi toutes les règles. Les adresses privées et locales sont refusées (voir [Réglages](#réglages)).
- **Une installation, quatre usages :** un serveur MCP pour ton IA, une ligne de commande, une petite API HTTP locale sur `127.0.0.1`, et une bibliothèque.

---

## Pourquoi choisir WE-CRAWL

**Il lit le web pour ton IA, gratuitement, sur ton ordinateur, et il prouve ce qu'il a lu.**

WE-CRAWL est un crawler et scraper web gratuit et open source pour les agents IA. C'est une alternative à Firecrawl et Crawl4AI qui tourne chez toi : pas de clé d'API, pas de compte, et tes lectures vont droit de ta machine au site.

| | WE-CRAWL | [Firecrawl](https://github.com/firecrawl/firecrawl) | [Crawl4AI](https://github.com/unclecode/crawl4ai) |
|:---|:---:|:---:|:---:|
| Tout est gratuit, aucune offre payante | <img src="assets/plus.svg" alt="+" width="20"> | <img src="assets/minus.svg" alt="−" width="20"> | <img src="assets/minus.svg" alt="−" width="20"> |
| S'installe sur ton ordinateur en un clic | <img src="assets/plus.svg" alt="+" width="20"> | <img src="assets/minus.svg" alt="−" width="20"> | <img src="assets/minus.svg" alt="−" width="20"> |
| Met de côté les pièges cachés pour ton IA, sur chaque page | <img src="assets/plus.svg" alt="+" width="20"> | <img src="assets/minus.svg" alt="−" width="20"> | <img src="assets/minus.svg" alt="−" width="20"> |
| Un reçu avec chaque page : la date et l'empreinte du texte | <img src="assets/plus.svg" alt="+" width="20"> | <img src="assets/minus.svg" alt="−" width="20"> | <img src="assets/minus.svg" alt="−" width="20"> |
| Le sommaire d'abord, puis seulement la partie utile | <img src="assets/plus.svg" alt="+" width="20"> | <img src="assets/minus.svg" alt="−" width="20"> | <img src="assets/minus.svg" alt="−" width="20"> |
| Ce qui se dit dans une vidéo, dans sa langue, avec la minute | <img src="assets/plus.svg" alt="+" width="20"> |  | <img src="assets/minus.svg" alt="−" width="20"> |
| Lit une partie du dark web : la page `.onion` que tu lui donnes (éteint par défaut) | <img src="assets/plus.svg" alt="+" width="20"> |  |  |
| Respecte `robots.txt` par défaut en parcourant un site | <img src="assets/plus.svg" alt="+" width="20"> | <img src="assets/plus.svg" alt="+" width="20"> | <img src="assets/minus.svg" alt="−" width="20"> |

<sub>Vérifié dans leur code public et leur documentation le 28 décembre 2026. Une case vide veut dire que nous n'affirmons rien. [Quelque chose à corriger ?](https://github.com/wifi-x-be/WE-Crawl/issues) Firecrawl et Crawl4AI appartiennent à leurs propriétaires, sans lien avec WIFI·X.</sub>

---

## Installation

Il faut Node 18.19 ou plus récent, et git (npm s'en sert pour récupérer le paquet sur GitHub). Rien à créer ni à s'inscrire.

```bash
npm install -g github:wifi-x-be/WE-Crawl
wecrawl scrape https://en.wikipedia.org/wiki/Web_scraping
```

Ou lance-le une seule fois, sans installer, comme dans la première ligne ci-dessus. Pour vérifier que tout marche sur ta machine :

```bash
wecrawl doctor
```

---

## Ce qu'il fait

En plus de transformer n'importe quelle page en Markdown propre, huit choses pensées pour les agents IA.

### Tes dossiers

Ouvre un dossier de ton ordinateur à ton IA, puis pose-lui des questions sur tes propres documents.

```bash
wecrawl folder add "C:\Users\moi\Documents\Travail"
wecrawl folder ask "total de la facture de la toiture"
```

```text
## Factures/Facture 2026-014 toiture.pdf

Remplacement de 32 tuiles et de la gouttiere arriere.

Total : 1 284,50 euros, TVA 6 % comprise.
```

- **Ce qu'il lit.** PDF, Word, Excel et PowerPoint (anciens et récents), OpenDocument, livres numériques, textes et pages web. Un scan ou la photo d'une page se lit aussi, un à la fois, quand tu le nommes.
- **Tu décides de ce qui est ouvert.** Toi seul peux ouvrir un dossier, avec la ligne ci-dessus ; ton IA ne le peut pas. `wecrawl folder` liste ce qui est ouvert et `wecrawl folder remove <nom>` le referme.
- **Lecture seule.** Rien n'est écrit, déplacé ni supprimé. Les fichiers dont le nom dit qu'ils contiennent des mots de passe ou des clés restent fermés.
- **Ce que ton IA demande va à ton IA**, comme ce que tu lui écris. WE-CRAWL n'envoie tes documents à personne d'autre.

Relance ton programme d'IA après avoir ouvert le premier dossier : l'outil `wecrawl_folder` apparaît alors dans sa liste.

### Ce qui est dit dans une vidéo

Donne l'adresse d'une vidéo. Tu reçois ce qui est écrit à son sujet et ce qui y est dit, minute par minute, à partir de ses sous-titres. Pose une question, et seuls les passages qui répondent reviennent.

```bash
wecrawl scrape "https://www.youtube.com/watch?v=<id>" --query "le prix"
wecrawl search "fiber network" --source tv      # les mots prononcés à la télévision, avec leur minute
wecrawl search "réparer une radio" --source videos
```

YouTube (il faut un navigateur sur ta machine), Dailymotion, TED, TikTok, Facebook, Arte, l'Internet Archive, Wistia, les sites PeerTube, et toute page dont le lecteur vidéo porte ses sous-titres. Pour un lien Instagram, X, Rumble, Pinterest, Loom ou Twitch, tu reçois la fiche que le site publie (auteur, titre, texte), et la réponse dit ce qui manque. Sans sous-titres, la réponse le dit.

Tu veux voir l'image ? Donne le moment, ou des mots prononcés dans la vidéo :

```bash
wecrawl scrape https://www.ted.com/talks/sir_ken_robinson_do_schools_kill_creativity --at 2:00
wecrawl scrape https://www.ted.com/talks/sir_ken_robinson_do_schools_kill_creativity --at overview   # six images réparties sur toute la vidéo
```

YouTube demande à beaucoup de serveurs et d'ordinateurs dans le nuage de se connecter d'abord : la réponse le dit. Une vidéo protégée (DRM) est refusée.

Un podcast se lit de la même façon : description, chapitres, et la transcription quand le podcast en publie une.

**Pas de transcription ? Il peut écouter.** Demande-le, et les paroles sont écrites sur ton ordinateur, avec leur minute. Le son n'est envoyé à personne, et il est effacé ensuite.

```bash
wecrawl listen                                   # une fois : va chercher le moteur gratuit (environ 425 Mo), après ton oui
wecrawl scrape "<épisode de podcast, fichier son ou page avec un lecteur>" --listen
```

Cela marche avec les épisodes de podcast, les fichiers son et vidéo, PeerTube, l'Internet Archive et le lecteur d'une page ordinaire, en 25 langues d'Europe. Certains mots, surtout les noms, sont faux : la réponse le dit. YouTube, Facebook, TikTok et les autres ne permettent pas de prendre leur son : là, tu reçois les sous-titres, le texte de la page et les images. Vu fonctionner sous Windows ; pas encore essayé sur Mac ni sous Linux. Le moteur est [whisper.cpp](https://github.com/ggml-org/whisper.cpp) (MIT) avec le modèle [Parakeet TDT 0.6B v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3) de NVIDIA ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/deed.fr)), dans la [forme allégée de ggml-org](https://huggingface.co/ggml-org/parakeet-GGUF).

### Le sommaire d'abord

Demande les titres et la taille de chaque section avant de lire toute la page. Ensuite, ne lis que la section utile.

```bash
wecrawl scrape https://en.wikipedia.org/wiki/Web_scraping --outline
wecrawl scrape https://en.wikipedia.org/wiki/Web_scraping --section "Legal issues"
```

<img src="assets/demo-outline.png" alt="WE-CRAWL qui renvoie le sommaire d'une page avant la lecture complète" width="100%">

### Les passages qui répondent

Pose une question avec `--query`. Au lieu de toute la page, tu reçois les passages qui correspondent, les meilleurs en premier, chacun avec les titres sous lesquels il se trouve. Le classement repose sur le texte seul (BM25), sans modèle d'IA : c'est bien moins coûteux sur une longue page.

```bash
wecrawl scrape https://en.wikipedia.org/wiki/Web_scraping --query "legal issues in the United States"
```

**La preuve, en un clic.** Chaque passage arrive avec un lien qui ouvre la page sur la phrase qui répond, surlignée par ton navigateur. Ton IA cite quelque chose ? Tu cliques, et tu vérifies que la page le dit. Ça marche sur les pages web ordinaires, dans les navigateurs qui connaissent ce genre de lien (Chrome, Edge, Safari, Firefox) ; pas sur les PDF ni sur les copies d'archives.

### Le texte caché, mis de côté

Certaines pages contiennent du texte qu'aucun visiteur ne voit : blocs cachés, texte de la couleur du fond, caractères de largeur nulle. Quand il ressemble à des ordres donnés à une IA, WE-CRAWL le met de côté et le signale, au lieu de le passer à ton agent. `--hidden-text` affiche aussi ce qui a été mis de côté. Sur une page ordinaire, il indique qu'il n'y avait rien.

```bash
wecrawl scrape https://example.com --hidden-text
```

<img src="assets/demo-hidden.png" alt="WE-CRAWL qui signale un texte caché ressemblant à des ordres pour une IA, sur une page de test locale" width="100%">

### Un site entier dans un dossier

Chaque page est écrite dès qu'elle est lue, jusqu'à 5 000 pages. Arrêté en route ? La même commande avec `--resume` reprend où elle en était.

```bash
wecrawl crawl https://docs.python.org/3/tutorial/ --max-pages 500 --out python-docs
wecrawl crawl https://docs.python.org/3/tutorial/ --max-pages 500 --out python-docs --resume
```

### Ce qui a changé

`wecrawl watch` donne les lignes ajoutées ou retirées depuis la dernière visite. Désigne une partie de la page pour suivre un prix ou une date.

```bash
wecrawl watch https://example.com/plans --include-tag ".price" --every 2h
```

### Un reçu sur chaque page

Chaque résultat porte sa source, l'heure, la méthode (une simple requête ou un navigateur), la taille, une empreinte du texte, et ce que le contrôle du texte caché a trouvé. Redonne l'empreinte plus tard avec `--known`. Si la page n'a pas changé, la réponse est « inchangée » et la page n'est pas renvoyée.

```bash
wecrawl scrape https://en.wikipedia.org/wiki/Web_scraping --known sha256:<empreinte d'une lecture précédente>
```

Avec `--json`, le même reçu arrive sous forme de données (raccourci ici) :

```jsonc
{
  "url": "https://en.wikipedia.org/wiki/Web_scraping",
  "status": 200,
  "title": "Web scraping - Wikipedia",
  "rendered": false,
  "cached": false,
  "receipt": {
    "fetched_at": "2026-12-15T22:24:41Z",
    "method": "request",
    "characters": 46469,
    "fingerprint": "sha256:e7053b46ab3f8c1c...",
    "robots": "allowed",
    "hidden_text": { "hidden_blocks_checked": 8, "set_aside": 0 }
  },
  "outline": [{ "index": 1, "level": 1, "title": "Web scraping", "length": 46469, "start_index": 0 }],
  "markdown": "# Web scraping ..."
}
```

---

## Nouveau dans la 2.7

- **Tes dossiers, lus par ton IA.** Ouvre un dossier de ton ordinateur, pose une question, et la réponse nomme le document d'où elle vient : voir [plus haut](#tes-dossiers).

## Nouveau dans la 2.6

- **La preuve, en un clic.** Avec `--query`, chaque passage porte un lien qui ouvre la page sur la phrase, surlignée : voir [plus haut](#les-passages-qui-répondent).
- **L'image d'une vidéo, au moment que tu nommes**, et les podcasts sans transcription mis par écrit sur ton ordinateur : voir [plus haut](#ce-qui-est-dit-dans-une-vidéo).
- **Le texte des images et des PDF scannés**, lu sur ton ordinateur.
- **Les réseaux sociaux.** Bluesky et Mastodon sans compte, les autres avec le tien, dans une fenêtre où tu te connectes toi-même : voir [plus bas](#les-réseaux-sociaux).
- **« Je ne suis pas un robot » ? On te le demande, et tu coches la case.** WE-CRAWL lit ensuite la page. Il ne passe jamais le contrôle à ta place.
- **Les livres numériques.** Un fichier EPUB est lu chapitre par chapitre, dans l'ordre de lecture.
- **Les anciens fichiers Word, Excel et PowerPoint.** Les `.doc`, `.xls` et `.ppt`, d'Office 97 à 2003, sortent en Markdown comme les récents.

## Nouveau dans la 2.5

- **Une page du dark web.** Une adresse `.onion` que tu donnes, lue en texte avec Tor. Éteint par défaut : voir [plus bas](#une-page-du-dark-web).

## Nouveau dans la 2.4

- **Les vidéos.** Ce qui y est dit, avec la minute, à partir de leurs sous-titres : voir [plus haut](#ce-qui-est-dit-dans-une-vidéo).
- **La télévision et la radio.** `--source tv` et `--source radio` cherchent dans les mots prononcés à l'antenne, conservés par Internet Archive.
- **Les réseaux sociaux, là où ils le permettent.** Les pages Facebook et les canaux Telegram sont lus par la fenêtre que ces réseaux offrent aux autres sites. Bluesky et Mastodon se lisent sans compte. Les autres montrent surtout une page de connexion : WE-CRAWL le dit, et peut la lire [avec ton propre compte](#les-réseaux-sociaux).
- **Un serveur pour les assistants.** `wecrawl serve --public` répond en MCP à une adresse : voir [plus bas](#un-serveur-pour-les-assistants-en-ligne).
- **Un clic, et beaucoup plus d'IA.** Une extension pour VS Code et les éditeurs qui en dérivent, un fichier à un clic pour Claude Desktop, et neuf programmes de plus dans `wecrawl setup` : voir [ton IA](#brancher-ton-agent-ia).
- **Changé : `robots.txt` et la page seule.** Une page que tu demandes par son adresse est maintenant lue même quand le site ferme la porte aux robots en général. Le reçu le dit. Les parcours, les plans de site, les listes et les recherches suivent les règles comme avant, et `WECRAWL_ROBOTS=strict` remet l'ancien comportement.

<details>
<summary>Versions précédentes : 2.3, 2.2, 2.1, 2.0</summary>

## Nouveau dans la 2.3

- **Un compte des utilisateurs et des pages.** Deux totaux publics, aucune adresse, aucun identifiant, et un réglage pour le couper : voir [le détail](#le-compte-des-utilisateurs-et-des-pages).

## Nouveau dans la 2.2

- **Une page refuse les robots ? C'est toi qui l'ouvres.** Avec `--with-me` (ou `with_me` pour un agent), une page refusée s'ouvre dans ton navigateur de tous les jours. Tu passes la vérification s'il y en a une, tu sélectionnes tout et tu copies (Ctrl+A, Ctrl+C), et WE-CRAWL lit ce que tu as copié. Rien n'est automatisé, rien n'est déguisé, aucun CAPTCHA n'est résolu à ta place. Il ne lit qu'une copie faite après sa demande, venant du site demandé, et ne la garde jamais dans le cache. Le reçu indique `person`.
- **« Je ne suis pas un robot » ? On te demande, et tu coches la case.** WE-CRAWL te pose la question chaque fois qu'un site affiche son contrôle, dans les assistants qui savent afficher une question ; aux autres, il dit de te la poser. Si tu dis oui (ou avec `--sign-in`), une fenêtre s'ouvre sur la page. Tu réponds toi-même au contrôle, WE-CRAWL lit la page telle qu'elle s'y est ouverte, et la fenêtre se ferme. Ta réponse reste sur ton ordinateur aussi longtemps que le site l'accepte. WE-CRAWL ne résout jamais le contrôle à ta place et donne son nom au site, qui peut encore refuser.
- **Plus de texte de la page.** Le chapeau, les légendes de photos, les secondes sections, les fiches produits et les formulaires de réservation, qui restaient à côté du texte principal, sont maintenant lus avec lui. Les blocs de texte des créateurs de sites ne sont plus pris pour des bandeaux de cookies.
- **Une deuxième bibliothèque publique.** Quand Internet Archive n'a pas de copie utilisable, WE-CRAWL cherche dans Common Crawl, qui publie environ une fois par mois une copie datée d'une grande partie du web. Gratuit, sans compte, rien à régler. Le résultat dit de quelle bibliothèque il vient, et de quel jour.
- **Plus souvent une copie datée.** Internet Archive laisse certaines connexions sans réponse et freine ceux qui demandent trop : WE-CRAWL lui pose maintenant deux fois moins de questions, raccroche et rappelle, et la laisse tranquille une minute quand elle se tait. Une copie porte toujours sa date.
- **Il dit son nom.** Une page qui refuse la demande habituelle est redemandée une fois sous le seul nom `WECRAWL/<version>`. Certains sites laissent entrer un programme qui dit clairement ce qu'il est. Un site qui refuse encore a refusé.
- **La fiche d'un article scientifique.** Quand un article ne peut pas être lu et que personne n'en a de copie, tu reçois sa fiche publique (titre, auteurs, résumé), annoncée comme une fiche et non comme la page.
- **Une longue liste revient chercher ce qui manquait.** Un lot redemande à la fin les copies que la bibliothèque n'a pas pu prêter tout de suite (`WECRAWL_BATCH_WAIT`).
- **Lit plus de pages** : un site qui dit « plus tard » est redemandé une fois, poliment ; le texte qu'une boutique envoie sous forme de données est retrouvé ; les pages `http://` passent derrière un proxy qui n'ouvre que des tunnels.

```bash
wecrawl scrape https://example.com/article --with-me
```

## Nouveau dans la 2.1

- **Les documents se lisent comme les pages.** Word, Excel, PowerPoint et OpenDocument sortent en Markdown, avec leurs titres, leurs listes et leurs tableaux. Des PDF qui perdaient une lettre sur deux sont lus en entier.
- **Un site entier, en plusieurs fois s'il le faut.** `crawl --out` écrit chaque page dès qu'elle est lue, `--resume` continue après une coupure.
- **Ce qui a changé.** `wecrawl watch` donne les lignes ajoutées et retirées depuis la dernière visite.
- **Les données derrière la page.** Le format `network` donne le JSON que la page demande à ses serveurs.
- **Branché en une commande.** `wecrawl setup` ajoute WE-CRAWL à tes programmes d'IA, après te l'avoir montré. Un programme écrit pour l'API `/v2` courante peut appeler `wecrawl serve`.

Ce que la 2.1 ne change pas : elle lit à peu près autant de pages web que la 2.0. Un site qui refuse les robots reste refusé, un document scanné (une image) n'est pas lu, et les fichiers Office d'avant 2007 (.doc, .xls, .ppt) non plus.


## Nouveau dans la 2.0

- **Lit plus de pages.** Une page qui revient vide est relue dans le navigateur. Le navigateur attend le texte qui arrive tard, fait défiler les listes sans fin, ouvre les blocs fermés, lit les cadres, et attend une vérification « Just a moment... » qui se lève toute seule (il n'en résout jamais). Quand la page en ligne ne se lit pas du tout, tu reçois la copie datée d'une bibliothèque publique (Internet Archive, puis Common Crawl), bien signalée (`fallback: "none"` pour rester sur la page en ligne).
- **Un texte plus juste.** Le contenu principal est choisi parmi plusieurs candidats (bloc le plus dense, `<main>` / `<article>`, fil de forum, le JSON-LD de la page), et le reçu dit lequel a gagné. Les tableaux gardent leur forme, les maths sortent en TeX.
- **Des réponses à la taille d'un agent.** `max_tokens` fait tenir la réponse dans un budget de jetons, `links` choisit des liens dans le texte, des références numérotées ou aucun lien, et chaque résultat dit si la page était `ok`, maigre (`thin`), vide (`empty`), derrière une connexion ou seulement un bandeau cookies.
- **Une recherche avec des sources, toujours sans clé.** Wikipedia, Wikidata, arXiv, OpenAlex, Crossref, GitHub, npm, PyPI, Hacker News et Marginalia, choisies d'après ta question, avec les moteurs web derrière.
- **Des données structurées sans modèle d'IA.** `extract` lit l'état applicatif d'une page, ses microdonnées et les fiches d'une liste, et remplit un schéma JSON que tu lui donnes.

Le détail, et ce qui change pour qui utilise la 1.x : [CHANGELOG.md](CHANGELOG.md).

</details>

---

## Six outils

Ton agent IA reçoit six outils via MCP, et un septième dès que tu ouvres un dossier. La ligne de commande en couvre cinq.

| Outil MCP | Ce qu'il fait | Ligne de commande |
|---|---|---|
| `wecrawl_scrape` | Lit une page, dans les formats demandés. | `wecrawl scrape <url>` |
| `wecrawl_search` | Cherche des pages sur le web ; peut lire les passages qui correspondent. | `wecrawl search "<mots>" --read 3` |
| `wecrawl_map` | Liste les adresses d'un site. | `wecrawl map <url>` |
| `wecrawl_crawl` | Parcourt une section d'un site, page par page. | `wecrawl crawl <url> --max-pages 50` |
| `wecrawl_batch_scrape` | Lit plusieurs pages en un seul appel. | MCP, API HTTP et bibliothèque seulement |
| `wecrawl_scrape` avec `changes` | Dit ce qui a changé sur une page depuis la dernière visite. | `wecrawl watch <url> --every 2h` |
| `wecrawl_folder` | Lire les dossiers que tu as ouverts. Dans la liste dès que tu en ouvres un. | `wecrawl folder ask "<question>"` |
| `wecrawl_extract` | Extrait les champs que tu nommes, en JSON. | `wecrawl extract <url> --field titre=h1 --field lien=a.more@href` |

Les fichiers PDF, Word, Excel, PowerPoint (anciens et récents), OpenDocument et les livres numériques (EPUB) sont lus aussi. `wecrawl --help` liste toutes les options.

**Images et scans.** L'adresse d'une image, ou d'un PDF fait de pages scannées, donne le texte qui se trouve dans l'image. La lecture se fait sur ton ordinateur, avec [Tesseract](https://tesseract-ocr.github.io/) s'il est installé, sinon avec le lecteur de texte de Windows. La réponse dit que le texte vient d'une image : une lettre ou un chiffre peut être faux. L'écriture à la main n'est pas lue. Seulement pour une page demandée par son adresse, pas pendant le parcours d'un site.

---

## Brancher ton agent IA

WE-CRAWL marche avec toute IA qui parle MCP, la prise commune des programmes d'IA. Trouve la tienne :

| Ton IA | Comment |
|---|---|
| **Claude Desktop** | Télécharge [we-crawl.mcpb](https://github.com/wifi-x-be/WE-Crawl/releases/latest/download/we-crawl.mcpb) et ouvre-le : un clic sur Installer |
| **VS Code** (Copilot) | Cherche **WE-Crawl** dans le panneau Extensions et clique sur Installer ([dans le magasin](https://marketplace.visualstudio.com/items?itemName=wifi-x.we-crawl)). Les mises à jour arrivent toutes seules |
| **Éditeurs dérivés de VS Code** : Cursor, Windsurf, VSCodium, Kiro, Antigravity | Télécharge [we-crawl.vsix](https://github.com/wifi-x-be/WE-Crawl/releases/latest/download/we-crawl.vsix), puis panneau Extensions, menu `…`, *Installer à partir d'un VSIX* ; ou `wecrawl setup` pour Cursor, Kiro et Antigravity |
| **Gemini CLI** | `gemini extensions install https://github.com/wifi-x-be/WE-Crawl` |
| **Claude Code** | Tape `/plugin marketplace add wifi-x-be/WE-Crawl`, puis `/plugin install we-crawl@wifi-x` |
| **Kiro**, en « power » | Panneau Powers, *Add Custom Power*, *Import power from GitHub*, avec l'adresse `https://github.com/wifi-x-be/WE-Crawl/tree/main/editors/kiro` |
| **Autres éditeurs** : Visual Studio, Zed, JetBrains (Junie) | `wecrawl setup` |
| **Dans le terminal** : Claude Code, Codex, Copilot CLI, Qwen Code, opencode, Kimi Code, Cline, Devin, Warp | `wecrawl setup` |
| **Autres programmes sur ton ordinateur** : LM Studio, Goose, Jan, AnythingLLM, LibreChat, OpenCode, Roo Code, Mistral Vibe | L'entrée ci-dessous, dans leurs réglages MCP (certains l'écrivent à leur façon) |
| **Assistants en ligne** : ChatGPT, Claude sur le web, Mistral Le Chat, Perplexity, Grok, Copilot Studio, Manus, HuggingChat | Par adresse : [un serveur pour les assistants en ligne](#un-serveur-pour-les-assistants-en-ligne) |
| **Automatisation** : n8n, Zapier, Dify | Par adresse, de la même façon |
| **Ton propre code** : API d'OpenAI, Gemini, Mistral et Claude, LangChain, LlamaIndex, Langflow | MCP, ou l'[API HTTP](#api-http-locale), ou la [bibliothèque](#bibliothèque) |

Ce tableau suit ce que chaque programme dit de lui-même. Nous avons essayé les extensions dans VS Code et dans Gemini CLI, le plugin dans Claude Code et l'installation dans Cline, sous Windows ; si un autre te pose problème, [dis-le-nous](https://github.com/wifi-x-be/WE-Crawl/issues).

### L'entrée, pour tout programme MCP

```json
{
  "mcpServers": {
    "wecrawl": {
      "command": "npx",
      "args": ["-y", "github:wifi-x-be/WE-Crawl", "mcp"]
    }
  }
}
```

### Laisser WE-CRAWL l'écrire

Sans rien installer : `npx -y github:wifi-x-be/WE-Crawl setup`

```bash
wecrawl setup            # montre ce qu'il va écrire, puis demande
wecrawl setup --dry-run  # le montre, n'écrit rien
wecrawl setup --remove   # retire l'entrée
```

Il cherche seize programmes, ajoute la seule entrée `wecrawl` et laisse toutes les autres lignes du fichier comme elles étaient ; une copie de chaque fichier est gardée à côté avant. Un fichier qu'il ne peut pas lire avec certitude (avec des commentaires, par exemple) n'est pas modifié : il montre les lignes à ajouter. Pour Claude Code, il donne la commande à lancer. Dans un script, où il n'y a personne à qui demander, ajoute `--yes`.

---

## API HTTP locale

Pour des scripts et des automatisations, dans n'importe quel langage. Elle n'écoute que sur `127.0.0.1` et refuse les requêtes venant de pages web.

```bash
wecrawl serve                      # écoute sur http://127.0.0.1:3777 (--port pour changer)
```

```bash
curl http://127.0.0.1:3777/health
curl -X POST http://127.0.0.1:3777/v1/scrape \
  -H "Content-Type: application/json" \
  -d '{"url": "https://en.wikipedia.org/wiki/Web_scraping", "formats": ["outline"]}'
```

Points d'accès : `POST /v1/scrape`, `/v1/search`, `/v1/map`, `/v1/crawl`, `/v1/batch`, `/v1/extract`, et `GET /v1/tools`. Le corps est la liste des arguments de l'outil, en JSON (leurs noms sont dans `wecrawl tools`). La réponse est `{"success": true, "data": {...}, "text": "..."}`, ou `{"success": false, "error": {...}}`.

**Tu as déjà un programme écrit pour l'API `/v2` courante des outils de lecture du web ?** Branche-le sur ce serveur au lieu d'un service en ligne : les mêmes routes et les mêmes réponses, sur ta machine, sans clé ni crédits.

```bash
curl -X POST http://127.0.0.1:3777/v2/scrape \
  -H "Content-Type: application/json" \
  -d '{"url": "https://en.wikipedia.org/wiki/Web_scraping", "formats": ["markdown", "links"]}'
```

`POST /v2/scrape`, `/v2/search`, `/v2/map`, `/v2/crawl` et `/v2/batch/scrape` ; un crawl ou un lot est une tâche, qu'on lit avec `GET` et qu'on arrête avec `DELETE`. `GET /v2` en donne la liste. Ce que ce serveur ne fait pas (un résumé écrit par une IA, un proxy furtif, un webhook) est nommé dans `warning`, jamais fait autrement en silence. Pour écouter sur une autre adresse, il faut définir `WECRAWL_API_KEY` ; les clients envoient alors `Authorization: Bearer <clé>`.

---

## Un serveur pour les assistants en ligne

ChatGPT, Claude sur le web, Mistral Le Chat, Perplexity, Grok, Copilot Studio, Manus, et des outils d'automatisation comme n8n ou Zapier ne lancent pas de programme sur ta machine : ils prennent l'adresse d'un serveur MCP (souvent appelé connecteur personnalisé, dans leurs réglages ; certains le réservent aux formules payantes). Sur une machine à toi, en ligne :

```bash
wecrawl serve --public --port 8080      # MCP sur /mcp, et rien d'autre
```

Place-le derrière HTTPS, puis donne à ton assistant `https://<ton adresse>/mcp`. Les outils ne font que lire, les adresses privées sont toujours refusées, il n'y a pas de clé, et les appels sont limités. Ne le lance pas sur ton ordinateur de travail.

---

## Bibliothèque

```js
import { scrape, search, mapSite, crawlSite, extract, htmlToMarkdown } from 'wecrawl';

const page = await scrape('https://en.wikipedia.org/wiki/Web_scraping', { formats: ['markdown', 'outline'] });
console.log(page.receipt.fingerprint, page.markdown.length);
```

Le paquet s'installe depuis GitHub (`npm install github:wifi-x-be/WE-Crawl`), pas depuis le registre npm.

---

## Formats de sortie

Choisis ce que tu veux à chaque requête (`--format` en ligne de commande, une liste séparée par des virgules) :

`markdown` · `text` · `html` · `raw_html` · `links` · `images` · `metadata` · `outline` · `hidden_text` · `screenshot` · `network` · `changes`

Une capture d'écran s'enregistre avec `--screenshot <fichier>` et demande un navigateur. `network` donne les données JSON que la page demande à ses serveurs (il faut un navigateur). `changes` donne ce qui a changé depuis le dernier appel avec `changes`.

---

## Réglages

Les réglages sont des variables d'environnement. Les principales :

| Variable | Effet |
|---|---|
| `WECRAWL_BROWSER_PATH` | Utilise ce navigateur plutôt que celui trouvé automatiquement. |
| `WECRAWL_CACHE_TTL` | Durée de conservation d'une page dans le cache, en secondes (3600 par défaut). |
| `WECRAWL_HOME` | Où WE-CRAWL range ses fichiers (`~/.wecrawl` par défaut). |
| `WECRAWL_PROXY` | Fait passer tout le trafic par ce proxy HTTP. |
| `WECRAWL_PERSON_WAIT` | Combien de temps `--with-me` attend ta copie, en secondes (120 par défaut). |
| `WECRAWL_SIGN_IN_WAIT` | Combien de temps `--sign-in` attend que tu te connectes, en secondes (300 par défaut). |
| `WECRAWL_SPEAK` | Langue des questions et des fenêtres qui te sont montrées : `en`, `fr` ou `nl` (par défaut : celle de ton ordinateur). |
| `WECRAWL_BATCH_WAIT` | Quand une bibliothèque publique prête ses copies lentement, combien de temps un lot revient les chercher à la fin, en secondes (60 par défaut, 0 pour ne pas revenir). Pour une longue liste, 240 ouvre plus de pages. |
| `WECRAWL_TOR=on` | Lit une [page `.onion`](#une-page-du-dark-web) avec le programme Tor ouvert sur cet ordinateur (éteint par défaut). |
| `WECRAWL_OCR=off` | Ne pas lire le texte des images et des PDF scannés. |
| `WECRAWL_OCR_PAGES` | Nombre maximum de pages scannées lues dans un PDF (20 par défaut, jusqu'à 200). |
| `WECRAWL_LISTEN_MINUTES` | Durée maximum d'un son écrite par `--listen`, en minutes (60 par défaut, jusqu'à 300). |
| `WECRAWL_SPEECH_DIR` | Où est rangé le moteur de `wecrawl listen` (`~/.wecrawl/speech` par défaut). |
| `WECRAWL_LIVE=off` | Pas de carte animée sous les appels, dans les assistants qui savent en afficher une. |
| `WECRAWL_COUNT=off` | Ne pas participer au [compte des utilisateurs et des pages](#le-compte-des-utilisateurs-et-des-pages). |
| `WECRAWL_SEARXNG_URL` | Utilise ta propre instance SearXNG pour la recherche web. |
| `WECRAWL_ALLOWED_HOSTS` | Ne lit que ces sites, par exemple `docs.python.org, *.github.com`. |
| `WECRAWL_IGNORE_ROBOTS=1` | N'applique pas `robots.txt`, pour des pages que tu as le droit de lire. |
| `WECRAWL_ROBOTS=strict` | Applique aussi les règles générales de `robots.txt` à une page seule demandée par son adresse. |
| `WECRAWL_PUBLIC_RATE`, `WECRAWL_PUBLIC_PARALLEL` | Limites d'un serveur public : appels par minute et par client (60 par défaut), appels en même temps (4 par défaut). |
| `WECRAWL_ALLOW_PRIVATE=1` | Autorise les adresses privées et locales, sur ta propre machine. |
| `WECRAWL_API_KEY` | Clé exigée par l'API HTTP quand elle écoute au-delà de `127.0.0.1`. |

`wecrawl cache clear` vide le cache.

### Les réseaux sociaux

Deux portes, selon le réseau.

**Les réseaux ouverts : rien à faire.** Bluesky et Mastodon publient une entrée pour les programmes. WE-CRAWL y lit les profils, les messages avec leurs réponses, les hashtags et les recherches, sans compte. Ceux qui ont demandé à ne pas être montrés aux personnes sans compte sont laissés de côté, et la page dit combien.

```bash
wecrawl scrape https://bsky.app/profile/bsky.app
wecrawl search "fibre" --source social
```

**Les réseaux derrière une connexion : avec ton propre compte.** Avec `--sign-in` (ou `sign_in` pour un agent), une fenêtre s'ouvre, tu te connectes toi-même, elle se ferme, et WE-CRAWL lit la page que tu as demandée. LinkedIn, X, Facebook, Instagram, Threads, TikTok, Reddit, ou tout site avec un compte.

```bash
wecrawl connect        # une petite fenêtre : connecte les réseaux que tu veux, laisse les autres
wecrawl scrape "linkedin: ingénieur réseau Bruxelles" --sign-in
wecrawl scrape https://www.linkedin.com/company/example --sign-in --private
```

- **Ton mot de passe reste chez toi.** Tu le tapes sur le site lui-même. WE-CRAWL ne le demande jamais et ne le voit jamais.
- **Une fois suffit.** La fenêtre se ferme toute seule une fois que tu es connecté ; si elle reste ouverte, ferme-la. Tu restes ensuite connecté aussi longtemps que le site le permet : chaque site décide. `wecrawl logout linkedin` efface la session de cet ordinateur, `wecrawl logout all` les efface toutes.
- **Pour chercher, pas pour copier un réseau.** Une page à la fois, jamais un site entier ni une liste, avec une pause entre deux pages d'un même réseau : 10 secondes sur X, TikTok et Reddit, 15 sur Facebook et Threads, 20 sur LinkedIn et Instagram. Ces chiffres sont notre propre choix.
- **Ton compte, ta décision.** Les règles de ces réseaux interdisent la lecture automatique. Ils peuvent limiter ou suspendre un compte, même s'il lit peu. La fenêtre le dit avant que tu te connectes.
- **Ce que tu lis peut être privé.** Ce n'est jamais gardé dans le cache. Ne le publie pas et n'en fais pas de fichier de personnes sans en avoir le droit.

**En privé.** `--private` (ou `private`) ne laisse aucune trace sur cet ordinateur : pas de cache, pas d'archive. Avec `--sign-in`, la session est effacée dès que la page est lue. Comme avec la fenêtre privée d'un navigateur, le site, lui, te voit toujours.

## Une page du dark web

Les adresses qui finissent par `.onion` ne s'ouvrent qu'avec [Tor](https://www.torproject.org/download/). WE-CRAWL sait en lire une, si tu l'allumes :

1. Ouvre Tor Browser et laisse-le ouvert.
2. Règle `WECRAWL_TOR=on` (ou l'endroit où Tor écoute, par exemple `127.0.0.1:9050`).
3. Donne l'adresse : `wecrawl scrape http://....onion/`.

- **Une page à la fois, en texte.** Pas d'image, pas de script, pas de capture, pas de parcours du site, pas de plan.
- **Rien ne sort de Tor.** Le nom n'est pas demandé au réseau ordinaire, aucune archive n'est prévenue, rien n'est gardé dans le cache, et une page qui t'envoie hors de Tor n'est pas suivie.
- **Tu choisis l'adresse, et tu en réponds.** WE-CRAWL ne cherche pas dans le dark web et n'en liste pas les sites. C'est un lecteur, pas un moyen d'être anonyme : pour ça, utilise Tor Browser.

### Le compte des utilisateurs et des pages

On aimerait savoir si WE-CRAWL sert, et à quel point. Depuis la version 2.3, il compte deux choses : les personnes qui l'ont utilisé au moins une fois, et les pages et documents qu'il a lus.

- **Comment.** En téléchargeant un tout petit fichier dans les versions publiées de ce dépôt, où GitHub affiche combien de fois chaque fichier a été téléchargé : `first-use.txt` une fois par installation, puis `pages-<n>.txt`, où `n` est un nombre de pages arrondi (1, 2, 4, 8, etc.), une fois par jour, et quelques fois de plus un jour où beaucoup de pages sont lues. GitHub voit ce téléchargement comme n'importe quel autre, adresse IP comprise. Nous, on ne voit que les totaux.
- **Ce qui ne part jamais.** Les adresses que tu lis, tes recherches, le nom de tes fichiers, le contenu, ni aucun identifiant.
- **Pour le couper** : `WECRAWL_COUNT=off` ou `DO_NOT_TRACK=1`. Il est déjà coupé dans les tests automatiques (`CI`) et quand `WECRAWL_ALLOWED_HOSTS` est réglé.

Le code tient dans un petit fichier : [`src/counter.js`](src/counter.js).

---

## Soutenir

WE-CRAWL est gratuit, et il reste gratuit et complet, que quelqu'un donne ou non.

**Pourquoi les dons comptent pour nous.** WIFI·X fait cet outil sans publicité, sans version payante et sans vendre de données. Rien d'autre ne le paie. Un lecteur du web n'est jamais fini : les sites changent, et ce qui marchait le mois dernier est à réparer. Ton don paie ce travail :

- le garder fiable, avec chaque version testée avant de sortir ;
- lui apprendre à lire ce qu'il ne sait pas encore lire ;
- faire d'autres bons outils, gratuits pour tout le monde eux aussi.

[Laisser un don avec PayPal](https://www.paypal.com/donate/?hosted_button_id=MFCNS3XNCWWT8) : le montant que tu veux, une fois, chaque mois ou chaque année. Pas les moyens ? Une étoile, un bug signalé ou un mot à un collègue aide aussi. Merci.

Questions et bugs : [issues GitHub](https://github.com/wifi-x-be/WE-Crawl/issues). Failles de sécurité : voir [SECURITY.md](SECURITY.md). Vie privée : [PRIVACY.md](PRIVACY.md). Contribuer : [CONTRIBUTING.md](CONTRIBUTING.md). Historique des versions : [CHANGELOG.md](CHANGELOG.md).

---

## Un outil de la famille WIFI·X

Le premier d'une famille de petits outils locaux de WIFI·X — [wifi-x.be](https://wifi-x.be). Même idée à chaque fois : ça tourne chez toi, et ça montre sa preuve.

---

<div align="center">

**Fabriqué en Belgique par WIFI·X** &nbsp;·&nbsp; [wifi-x.be](https://wifi-x.be)

Sous licence [GNU AGPL v3](LICENSE) (AGPL-3.0-only). Libre d'utilisation, d'étude, de modification et de partage, tant que tes modifications restent ouvertes sous la même licence. Pour utiliser WE-CRAWL dans un produit ou un service fermé sans publier tes modifications, une licence commerciale est disponible auprès de WIFI·X : voir [COMMERCIAL.md](COMMERCIAL.md). Le nom et le logo **WIFI·X** ne sont pas couverts par la licence.

Copyright (C) 2026 WIFI-X

**we care, we manage**

</div>
