# Serveur de synchronisation

Synchronise entre les appareils : livres (fichiers compris), positions de lecture,
surlignages, notes, signets. Node.js seul, sans dépendance.

- Données : `data/state.json` (écrit de façon atomique) et `data/files/` (un fichier par livre)
- Accès : clé secrète (`SYNC_SECRET`), à saisir une fois dans l'appli sur chaque appareil
- Écoute uniquement sur `127.0.0.1:8090` : l'accès extérieur passe par Cloudflare Tunnel

## Installation

```
cd /srv/apps && git clone https://github.com/arnauddepino/Liseuse.git liseuse
cd liseuse/server && mkdir -p data
echo "SYNC_SECRET=$(openssl rand -hex 16)" > .env && chmod 600 .env
docker compose up -d --build
```

## Mise à jour

```
cd /srv/apps/liseuse && git pull && cd server && docker compose up -d --build
```
