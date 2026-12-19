# Météo croisée

PWA météo qui compare plusieurs modèles (Météo-France AROME et ARPEGE, ECMWF, DWD ICON,
NOAA GFS, UK Met Office, MET Norway) et en tire un consensus avec un indice de fiabilité.

- **Prévisions** : maintenant, 24 h et 7 jours, avec le détail par source.
- **Pluie 1 h** : grille au quart d'heure par modèle et radar animé (RainViewer).
- **Vent** : vitesse, rafales, direction et échelle de Beaufort.
- **Villes** : vos lieux favoris.
- **Mer** (lieux côtiers) : vagues, houle, température de l'eau, conseil de sortie
  (drapeaux vert à rouge) et bulletin côte officiel de Météo-France.

## Mise en ligne sur GitHub Pages

1. Créez un dépôt vide sur GitHub (par exemple `meteo-croisee`).
2. Envoyez ce dossier :
   ```bash
   git remote add origin https://github.com/<votre-compte>/meteo-croisee.git
   git push -u origin main
   ```
3. Dans le dépôt : **Settings → Pages → Source : Deploy from a branch → `main` / `/ (root)`**.
4. Dans **Settings → Actions → General → Workflow permissions**, choisissez
   **Read and write permissions** (le relais doit pouvoir publier `bulletins.json`).
5. Onglet **Actions → Bulletins marine → Run workflow** pour créer le premier `bulletins.json`.
   Il se met ensuite à jour toutes les heures.

L'appli est alors disponible à `https://<votre-compte>.github.io/meteo-croisee/`.
Ouvrez-la sur votre téléphone puis « Ajouter à l'écran d'accueil ».

## Relais des bulletins marine

`relais/bulletins_marine.py` récupère le bulletin côte (jour et 3 jours), et les avis BMS
des 9 zones de métropole, via l'interface interne de meteofrance.com. Ce n'est pas une API
publique : si elle change, l'appli affiche « texte indisponible » et garde le lien vers la
page officielle. Le conseil de sortie est indicatif et ne remplace pas le bulletin officiel.

## Mettre à jour l'appli

À chaque modification de `app.js` ou `style.css`, augmentez le numéro de version (`?v=…`)
dans `index.html` et dans `sw.js` (avec `VERSION`), sinon les navigateurs peuvent garder
l'ancienne version jusqu'à 10 minutes, ou mélanger l'ancienne et la nouvelle.

## Test en local

```bash
perl serve.pl
```

puis ouvrez http://localhost:8792/
