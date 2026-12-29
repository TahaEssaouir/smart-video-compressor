Placez ici un certificat racine `.crt` (format PEM) uniquement si un antivirus ou un proxy d'entreprise intercepte le HTTPS et fait échouer la construction Docker avec une erreur de certificat.

Sous Windows, `start-docker.bat` détecte ce cas et ajoute automatiquement le certificat déjà approuvé par Windows.
