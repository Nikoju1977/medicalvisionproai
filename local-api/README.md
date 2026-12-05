# Niko API Medical · démonstration locale

**Niko studio design.** Adaptateur avec deux routes compatibles OpenAI `GET /v1/models` et
`POST /v1/chat/completions`, limité **au test géométrique intégré**. Ce n’est ni
un modèle médical ni un outil de diagnostic. Ne pas utiliser d’images ou de données patient.

## Essai gratuit sur le même ordinateur

Avec Node 22+ et Python 3, depuis la racine du dépôt :

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run build
export MEDI_API_TOKEN="$(node -e 'process.stdout.write(require("node:crypto").randomBytes(24).toString("base64url"))')"
node local-api/server.mjs
```

Dans un autre terminal :

```sh
python3 -m http.server 8080 --bind 127.0.0.1 --directory dist
```

1. Ouvrir `http://localhost:8080` sur cet ordinateur, puis **Configurer l’IA**.
2. Choisir le fournisseur **MedGemma / endpoint privé**. Saisir URL `http://127.0.0.1:8791/v1`, modèle `niko-medivision-demo` et votre jeton local.
3. Appuyer sur **Tester**. Le carré de 64 × 64 pixels est généré par MediVision. Deux méthodes déterministes (contour et projection) délimitent le carré, puis un arbitre compare leurs résultats. En cas d’écart ou de lecture manquante, il s’abstient. La trace contient uniquement les coordonnées de la mire et le résultat des contrôles. Ce ne sont pas deux modèles IA indépendants. Par défaut, le serveur n’appelle aucun fournisseur. Il n’est pas utile d’enregistrer ce jeton dans le navigateur pour ce test.

L’API écoute seulement sur `127.0.0.1`, sans exposition Vercel ni accès distant
depuis le téléphone. Elle n’écrit ni image ni journal des requêtes. Le mode
par défaut ne contacte aucun fournisseur. La construction de MediVision et
ses éventuels fichiers externes ne relèvent pas de cette garantie réseau.
Ne pas mettre de jeton dans une capture, un dépôt ou une discussion.

## Brancher un vrai moteur local, pour le même essai synthétique

Un moteur compatible (par exemple [vLLM](https://docs.vllm.ai/en/latest/features/multimodal_inputs/))
doit être installé, exécuté et exposer une route `chat/completions` sur
**127.0.0.1:8081**. Le moteur, les poids et leur licence ne sont pas inclus.
Définir `MEDI_LOCAL_MODEL` avec l’identifiant réellement servi avant de lancer
l’API ; `MEDI_LOCAL_MODEL_TOKEN` est optionnel si le moteur lui-même le demande.
Dans MediVision, saisir le même identifiant et garder l’URL/jeton de l’adaptateur.
Le serveur reconstruit sa propre image synthétique avant de l’envoyer au moteur,
ne transmet pas les octets reçus et échoue explicitement si le moteur est indisponible.
Le mode moteur est testé avec une doublure locale ; aucun modèle médical réel
ni autonomie distante ne sont validés ici.

## Vérification et suite

`node --test local-api/server.test.mjs`

Cette base teste la connexion, pas l’interprétation médicale. Avant toute comparaison,
fixer une seule tâche, des cas indépendants dont les droits sont vérifiés et une référence
évaluée par des spécialistes. Mesurer erreurs, abstentions, latence et coût séparément.
Ne pas modifier cette base pour des patients réels sans cadre de validation, confidentialité
et gouvernance approprié.
