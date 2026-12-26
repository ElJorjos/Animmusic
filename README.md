# animmusic

Reproductor de música para [Navidrome](https://www.navidrome.org/): web y app de Android. Tiene vinilo giratorio,
calidad automática según la conexión, ecualizador, sugerencias y búsqueda en YouTube (opcional).

- `servidor/`: el reproductor web y el `compose.yaml` para levantarlo junto a Navidrome.
- `android/`: la app, que abre tu servidor y mantiene la música con la pantalla apagada.

## Servidor

```bash
cd servidor
mkdir -p datos/navidrome datos/animmusic musica
docker compose up -d          # o MUSICA=/ruta/a/tu/musica docker compose up -d
```

Crea tu usuario en `http://TU-SERVIDOR:4533` y entra con él en `http://TU-SERVIDOR:8095`.
Las carpetas de `datos` deben pertenecer al usuario 1000. Para YouTube, ver `servidor/GUIA-animmusic.md`.

## App de Android (8 o superior)

Cada cambio en `android/` la compila: pestaña **Actions → APK → animmusic-apk**.
La primera vez que se abre pide la dirección de tu servidor.

Para que las versiones nuevas actualicen la instalada, crea en **Settings → Secrets and variables → Actions**:
`KEYSTORE_B64` (tu llave `.jks` en base64, con alias `animmusic`) y `KEYSTORE_PASS` (su contraseña).
En cada versión sube `versionCode` y `versionName` en `android/app/build.gradle`.
