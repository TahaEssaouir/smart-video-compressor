# Installer Smart Video Compressor avec Docker

## 1. Installer Docker Desktop

Installez [Docker Desktop](https://www.docker.com/products/docker-desktop/), lancez-le une fois et acceptez ses conditions. Sous Windows, Docker Desktop peut demander d'activer WSL 2 et de redémarrer l'ordinateur.

Prévoyez environ 3 Go pour les images, plus environ deux fois la taille de la plus grosse vidéo pour les fichiers temporaires.

## 2. Récupérer le projet

```bash
git clone https://github.com/TahaEssaouir/smart-video-compressor.git
```

Sans Git : sur la page GitHub, cliquez sur **Code → Download ZIP**, puis décompressez l'archive.

## 3. Lancer

| Système | Lancer | Arrêter |
|---|---|---|
| Windows | double-clic sur `start-docker.bat` | double-clic sur `stop-docker.bat` |
| macOS / Linux | `bash start-docker.sh` | `bash stop-docker.sh` |

Le premier lancement télécharge et construit les images : comptez plusieurs minutes et une connexion Internet. Les suivants sont rapides. L'interface s'ouvre sur http://localhost:3000.

L'application n'est accessible que depuis cet ordinateur. Fermer la fenêtre du script n'arrête pas l'application : utilisez le script d'arrêt.

## 4. Réglages

Au premier lancement, un fichier `.env` est créé à la racine. Modifiez-le, puis relancez le script de démarrage.

- `SVC_HOST_STORAGE` : dossier des fichiers temporaires. Sous Windows, c'est par défaut `%LOCALAPPDATA%\SmartVideoCompressor\storage`, hors de OneDrive. Pour utiliser un autre disque : `SVC_HOST_STORAGE=D:/VideoTemp`. L'application n'écrit que dans un sous-dossier `smart-video-compressor`.
- `SVC_WEB_PORT` et `SVC_API_PORT` : à changer si les ports 3000 ou 8000 sont déjà utilisés.
- `SVC_ACCESS_CODE` : code d'accès facultatif.

## 5. À savoir

- L'encodage se fait sur le processeur (x265, SVT-AV1, x264). L'encodage matériel de la carte graphique n'est pas activé dans Docker. Pour aller plus vite, choisissez la vitesse « Rapide ».
- Après un arrêt, les sessions en cours sont perdues et leurs fichiers sont effacés au lancement suivant. Téléchargez le résultat avant d'arrêter.
- Les fichiers temporaires sont aussi supprimés automatiquement après téléchargement ou expiration.

## 6. Mettre à jour

```bash
git pull
```

Puis relancez le script de démarrage.

## 7. En cas de problème

```bash
docker compose logs --tail 100
```

- **Port déjà utilisé** : changez `SVC_WEB_PORT` ou `SVC_API_PORT` dans `.env`.
- **Espace insuffisant** : déplacez `SVC_HOST_STORAGE` vers un disque plus grand.
- **Docker ne démarre pas sous Windows** : vérifiez que la virtualisation est activée dans le BIOS et que WSL 2 est installé (`wsl --install`).

## 8. Désinstaller

```bash
docker compose down --rmi local
```

Supprimez ensuite le dossier du projet et le dossier de stockage temporaire.
