# Liseuse

Lecteur de livres numériques (EPUB, MOBI, AZW3, FB2, CBZ) pour Android, iPad et PC,
installable comme application depuis le navigateur.

- Rendu des livres : [foliate-js](https://github.com/johnfactotum/foliate-js) (MIT), dans `src/foliate/`
- Interface : Preact + Vite + TypeScript
- Données : stockées dans le navigateur (IndexedDB) ; synchronisation Google Drive à venir

## Développement

```
npm install
npm run dev     # serveur de développement
npm run build   # version de production dans dist/
```

Chaque envoi sur `main` publie automatiquement l'appli sur GitHub Pages.
