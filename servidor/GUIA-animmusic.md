# animmusic — guía de llaves

animmusic funciona sin llaves para **escuchar tu música de Navidrome**.
Las **sugerencias** (“Para ti” y “Si te gusta esta”) funcionan solas, con ListenBrainz, sin ninguna clave.
Para **buscar en YouTube y guardar en tus playlists** necesita una llave gratuita de Google.
Se crea una sola vez y sirve para todas las personas que usen la app.

---

## 1. Llave de Google (YouTube) — unos 10 minutos

Hazlo desde el PC, con tu cuenta de Google.

1. Entra a **console.cloud.google.com** y acepta los términos si te los pide.
2. Arriba, en el selector de proyectos, elige **Proyecto nuevo**. Ponle de nombre `animmusic` y pulsa **Crear**. Verifica que quede seleccionado.
3. En el buscador de arriba escribe **YouTube Data API v3**, ábrela y pulsa **Habilitar**.
4. En el buscador escribe **Google Auth Platform** (también aparece como *Pantalla de consentimiento de OAuth*) y pulsa **Comenzar**:
   - Nombre de la app: `animmusic`. Correo de asistencia: el tuyo.
   - Público: **Externo**.
   - Información de contacto: tu correo. Acepta la política y pulsa **Crear**.
5. Deja la app en modo **Prueba**. Para pasar a producción Google exige una página principal y una política
   de privacidad en un dominio propio, algo que no hace falta para uso personal o familiar.
   Ve a **Público → Usuarios de prueba → Agregar usuarios** y agrega el correo de Google de cada persona
   que vaya a conectar su YouTube (tú incluido).
   > En modo de prueba, Google desconecta YouTube cada 7 días: la app te pedirá pulsar **Conectar YouTube**
   > otra vez en Ajustes, y no se pierde nada de lo guardado.
   > Como la app no está verificada, al conectar verás “Google no verificó esta app”. Es normal en apps
   > personales: pulsa **Configuración avanzada** y luego **Ir a animmusic**.
6. Ve a **Clientes**, pulsa **Crear cliente** y elige el tipo **TV y dispositivos de entrada limitada**. Nombre: `animmusic`. Pulsa **Crear**.
7. Copia el **ID de cliente** y el **Secreto del cliente**. Los vas a pegar en el servidor (paso 3).

**Cupo diario:** Google da 10 000 unidades al día para todo el proyecto. Cada búsqueda en YouTube gasta unas 100,
así que alcanzan para unas **90 búsquedas al día** entre todas las personas. Guardar una canción gasta unas 50.
Las búsquedas repetidas no gastan cupo: animmusic las recuerda por 24 horas.

---

## 2. Sugerencias (ListenBrainz) — no hay que hacer nada

Las sugerencias usan **ListenBrainz** y **MusicBrainz**, dos servicios abiertos y gratuitos que no piden clave
ni suscripción. animmusic identifica al artista que suena, busca artistas que la gente escucha en las mismas
sesiones y te propone sus canciones más escuchadas. Las que ya tienes en tu biblioteca aparecen como “La tienes”.

Dos cosas para saber:
- Para música muy poco conocida puede no haber sugerencias; en ese caso la app lo avisa.
- La primera vez que se piden sugerencias de un artista nuevo tarda unos segundos; después se recuerdan una semana.

---

## 3. Poner las llaves en el servidor

```bash
cd servidor
cp animmusic.env.ejemplo animmusic.env
chmod 600 animmusic.env
nano animmusic.env          # pega los valores, guarda con Ctrl+O, Enter, y sal con Ctrl+X
docker compose up -d animmusic
```

Si quieres, escribe también tu correo en `CONTACT_EMAIL` (MusicBrainz lo pide por cortesía; no es obligatorio).

Luego, en animmusic, entra a **Ajustes** y pulsa **Conectar YouTube**. Cada persona conecta su propia cuenta,
y al guardar canciones solo ve sus playlists.

---

## Calidad del audio e instalación como app

- En **Ajustes → Sonido** la calidad viene en *Automática*: mide la conexión y pide a Navidrome una versión más liviana si hace falta.
- Para instalarla en el celular hay que abrirla por **https**. En el servidor: `sudo tailscale serve --bg 8095`.
  Muestra la dirección `https://….ts.net`; ábrela en el celular y usa **Ajustes → Instalar animmusic**. Para quitarla: `sudo tailscale serve reset`.

## Si algo falla

- Ver qué está haciendo la app: `docker logs --tail 40 animmusic`
- Actualizar la app: reemplaza la carpeta `app` y corre `docker compose restart animmusic`
- Los datos de la app (sesiones, conexiones de YouTube y memoria de búsquedas) están en `datos/animmusic`.
