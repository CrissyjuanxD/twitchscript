# Twitch VOD sin mute

Scripts de Tampermonkey para Twitch:

- Recuperan el audio original de los tramos muteados de los VODs, mientras Twitch todavía lo conserve.
- Marcan cada tramo en la barra del vídeo:
  - verde: audio original;
  - verde amarillento: audio guardado;
  - rojo: sin audio.
- Quitan los anuncios de directos y VODs.
- Tienen un modo incógnito para el chat.

| Script | Para qué |
| --- | --- |
| [`twitch-vod-sin-mute.user.js`](twitch-vod-sin-mute.user.js) | **PC (Edge, Chrome…).** Puede guardar el audio recuperado en el navegador y exportarlo a un archivo. |
| [`twitch-vod-movil.user.js`](twitch-vod-movil.user.js) | **Móvil (Firefox para Android).** Importa el audio exportado desde el PC y hace lo demás, sin guardar nada por su cuenta. |

## Instalar

1. Instala la extensión **Tampermonkey**.
2. Abre el script en GitHub y pulsa **Raw**. Tampermonkey ofrecerá instalarlo.

Tampermonkey busca solo las versiones nuevas desde ese enlace.

### En el móvil

1. Instala **Firefox** desde Play Store. En Firefox, añade **Tampermonkey** desde el menú de extensiones.
2. Instala `twitch-vod-movil.user.js`.
3. Entra en `www.twitch.tv` y activa **Versión para ordenador** en el menú ⋮ de Firefox. Si no, Twitch abre su web para móvil y el script no actúa.

## Llevar tu audio guardado al móvil

1. En el PC: menú del altavoz (barra superior de Twitch) → **Audio guardado** → **Exportar**. Se descarga un archivo `.tvsm`.
2. Pasa ese archivo al móvil.
3. En el móvil: menú del altavoz → **Importar audio** → elige el archivo.

Si vuelves a exportar e importar, se añade a lo que ya tenías.

## Nota

Twitch borra el audio original al mutear un tramo. Solo quedan copias sueltas durante unas horas o días, según la calidad y la región. Cuanto antes abras un VOD, más audio se recupera.
