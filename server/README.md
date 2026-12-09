# Serveur de Lirr

Deux conteneurs :

- **sync** (Node.js, sans dépendance) : synchronise entre les appareils les livres (fichiers compris),
  positions de lecture, surlignages, notes et signets, et sert l'audio généré.
- **audio** (Python) : génère l'audio des livres avec la voix Phonon de Gradium, en local, sur le
  processeur. Un fichier par chapitre (AAC) et le minutage de chaque phrase.

Au démarrage, le générateur prépare aussi un extrait de deux phrases par voix (`data/previews/`),
que l'appli fait écouter avant de choisir la voix d'un livre.

Données (écrites de façon atomique) :
- `data/users.json` : membres de la famille (nom et empreinte de leur clé, jamais la clé elle-même) ;
- `data/users/<personne>/state.json` : bibliothèque personnelle (position, terminé, notes, signets) ;
- `data/catalog.json` : livres du serveur, avec la personne qui les a ajoutés et leur partage ;
- `data/files/` (un fichier par livre), `data/audio/<livre>/<voix>/` (audio, commun à tous) ;
- `data/covers/` (une couverture par livre), `data/originals/` (PDF d'origine des livres convertis à l'import, servi par plages d'octets : `GET`/`PUT /api/originals/<livre>`). La fiche de chaque livre (ISBN, sujets, éditeur, langue, date, série,
  résumé) est dans `catalog.json`.

Fiche et couverture sont envoyées une fois par livre, par un appareil qui a le fichier (y compris pour les
livres ajoutés avant la v0.6, au fil des synchronisations). La famille voit ainsi la couverture des livres
qu'elle n'a pas téléchargés. Routes : `GET`/`PUT /api/meta/<livre>` (fiche complète, résumé compris ; le
catalogue de `/api/sync` donne la fiche sans le résumé) et `GET`/`PUT /api/covers/<livre>`.
Modèle de voix : `models/`.

Accès : la clé `SYNC_SECRET` est celle de l'administrateur (nom affiché : `ADMIN_NAME`, Arnaud par
défaut). Depuis l'appli (Synchro > Famille), l'administrateur crée un lien de connexion par personne,
le renouvelle ou coupe l'accès. Les données d'une version antérieure deviennent automatiquement celles
de l'administrateur, et ses livres sont partagés avec la famille (`state.json.avant-famille` est gardé).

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
