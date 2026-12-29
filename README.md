# Smart Video Compressor

Application web de compression vidéo pensée pour les rushes de podcast volumineux (caméras Canon, 30 à 45 min, 40 Go et plus).
Elle réduit fortement la taille des fichiers **sans toucher à la résolution, à la cadence, à la profondeur de couleur, au sous-échantillonnage chromatique ni au HDR**, puis **mesure** la qualité obtenue (VMAF, SSIM) au lieu de la supposer.

- Frontend : Next.js 16 (App Router), TypeScript, Tailwind CSS 4, shadcn/ui (Base UI), Lucide, Framer Motion
- Backend : Python 3.12, FastAPI, FFmpeg / FFprobe, WebSocket
- Aucune base de données : tout l'état est en mémoire, les fichiers vivent temporairement sur disque.

---

## 1. Prérequis

| Outil | Version testée | Remarque |
|---|---|---|
| Python | 3.12 | |
| Node.js | 22.19 | |
| FFmpeg + FFprobe | 9.0.2 (build « full » gyan.dev) | doit inclure `libx265`, `libsvtav1`, `libx264`, `libvmaf` |

Vérification rapide :

```powershell
ffmpeg -hide_banner -encoders | Select-String "libx265|libsvtav1|libx264|qsv|nvenc|amf"
ffmpeg -hide_banner -filters  | Select-String "libvmaf|ssim"
```

Sous Windows, la build **full** de [gyan.dev](https://www.gyan.dev/ffmpeg/builds/) contient tout le nécessaire. Sous Linux, utilisez une build statique (par exemple [BtbN](https://github.com/BtbN/FFmpeg-Builds)) : le paquet Debian/Ubuntu n'inclut pas `libvmaf`.

## 2. Installation

### Backend

```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\python -m pip install -r requirements.txt
```

### Frontend

```powershell
cd frontend
npm install
copy .env.example .env.local   # optionnel, l'URL par défaut est http://localhost:8000
```

> **Réseau d'entreprise / antivirus qui intercepte HTTPS** : si `pip` ou `npm` échouent avec `CERTIFICATE_VERIFY_FAILED` / `unable to get local issuer certificate`, utilisez le magasin de certificats Windows au lieu de désactiver la vérification :
> `python -m pip install --use-feature=truststore -r requirements.txt` et `$env:NODE_OPTIONS="--use-system-ca"; npm install`.

## 3. Lancement

Deux terminaux :

```powershell
# 1) API — http://localhost:8000 (documentation interactive : /docs)
cd backend
.\.venv\Scripts\python -m uvicorn app.main:app --host 127.0.0.1 --port 8000

# 2) Interface — http://localhost:3000
cd frontend
npm run dev          # ou : npm run build ; npm start
```

Au démarrage, le backend vide les dossiers `storage/` (aucun état ne survit à un redémarrage : ce sont des orphelins), puis détecte les encodeurs disponibles. Les encodeurs matériels sont **testés réellement** par un court encodage : un encodeur listé par FFmpeg mais sans pilote ou sans carte compatible n'est pas proposé.

### Docker (installation la plus simple)

Seul [Docker Desktop](https://www.docker.com/products/docker-desktop/) est nécessaire : Python, Node.js et FFmpeg sont inclus dans les images. Voir le guide pas à pas dans [`DOCKER.md`](DOCKER.md).

- Windows : double-cliquez sur `start-docker.bat`, puis `stop-docker.bat` pour arrêter.
- macOS / Linux : `bash start-docker.sh`, puis `bash stop-docker.sh`.
- Manuellement : `docker compose up -d --build --wait`, puis `docker compose down`.

L'image backend embarque une build FFmpeg statique avec x265, SVT-AV1, x264 et libvmaf (amd64 et arm64). Les ports et le dossier de stockage se règlent dans `.env` (modèle : `.env.example`). L'accélération matérielle n'est pas activée dans le conteneur.

### Déploiement public gratuit (Vercel + Oracle Cloud Always Free)

| Partie | Hébergeur | Coût |
|---|---|---|
| Interface Next.js | Vercel, offre Hobby | 0 € |
| API FastAPI + FFmpeg | VM Oracle Cloud *Always Free* Ampere A1 (4 cœurs ARM, 24 Go de RAM, jusqu'à 200 Go de disque) | 0 € |
| HTTPS de l'API | Caddy + Let's Encrypt, nom d'hôte `<ip>.sslip.io` | 0 € |

Pourquoi pas Hugging Face Spaces : depuis juillet 2026, les Spaces Docker et Gradio sur CPU exigent un abonnement PRO, et le CPU gratuit (2 vCPU, 50 Go de disque effacé à chaque redémarrage) ne peut de toute façon pas traiter des fichiers de 40 Go.

**Code d'accès.** Un serveur public sans protection permettrait à n'importe qui d'y envoyer des fichiers et d'occuper le processeur. Quand `SVC_ACCESS_CODE` est défini, chaque appel à l'API doit le fournir (en-tête `X-Access-Code`, ou paramètre `?code=` pour le WebSocket, le téléchargement et les captures). L'interface le demande une fois puis le garde dans le navigateur. `setup.sh` en génère un aléatoire.

**API (Oracle Cloud)** :

1. Créez un compte [Oracle Cloud Free Tier](https://www.oracle.com/cloud/free/) (une carte bancaire est demandée pour vérifier l'identité ; rien n'est facturé tant que vous restez sur les ressources *Always Free*).
2. Créez une instance **VM.Standard.A1.Flex** (Ubuntu 24.04, 4 OCPU, 24 Go) avec un **volume de démarrage de 200 Go**, une IP publique et votre clé SSH.
3. Dans le réseau virtuel (VCN) → *Security List*, ajoutez deux règles entrantes TCP **80** et **443** depuis `0.0.0.0/0`.
4. En SSH sur la VM :

   ```bash
   git clone https://github.com/TahaEssaouir/smart-video-compressor.git
   bash smart-video-compressor/deploy/oracle/setup.sh https://smart-video-compressor-kohl.vercel.app
   ```

   Le script installe Docker, ouvre les ports dans le pare-feu de la VM, génère `deploy/oracle/.env` (domaine, origine autorisée, code d'accès), construit l'image (FFmpeg arm64 avec x265, SVT-AV1, x264, libvmaf) et démarre Caddy, qui obtient le certificat HTTPS. Il affiche l'adresse finale (par exemple `https://152-70-1-2.sslip.io`) et le code d'accès.

**Interface (Vercel)** — projet Vercel avec `frontend` comme *Root Directory*. Renseignez l'adresse de l'API puis redéployez :

```bash
cd frontend
vercel env add NEXT_PUBLIC_API_URL production   # https://…sslip.io
vercel deploy --prod
```

Limites à connaître : pas d'encodeur matériel sur ces VM (x265 logiciel sur 4 cœurs ARM : une heure de 4K peut prendre plusieurs heures, le profil Balanced et AV1/SVT sont plus rapides) ; l'envoi d'un fichier de 40 Go dépend de votre débit montant ; Oracle peut récupérer une instance *Always Free* restée presque inactive pendant 7 jours.

## 4. Utilisation

1. **Import** — déposez une ou plusieurs vidéos (ou « Sélectionner des vidéos »). Deux envois avancent en parallèle, par fragments de 32 Mo écrits directement sur disque. En cas de coupure, l'envoi reprend automatiquement ; si vous resélectionnez le même fichier après un rechargement, il reprend là où il s'était arrêté. Cliquez sur une vidéo de la liste pour afficher son analyse, ses réglages ou son résultat. « Appliquer aux autres » copie les réglages courants, et « Tout compresser » place toutes les vidéos prêtes en file d'attente, traitées dans l'ordre. La liste reste en mémoire côté serveur : aucune base de données.
2. **Analyse** — FFprobe extrait résolution, durée, cadence, codec, débit, format de pixel, profondeur de couleur, sous-échantillonnage, colorimétrie / HDR et pistes audio. Les sources Canon sont signalées (métadonnées, nommage `MVI_xxxx`, `A001C002…`, conteneur MXF XF-AVC).
3. **Profil** — trois profils, un recommandé selon la source :

   | Profil | Codec par défaut | Point de départ | Preset |
   |---|---|---|---|
   | Quality First | H.265 (x265) | CRF 18, `aq-mode=3`, SAO désactivé | slow |
   | Balanced | H.265 (x265) | CRF 21 (22 en 4K) | medium |
   | Maximum Compression | AV1 (SVT-AV1) si la source est en 4:2:0, sinon H.265 | CRF 35 (AV1) / 24–25 (HEVC) | slow |

   Le CRF est adapté : +1 en 4K (Balanced / Maximum), −1 en 720p et moins, −2 si la source est déjà très compressée. Les options avancées permettent de choisir le codec (H.265, AV1, H.264), la vitesse, l'encodeur matériel, un CRF manuel, le mode « compatibilité 4:2:0 », l'audio (copie ou AAC) et le type de vérification. Le **plan d'encodage** affiché est calculé par le backend et montre la commande FFmpeg exacte.
4. **Compression** — progression réelle lue sur la sortie `-progress` de FFmpeg et diffusée en WebSocket (repli automatique sur des requêtes si la connexion tombe) : pourcentage, timecode, temps écoulé et restant, vitesse, taille produite. « Annuler » arrête FFmpeg et supprime le fichier partiel ; l'original reste disponible.
5. **Vérification** — lecture du fichier produit, durée, résolution, cadence, format de pixel, transfert HDR, pistes audio, décodage de contrôle au début, au milieu et à la fin ; puis VMAF + SSIM contre l'original et captures PNG sans perte pour la comparaison visuelle. Si une vérification critique échoue, le résultat est supprimé et l'original conservé.
6. **Résultats** — tailles, espace libéré, réduction, codec, résolution, durées, score de qualité, comparateur avant / après (avec affichage 100 %), bouton **Télécharger la vidéo**, et **Recompresser avec un autre profil** sans réimporter.

## 5. Ce qui est préservé, et comment

- **Résolution et cadence** : aucun filtre de mise à l'échelle ; `-fps_mode passthrough` conserve les horodatages d'origine (y compris en cadence variable).
- **Profondeur de couleur et chroma** : le format de pixel de sortie reprend celui de la source (`yuv422p10le` → HEVC Main 4:2:2 10). Quand un encodeur ne le permet pas (SVT-AV1 et encodeurs matériels limités au 4:2:0, x264 limité à 10 bits), la conversion est **annoncée** dans le plan avant l'encodage.
- **Colorimétrie / HDR** : primaires, transfert, matrice et plage sont recopiés. HLG est conservé tel quel ; pour PQ, x265 reçoit `hdr10=1` et FFmpeg transmet les métadonnées de mastering présentes dans les images.
- **Audio** : copié bit à bit par défaut. Si la source est en PCM (fréquent sur Canon), le conteneur de sortie devient MOV (ou MKV pour AV1) car le MP4 gère mal le PCM.
- **Métadonnées** : `-map_metadata 0` (date de création, etc.).
- **Canon RAW (.CRM)** : refusé avant l'envoi, avec explication — FFmpeg ne sait pas décoder le Cinema RAW Light ; il faut d'abord l'exporter (Canon RAW Development, DaVinci Resolve).
- Canon Log n'est pas identifiable dans les métadonnées : il est conservé tel quel (aucune conversion), comme tout profil gamma.

### Sur la qualité « identique »

L'application ne l'affirme jamais. Elle affiche un **VMAF** (modèle 4K pour les sources UHD) et un **SSIM**, calculés par défaut sur trois segments de 8 s répartis dans la vidéo (ou sur la vidéo entière en mode « Intégrale », beaucoup plus long). Repères : VMAF ≥ 95 avec un minimum ≥ 90 → différence très rarement perceptible ; 93–95 → difficilement perceptible ; < 88 → perte probablement visible. Les captures sans perte permettent la vérification visuelle, indispensable pour les aplats sombres et la peau.

## 6. Performances — à lire avant de lancer 45 minutes de 4K

x265 en logiciel est la meilleure option pour la qualité à taille égale, mais il est **lent sur un ordinateur portable**. Ordres de grandeur mesurés sur un Core i7-1185G7 (4 cœurs) avec des sources de test bruitées (cas défavorable) :

| Source | Réglage | Vitesse |
|---|---|---|
| 1080p25 4:2:2 10-bit ALL-I 150 Mb/s | x265 medium CRF 21 | ≈ 0,06× temps réel |
| 1080p25 4:2:0 | x265 fast CRF 21 | ≈ 0,3× temps réel |
| 1080p25 4:2:2 10-bit (→ 4:2:0 10-bit) | Intel QSV HEVC | ≈ 1,2× temps réel |

Une image 4K compte quatre fois plus de pixels : sur cette machine, un podcast 4K de 45 min en x265 medium peut demander plusieurs heures. Leviers : vitesse « Rapide », encodeur matériel (beaucoup plus rapide, un peu moins efficace — le VMAF le montre), ou une machine avec plus de cœurs. Le serveur reste réactif pendant ce temps : FFmpeg tourne dans un processus séparé, en priorité réduite, et `SVC_MAX_CONCURRENT_JOBS` (1 par défaut) limite les compressions simultanées (les suivantes attendent en file).

Espace disque : prévoir la taille de la source plus environ 25 % pour la sortie. Le backend refuse un import qui ne tient pas sur le disque, vérifie l'espace avant l'encodage, et interrompt proprement l'encodage si l'espace libre passe sous la marge de sécurité (2 Go par défaut).

## 7. Gestion des fichiers

```
backend/storage/
├── uploads/     originaux (.part pendant l'envoi, renommé à la fin)
├── processing/  encodage en cours, captures de comparaison, journaux VMAF
└── exports/     résultats validés, prêts au téléchargement
```

- Le résultat est **déplacé** (renommage, pas de copie) de `processing/` vers `exports/` après validation.
- L'original n'est jamais supprimé avant la validation ; il reste disponible pour essayer un autre profil.
- Lancer une nouvelle compression remplace l'export précédent de la même vidéo.
- Après un téléchargement complet, l'export est supprimé au bout de 30 min.
- Une session inactive depuis 6 h est entièrement supprimée (jamais pendant une compression).
- « Nouvelle vidéo » et `DELETE /api/videos/{id}` suppriment immédiatement tous les fichiers de la session.

## 8. API

| Méthode | Route | Rôle |
|---|---|---|
| POST | `/api/videos/upload` | Ouvre un import (`{filename, size}`) → identifiant et taille des fragments |
| PUT | `/api/videos/{id}/chunks?offset=N` | Envoie un fragment (corps binaire brut) ; 409 + position serveur en cas de décalage |
| GET | `/api/videos/{id}/upload` | Position actuelle (reprise) |
| POST | `/api/videos/{id}/complete` | Finalise l'import et lance l'analyse |
| GET | `/api/videos/{id}/analyze` | Analyse FFprobe + profils recommandés |
| DELETE | `/api/videos/{id}` | Supprime la session et ses fichiers |
| POST | `/api/compression/preview` | Plan d'encodage exact (sans l'exécuter) |
| POST | `/api/compression/start` | Démarre la compression |
| GET | `/api/compression/{id}/status` | État de la compression |
| WS | `/ws/compression/{id}` | Progression en temps réel |
| POST | `/api/compression/{id}/cancel` | Annule proprement |
| GET | `/api/compression/{id}/download` | Télécharge le résultat |
| GET | `/api/compression/{id}/frames/{n}/{original\|compressed}` | Captures de comparaison |
| GET | `/api/system` | Version FFmpeg, encodeurs, VMAF, espace libre |

L'import est découpé en trois appels (ouverture, fragments, finalisation) pour gérer 40 Go et plus sans jamais charger le fichier en mémoire et pouvoir reprendre après une coupure.

## 9. Configuration (variables d'environnement du backend)

| Variable | Défaut | Rôle |
|---|---|---|
| `SVC_STORAGE_DIR` | `backend/storage` | Racine de stockage (mettre sur un SSD) |
| `SVC_MAX_CONCURRENT_JOBS` | `1` | Compressions simultanées |
| `SVC_CHUNK_SIZE` | 32 Mio | Taille des fragments d'import |
| `SVC_SESSION_TTL` | `21600` (6 h) | Inactivité avant suppression d'une session |
| `SVC_EXPORT_TTL_AFTER_DOWNLOAD` | `1800` | Délai avant suppression d'un export téléchargé |
| `SVC_CLEANUP_INTERVAL` | `300` | Période du nettoyage automatique |
| `SVC_DISK_MARGIN` | 2 Gio | Espace libre minimal préservé |
| `SVC_CORS_ORIGINS` | `http://localhost:3000,http://127.0.0.1:3000` | Origines autorisées (ajoutez l'IP du poste pour un accès réseau) |
| `SVC_ACCESS_CODE` | vide (API ouverte) | Code exigé pour chaque appel ; obligatoire pour un serveur public |
| `FFMPEG_BIN` / `FFPROBE_BIN` | `ffmpeg` / `ffprobe` | Chemins des binaires |

Frontend : `NEXT_PUBLIC_API_URL` (défaut `http://localhost:8000`). Le navigateur parle directement à l'API pour l'import et le WebSocket, sans passer par le serveur Next.js (qui limiterait la taille des corps de requête).

## 10. Tests

Scripts de bout en bout, backend démarré :

```powershell
cd backend
# Import par fragments, analyse, plan, compression suivie en WebSocket, vérification, téléchargement
.\.venv\Scripts\python scripts\e2e_test.py C:\chemin\MVI_0001.MP4 balanced
.\.venv\Scripts\python scripts\e2e_test.py C:\chemin\MVI_0001.MP4 maximum - hardware

# Reprise d'import, rejets (.CRM), concurrence, HEAD, expiration et suppression
# (lancer le backend avec SVC_SESSION_TTL=20 et SVC_CLEANUP_INTERVAL=5)
# Serveur protégé ou distant : $env:SVC_ACCESS_CODE="…" ; $env:SVC_API_URL="https://…" (e2e_test)
.\.venv\Scripts\python scripts\robustness_test.py C:\chemin\MVI_0001.MP4
```

Clip de test au profil Canon (H.264 ALL-I 4:2:2 10-bit HLG, PCM 24-bit) :

```powershell
ffmpeg -f lavfi -i "testsrc2=size=1920x1080:rate=25,noise=alls=6:allf=t,format=yuv422p10le,setparams=color_primaries=bt2020:color_trc=arib-std-b67:colorspace=bt2020nc:range=tv" -f lavfi -i "sine=frequency=440:sample_rate=48000" -t 10 -c:v libx264 -g 1 -b:v 150M -c:a pcm_s24le MVI_0003.MOV
```

Résultats obtenus pendant le développement (sources synthétiques) :

| Source | Profil | Réduction | VMAF moy. / min. | SSIM | Préservé |
|---|---|---|---|---|---|
| 1080p 4:2:2 10-bit ALL-I + PCM 24-bit | Balanced, x265 | −74,0 % | 98,4 / 96,0 | 0,990 | 4:2:2 10-bit, PCM bit à bit |
| 1080p 4:2:2 10-bit HLG + PCM | Quality First, Intel QSV | −88,8 % | 98,0 / 94,7 | 0,994 | HLG, 10-bit (4:2:2 → 4:2:0 annoncé) |
| 1080p 4:2:0 8-bit + AAC, 60 s | Maximum, SVT-AV1 | −89,4 % | 96,8 / 93,2 | 0,993 | tout |

Ces chiffres valident la chaîne de traitement ; testez sur vos propres rushes Canon, dont le bruit, l'éclairage et le débit d'origine détermineront les gains réels.

## 11. Limites connues

- Le Cinema RAW Light (.CRM) doit être converti avant import.
- Les encodeurs matériels et SVT-AV1 n'encodent qu'en 4:2:0 : une source 4:2:2 est alors convertie (signalé avant l'encodage).
- Les pistes de timecode et de données (MXF) ne sont pas recopiées ; les métadonnées de conteneur le sont.
- Le mode « Intégrale » de la mesure VMAF analyse chaque image : comptez une durée du même ordre que l'encodage.
- Un redémarrage du backend efface toutes les sessions (choix assumé : pas de base de données).
