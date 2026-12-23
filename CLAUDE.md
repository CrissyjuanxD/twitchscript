# Twitch VOD sin mute

Responder siempre en español. El repositorio es público: no escribir aquí ni en los commits datos personales, tokens ni rutas privadas.

## Archivos

- `twitch-vod-sin-mute.user.js`: script de PC (Edge/Chrome). Recupera, guarda y **exporta** el audio.
- `twitch-vod-movil.user.js`: script de móvil (Firefox para Android). **Importa** ese audio; nunca guarda por su cuenta (`AJUSTES.guardarAudio = false`).
- `README.md`: instrucciones para el usuario.

Los dos scripts comparten casi todo el código. Un arreglo en una parte común va en los dos, y cada uno sube su propio `@version`.

## Dos sesiones sobre el mismo repo (PC y nube)

GitHub es el único punto de unión: una sesión no ve nada de la otra hasta que está en `main`.

1. Antes de tocar nada: `git pull --ff-only` en `main` (en una rama propia, `git fetch` y partir de `origin/main`).
2. Mirar `git log` y «Pendiente» más abajo para saber qué hizo la otra sesión.
3. Al terminar un cambio: subir `@version`, pasar `node --check` a los dos scripts, actualizar «Pendiente», commit en español y push.
4. Si el push se rechaza, traer los cambios e integrarlos. Nunca `push --force`.
5. Si la sesión solo puede subir a su propia rama, decir al usuario que el cambio no está en `main` hasta que se fusione.
6. No trabajar en las dos sesiones a la vez sobre el mismo script.

Lo que se publica en `main` es lo que instala Tampermonkey: no subir ahí nada a medias. Si algo no se ha probado en Twitch, decirlo en el commit y en «Pendiente».

## Cosas que no se ven en el código

- Twitch borra el original al mutear. Solo quedan copias en la caché de CloudFront, distintas según trozo, calidad y región, que caducan en horas o días. curl/Node y el navegador pueden dar resultados distintos.
- Si la petición PlaybackAccessToken lleva `Device-ID`, el VOD puede venir con anuncios insertados en servidor (listas `playlist.ttvnw.net/v1/vod/`, sin `-muted`). Quitar anuncios de esas listas provoca el Error #1000; por eso se vuelve a pedir el token sin esa cabecera.
- El reproductor usa MSE dentro de un worker y se reutiliza al cambiar de VOD sin recargar.
- Firefox exige que el paquete OpusTags incluya el número de comentarios (4 bytes); Chrome no.
- No cambiar el nombre ni el esquema de IndexedDB `tvsm-audio`: borraría el audio guardado de los usuarios.
- El token del chat se queda en memoria y solo se envía al IRC de Twitch.
- Carpeta de un directo en el CDN: `https://<dominio>.cloudfront.net/<sha1(canal_id_inicio)[0..20]>_<canal>_<id>_<inicio>/<calidad>/index-dvr.m3u8` (inicio en segundos Unix). Existe aunque el VOD no se publique, durante unas semanas. HEAD falla por CORS: usar GET (403 si no existe).
- De los directos no publicados, GQL solo da el ID (`clip.broadcast.id`, `user.lastBroadcast.id`). `clip.videoOffsetSeconds` es null sin VOD y `lastBroadcast.startedAt` es en realidad la hora del final. Por eso el inicio se busca a fuerza bruta.
- Esa búsqueda la limita el navegador, no Twitch: unas 200-350 peticiones por segundo en total, haya uno o varios dominios (Node llega a 500-770). Va el doble de rápido en un worker que en la página. Cada canal graba casi siempre en uno o dos dominios, que cambian con el tiempo: se prueba primero el de sus VODs más recientes. `vod-secure`, `vod-metro` y `vod-pop-secure.twitch.tv` son alias de `d2nvs31859zcd8`.
- Desde la PC v2.8.0 el buscador no guarda nada (lo pidió el usuario); el script borra la clave antigua `tvsm-ocultos` de localStorage.
- El reproductor de VODs no publicados se abre en `twitch.tv/robots.txt#tvsm-vod=…`: el script detecta ese hash, hace `return` antes de todo lo demás y usa hls.js 1.7.5 de jsDelivr, comprobado con su SHA-256.

## Pruebas

- Siempre: `node --check` en los dos scripts.
- Con navegador: silenciar los vídeos, no iniciar sesión en ninguna cuenta y cerrar la pestaña al acabar.

## Pendiente

- Confirmar en Firefox para Android que el audio importado se oye con la v1.0.1 del móvil. Si no, pedir la línea «Estado del audio importado» del menú.
- Probar en Firefox para Android los botones de retroceder/avanzar y la pregunta al tocar la barra (móvil v1.1.0). Solo se ha probado en Chromium de escritorio, con ratón.
- Probar en Firefox para Android que tocar el vídeo ya no pausa y solo muestra/oculta la barra (móvil v1.2.0). Probado en Chromium con toque simulado, VOD y directo.
- Confirmar con la cuenta iniciada que no vuelve el Error #1000 (PC v2.4.1 o posterior).
- Probar en Edge con Tampermonkey el buscador de VODs no publicados (PC v2.8.0, «Recuperar» uno a uno, búsqueda en un worker). Probado inyectado en Chromium sin cuenta. Falta, sobre todo, la descarga con la ventana «Guardar como» y el nombre del archivo en hora local.
