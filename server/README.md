# Serveur de Lirr

Deux conteneurs :

- **sync** (Node.js, sans dépendance) : synchronise entre les appareils les livres (fichiers compris),
  positions de lecture, surlignages, notes et signets, et sert l'audio généré.
- **audio** (Python) : génère l'audio des livres avec la voix Phonon de Gradium, en local, sur le
  processeur. Un fichier par chapitre (AAC) et le minutage de chaque phrase.

Au démarrage, le générateur prépare aussi un extrait de deux phrases par voix (`data/previews/`),
que l'appli fait écouter avant de choisir la voix d'un livre.

Données : `data/state.json` (écrit de façon atomique), `data/files/` (un fichier par livre),
`data/audio/<livre>/<voix>/` (audio). Modèle de voix : `models/`.

Accès : clé secrète (`SYNC_SECRET`), à saisir une fois dans l'appli sur chaque appareil.
Le serveur n'écoute que sur `127.0.0.1:8090` : l'accès extérieur passe par Cloudflare Tunnel.

## Installation

```
cd /srv/apps && git clone https://github.com/arnauddepino/Liseuse.git liseuse
cd liseuse/server && mkdir -p data models
echo "SYNC_SECRET=$(openssl rand -hex 16)" > .env && chmod 600 .env
docker compose up -d --build
```

Le modèle Phonon français (`gradium/phonon-40m-fr`) est en accès restreint : accepter ses conditions
sur Hugging Face, puis ajouter une fois `HF_TOKEN=hf_...` (jeton en lecture seule) dans `.env`.
Une fois le modèle téléchargé dans `models/`, le jeton peut être retiré. Licence du modèle :
CC BY-NC 4.0 (usage personnel).

## Mise à jour

```
cd /srv/apps/liseuse && git pull && cd server && docker compose up -d --build
```
