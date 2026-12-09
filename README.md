# Lirr

Lecteur de livres numériques (EPUB, MOBI, AZW3, FB2, CBZ) pour Android, iPad et PC,
installable comme application depuis le navigateur.

- Rendu des livres : [foliate-js](https://github.com/johnfactotum/foliate-js) (MIT), dans `src/foliate/`
- Interface : Preact + Vite + TypeScript
- Données : stockées dans le navigateur (IndexedDB), pour lire hors ligne
- Synchronisation entre appareils (livres, positions, surlignages, notes, signets) via un serveur maison : voir [`server/`](server/README.md)
- Fiche de chaque livre sur le serveur (ISBN, sujets, éditeur, couverture) : la famille voit les couvertures des livres qu'elle n'a pas téléchargés
- Écoute : le serveur génère l'audio des livres avec la voix Phonon de Gradium (locale) ; l'appli lit, surligne la phrase en cours et tourne les pages

## Développement

```
npm install
npm run dev     # serveur de développement
npm run build   # version de production dans dist/
npm test        # tests (fusion entre appareils, serveur de synchro, génération audio)
```

Chaque envoi sur `main` publie automatiquement l'appli sur GitHub Pages.
