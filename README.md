# Twitch VOD sin mute

Scripts de Tampermonkey para Twitch:

- Recuperan el audio original de los tramos muteados de los VODs, mientras Twitch todavía lo conserve.
- Marcan cada tramo en la barra del vídeo:
  - verde: audio original;
  - verde amarillento: audio guardado;
  - rojo: sin audio.
- Quitan los anuncios de directos y VODs.
- Tienen un modo incógnito para el chat.
- El de PC busca los directos que el streamer no publicó como VOD y los reproduce o descarga.

| Script | Para qué |
| --- | --- |
| [`twitch-vod-sin-mute.user.js`](twitch-vod-sin-mute.user.js) | **PC (Edge, Chrome…).** Puede guardar el audio recuperado en el navegador y exportarlo a un archivo. Busca VODs no publicados. |
| [`twitch-vod-movil.user.js`](twitch-vod-movil.user.js) | **Móvil (Firefox para Android).** Importa el audio exportado desde el PC y hace lo demás, sin guardar nada por su cuenta. |

## Instalar

1. Instala la extensión **Tampermonkey**.
2. Abre el script en GitHub y pulsa **Raw**. Tampermonkey ofrecerá instalarlo.

Tampermonkey busca solo las versiones nuevas desde ese enlace.

### En el móvil

1. Instala **Firefox** desde Play Store. En Firefox, añade **Tampermonkey** desde el menú de extensiones.
2. Instala `twitch-vod-movil.user.js`.
3. Entra en `www.twitch.tv` y activa **Versión para ordenador** en el menú ⋮ de Firefox. Si no, Twitch abre su web para móvil y el script no actúa.

En los VODs, junto al volumen, hay dos botones para retroceder y avanzar (5 segundos de serie). En el menú del altavoz, apartado **Reproductor**, puedes:

- elegir cuántos segundos saltan: 5, 10, 15, 20, 25 o 30;
- activar o desactivar que pregunte antes de saltar cuando tocas la barra de reproducción (viene activado);
- activar o desactivar que tocar el vídeo no lo pause (viene activado): un toque muestra u oculta la barra de abajo, y se pausa con su botón.

## Llevar tu audio guardado al móvil

1. En el PC: menú del altavoz (barra superior de Twitch) → **Audio guardado** → **Exportar**. Se descarga un archivo `.tvsm`.
2. Pasa ese archivo al móvil.
3. En el móvil: menú del altavoz → **Importar audio** → elige el archivo.

Si vuelves a exportar e importar, se añade a lo que ya tenías.

## VODs no publicados (PC)

Algunos streamers no publican sus directos como VOD, pero Twitch los guarda unas semanas en sus servidores.

1. Pulsa el botón de la **claqueta**, al lado del altavoz en la barra superior de Twitch.
2. Escribe el canal y pulsa **Buscar**. En unos segundos sale la lista de sus directos: **Público** (se abre en Twitch) o **No publicado**.
3. Pulsa **Recuperar** en el no publicado que quieras. El script busca dónde lo tiene guardado Twitch y, cuando lo encuentra, sale el botón **Ver**. No descarga nada: solo prueba direcciones hasta dar con la buena.
   - Si pulsas **Recuperar** en varios, se buscan de uno en uno, por orden. **Quitar** saca uno de la cola.
   - **Detener** para la búsqueda; si vuelves a pulsar **Recuperar**, sigue donde se quedó.
   - No se guarda nada: cada vez que buscas un canal, todos empiezan otra vez en **Recuperar**.

**Ver** abre una pestaña con un reproductor propio:

- pausa, volumen, pantalla completa y barra para moverte por el vídeo;
- botones y teclas para retroceder o avanzar 10 segundos (← y →);
- calidad (desde la original hasta solo audio) y velocidad;
- sigue donde lo dejaste si lo vuelves a abrir;
- **descargar** el VOD entero o solo un tramo, en la calidad que elijas. Se guarda como vídeo `.ts`, que abren VLC y la mayoría de reproductores.

Límites:

- Twitch no dice cuándo empezó un directo no publicado. El script lo saca de los clips que alguien hizo de ese directo y prueba segundo a segundo hacia atrás desde el primer clip. Sin clips, no aparece. Lo normal es que tarde menos de un minuto o dos; si el directo empezó muchas horas antes del primer clip, puede tardar varios minutos.
- Solo sirve para los últimos ~2 meses: después Twitch los borra.
- El chat no se puede recuperar.

## Nota

Twitch borra el audio original al mutear un tramo. Solo quedan copias sueltas durante unas horas o días, según la calidad y la región. Cuanto antes abras un VOD, más audio se recupera.
