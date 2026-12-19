# Météo croisée

PWA météo qui compare plusieurs modèles (Météo-France AROME et ARPEGE, ECMWF, DWD ICON,
NOAA GFS, UK Met Office, MET Norway) et en tire une moyenne avec un indice de fiabilité.

**Adresse : https://romg13.github.io/meteo/**

- **Prévisions** : maintenant, 24 h et 7 jours, avec pluie et vent ; le détail par source est replié.
- **Pluie 1 h** : grille au quart d'heure par modèle et carte animée de la pluie prévue dans l'heure.
- **Mer** (lieux côtiers) : avis de sortie en mer heure par heure et sur 7 jours (drapeaux vert
  à rouge), vagues, houle, température de l'eau et bulletin côte officiel de Météo-France.
- **Allergies** : indice pollen officiel (Atmo France), cyprès (AtmoSud), estimation du platane.
- **Neige** : principales stations des Alpes du Nord, Alpes du Sud et Pyrénées : neige en bas et en haut des pistes,
  remontées ouvertes, dates de saison (Skiinfo), enneigement et risque d'avalanche par massif (Météo-France),
  prévision d'ouverture des remontées sur 4 jours d'après le vent et la neige au sommet (Open-Meteo).
  « Près de moi » : classement des stations ouvertes autour d'une ville (neige, remontées, météo du jour).
- **Villes** : vos lieux favoris.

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

## Relais neige

`relais/neige.py` (tâche **Neige stations**, toutes les 3 h en journée) relève les pages Skiinfo des stations
et les bulletins neige et avalanches de Météo-France, puis publie `neige.json`. La liste des stations est en tête du script.

## Relais des bulletins marine

`relais/bulletins_marine.py` récupère le bulletin côte (jour et 3 jours), et les avis BMS
des 9 zones de métropole, via l'interface interne de meteofrance.com. Ce n'est pas une API
publique : si elle change, l'appli affiche « texte indisponible » et garde le lien vers la
page officielle. Le conseil de sortie est indicatif et ne remplace pas le bulletin officiel.

## Mettre à jour l'appli

À chaque modification de `app.js` ou `style.css`, augmentez le numéro de version (`?v=…`)
dans `index.html` et dans `sw.js` (avec `VERSION`), ainsi que `APP_VERSION` dans `app.js`, sinon les navigateurs peuvent garder
l'ancienne version jusqu'à 10 minutes, ou mélanger l'ancienne et la nouvelle.

## Test en local

```bash
perl serve.pl
```

puis ouvrez http://localhost:8792/
