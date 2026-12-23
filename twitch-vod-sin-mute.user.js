// ==UserScript==
// @name         Twitch VOD: tramos muteados en verde/rojo + audio original si existe
// @namespace    twitch-vod-sin-mute
// @version      2.8.0
// @description  Recupera el audio de los VODs muteados mientras Twitch lo conserva, puede guardarlo comprimido en el navegador para cuando ya no esté, marca cada tramo en la barra (verde, verde amarillento o rojo), evita los anuncios de directos y VODs tiene un modo incógnito para el chat de los directos y un buscador de VODs no publicados (botón de la claqueta) con su propio reproductor y descarga. Todo se maneja desde un botón en la barra superior de Twitch.
// @match        https://www.twitch.tv/*
// @run-at       document-start
// @grant        none
// @sandbox      raw
// @inject-into  page
// ==/UserScript==

(function () {
  'use strict';

  // ───────────── Ajustes fijos (aspecto y comportamiento) ─────────────
  const CONFIG = {
    marcarTramos: true,       // cambia las marcas rojas de Twitch por las de este script
    ocultarSinAudio: false,   // true = no marcar los tramos sin audio
    // Colores de los tramos: [parte ya reproducida, parte por reproducir (más oscura y apagada)]
    colorRecuperado: ['rgb(0, 214, 120)', 'rgb(0, 84, 50)'],     // verde: audio original de Twitch
    colorGuardado: ['rgb(186, 222, 40)', 'rgb(82, 98, 18)'],     // verde amarillento: audio guardado en tu navegador
    colorSinAudio: ['rgb(235, 64, 52)', 'rgb(100, 30, 26)'],     // rojo: ni original ni guardado
    colorComprobando: ['rgba(212, 73, 73, 0.5)', 'rgba(212, 73, 73, 0.35)'], // mientras se comprueba (como Twitch)
    ocultarAviso: true,       // cartel "El audio de este video está silenciado…"
    intentarAudio: true,      // cargar el trozo original en vez del muteado
    mostrarEstado: true,      // mensajitos de resumen abajo a la izquierda
    sugerirCalidad: true,     // avisar si en otra calidad hay más audio
    sondeosALaVez: 6,         // comprobaciones simultáneas al abrir un VOD
    kbpsGuardado: 32,         // calidad del audio guardado (Opus mono): 32 kbps ≈ 14 MB por hora
    ocultosHoras: 12,         // VODs no publicados: horas hacia atrás desde el primer clip en las que buscar el inicio
    ocultosDias: 70,          // no se buscan directos más antiguos (Twitch ya los ha borrado)
    ocultosALaVez: 150,       // comprobaciones a la vez al buscar (el navegador hace unos cientos por segundo)
    debug: false,
  };

  // ───────────── Ajustes del menú (se guardan en este navegador) ─────────────
  const AJUSTES_DEF = { guardarAudio: false, limiteMB: 200, anunciosDirectos: true, anunciosVods: true, incognito: false };
  const AJUSTES = (() => {
    try { return Object.assign({}, AJUSTES_DEF, JSON.parse(localStorage.getItem('tvsm-ajustes') || '{}')); }
    catch (e) { return Object.assign({}, AJUSTES_DEF); }
  })();
  function guardarAjustes() {
    try { localStorage.setItem('tvsm-ajustes', JSON.stringify(AJUSTES)); } catch (e) {}
    try { bc && bc.postMessage({ tipo: 'ajustes', ajustes: ajustesWorker() }); } catch (e) {}
  }
  const ajustesWorker = () => ({
    guardar: !!AJUSTES.guardarAudio, anunciosDirectos: !!AJUSTES.anunciosDirectos, anunciosVods: !!AJUSTES.anunciosVods,
  });

  // Pestaña del reproductor de VODs no publicados: solo eso, nada del resto del script.
  if (location.pathname === '/robots.txt' && location.hash.startsWith('#tvsm-vod=')) { reproductorOculto(); return; }

  // Canal propio de esta pestaña, para que dos pestañas de Twitch no se mezclen.
  const CANAL = 'tvsm-' + Math.random().toString(36).slice(2);
  let bc = null;

  // ───────────── 1. Estilos ─────────────
  const css = [];
  if (CONFIG.ocultarAviso) {
    css.push(
      '.muted-segments-alert__position-wrapper,' +
      '[data-test-selector^="muted-segments-alert-overlay-presentation"]{display:none!important}'
    );
  }
  if (CONFIG.marcarTramos) {
    css.push(
      // Las marcas de Twitch se ocultan solo en las barras que este script ya pintó.
      '.seekbar-bar[data-tvsm-on]>.seekbar-segment[style*="212, 73, 73"]{display:none!important}',
      // Cada tramo lleva un degradado con corte en seco justo donde va el vídeo:
      // claro en lo ya reproducido, oscuro en lo que falta. --tvsm-p (posición
      // del vídeo en % de la barra) se actualiza en la barra; --a y --w son el
      // inicio y el ancho del tramo, también en %.
      '.tvsm-tramo{position:absolute;top:0;height:100%;min-width:2px;pointer-events:none;' +
        'background:linear-gradient(var(--tvsm-dir,to right),var(--claro) calc((var(--tvsm-p,0) - var(--a,0)) / var(--w,1) * 100%),var(--oscuro) 0)}',
      '.tvsm-ok{--claro:' + CONFIG.colorRecuperado[0] + ';--oscuro:' + CONFIG.colorRecuperado[1] + '}',
      '.tvsm-guardado{--claro:' + CONFIG.colorGuardado[0] + ';--oscuro:' + CONFIG.colorGuardado[1] + '}',
      '.tvsm-no{--claro:' + CONFIG.colorSinAudio[0] + ';--oscuro:' + CONFIG.colorSinAudio[1] + '}',
      '.tvsm-pend{--claro:' + CONFIG.colorComprobando[0] + ';--oscuro:' + CONFIG.colorComprobando[1] + '}'
    );
  }
  css.push(
    '#tvsm-boton{display:inline-flex;align-items:center;justify-content:center;width:3rem;height:3rem;margin:0 .4rem;' +
      'border:0;border-radius:.4rem;background:transparent;color:var(--color-text-base,#efeff1);cursor:pointer;flex:none}',
    '#tvsm-boton:hover,#tvsm-boton[aria-expanded="true"]{background:var(--color-background-button-text-hover,rgba(83,83,95,.48))}',
    '#tvsm-boton{position:relative}',
    // Anuncios en recuadro: normalmente ni se piden (ver el reproductor), esto es por si acaso.
    'html[data-tvsm-sin-recuadros] .stream-display-ad__wrapper{display:none!important}',
    // Si aun así llega uno, Twitch encoge el vídeo para hacerle hueco (y deja el
    // hueco negro si el anuncio no carga). Se le devuelve su tamaño y se oculta
    // el hueco mientras el script le dice a Twitch que no hay anuncio.
    'html[data-tvsm-sin-recuadros] .video-ref.video-player--stream-display-ad_vertical-video,' +
    'html[data-tvsm-sin-recuadros] .video-ref.video-player--stream-display-ad_squeezeback,' +
    'html[data-tvsm-sin-recuadros] .video-ref.video-player--stream-display-ad_left-third' +
      '{position:static!important;width:100%!important;height:100%!important;transform:none!important;transition:none!important;' +
      'top:auto!important;inset-inline-start:auto!important;inset-inline-end:auto!important}',
    'html[data-tvsm-sin-recuadros] .video-player__container>div[style*="visibility 0.25s"]{display:none!important}',
    '#tvsm-boton[data-incognito]::after{content:"";position:absolute;top:5px;right:5px;width:7px;height:7px;border-radius:50%;' +
      'background:#bf94ff;box-shadow:0 0 0 2px var(--color-background-base,#0e0e10)}',
    '#tvsm-panel{position:fixed;z-index:6000;width:340px;max-width:calc(100vw - 16px);max-height:75vh;overflow:auto;' +
      'padding:12px 14px;border-radius:8px;background:var(--color-background-alt,#1f1f23);color:var(--color-text-base,#efeff1);' +
      'box-shadow:0 6px 24px rgba(0,0,0,.5);font:13px/1.4 Inter,Roobert,Arial,sans-serif}',
    '#tvsm-panel h3{margin:4px 0 6px;font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;opacity:.7}',
    '#tvsm-panel section{padding:8px 0;border-bottom:1px solid var(--color-border-base,rgba(255,255,255,.1))}',
    '#tvsm-panel section:last-child{border-bottom:0}',
    '#tvsm-panel label{display:flex;align-items:center;gap:8px;margin:4px 0;cursor:pointer}',
    '#tvsm-panel input[type=checkbox]{width:16px;height:16px;accent-color:#9147ff;margin:0}',
    '#tvsm-panel select{background:transparent;color:inherit;border:1px solid var(--color-border-base,rgba(255,255,255,.2));border-radius:4px;padding:1px 4px}',
    '#tvsm-panel select option{color:#000}',
    '#tvsm-panel .tvsm-nota{font-size:12px;opacity:.7;margin:2px 0}',
    '#tvsm-panel .tvsm-item{display:flex;gap:8px;align-items:center;padding:6px 0}',
    '#tvsm-panel .tvsm-item div{flex:1;min-width:0}',
    '#tvsm-panel .tvsm-item b,#tvsm-panel .tvsm-item span{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '#tvsm-panel .tvsm-item small{opacity:.7}',
    '#tvsm-panel button,#tvsm-panel a.tvsm-btn{font:inherit;font-size:12px;font-weight:600;padding:3px 8px;border-radius:4px;border:0;' +
      'cursor:pointer;background:var(--color-background-button-secondary-default,rgba(83,83,95,.38));color:inherit;text-decoration:none}',
    '#tvsm-panel button:hover,#tvsm-panel a.tvsm-btn:hover{background:var(--color-background-button-secondary-hover,rgba(83,83,95,.55))}',
    '#tvsm-panel .tvsm-peligro{background:rgba(235,64,52,.25)}',
    '#tvsm-panel #tvsm-estado-vod{display:flex;align-items:center;gap:8px;margin:6px 0}',
    '#tvsm-panel #tvsm-estado-vod:empty{display:none}',
    // Mensajitos abajo a la izquierda (el de "Guardando…" se queda mientras dure).
    '#tvsm-avisos{position:fixed;left:16px;bottom:16px;z-index:99999;display:flex;flex-direction:column;align-items:flex-start;' +
      'gap:6px;max-width:420px;pointer-events:none}',
    '.tvsm-aviso,#tvsm-progreso{padding:8px 12px;border-radius:6px;background:rgba(24,24,27,.92);color:#efeff1;' +
      'font:13px/1.3 Inter,Roobert,Arial,sans-serif;box-shadow:0 2px 10px rgba(0,0,0,.4);transition:opacity .4s}',
    '#tvsm-progreso{display:flex;align-items:center;gap:10px}',
    '#tvsm-progreso b{display:block;font-weight:600}',
    '#tvsm-progreso small{display:block;opacity:.7;font-size:12px}',
    '@keyframes tvsm-gira{to{transform:rotate(360deg)}}',
    '.tvsm-circulo{position:relative;flex:none;width:34px;height:34px;display:flex;align-items:center;justify-content:center;' +
      'font:700 10px/1 Inter,Roobert,Arial,sans-serif;font-variant-numeric:tabular-nums}',
    '.tvsm-circulo::before{content:"";position:absolute;inset:0;border-radius:50%;border:3px solid rgba(255,255,255,.15);' +
      'border-top-color:' + CONFIG.colorGuardado[0] + ';animation:tvsm-gira .9s linear infinite}',
    '#tvsm-panel .tvsm-circulo{width:26px;height:26px;font-size:8px}',
    '#tvsm-panel .tvsm-circulo::before{border-width:2px}',
    // Buscador de VODs no publicados (mismo aspecto que el menú, algo más ancho).
    '#tvsm-ocultos .tvsm-oc-buscar{display:flex;gap:6px;margin:4px 0 8px}',
    '#tvsm-ocultos .tvsm-oc-buscar input{flex:1;min-width:0;font:inherit;color:inherit;background:var(--color-background-input,rgba(0,0,0,.25));' +
      'border:1px solid var(--color-border-input,rgba(255,255,255,.2));border-radius:4px;padding:4px 8px}',
    '#tvsm-ocultos .tvsm-oc-lista{max-height:50vh;overflow:auto}',
    '#tvsm-ocultos .tvsm-oc-error{color:#ff8a80;margin:2px 0}',
    '#tvsm-ocultos i{font-style:normal;font-size:11px;font-weight:700;padding:0 5px;border-radius:3px;margin-right:2px}',
    '#tvsm-ocultos .tvsm-oc-pub{background:rgba(0,214,120,.2);color:rgb(0,214,120)}',
    '#tvsm-ocultos .tvsm-oc-oc{background:rgba(145,71,255,.3);color:#bf94ff}',
    '#tvsm-ocultos .tvsm-oc-dir{background:rgba(235,4,0,.3);color:#ff8a80}',
    '#tvsm-ocultos .tvsm-item .tvsm-circulo{display:flex;overflow:visible}'
  );
  // El botón de la claqueta y su panel usan los mismos estilos que el del altavoz y el menú.
  for (const r of css.slice()) {
    if (r.includes('#tvsm-panel')) css.push(r.split('#tvsm-panel').join('#tvsm-ocultos'));
    if (r.startsWith('#tvsm-boton{') || r.startsWith('#tvsm-boton:hover')) css.push(r.split('#tvsm-boton').join('#tvsm-claqueta'));
  }
  // Después de la copia, que trae el ancho del menú y corta todas las líneas. La primera
  // (etiqueta, fecha y duración) se ve siempre entera; el título sí puede cortarse.
  css.push('#tvsm-ocultos{width:430px}', '#tvsm-ocultos .tvsm-item b{white-space:normal;overflow:visible}');
  const estilo = document.createElement('style');
  estilo.id = 'tvsm-css';
  estilo.textContent = css.join('\n');
  (document.head || document.documentElement).appendChild(estilo);

  // ───────────── Sacar el audio (AAC) de un trozo de vídeo ─────────────
  // Se usa en dos sitios: dentro del reproductor (se copia como texto) y en la
  // página, al guardar en segundo plano. Por eso no puede usar nada de fuera.
  function herramientasAudio() {
    function audioDeTs(buf) {
      const d = new Uint8Array(buf);
      let pmt = -1, pa = -1, pv = -1, aPts = null, vPts = null, total = 0;
      const partes = [];
      const pts = (b) => (d[b] & 0x0e) * 536870912 + d[b + 1] * 4194304 + (d[b + 2] & 0xfe) * 16384 + d[b + 3] * 128 + ((d[b + 4] & 0xfe) >> 1);
      for (let i = 0; i + 188 <= d.length; i += 188) {
        if (d[i] !== 0x47) return null;
        const pusi = (d[i + 1] & 0x40) !== 0;
        const pid = ((d[i + 1] & 0x1f) << 8) | d[i + 2];
        const afc = (d[i + 3] >> 4) & 3;
        if (!(afc & 1)) continue;
        let p = i + 4;
        if (afc === 3) p += 1 + d[p];
        if (p >= i + 188) continue;
        if (pid === 0 || pid === pmt) {
          const q = p + (pusi ? 1 + d[p] : 0);
          const fin = q + 3 + (((d[q + 1] & 0x0f) << 8) | d[q + 2]) - 4;
          if (pid === 0) {
            for (let k = q + 8; k < fin; k += 4) if (((d[k] << 8) | d[k + 1]) !== 0) { pmt = ((d[k + 2] & 0x1f) << 8) | d[k + 3]; break; }
          } else {
            let k = q + 12 + (((d[q + 10] & 0x0f) << 8) | d[q + 11]);
            while (k < fin) {
              const st = d[k], ep = ((d[k + 1] & 0x1f) << 8) | d[k + 2];
              if (st === 0x0f && pa < 0) pa = ep;
              if ((st === 0x1b || st === 0x24) && pv < 0) pv = ep;
              k += 5 + (((d[k + 3] & 0x0f) << 8) | d[k + 4]);
            }
          }
        } else if (pid === pa || pid === pv) {
          let q = p;
          if (pusi) {
            if (d[q + 7] & 0x80) {
              const v = pts(q + 9);
              if (pid === pa && aPts === null) aPts = v;
              if (pid === pv && vPts === null) vPts = v;
            }
            q += 9 + d[q + 8];
          }
          if (pid === pa && q < i + 188) { partes.push(d.subarray(q, i + 188)); total += i + 188 - q; }
        }
      }
      if (!total) return null;
      const adts = new Uint8Array(total);
      let o = 0;
      for (const x of partes) { adts.set(x, o); o += x.length; }
      return { adts, desfase: aPts !== null && vPts !== null ? (aPts - vPts) / 90000 : 0 };
    }

    const u32 = (d, p) => d[p] * 16777216 + (d[p + 1] << 16) + (d[p + 2] << 8) + d[p + 3];
    const tipo4 = (d, p) => String.fromCharCode(d[p], d[p + 1], d[p + 2], d[p + 3]);
    function cajas(d, ini, fin) {
      const out = [];
      let p = ini;
      while (p + 8 <= fin) {
        let tam = u32(d, p), h = 8;
        if (tam === 1) { tam = u32(d, p + 8) * 4294967296 + u32(d, p + 12); h = 16; }
        else if (tam === 0) tam = fin - p;
        if (tam < h || p + tam > fin) break;
        out.push({ t: tipo4(d, p + 4), ini: p, c: p + h, fin: p + tam });
        p += tam;
      }
      return out;
    }
    const hijo = (d, caja, t) => caja && cajas(d, caja.c, caja.fin).find((x) => x.t === t);
    function leerDesc(d, p) {
      const tag = d[p++];
      let len = 0;
      for (let k = 0; k < 4; k++) { const b = d[p++]; len = (len << 7) | (b & 0x7f); if (!(b & 0x80)) break; }
      return { tag, len, c: p };
    }
    function leerInit(buf) {
      const d = new Uint8Array(buf);
      const moov = cajas(d, 0, d.length).find((x) => x.t === 'moov');
      if (!moov) return null;
      const pistas = [];
      for (const trak of cajas(d, moov.c, moov.fin).filter((x) => x.t === 'trak')) {
        const tkhd = hijo(d, trak, 'tkhd'), mdia = hijo(d, trak, 'mdia');
        const mdhd = hijo(d, mdia, 'mdhd'), hdlr = hijo(d, mdia, 'hdlr');
        if (!tkhd || !mdhd || !hdlr) continue;
        const pista = {
          id: u32(d, tkhd.c + (d[tkhd.c] === 1 ? 20 : 12)),
          escala: u32(d, mdhd.c + (d[mdhd.c] === 1 ? 20 : 12)),
          tipo: tipo4(d, hdlr.c + 8),
        };
        if (pista.tipo === 'soun') {
          const stsd = hijo(d, hijo(d, hijo(d, mdia, 'minf'), 'stbl'), 'stsd');
          const ent = stsd && cajas(d, stsd.c + 8, stsd.fin)[0];
          const esds = ent && ent.t === 'mp4a' && cajas(d, ent.c + 28, ent.fin).find((x) => x.t === 'esds');
          if (esds) {
            const es = leerDesc(d, esds.c + 4);
            let q = es.c + 2;
            const fl = d[q++];
            if (fl & 0x80) q += 2;
            if (fl & 0x40) q += 1 + d[q];
            if (fl & 0x20) q += 2;
            const dc = leerDesc(d, q);
            const ds = dc.tag === 4 ? leerDesc(d, dc.c + 13) : null;
            if (es.tag === 3 && ds && ds.tag === 5) {
              pista.asc = { obj: d[ds.c] >> 3, frec: ((d[ds.c] & 7) << 1) | (d[ds.c + 1] >> 7), canales: (d[ds.c + 1] >> 3) & 15 };
            }
          }
        }
        pistas.push(pista);
      }
      return { audio: pistas.find((x) => x.tipo === 'soun' && x.asc), video: pistas.find((x) => x.tipo === 'vide') };
    }
    function audioDeMp4(buf, init) {
      if (!init || !init.audio) return null;
      const A = init.audio, V = init.video, a = A.asc;
      const d = new Uint8Array(buf);
      const marcos = [];
      let total = 0, tA = null, tV = null;
      for (const moof of cajas(d, 0, d.length).filter((x) => x.t === 'moof')) {
        for (const traf of cajas(d, moof.c, moof.fin).filter((x) => x.t === 'traf')) {
          const tfhd = hijo(d, traf, 'tfhd');
          if (!tfhd) continue;
          const fl = (d[tfhd.c + 1] << 16) | (d[tfhd.c + 2] << 8) | d[tfhd.c + 3];
          const id = u32(d, tfhd.c + 4);
          let p = tfhd.c + 8, base = moof.ini, tamDef = 0;
          if (fl & 0x1) { base = u32(d, p) * 4294967296 + u32(d, p + 4); p += 8; }
          if (fl & 0x2) p += 4;
          if (fl & 0x8) p += 4;
          if (fl & 0x10) { tamDef = u32(d, p); p += 4; }
          const tfdt = hijo(d, traf, 'tfdt');
          if (tfdt) {
            const t = d[tfdt.c] === 1 ? u32(d, tfdt.c + 4) * 4294967296 + u32(d, tfdt.c + 8) : u32(d, tfdt.c + 4);
            if (id === A.id && tA === null) tA = t / A.escala;
            if (V && id === V.id && tV === null) tV = t / V.escala;
          }
          if (id !== A.id) continue;
          for (const trun of cajas(d, traf.c, traf.fin).filter((x) => x.t === 'trun')) {
            const tf = (d[trun.c + 1] << 16) | (d[trun.c + 2] << 8) | d[trun.c + 3];
            const n = u32(d, trun.c + 4);
            let q = trun.c + 8, pos = base;
            if (tf & 0x1) { pos = base + (u32(d, q) | 0); q += 4; }
            if (tf & 0x4) q += 4;
            for (let i = 0; i < n; i++) {
              if (tf & 0x100) q += 4;
              let tam = tamDef;
              if (tf & 0x200) { tam = u32(d, q); q += 4; }
              if (tf & 0x400) q += 4;
              if (tf & 0x800) q += 4;
              if (!tam || pos + tam > d.length) break;
              marcos.push(d.subarray(pos, pos + tam));
              total += tam + 7;
              pos += tam;
            }
          }
        }
      }
      if (!marcos.length) return null;
      // Se envuelve cada marco AAC con una cabecera ADTS, que el navegador sabe leer.
      const adts = new Uint8Array(total);
      let o = 0;
      for (const m of marcos) {
        const L = m.length + 7;
        adts[o] = 0xff; adts[o + 1] = 0xf1;
        adts[o + 2] = ((a.obj - 1) << 6) | (a.frec << 2) | (a.canales >> 2);
        adts[o + 3] = ((a.canales & 3) << 6) | (L >> 11);
        adts[o + 4] = (L >> 3) & 0xff;
        adts[o + 5] = ((L & 7) << 5) | 0x1f;
        adts[o + 6] = 0xfc;
        adts.set(m, o + 7);
        o += L;
      }
      return { adts, desfase: tA !== null && tV !== null ? tA - tV : 0 };
    }
    return { audioDeTs, leerInit, audioDeMp4 };
  }
  const AUDIO = herramientasAudio();

  // ───────────── 2. Dentro del reproductor ─────────────
  // El reproductor descarga el vídeo desde un Web Worker; esta función se
  // serializa y corre ALLÍ: lee las listas de trozos, sirve el trozo original
  // si existe, saca su audio para guardarlo y quita los anuncios.
  function parcheWorker(canal, intentar, debug, ajustesIniciales, H) {
    const fetchReal = self.fetch;
    const RE_MUTED = /^([^?#]*\/)(\d+)-muted\.(ts|mp4)(\?[^#]*)?$/;
    const RE_TROZO = /^([^?#]*\/)\d+(?:-muted|-unmuted)?\.(?:ts|mp4)(?:\?|$)/;
    const RE_INIT = /^([^?#]*\/)init-\d+\.mp4(?:\?|$)/;
    const RE_LISTA = /^([^?#]*\/)[^/?#]+\.m3u8(\?|$)/;
    const RE_LISTA_SSAI = /^https:\/\/[^/?#]*playlist\.ttvnw\.net\/v\d+\/vod\//;
    const RE_USHER_DIRECTO = /^https:\/\/usher\.ttvnw\.net\/api\/(?:v\d+\/)?channel\/hls\/([^/.?]+)\.m3u8/;
    const log = (...a) => { if (debug) console.log('[tvsm worker]', ...a); };
    const carpetaVod = (dir) => dir.replace(/[^/]+\/$/, ''); // sin la carpeta de calidad
    const sinQuery = (u) => u.split('?')[0];
    let ajustes = ajustesIniciales;
    let dirActual = '';
    const guardados = new Map(); // VOD -> trozos que la página ya tiene guardados
    const inits = new Map();     // carpeta -> datos del init-0.mp4 (pistas, AAC)

    let bc = null;
    try {
      bc = new BroadcastChannel(canal);
      bc.onmessage = (ev) => {
        const m = ev.data || {};
        if (m.tipo === 'ajustes') ajustes = m.ajustes;
        else if (m.tipo === 'guardados' && m.vod) {
          let s = guardados.get(m.vod);
          if (!s || m.reiniciar) guardados.set(m.vod, (s = new Set()));
          for (const n of m.ns || []) s.add(Number(n));
        }
      };
    } catch (e) {}
    const avisar = (msg) => { try { bc && bc.postMessage(msg); } catch (e) {} };

    // ── Listas de VOD ──
    function leerMaestra(url, texto) {
      const calidades = [];
      let nombre = '';
      for (const bruta of texto.split('\n')) {
        const linea = bruta.trim();
        const m = /^#EXT-X-MEDIA:.*NAME="([^"]+)"/.exec(linea);
        if (m) { nombre = m[1]; continue; }
        const ivs = /^#EXT-X-STREAM-INF:.*IVS-NAME="([^"]+)"/.exec(linea);
        if (ivs && !nombre) { nombre = ivs[1]; continue; }
        if (!linea || linea[0] === '#') continue;
        if (RE_LISTA_SSAI.test(linea)) return; // VOD con anuncios integrados: sin carpetas que mirar
        try {
          const dir = new URL(linea, url).href.replace(/[?#].*$/, '').replace(/[^/]+$/, '');
          calidades.push({ dir, nombre: nombre || dir.split('/').slice(-2, -1)[0] });
        } catch (e) {}
        nombre = '';
      }
      // El número del vídeo (/videos/N), para que la página sepa de qué VOD es aunque
      // Twitch reutilice el reproductor y no vuelva a pedir la lista.
      const videoId = (/\/vod\/(?:v\d+\/)?(\d+)\.m3u8/.exec(url) || [])[1] || '';
      if (calidades.length) avisar({ tipo: 'calidades', vod: carpetaVod(calidades[0].dir), calidades, videoId });
    }

    function leerLista(url, dir, texto) {
      if (texto.indexOf('#EXT-X-STREAM-INF') !== -1) return leerMaestra(url, texto);
      if (texto.indexOf('-muted.') === -1) return;
      const segs = [];
      let t = 0, dur = 0;
      for (const bruta of texto.split('\n')) {
        const linea = bruta.trim();
        if (linea.startsWith('#EXTINF:')) { dur = parseFloat(linea.slice(8)) || 0; continue; }
        if (!linea || linea[0] === '#') continue;
        const m = /^(\d+)-muted\.(ts|mp4)/.exec(linea);
        if (m) segs.push([Number(m[1]), t, dur, m[2]]);
        t += dur;
        dur = 0;
      }
      if (segs.length) avisar({ tipo: 'lista', vod: carpetaVod(dir), dir, total: t, segs });
    }

    const { audioDeTs, leerInit, audioDeMp4 } = H;

    function enviarAudio(r, vod, dir, n, ext) {
      const s = guardados.get(vod);
      if (!ajustes.guardar || (s && s.has(n))) return;
      r.clone().arrayBuffer().then((buf) => {
        const a = ext === 'ts' ? audioDeTs(buf) : audioDeMp4(buf, inits.get(dir));
        if (a) avisar({ tipo: 'audio', vod, n, adts: a.adts, desfase: a.desfase });
      }).catch((e) => log('audio', e));
    }

    // ── Anuncios ──
    // En los directos Twitch mete el anuncio dentro de la propia lista de trozos
    // (trozos titulados "Amazon|…"). Si aparece, se pide la misma emisión como
    // otro tipo de reproductor (que a menudo viene sin anuncio) y se usa esa
    // mientras dure. Si ninguna sirve, se quitan los trozos de anuncio.
    const ANUNCIO = /^#EXTINF:[\d.]+,(?!live\s*$)[^\r\n]+/m;
    const tieneAnuncios = (t) => t.indexOf('stitched-ad') !== -1 || ANUNCIO.test(t);
    const directo = {
      variantes: new Map(), // lista de cada calidad -> { canal, nombre, res, codecs }
      respaldo: new Map(),  // canal|calidad -> { url, tipo } de la emisión sin anuncio que se está usando
      ultima: new Map(),    // lista de cada calidad -> la última que se le dio al reproductor con trozos
      conAnuncio: new Map(), // tipo de reproductor -> hasta cuándo no se vuelve a probar (traía anuncio)
      // canal|calidad|tipo -> { url, en }: emisión de respaldo que llegó con su propio anuncio
      // inicial. Se vuelve a mirar la misma (pedir otra nueva traería otro anuncio inicial).
      candidatos: new Map(),
      esperarHasta: 0, codecs: 'av1,h265,h264', enAnuncio: false, modo: '', latido: 0,
    };
    const TIPOS_RESPALDO = [['embed', 'web'], ['autoplay', 'android'], ['popout', 'web'], ['frontpage', 'web']];
    // Formato del vídeo (H.264, HEVC, AV1): cambiar de uno a otro a mitad de directo puede colgar el reproductor.
    const familia = (c) => {
      const x = String(c || '').toLowerCase();
      return /av01/.test(x) ? 'av1' : /hvc1|hev1/.test(x) ? 'hevc' : /avc1/.test(x) ? 'avc' : '';
    };

    // Anuncios en recuadro: el directo sigue, pero Twitch pone un anuncio al lado
    // (encima del chat, debajo del vídeo o encogiendo el vídeo). Los pide la página
    // cuando el reproductor ve estas marcas en la lista: sin ellas no aparecen.
    const RECUADRO = /^#EXT-X-DATERANGE:.*(?:CLASS="twitch-maf-ad"|X-TTV-MAF-AD|pbyp-preflight|X-NET-LIVE-VIDEO-METADATA-PBYP)/i;
    function sinRecuadro(t) {
      if (t.indexOf('#EXT-X-DATERANGE') === -1) return t;
      const l = t.split('\n');
      let nuevo = false;
      const f = l.filter((x) => {
        if (!RECUADRO.test(x)) return true;
        // Cada marca sigue en la lista unos segundos: se avisa una vez por anuncio.
        const id = (/ID="([^"]+)"/.exec(x) || [])[1] || x;
        if (!directo.recuadros) directo.recuadros = new Set();
        if (!directo.recuadros.has(id)) { directo.recuadros.add(id); nuevo = true; }
        return false;
      });
      if (f.length === l.length) return t;
      if (nuevo) {
        if (directo.recuadros.size > 50) directo.recuadros = new Set([...directo.recuadros].slice(-20));
        avisar({ tipo: 'recuadro' });
      }
      return f.join('\n');
    }

    function quitarAnuncios(t) {
      const out = [];
      let saltar = false;
      for (const x of t.split('\n')) {
        if (x.startsWith('#EXTINF')) {
          const titulo = x.slice(x.indexOf(',') + 1).trim();
          saltar = titulo !== '' && titulo !== 'live';
          if (saltar) continue;
        } else if (saltar && x && x[0] !== '#') { saltar = false; continue; }
        else if (x.startsWith('#EXT-X-DATERANGE') && /stitched|Amazon|TWITCH-AD/i.test(x)) continue;
        else if (x.startsWith('#EXT-X-TWITCH-PREFETCH')) continue; // pueden ser anuncio
        out.push(x);
      }
      return out.join('\n');
    }

    function leerVariantes(texto, base) {
      const out = [];
      let nombre = '', res = '', codecs = '';
      for (const bruta of texto.split('\n')) {
        const l = bruta.trim();
        const m = /^#EXT-X-MEDIA:.*NAME="([^"]+)"/.exec(l);
        if (m) { nombre = m[1]; continue; }
        if (l.startsWith('#EXT-X-STREAM-INF')) {
          res = (/RESOLUTION=(\d+x\d+)/.exec(l) || [])[1] || '';
          codecs = (/CODECS="([^"]+)"/.exec(l) || [])[1] || '';
          continue;
        }
        if (!l || l[0] === '#') continue;
        try { out.push({ url: new URL(l, base).href, nombre, res, codecs }); } catch (e) {}
        nombre = ''; res = ''; codecs = '';
      }
      return out;
    }

    function absolutizar(t, base) {
      return t.split('\n').map((l) => {
        if (l && l[0] !== '#' && !/^https?:/.test(l)) { try { return new URL(l, base).href; } catch (e) { return l; } }
        if (l.startsWith('#EXT-X-MAP:')) return l.replace(/URI="([^"]+)"/, (s, u) => 'URI="' + new URL(u, base).href + '"');
        return l;
      }).join('\n');
    }

    async function pedirRespaldo(info) {
      const clave = info.canal + '|' + (info.nombre || info.res);
      // Sirve si tiene vídeo normal al final (los restos de anuncio de arriba se quitan luego).
      const vale = (t) => t.startsWith('#EXTM3U') && /#EXTINF/.test(t) && !anuncioEnCurso(t);
      const previa = directo.respaldo.get(clave);
      if (previa) {
        try {
          const t = await (await fetchReal(previa.url)).text();
          if (vale(t)) return { texto: absolutizar(t, previa.url), tipo: previa.tipo };
          directo.conAnuncio.set(previa.tipo, Date.now() + 20000); // ahora también trae anuncio: se prueba otro ya
        } catch (e) {}
        directo.respaldo.delete(clave);
      }
      if (Date.now() < directo.esperarHasta) return null; // ninguno sirvió hace nada: no insistir sin parar
      const fam = familia(info.codecs);
      const igual = (x) => !fam || familia(x.codecs) === fam;
      for (const [tipo, plataforma] of TIPOS_RESPALDO) {
        if ((directo.conAnuncio.get(tipo) || 0) > Date.now()) continue;
        const cc = clave + '|' + tipo;
        const cand = directo.candidatos.get(cc);
        if (cand && Date.now() - cand.en < 180000) {
          try {
            const r = await fetchReal(cand.url);
            if (r.ok) {
              const t = await r.text();
              if (vale(t)) {
                directo.respaldo.set(clave, { url: cand.url, tipo });
                directo.candidatos.delete(cc);
                log('respaldo sin anuncios (tras su anuncio inicial)', tipo);
                return { texto: absolutizar(t, cand.url), tipo };
              }
              continue; // sigue con su anuncio inicial: se mira otra vez la próxima
            }
          } catch (e) {}
          directo.candidatos.delete(cc);
        }
        try {
          const q = 'query { streamPlaybackAccessToken(channelName: ' + JSON.stringify(info.canal) +
            ', params: {platform: "' + plataforma + '", playerBackend: "mediaplayer", playerType: "' + tipo + '"}) { value signature } }';
          const j = await (await fetchReal('https://gql.twitch.tv/gql', {
            method: 'POST', body: JSON.stringify({ query: q }),
            headers: { 'Client-ID': 'kimne78kx3ncx6brgo4mv6wki5h1ko', 'Content-Type': 'application/json' },
          })).json();
          const tok = j && j.data && j.data.streamPlaybackAccessToken;
          if (!tok) continue;
          const usher = 'https://usher.ttvnw.net/api/channel/hls/' + encodeURIComponent(info.canal) + '.m3u8?allow_source=true' +
            '&fast_bread=true&p=' + Math.floor(Math.random() * 1e7) + '&player_backend=mediaplayer&playlist_include_framerate=true' +
            '&reassignments_supported=true&supported_codecs=' + encodeURIComponent(directo.codecs) +
            '&sig=' + tok.signature + '&token=' + encodeURIComponent(tok.value);
          const variantes = leerVariantes(await (await fetchReal(usher)).text(), usher);
          // Misma calidad y mismo formato de vídeo si se puede.
          const v = variantes.find((x) => info.nombre && x.nombre === info.nombre && igual(x)) ||
            variantes.find((x) => info.res && x.res === info.res && igual(x)) || variantes.find(igual) ||
            variantes.find((x) => info.nombre && x.nombre === info.nombre) || variantes[0];
          if (!v) continue;
          const t = await (await fetchReal(v.url)).text();
          if (vale(t)) {
            directo.respaldo.set(clave, { url: v.url, tipo });
            log('respaldo sin anuncios', tipo);
            return { texto: absolutizar(t, v.url), tipo };
          }
          directo.candidatos.set(cc, { url: v.url, en: Date.now() });
        } catch (e) { log('respaldo', tipo, e); }
      }
      directo.esperarHasta = Date.now() + 4000;
      return null;
    }

    // ── Numeración continua de los trozos ──
    // El reproductor reconoce cada trozo por su número. Pero cada emisión
    // (la tuya, la de respaldo) numera a su manera, y al quitar los trozos de
    // anuncio los números se descuadran: el reproductor se lía y da el directo
    // por terminado. Por eso, una vez que se toca una lista, cada trozo recibe un
    // número fijo según su hora real (PROGRAM-DATE-TIME), que es la misma en
    // todas las emisiones; así la secuencia sigue igual venga de donde venga.
    const numeros = new Map(); // lista de cada calidad -> estado de su numeración
    function numeracion(clave) {
      let st = numeros.get(clave);
      if (!st) numeros.set(clave, (st = { sig: null, porHora: new Map(), ultimaHora: 0, tocado: false, fuente: '', cortes: new Set() }));
      return st;
    }
    const TAG_TROZO = /^#(?:EXTINF|EXT-X-PROGRAM-DATE-TIME|EXT-X-DISCONTINUITY$|EXT-X-MAP|EXT-X-DATERANGE|EXT-X-BYTERANGE|EXT-X-KEY|EXT-X-GAP|EXT-X-BITRATE)/;
    function trozosDe(t) {
      const cab = [], segs = [];
      let tags = [], mapa = '', hora = 0, empezado = false;
      for (const bruta of t.split('\n')) {
        const x = bruta.trim();
        if (!x || x.startsWith('#EXT-X-MEDIA-SEQUENCE') || x.startsWith('#EXT-X-DISCONTINUITY-SEQUENCE')) continue;
        if (x[0] !== '#') {
          const inf = tags.find((l) => l.startsWith('#EXTINF')) || '';
          const titulo = inf.slice(inf.indexOf(',') + 1).trim();
          segs.push({ tags, uri: x, hora, mapa, anuncio: !!inf && titulo !== '' && titulo !== 'live' });
          tags = []; hora = 0; empezado = true;
          continue;
        }
        if (!empezado && !TAG_TROZO.test(x)) { cab.push(x); continue; }
        empezado = true;
        if (x.startsWith('#EXT-X-MAP')) mapa = x;
        if (x.startsWith('#EXT-X-PROGRAM-DATE-TIME:')) hora = Date.parse(x.slice(25)) || 0;
        tags.push(x);
      }
      return { cab, segs, cola: tags };
    }
    const secuenciaDe = (t) => Number((/#EXT-X-MEDIA-SEQUENCE:(\d+)/.exec(t) || [])[1] || 0);
    function numeroDe(st, hora) {
      if (st.porHora.has(hora)) return st.porHora.get(hora);
      for (const [h, n] of st.porHora) if (Math.abs(h - hora) <= 250) return n; // mismas horas, otra calidad
      return undefined;
    }
    function podar(st) {
      for (const h of st.porHora.keys()) if (h < st.ultimaHora - 600000) st.porHora.delete(h);
      for (const n of st.cortes) if (n < st.sig - 500) st.cortes.delete(n);
    }
    // Devuelve la lista renumerada (sin los trozos de anuncio), la original si no
    // hace falta tocarla, o null si no queda ningún trozo.
    function renumerar(t, clave, fuente, tocar) {
      const st = numeracion(clave);
      const todo = trozosDe(t);
      const { cab } = todo;
      if (todo.segs.some((s) => !s.hora)) { // sin horas no se puede: como antes
        if (!tocar && !st.tocado) return t;
        const q = quitarAnuncios(t);
        return /#EXTINF/.test(q) ? q : null;
      }
      const segs = todo.segs.filter((s) => !s.anuncio);
      const esAnuncio = (l) => (l.startsWith('#EXT-X-DATERANGE') && /stitched|Amazon|TWITCH-AD/i.test(l));
      // Los avances (#EXT-X-TWITCH-PREFETCH) son los trozos que vienen: en cuanto la
      // lista trae la marca de anuncio, el siguiente ya suele ser de anuncio aunque
      // los de arriba aún sean del directo (si se dejan, se ven 2-3 s de anuncio).
      const conMarca = tieneAnuncios(t);
      const cola = segs.length === todo.segs.length
        ? todo.cola.filter((l) => !esAnuncio(l) && !(conMarca && l.startsWith('#EXT-X-TWITCH-PREFETCH'))) : [];
      if (st.sig === null) st.sig = secuenciaDe(t);
      if (!tocar && !st.tocado) {
        // Lista intacta: solo se apunta qué número tiene cada trozo, por si luego hay anuncio.
        const base = secuenciaDe(t);
        segs.forEach((s, i) => { if (!st.porHora.has(s.hora)) st.porHora.set(s.hora, base + i); if (s.hora > st.ultimaHora) st.ultimaHora = s.hora; });
        st.sig = Math.max(st.sig, base + segs.length);
        st.fuente = fuente;
        podar(st);
        return t;
      }
      st.tocado = true;
      let salida = [], previo = null;
      for (const s of segs) {
        let n = numeroDe(st, s.hora);
        if (n === undefined) {
          if (s.hora <= st.ultimaHora + 250) continue; // más viejo que lo ya dado: sobra
          n = st.sig++;
          st.porHora.set(s.hora, n);
          st.ultimaHora = s.hora;
          if (st.fuente && st.fuente !== fuente) st.cortes.add(n); // cambia la emisión: se avisa al reproductor
          st.fuente = fuente;
        }
        if (previo !== null && n !== previo + 1) salida = []; // solo el último tramo seguido
        salida.push({ n, s });
        previo = n;
      }
      podar(st);
      if (!salida.length) return null;
      const out = cab.filter((l) => !l.startsWith('#EXT-X-TWITCH-LIVE-SEQUENCE'));
      out.push('#EXT-X-MEDIA-SEQUENCE:' + salida[0].n);
      let mapaActual = '';
      for (const { n, s } of salida) {
        const tags = s.tags.filter((l) => l !== '#EXT-X-DISCONTINUITY' && !l.startsWith('#EXT-X-MAP') && !esAnuncio(l));
        const extra = [];
        if (s.tags.includes('#EXT-X-DISCONTINUITY')) st.cortes.add(n); // se recuerda: no debe desaparecer después
        if (st.cortes.has(n)) extra.push('#EXT-X-DISCONTINUITY');
        if (s.mapa && (s.mapa !== mapaActual || s.tags.some((l) => l.startsWith('#EXT-X-MAP')))) extra.push(s.mapa);
        mapaActual = s.mapa;
        out.push(...extra, ...tags, s.uri);
      }
      if (salida[salida.length - 1].s === segs[segs.length - 1]) out.push(...cola);
      return out.join('\n') + '\n';
    }
    // ¿Sigue el anuncio? (el último trozo de la lista es de anuncio)
    function anuncioEnCurso(t) {
      const l = t.split('\n').filter((x) => x.startsWith('#EXTINF'));
      if (!l.length) return t.indexOf('stitched-ad') !== -1;
      const titulo = l[l.length - 1].slice(l[l.length - 1].indexOf(',') + 1).trim();
      return titulo !== '' && titulo !== 'live';
    }

    // Lo que se le da al reproductor para una lista de directo: la original,
    // la de respaldo o la propia sin anuncios, siempre con la numeración continua.
    // null = no hay ningún trozo que dar ahora mismo.
    async function prepararLista(texto, info, clave) {
      if (!tieneAnuncios(texto)) {
        if (directo.enAnuncio) terminarAnuncio();
        const out = renumerar(texto, clave, 'principal', false);
        if (out) directo.ultima.set(clave, out);
        return out || texto;
      }
      const enCurso = anuncioEnCurso(texto);
      const alternativa = enCurso ? await pedirRespaldo(info) : null;
      if (enCurso) {
        const modo = alternativa ? 'respaldo' : 'quitado';
        if (!directo.enAnuncio || directo.modo !== modo) {
          directo.enAnuncio = true;
          directo.modo = modo;
          avisar({ tipo: 'anuncio', modo });
        }
      } else if (directo.enAnuncio) terminarAnuncio(); // ya acabó: solo quedan restos arriba
      const out = renumerar(alternativa ? alternativa.texto : texto, clave,
        alternativa ? 'respaldo-' + alternativa.tipo : 'principal', true);
      if (out) directo.ultima.set(clave, out);
      return out;
    }
    function terminarAnuncio() {
      directo.enAnuncio = false;
      directo.conAnuncio.clear();
      directo.esperarHasta = 0;
      avisar({ tipo: 'anuncio', fin: true, modo: directo.modo });
    }

    const respuesta = (texto, r) => new Response(texto, { status: 200, statusText: 'OK', headers: r.headers });

    self.fetch = async function (entrada, init) {
      let url = '';
      try { url = typeof entrada === 'string' ? entrada : (entrada && entrada.url) || String(entrada); } catch (e) {}

      // Directo: lista maestra (para saber canal y calidades).
      const usher = RE_USHER_DIRECTO.exec(url);
      if (usher) {
        const r = await fetchReal.apply(this, arguments);
        try {
          const c = /[?&]supported_codecs=([^&]+)/.exec(url);
          if (c) directo.codecs = decodeURIComponent(c[1]);
          if (r.ok) {
            const texto = await r.clone().text();
            for (const v of leerVariantes(texto, url)) {
              directo.variantes.set(sinQuery(v.url), { canal: usher[1].toLowerCase(), nombre: v.nombre, res: v.res, codecs: v.codecs });
            }
          }
        } catch (e) {}
        return r;
      }

      // Directo: lista de trozos de una calidad (se pide cada ~2 s).
      const infoDirecto = directo.variantes.get(sinQuery(url));
      if (infoDirecto) {
        const r = await fetchReal.apply(this, arguments);
        if (!r.ok) return r;
        // Señal de vida para la página: el reproductor sigue pidiendo la lista.
        if (Date.now() - directo.latido > 3000) { directo.latido = Date.now(); avisar({ tipo: 'latido' }); }
        if (!ajustes.anunciosDirectos) return r;
        const clave = sinQuery(url);
        try {
          const original = await r.clone().text();
          const texto = sinRecuadro(original);
          let salida = await prepararLista(texto, infoDirecto, clave);
          if (salida === original) return r; // sin cambios
          // Una lista sin ningún trozo hace que el reproductor de Twitch dé el
          // directo por terminado y ya no vuelva (la ruedita para siempre). Se le
          // repite la última que tuvo, y así solo espera a que acabe el anuncio.
          if (salida === null) salida = directo.ultima.get(clave) || null;
          // Si aún no tuvo ninguna (anuncio nada más abrir el directo), se le hace
          // esperar aquí hasta que haya vídeo, como si la lista tardara en llegar.
          const senal = (init && init.signal) || (entrada && entrada.signal) || null;
          const limite = Date.now() + 45000;
          while (salida === null && Date.now() < limite) {
            await new Promise((ok) => setTimeout(ok, 1500));
            if (senal && senal.aborted) throw new DOMException('Aborted', 'AbortError');
            const r2 = await fetchReal(url, senal ? { signal: senal } : undefined);
            if (!r2.ok) break;
            salida = await prepararLista(sinRecuadro(await r2.text()), infoDirecto, clave);
          }
          return respuesta(salida === null ? quitarAnuncios(texto) : salida, r);
        } catch (e) {
          if (e && e.name === 'AbortError') throw e;
          log('anuncio', e);
          return r;
        }
      }

      // VOD: segmento de inicio (fMP4), para poder sacar el audio después.
      const ini = RE_INIT.exec(url);
      if (ini) {
        const r = await fetchReal.apply(this, arguments);
        if (r.ok && !inits.has(ini[1])) {
          r.clone().arrayBuffer().then((b) => { try { inits.set(ini[1], leerInit(b)); } catch (e) {} }).catch(() => {});
        }
        return r;
      }

      const trozo = RE_TROZO.exec(url);
      if (trozo && trozo[1] !== dirActual) {
        dirActual = trozo[1]; // el reproductor cambió de calidad
        avisar({ tipo: 'calidad', vod: carpetaVod(dirActual), dir: dirActual });
      }

      const m = RE_MUTED.exec(url);
      if (!m) {
        const lista = !trozo && RE_LISTA.exec(url);
        if (!lista) return fetchReal.apply(this, arguments);
        const r = await fetchReal.apply(this, arguments);
        if (!r.ok) return r;
        try {
          // Las listas con anuncios integrados (SSAI, de *.playlist.ttvnw.net) no se tocan:
          // son una ventana que el servidor va moviendo, y quitarles trozos rompe el
          // reproductor (Error #1000). La página evita que Twitch las dé.
          if (RE_LISTA_SSAI.test(url)) return r;
          if (ajustes.anunciosVods) {
            const texto = await r.clone().text();
            leerLista(url, lista[1], texto);
            if (texto.indexOf('#EXT-X-STREAM-INF') === -1 && tieneAnuncios(texto)) {
              avisar({ tipo: 'anuncio', modo: 'quitado', vod: true });
              return respuesta(quitarAnuncios(texto), r);
            }
          } else {
            r.clone().text().then((txt) => leerLista(url, lista[1], txt)).catch(() => {});
          }
        } catch (e) {}
        return r;
      }
      if (!intentar) return fetchReal.apply(this, arguments);

      const vod = carpetaVod(m[1]);
      const n = Number(m[2]);
      const original = m[1] + m[2] + '.' + m[3] + (m[4] || '');
      try {
        const r = typeof entrada !== 'string' && entrada instanceof Request
          ? await fetchReal.call(self, new Request(original, entrada), init)
          : await fetchReal.call(self, original, init);
        if (r.ok) {
          avisar({ tipo: 'seg', vod, dir: m[1], n, ok: true });
          enviarAudio(r, vod, m[1], n, m[3]);
          return r;
        }
        try { r.body && r.body.cancel(); } catch (e) {}
        log('sin original', n, r.status);
      } catch (e) {
        if (e && e.name === 'AbortError') throw e;
        log('error', n, e);
      }
      // No está el original: se usa el muteado (y la página pone el audio guardado, si lo hay).
      avisar({ tipo: 'seg', vod, dir: m[1], n, ok: false });
      return fetchReal.apply(this, arguments);
    };
  }

  const WorkerNativo = window.Worker;
  const prefijo =
    '(' + parcheWorker.toString() + ')(' +
    JSON.stringify(CANAL) + ',' +
    JSON.stringify(!!CONFIG.intentarAudio) + ',' +
    JSON.stringify(!!CONFIG.debug) + ',' +
    JSON.stringify(ajustesWorker()) + ',(' + herramientasAudio.toString() + ')());\n';

  function leerSincrono(url) {
    const x = new XMLHttpRequest();
    x.open('GET', url, false);
    x.send();
    if (x.status && x.status !== 200) throw new Error('estado ' + x.status);
    return x.responseText;
  }

  window.Worker = class Worker extends WorkerNativo {
    constructor(url, opciones) {
      let final = url;
      try {
        const texto = String(url);
        const esModulo = opciones && opciones.type === 'module';
        if (!esModulo) {
          // Los blob: se leen ya mismo, porque la página puede revocarlos justo después.
          const cuerpo = texto.startsWith('blob:')
            ? leerSincrono(texto)
            : 'importScripts(' + JSON.stringify(new URL(texto, location.href).href) + ');';
          final = URL.createObjectURL(new Blob([prefijo, cuerpo], { type: 'text/javascript' }));
        }
      } catch (e) {
        final = url; // ante cualquier problema, worker intacto
      }
      super(final, opciones);
    }
  };

  // ───────────── Anuncios que pide la página (los de los VODs) ─────────────
  // En los VODs el anuncio no va dentro del vídeo: la página le pide uno (VAST)
  // a edge.ads.twitch.tv, pausa el VOD y lo pone en otro <video>. Se contesta a
  // esa petición con un VAST vacío, que para el reproductor es "no hay anuncio".
  // Los anuncios en recuadro (vídeo vertical junto al directo, encima del chat,
  // vídeo encogido…) se piden a /ads/format del mismo sitio, o por GQL
  // (FetchAdsService_FetchAds). Para esos, "no hay anuncio" es un 204 o un
  // fetchAds vacío: así Twitch ni encoge el vídeo ni deja el hueco negro.
  const RE_PEDIR_ANUNCIO = /^https:\/\/edge\.ads\.twitch\.tv\/(?:[^?#]*\/)?ads(?:\/format)?\?/;
  const RE_PEDIR_RECUADRO = /^https:\/\/edge\.ads\.twitch\.tv\/(?:[^?#]*\/)?ads\/format\?/;
  const VAST_VACIO = '<?xml version="1.0" encoding="UTF-8"?><VAST version="3.0"></VAST>';
  const enVod = () => /^\/videos\//.test(location.pathname);
  const anuncioDeVod = (url) => /%22v%22%3A%22(?:ARCHIVE|HIGHLIGHT|UPLOAD)%22/i.test(url) || enVod();
  const quitarAnunciosAqui = () => !!(enVod() ? AJUSTES.anunciosVods : AJUSTES.anunciosDirectos);
  const bloquearAnuncio = (url) => {
    if (!RE_PEDIR_ANUNCIO.test(url)) return false;
    const vod = anuncioDeVod(url);
    if (!(vod ? AJUSTES.anunciosVods : AJUSTES.anunciosDirectos)) return false;
    const recuadro = RE_PEDIR_RECUADRO.test(url);
    setTimeout(() => avisoAnuncio({ modo: recuadro ? 'recuadro' : 'vacio' }), 0);
    return true;
  };
  // GQL: se quita la petición de anuncio y se contesta "ninguno"; el resto del lote va a Twitch.
  const GQL_ANUNCIO = 'FetchAdsService_FetchAds';
  function gqlSinAnuncio(entrada, init) {
    let datos;
    try { datos = JSON.parse(init.body); } catch (e) { return null; }
    const lote = Array.isArray(datos) ? datos : [datos];
    const esAnuncio = (o) => !!o && o.operationName === GQL_ANUNCIO;
    if (!lote.some(esAnuncio)) return null;
    setTimeout(() => avisoAnuncio({ modo: 'recuadro' }), 0);
    const vacio = { data: { fetchAds: null } };
    const json = (x, r) => new Response(JSON.stringify(x), {
      status: r ? r.status : 200, headers: r ? r.headers : { 'Content-Type': 'application/json' },
    });
    const resto = lote.filter((o) => !esAnuncio(o));
    if (!resto.length) return Promise.resolve(json(Array.isArray(datos) ? lote.map(() => vacio) : vacio));
    return fetchPagina.call(window, entrada, Object.assign({}, init, { body: JSON.stringify(resto) })).then(async (r) => {
      const j = await r.clone().json().catch(() => null);
      if (!Array.isArray(j) || j.length !== resto.length) return r;
      let i = 0;
      return json(lote.map((o) => (esAnuncio(o) ? vacio : j[i++])), r);
    });
  }
  // VODs con "anuncios integrados" (SSAI): si el permiso de reproducción se pide
  // con el identificador de dispositivo (Device-ID), Twitch sirve el VOD como una
  // lista cifrada con los anuncios metidos dentro. En ella no se ve qué trozos están
  // muteados (no se puede recuperar el audio) y quitarle el anuncio rompe el
  // reproductor (Error #1000). Sin ese identificador da el VOD como siempre.
  // Solo se toca esa petición, y solo para VODs (no directos).
  const SIN_ID = ['device-id', 'x-device-id'];
  const conSsai = (j) => {
    try {
      const t = j && j.data && j.data.videoPlaybackAccessToken;
      const v = t && JSON.parse(t.value);
      return v ? { ssai: !!(v.vod_ssai_options && v.vod_ssai_options.enabled), prohibido: !!(v.authorization && v.authorization.forbidden) } : null;
    } catch (e) { return null; }
  };
  function tokenVodNormal(url, init) {
    let datos;
    try { datos = JSON.parse(init.body); } catch (e) { return null; }
    const ops = Array.isArray(datos) ? datos : [datos];
    const esToken = (o) => !!o && /PlaybackAccessToken/.test(o.operationName || o.query || '');
    if (!ops.every(esToken) || !ops.some((o) => o.variables && o.variables.isVod && !o.variables.isLive)) return null;
    if (Array.isArray(datos)) return null; // en lote no se toca (no lo hace Twitch)
    const pedirSin = (quitar) => {
      const h = new Headers(init.headers || {});
      for (const k of quitar) h.delete(k);
      return fetchPagina.call(window, url, Object.assign({}, init, { headers: h }));
    };
    return pedirSin(SIN_ID).then(async (r) => {
      const e = conSsai(await r.clone().json().catch(() => null));
      if (!e || !e.ssai || e.prohibido) return r;
      // Por si con tu cuenta lo siguiera dando así: sin cuenta, si el VOD es público.
      const r2 = await pedirSin(SIN_ID.concat('authorization')).catch(() => null);
      const e2 = r2 && conSsai(await r2.clone().json().catch(() => null));
      return e2 && !e2.ssai && !e2.prohibido ? r2 : r;
    }).catch(() => fetchPagina.call(window, url, init));
  }
  const abrirXhr = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (metodo, url) {
    try {
      if (bloquearAnuncio(String(url))) {
        arguments[0] = 'GET';
        arguments[1] = 'data:text/xml;charset=utf-8,' + encodeURIComponent(VAST_VACIO);
      }
    } catch (e) {}
    return abrirXhr.apply(this, arguments);
  };
  const fetchPagina = window.fetch;
  window.fetch = function (entrada, init) {
    try {
      const url = typeof entrada === 'string' ? entrada : (entrada && entrada.url) || String(entrada);
      if (bloquearAnuncio(url)) {
        if (RE_PEDIR_RECUADRO.test(url)) return Promise.resolve(new Response(null, { status: 204 }));
        return Promise.resolve(new Response(VAST_VACIO, { status: 200, headers: { 'Content-Type': 'text/xml' } }));
      }
      if (init && typeof init.body === 'string' && init.body.indexOf(GQL_ANUNCIO) !== -1 &&
          /^https:\/\/gql\.twitch\.tv\//.test(url) && quitarAnunciosAqui()) {
        const p = gqlSinAnuncio(entrada, init);
        if (p) return p;
      }
      if (typeof entrada === 'string' && init && typeof init.body === 'string' &&
          init.body.indexOf('PlaybackAccessToken') !== -1 && /^https:\/\/gql\.twitch\.tv\//.test(url)) {
        const p = tokenVodNormal(url, init);
        if (p) return p;
      }
    } catch (e) {}
    return fetchPagina.apply(this, arguments);
  };
  // Por si aun así aparece uno (Twitch cambia cosas): se lleva al final en el acto.
  setInterval(() => {
    if (!document.querySelector('[data-a-target="video-ad-label"]')) return;
    if (!(/^\/videos\//.test(location.pathname) ? AJUSTES.anunciosVods : AJUSTES.anunciosDirectos)) return;
    for (const v of document.querySelectorAll('video')) {
      const src = v.currentSrc || v.src || '';
      if (/^https?:/.test(src) && !/ttvnw\.net|twitch\.tv/.test(src) && v.duration > 1 && v.currentTime < v.duration - 0.5) {
        v.muted = true;
        v.currentTime = v.duration - 0.1;
        avisoAnuncio({ modo: 'saltado' });
      }
    }
  }, 500);

  // Último recurso para los anuncios en recuadro: si Twitch ya encogió el vídeo
  // (o dejó el hueco negro porque el anuncio no llegó a cargar), se le dice que
  // no hay anuncio con su propia función, la que usa él cuando un anuncio falla.
  function contextoAnuncios(desde) {
    const k = Object.keys(desde).find((x) => x.startsWith('__reactFiber$'));
    let f = k ? desde[k] : null;
    for (let i = 0; f && i < 300; i++, f = f.return) {
      const v = f.memoizedProps && f.memoizedProps.value;
      if (v && typeof v === 'object' && typeof v.resetOutstreamAd === 'function' && 'adFormatMetadata' in v) return v;
    }
    return null;
  }
  setInterval(() => {
    marcarRaiz(); // al pasar de un directo a un VOD cuenta el otro ajuste
    if (!quitarAnunciosAqui()) return;
    const ref = document.querySelector('.video-ref[class*="video-player--stream-display-ad_"]');
    if (!ref) return;
    try {
      const ctx = contextoAnuncios(ref);
      if (ctx && ctx.adFormatMetadata) {
        ctx.resetOutstreamAd();
        avisoAnuncio({ modo: 'recuadro' });
      }
    } catch (e) { if (CONFIG.debug) console.warn('[tvsm] recuadro', e); }
  }, 500);

  // ───────────── Que el directo no se quede cargando tras un anuncio ─────────────
  // Si aun así el reproductor de Twitch se queda colgado (da el directo por
  // terminado o no sale de "cargando"), se recarga la emisión por dentro, igual
  // que cuando cambias la calidad a mano. Solo actúa durante un anuncio y los
  // 2 minutos siguientes, y nunca si has pausado tú.
  const vigia = { latido: 0, enAnuncio: false, modo: '', anuncioEn: 0, finEn: 0, pos: -1, quietoDesde: 0, arregloEn: 0, recargas: 0, miradoEn: 0 };

  function notaAnuncioDirecto(msg) {
    const ahora = Date.now();
    if (msg.fin) { vigia.enAnuncio = false; vigia.finEn = ahora; return; }
    if (!vigia.enAnuncio) { vigia.anuncioEn = ahora; vigia.recargas = 0; }
    vigia.enAnuncio = true;
    vigia.modo = msg.modo || '';
  }

  // El reproductor de Twitch y la pieza que lo carga, buscados en la página (React).
  function reproductorTwitch() {
    const root = document.getElementById('root');
    if (!root) return {};
    const k = Object.keys(root).find((x) => x.startsWith('__reactContainer'));
    const c = root._reactRootContainer;
    const raiz = k ? root[k] : c && c._internalRoot && c._internalRoot.current;
    let player = null, carga = null, n = 0;
    const pila = raiz ? [raiz] : [];
    while (pila.length && n++ < 300000 && !(player && carga)) {
      const f = pila.pop();
      const s = f.stateNode;
      if (s && typeof s === 'object' && !(s instanceof Node)) {
        if (!player && s.props && s.props.mediaPlayerInstance && typeof s.setPlayerActive === 'function') player = s.props.mediaPlayerInstance;
        if (!carga && typeof s.setSrc === 'function' && typeof s.setInitialPlaybackSettings === 'function') carga = s;
      }
      if (f.sibling) pila.push(f.sibling);
      if (f.child) pila.push(f.child);
    }
    return { player, carga };
  }

  function recargarDirecto(player, carga) {
    if (!carga) return false;
    // Para que vuelva en la misma calidad que tenías elegida.
    try {
      if (player && !player.isAutoQualityMode()) {
        const q = player.getQuality();
        const antes = localStorage.getItem('video-quality');
        if (q && q.group) {
          localStorage.setItem('video-quality', JSON.stringify({ default: q.group }));
          setTimeout(() => { if (antes === null) localStorage.removeItem('video-quality'); else localStorage.setItem('video-quality', antes); }, 5000);
        }
      }
    } catch (e) {}
    carga.setSrc({ isNewMediaPlayerInstance: true, refreshAccessToken: true });
    return true;
  }

  setInterval(() => {
    const ahora = Date.now();
    if (!AJUSTES.anunciosDirectos || /^\/videos\//.test(location.pathname)) return;
    if (!vigia.enAnuncio && ahora - vigia.finEn > 120000) return; // lejos de cualquier anuncio: no se toca nada
    const video = document.querySelector('[data-a-target="video-player"] video') || document.querySelector('video');
    if (!video) return;
    if (document.querySelector('[class*="offline-recommendations"]')) return; // el directo terminó de verdad
    if (video.currentTime !== vigia.pos) { vigia.pos = video.currentTime; vigia.quietoDesde = ahora; return; }
    const quieto = ahora - vigia.quietoDesde;
    if (quieto < 3000 || ahora - vigia.arregloEn < 12000 || vigia.recargas >= 3) return;
    if (ahora - vigia.miradoEn < 2500) return; // buscar el reproductor cuesta algo: como mucho cada 2,5 s
    vigia.miradoEn = ahora;
    const { player, carga } = reproductorTwitch();
    const estado = player && typeof player.getState === 'function' ? player.getState() : '';
    let colgado = false;
    if (estado === 'Ended') colgado = true; // cree que el directo terminó: no vuelve solo
    else if (estado === 'Buffering' || (!estado && !video.paused)) {
      // Durante un anuncio sin emisión de respaldo es normal esperar; solo se
      // recarga si el reproductor ha dejado de pedir la lista o lleva demasiado.
      // Al acabar el anuncio puede tardar unos 10 s en arrancar (más aún al abrir
      // el directo): se le dan 20 s quieto y 15 s desde el fin del anuncio.
      const esperando = vigia.enAnuncio && vigia.modo === 'quitado' && ahora - vigia.latido < 12000 && ahora - vigia.anuncioEn < 180000;
      colgado = !esperando && quieto >= 20000 && ahora - vigia.finEn >= 15000;
    }
    if (!colgado) return;
    if (recargarDirecto(player, carga)) {
      vigia.arregloEn = ahora;
      vigia.recargas++;
      vigia.quietoDesde = ahora;
      if (CONFIG.mostrarEstado) aviso('El directo se había quedado cargando por el anuncio: se ha recargado');
    }
  }, 1000);

  // ───────────── Modo incógnito en el chat de los directos ─────────────
  // Twitch te pone en la lista de espectadores ("Usuarios en el chat") cuando el
  // chat entra en el canal con tu cuenta. En modo incógnito el chat entra como
  // invitado anónimo (igual que sin iniciar sesión), así que no sales en la lista.
  // Para que puedas escribir igual, se abre aparte una segunda conexión con tu
  // cuenta que NO entra en ningún canal: por ella salen tus mensajes (con tu
  // nombre, como siempre) y de ella salen tus datos de chat (color, insignias)
  // que Twitch necesita para dejarte escribir. Tu sesión no se toca.
  const RE_CHAT = /^wss?:\/\/irc-ws(?:-r)?\.chat\.twitch\.tv/i;
  const chats = new Set();
  let avisoIncognito = false, avisoMensaje = 0;

  // Partes de una línea del chat (IRC): etiquetas, quién la manda, orden y canal.
  function lineaChat(l) {
    const m = /^(?:@(\S+) )?(?::(\S+) )?(\S+)(?: (#\S+))?/.exec(l);
    return m ? { tags: m[1] || '', de: (m[2] || '').split('!')[0].toLowerCase(), cmd: m[3].toUpperCase(), canal: (m[4] || '').toLowerCase() } : null;
  }
  const etiqueta = (tags, k) => { const m = new RegExp('(?:^|;)' + k + '=([^;]*)').exec(tags || ''); return m ? m[1] : ''; };

  function prepararChat(ws) {
    chats.add(ws);
    const anonimo = 'justinfan' + Math.floor(10000 + Math.random() * 89999);
    let activo = false, login = '', clave = '';
    const canales = new Set();   // canales en los que está el chat
    const conDatos = new Set();  // canales para los que Twitch ya tiene tus datos de chat
    let globales = '';           // tus datos de chat generales (color, insignias, emoticonos)
    let pendientes = [];         // tus mensajes enviados por la conexión aparte
    let emisor = null, emisorListo = false, emisorFallo = false, cola = [];
    const unidos = new Map();    // canal -> temporizador para salir (solo si hizo falta entrar)
    let necesitaEntrar = false;

    const cerrarEmisor = () => { const e = emisor; emisor = null; emisorListo = false; if (e) try { e.close(); } catch (x) {} };
    WSNativo.prototype.addEventListener.call(ws, 'close', () => { chats.delete(ws); cerrarEmisor(); });
    // Le hace llegar a Twitch una línea como si viniera de su propia conexión.
    const entregar = (l) => { try { ws.dispatchEvent(new MessageEvent('message', { data: l + '\r\n' })); } catch (e) {} };

    // Twitch solo deja escribir (y enseñar tu mensaje) si sabe tus datos en ese canal.
    // A un invitado no se los dan, así que se le pasan los tuyos de la cuenta.
    function darDatos(canal) {
      if (!canal || conDatos.has(canal) || (!globales && !emisorFallo)) return;
      conDatos.add(canal);
      const t = globales ? globales.split(';').filter((x) => !/^(user-id|mod|subscriber)=/.test(x)).join(';') + ';' : 'badge-info=;badges=;color=;display-name=' + login + ';emote-sets=0;user-type=;';
      entregar('@' + t + 'mod=0;subscriber=0 :tmi.twitch.tv USERSTATE ' + canal);
    }

    function aEmisor(t) { if (emisor && emisorListo) try { WSNativo.prototype.send.call(emisor, t + '\r\n'); } catch (e) {} }

    function abrirEmisor() {
      if (emisor || !clave || !login) return;
      const e = emisor = new WSNativo('wss://irc-ws.chat.twitch.tv:443');
      emisorListo = false;
      const mandar = (t) => { try { WSNativo.prototype.send.call(e, t + '\r\n'); } catch (x) {} };
      WSNativo.prototype.addEventListener.call(e, 'open', () => {
        mandar('CAP REQ :twitch.tv/tags twitch.tv/commands');
        mandar('PASS ' + clave);
        mandar('NICK ' + login);
      });
      WSNativo.prototype.addEventListener.call(e, 'message', (ev) => {
        if (emisor !== e) return;
        for (const l of String(ev.data).split('\r\n')) {
          if (!l) continue;
          if (l.startsWith('PING')) { mandar('PONG' + l.slice(4)); continue; }
          const p = lineaChat(l);
          if (!p) continue;
          if (p.cmd === '001') {
            emisorListo = true; emisorFallo = false;
            const c = cola; cola = [];
            c.forEach(enviar);
          } else if (p.cmd === 'GLOBALUSERSTATE') {
            globales = p.tags;
            entregar(l);
            canales.forEach(darDatos);
          } else if (p.cmd === 'USERSTATE' && p.canal) {
            // Respuesta a tu mensaje (o a entrar en el canal): Twitch ya tiene tus datos reales.
            conDatos.add(p.canal);
            entregar(l);
            respuesta(p.canal, true);
          } else if (p.cmd === 'NOTICE') {
            if (!p.canal) { // la cuenta no se pudo usar (p. ej. sesión caducada)
              emisorFallo = true;
              canales.forEach(darDatos);
              pendientes.filter((x) => !x.hecho).forEach((x) => fallo(x));
              cerrarEmisor();
            } else { entregar(l); respuesta(p.canal, false); } // modo lento, baneo…: Twitch lo enseña
          } else if (p.cmd === 'WHISPER') entregar(l); // susurros: como con la conexión normal
          else if (p.cmd === 'RECONNECT') cerrarEmisor();
        }
      });
      WSNativo.prototype.addEventListener.call(e, 'close', () => {
        if (emisor !== e) return;
        emisor = null; emisorListo = false;
        cola = pendientes.filter((x) => !x.hecho && !x.enviado); // se mandan al volver a conectar
      });
    }

    function fallo(x) {
      x.hecho = true;
      clearTimeout(x.temp);
      pendientes = pendientes.filter((y) => y !== x);
      if (Date.now() - avisoMensaje > 4000) {
        avisoMensaje = Date.now();
        aviso('Modo incógnito: no se pudo enviar tu mensaje. Prueba otra vez o desactiva el modo incógnito');
      }
    }

    // El servidor contestó a algo de ese canal: a tu mensaje (ok) o con un aviso.
    function respuesta(canal, ok) {
      const x = pendientes.find((y) => y.canal === canal && !y.hecho);
      if (!x) return;
      if (x.entrando) { x.entrando = false; mandarYa(x); return; } // ya dentro: ahora sí el mensaje
      x.hecho = true;
      clearTimeout(x.temp);
      if (!ok) pendientes = pendientes.filter((y) => y !== x); // no salió: no llegará eco
      else setTimeout(() => { pendientes = pendientes.filter((y) => y !== x); }, 20000);
    }

    function mandarYa(x) {
      x.enviado = true;
      aEmisor(x.linea);
      clearTimeout(x.temp);
      x.temp = setTimeout(() => sinRespuesta(x), 5000);
      if (unidos.has(x.canal)) salirLuego(x.canal);
    }
    function salirLuego(canal) {
      clearTimeout(unidos.get(canal));
      unidos.set(canal, setTimeout(() => { unidos.delete(canal); aEmisor('PART ' + canal); }, 15000));
    }
    // Normalmente se puede escribir en un canal sin entrar en él. Si el servidor
    // no contesta, se entra un momento, se manda y se sale a los 15 s.
    function sinRespuesta(x) {
      if (x.hecho) return;
      if (x.intentoEntrando || !emisorListo) return fallo(x);
      necesitaEntrar = true;
      entrarYMandar(x);
    }
    function entrarYMandar(x) {
      x.intentoEntrando = true;
      x.entrando = true;
      if (unidos.has(x.canal)) { x.entrando = false; return mandarYa(x); }
      salirLuego(x.canal);
      aEmisor('JOIN ' + x.canal);
      clearTimeout(x.temp);
      x.temp = setTimeout(() => { if (x.entrando) { x.entrando = false; mandarYa(x); } }, 3000);
    }
    function enviar(x) {
      if (!emisorListo) { cola.push(x); abrirEmisor(); return; }
      if (necesitaEntrar && !x.intentoEntrando) entrarYMandar(x); else mandarYa(x);
    }

    // Tu mensaje: sale por la conexión con tu cuenta (sin entrar en el canal).
    function mensaje(linea) {
      const m = /^(?:@(\S+) )?PRIVMSG (#\S+) :(.*)$/i.exec(linea);
      if (!m) return;
      if (!clave) return aviso('Modo incógnito: no se pudo enviar tu mensaje');
      const x = { linea, canal: m[2].toLowerCase(), texto: m[3], nonce: etiqueta(m[1], 'client-nonce'), en: Date.now() };
      pendientes.push(x);
      x.temp = setTimeout(() => { if (!x.enviado) fallo(x); }, 15000);
      enviar(x);
    }

    // ¿Es el eco de un mensaje tuyo enviado por la conexión aparte? Twitch ya lo
    // enseñó al escribirlo, así que no se le pasa otra vez (saldría repetido).
    function esEco(l) {
      if (!pendientes.length || l.indexOf(' PRIVMSG ') === -1) return false;
      const m = /^(?:@(\S+) )?:([^!\s]+)!\S* PRIVMSG (#\S+) :(.*)$/.exec(l);
      if (!m || m[2].toLowerCase() !== login) return false;
      const nonce = etiqueta(m[1], 'client-nonce');
      const x = pendientes.find((y) => y.canal === m[3].toLowerCase() && (nonce && y.nonce ? y.nonce === nonce : y.texto === m[4]));
      if (!x) return false;
      if (!x.hecho) respuesta(x.canal, true);
      pendientes = pendientes.filter((y) => y !== x);
      return true;
    }

    // Lo que manda el servidor con el nombre anónimo se le enseña a Twitch con el
    // tuyo, para que el chat funcione como siempre. Este oyente es el primero.
    WSNativo.prototype.addEventListener.call(ws, 'message', (ev) => {
      if (!activo || !login || typeof ev.data !== 'string') return;
      let datos = ev.data;
      if (datos.indexOf(anonimo) !== -1) datos = datos.split(anonimo).join(login);
      const nuevos = [];
      const lineas = datos.split('\r\n').filter((l) => {
        if (esEco(l)) return false;
        const p = lineaChat(l);
        if (p && p.cmd === 'JOIN' && p.de === login && p.canal) { canales.add(p.canal); nuevos.push(p.canal); }
        else if (p && p.cmd === 'PART' && p.de === login && p.canal) { canales.delete(p.canal); conDatos.delete(p.canal); }
        return true;
      });
      datos = lineas.join('\r\n');
      if (datos !== ev.data) {
        if (!datos.replace(/\r\n/g, '')) { ev.stopImmediatePropagation(); return; }
        try { Object.defineProperty(ev, 'data', { value: datos, configurable: true }); } catch (e) {}
      }
      if (nuevos.length) setTimeout(() => nuevos.forEach(darDatos), 0); // justo después de "has entrado"
    });

    ws.send = function (datos) {
      if (typeof datos !== 'string') return WSNativo.prototype.send.call(this, datos);
      const sep = datos.indexOf('\r\n') !== -1 ? '\r\n' : '\n';
      const salida = [];
      let quitado = false;
      for (const linea of datos.split(sep)) {
        if (/^PASS /i.test(linea)) {
          activo = !!AJUSTES.incognito && !/^PASS SCHMOOPIIE/i.test(linea);
          if (activo) clave = linea.slice(5).trim(); // solo en memoria, para la conexión aparte
          salida.push(activo ? 'PASS SCHMOOPIIE' : linea); // al chat del canal no le llega tu clave
        } else if (activo && /^NICK /i.test(linea)) {
          login = linea.slice(5).trim().toLowerCase();
          salida.push('NICK ' + anonimo);
          setTimeout(abrirEmisor, 300);
          // Por si la conexión aparte no llega a funcionar: que al menos se pueda leer y escribir igual.
          setTimeout(() => { if (!globales) { emisorFallo = true; canales.forEach(darDatos); } }, 6000);
          if (!avisoIncognito && CONFIG.mostrarEstado) {
            avisoIncognito = true;
            setTimeout(() => aviso('Modo incógnito: no sales en la lista de espectadores (puedes escribir igual)'), 1500);
          }
        } else if (activo && /^USER /i.test(linea)) {
          salida.push('USER ' + anonimo + ' 8 * :' + anonimo); // también llevaría tu nombre
        } else if (activo && /^(?:@\S+ )?PRIVMSG /i.test(linea)) {
          quitado = true; // como invitado no se puede: sale por la conexión con tu cuenta
          mensaje(linea);
        } else salida.push(linea);
      }
      if (quitado && !salida.some((l) => l.trim())) return;
      return WSNativo.prototype.send.call(this, salida.join(sep));
    };
  }

  const WSNativo = window.WebSocket;
  if (WSNativo) {
    window.WebSocket = class WebSocket extends WSNativo {
      constructor(url, protocolos) {
        if (arguments.length > 1) super(url, protocolos); else super(url);
        try { if (RE_CHAT.test(String(url))) prepararChat(this); } catch (e) {}
      }
    };
  }

  // Al cambiar el modo se cierra el chat y Twitch lo vuelve a conectar solo, ya en el modo nuevo.
  function reconectarChat() {
    for (const ws of chats) { try { ws.close(); } catch (e) {} }
  }

  try { bc = new BroadcastChannel(CANAL); } catch (e) { return; }

  // ───────────── 3. Estado de cada VOD ─────────────
  // VOD -> { segs: Map(n -> {ini, dur, ext}), total, calidades: Map(dir -> nombre),
  //          estados: Map(dir -> Map(n -> 'ok'|'no')), guardados: Set(n), … }
  const vods = new Map();
  const porVideo = new Map(); // número del vídeo (/videos/N) -> VOD
  let vodActual = null;
  let ruta = location.pathname;
  const nombreDir = (v, dir) => v.calidades.get(dir) || dir.split('/').slice(-2, -1)[0];
  const videoDeRuta = () => (/^\/videos\/(\d+)/.exec(location.pathname) || [])[1] || '';

  // Al cambiar de página dentro de Twitch. Ojo: si el VOD ya estaba cargado (por
  // ejemplo, sonando en la página del canal), Twitch reutiliza el reproductor y
  // no vuelve a pedir su lista; por eso se reconoce el VOD por su número.
  function comprobarRuta() {
    if (location.pathname === ruta) return;
    ruta = location.pathname;
    const vod = porVideo.get(videoDeRuta());
    if (vod && vod === vodActual) return; // el mismo VOD que ya sonaba: todo sigue igual
    vodActual = null;
    if (guardado.activo) pararGuardadoTodo(); // se retoma al volver a ese VOD
    if (vod && vods.get(vod).segs) entrar(vod, vods.get(vod));
  }

  // Se empieza a ver un VOD (al abrirlo o al volver a él): se comprueba qué
  // trozos tienen el original, se avisa del resumen y se guarda lo que falte.
  function entrar(vod, v) {
    vodActual = vod;
    v.avisados.clear();
    cargarGuardados(vod, v);
    const comprobar = () => sondear(vod, v, v.dirActual).then(() => {
      if (vodActual !== vod) return;
      if (!v.sondeos.has(v.dirActual)) return comprobar(); // se canceló justo antes de volver
      resumen(vod, v, v.dirActual);
    });
    comprobar();
    guardarTodo(vod, v, true);
    pedirPintado();
  }

  function obtener(vod) {
    let v = vods.get(vod);
    if (!v) {
      v = { segs: null, orden: [], total: 0, calidades: new Map(), estados: new Map(), sondeos: new Map(),
            dirActual: '', avisados: new Set(), sugerido: false, guardados: new Set(), cargado: false,
            meta: null, lleno: false, cargaP: null, todoIntentado: false, videoId: '' };
      vods.set(vod, v);
    }
    return v;
  }

  function estadosDe(v, dir) {
    let e = v.estados.get(dir);
    if (!e) v.estados.set(dir, (e = new Map()));
    return e;
  }

  // Lo que se ve en la barra: original de Twitch > guardado > nada.
  function estadoFinal(v, n, estados) {
    const e = estados.get(n);
    if (e === 'ok') return 'ok';
    if (v.guardados.has(n)) return 'guardado';
    return e || 'pend';
  }

  bc.onmessage = (ev) => {
    const msg = ev.data || {};
    if (msg.tipo === 'latido') { vigia.latido = Date.now(); return; }
    if (msg.tipo === 'anuncio') { if (!msg.vod) notaAnuncioDirecto(msg); return avisoAnuncio(msg); }
    if (msg.tipo === 'recuadro') return avisoAnuncio({ modo: 'recuadro' });
    if (!msg.vod) return;
    comprobarRuta();
    const v = obtener(msg.vod);
    if (msg.tipo === 'calidades') {
      for (const c of msg.calidades) v.calidades.set(c.dir, c.nombre);
      if (msg.videoId) { v.videoId = msg.videoId; porVideo.set(msg.videoId, msg.vod); }
    } else if (msg.tipo === 'lista') {
      if (!v.segs) {
        v.segs = new Map();
        for (const [n, ini, dur, ext] of msg.segs) v.segs.set(n, { ini, dur, ext });
        v.orden = [...v.segs.keys()].sort((a, b) => a - b);
        v.total = msg.total;
      }
      if (!v.dirActual) v.dirActual = msg.dir;
      if (vodActual !== msg.vod) entrar(msg.vod, v);
      else sondear(msg.vod, v, v.dirActual);
    } else if (msg.tipo === 'calidad') {
      v.dirActual = msg.dir;
      if (v.segs) sondear(msg.vod, v, msg.dir);
    } else if (msg.tipo === 'seg') {
      // Lo que pasó de verdad al reproducir manda sobre la comprobación previa.
      estadosDe(v, msg.dir).set(msg.n, msg.ok ? 'ok' : 'no');
    } else if (msg.tipo === 'audio') {
      encolarGuardado(msg.vod, v, msg.n, msg.adts, msg.desfase);
    }
    pedirPintado();
  };

  // ¿Existe el trozo original? Ojo: Twitch rechaza (403) las peticiones
  // parciales (Range) a estos archivos aunque existan, así que se usa HEAD.
  async function existe(url) {
    try {
      const r = await fetch(url, { method: 'HEAD', cache: 'no-store', signal: AbortSignal.timeout(15000) });
      if (r.ok) return true;
      if (r.status === 403 || r.status === 404) return false;
    } catch (e) {
      // Un 403 a HEAD llega sin cabeceras CORS y se ve como error de red:
      // se confirma con un GET que se corta en cuanto llega la respuesta.
    }
    const ac = new AbortController();
    const reloj = setTimeout(() => ac.abort(), 15000);
    try {
      const r = await fetch(url, { signal: ac.signal, cache: 'no-store' });
      ac.abort();
      if (r.ok) return true;
      if (r.status === 403 || r.status === 404) return false;
      return null;
    } catch (e) {
      return null; // fallo de red: no se sabe
    } finally {
      clearTimeout(reloj);
    }
  }

  // Trozos muteados seguidos = un tramo.
  function grupos(v) {
    const out = [];
    for (const n of v.orden) {
      const g = out[out.length - 1];
      if (g && n === g[g.length - 1] + 1) g.push(n);
      else out.push([n]);
    }
    return out;
  }

  async function enCola(tareas, cuantas) {
    let i = 0;
    const trabajar = async () => {
      while (i < tareas.length) {
        const t = tareas[i++];
        try { await t(); } catch (e) {}
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, cuantas) }, trabajar));
  }

  // Comprueba los trozos en la calidad que se está reproduciendo. Uno a uno:
  // Twitch borra el original en cuanto mutea un tramo y solo quedan copias
  // sueltas en su red, así que dentro de un mismo tramo unos están y otros no.
  // Devuelve una promesa (la misma si ya se está comprobando).
  function sondear(vod, v, dir) {
    if (!v.sondeos.has(dir)) {
      v.sondeos.set(dir, (async () => {
        const estados = estadosDe(v, dir);
        let cancelado = false;
        await enCola(v.orden.filter((n) => !estados.has(n)).map((n) => async () => {
          if (vodActual !== vod) { cancelado = true; return; }
          const ok = await existe(dir + n + '.' + v.segs.get(n).ext);
          if (ok !== null && !estados.has(n)) { estados.set(n, ok ? 'ok' : 'no'); pedirPintado(); }
        }), CONFIG.sondeosALaVez);
        if (cancelado) { v.sondeos.delete(dir); return; } // se cambió de VOD; se repite si vuelve
        resumen(vod, v, dir);
      })());
    }
    return v.sondeos.get(dir);
  }

  // Cada calidad conserva el audio original en tramos distintos (la más alta
  // suele tenerlo en más). Cuenta, en las demás calidades, cuántos tramos
  // tienen audio mirando sus extremos, y devuelve la mejor.
  async function mejorCalidad(v, dir, gs) {
    const otras = [...v.calidades.keys()].filter((d) => d !== dir);
    if (!otras.length) return null;
    const cuentas = new Map(otras.map((d) => [d, 0]));
    const tareas = [];
    for (const d of otras) {
      for (const g of gs) {
        tareas.push(async () => {
          const extremos = g.length > 1 ? [g[0], g[g.length - 1]] : [g[0]];
          const res = await Promise.all(extremos.map((n) => existe(d + n + '.' + v.segs.get(n).ext)));
          if (res.every((x) => x === true)) cuentas.set(d, cuentas.get(d) + 1);
        });
      }
    }
    await enCola(tareas, CONFIG.sondeosALaVez);
    let mejor = null;
    for (const d of otras) if (!mejor || cuentas.get(d) > cuentas.get(mejor)) mejor = d;
    return { nombre: nombreDir(v, mejor), cuenta: cuentas.get(mejor) };
  }

  let pistaGuardar = false;
  async function resumen(vod, v, dir) {
    if (vod !== vodActual || dir !== v.dirActual || v.avisados.has(dir)) return;
    v.avisados.add(dir);
    const estados = estadosDe(v, dir);
    const gs = grupos(v);
    const todos = (g, e) => g.every((n) => estadoFinal(v, n, estados) === e);
    const ok = gs.filter((g) => todos(g, 'ok')).length;
    const conAudio = gs.filter((g) => g.every((n) => /^(ok|guardado)$/.test(estadoFinal(v, n, estados)))).length;
    const calidad = nombreDir(v, dir);
    let texto;
    if (ok === gs.length) texto = 'Audio original disponible en todos los tramos muteados (' + calidad + ')';
    else if (ok > 0) texto = 'Audio recuperable en ' + ok + ' de ' + gs.length + ' tramos muteados (' + calidad + ')';
    else texto = 'No hay audio original en ' + calidad;
    if (conAudio > ok) texto += ' · ' + (conAudio - ok) + ' más con tu audio guardado';
    if (ok > 0 && !AJUSTES.guardarAudio && !pistaGuardar) {
      pistaGuardar = true; // una vez por pestaña
      texto += '. Para guardarlo, activa «Guardar el audio recuperado» en el botón del altavoz de arriba';
    }
    if (conAudio < gs.length && CONFIG.sugerirCalidad && !v.sugerido) {
      v.sugerido = true;
      const mejor = await mejorCalidad(v, dir, gs);
      if (mejor && mejor.cuenta > ok) {
        texto += '. En ' + mejor.nombre + ' hay audio original en ' + mejor.cuenta + ' de ' + gs.length +
          ': cambia la calidad en ⚙';
      } else if (mejor && conAudio === 0) {
        texto = 'Twitch ya no conserva el audio original de este VOD';
      }
    }
    if (CONFIG.mostrarEstado && vod === vodActual) aviso(texto);
  }

  // ───────────── 4. Pintar la barra ─────────────
  let temporizador = 0;
  function pedirPintado() {
    if (!CONFIG.marcarTramos || temporizador) return;
    temporizador = setTimeout(() => { temporizador = 0; pintar(); }, 100);
  }

  // Une trozos seguidos con el mismo estado para no llenar la barra de piezas.
  function tramosDe(v, estados) {
    const out = [];
    for (const n of v.orden) {
      const s = v.segs.get(n);
      const estado = estadoFinal(v, n, estados);
      const u = out[out.length - 1];
      if (u && u.estado === estado && Math.abs(u.fin - s.ini) < 0.5) u.fin = s.ini + s.dur;
      else out.push({ estado, ini: s.ini, fin: s.ini + s.dur });
    }
    return CONFIG.ocultarSinAudio ? out.filter((t) => t.estado !== 'no') : out;
  }

  function pintar() {
    comprobarRuta();
    const v = vodActual ? vods.get(vodActual) : null;
    const video = document.querySelector('video');
    let dur = v && v.segs ? v.total : 0;
    // Si la duración no cuadra, la lista es de otro vídeo: no se pinta nada.
    if (dur && video && isFinite(video.duration) && video.duration > 0 && Math.abs(video.duration - dur) > 5) dur = 0;
    const tramos = dur ? tramosDe(v, estadosDe(v, v.dirActual)) : [];
    const firma = dur
      ? dur + '|' + tramos.map((t) => t.estado + t.ini.toFixed(1) + '-' + t.fin.toFixed(1)).join(',')
      : '';
    for (const barra of document.querySelectorAll('.seekbar-bar')) {
      const actuales = barra.querySelectorAll(':scope > .tvsm-tramo');
      if ((barra.dataset.tvsm || '') === firma && actuales.length === tramos.length) { progreso(barra); continue; }
      actuales.forEach((n) => n.remove());
      if (!firma) { delete barra.dataset.tvsm; delete barra.dataset.tvsmOn; continue; }
      barra.dataset.tvsm = firma;
      barra.dataset.tvsmOn = '';
      if (getComputedStyle(barra).direction === 'rtl') barra.style.setProperty('--tvsm-dir', 'to left');
      // Antes del "tirador", igual que las marcas de Twitch.
      const tirador = barra.querySelector(':scope > span:not(.seekbar-segment):not(.tvsm-tramo)');
      for (const t of tramos) {
        const a = (t.ini / dur) * 100, w = Math.max(((t.fin - t.ini) / dur) * 100, 0.0001);
        const s = document.createElement('span');
        s.className = 'tvsm-tramo tvsm-' + t.estado;
        s.style.insetInlineStart = a + '%';
        s.style.width = w + '%';
        s.style.setProperty('--a', String(a));
        s.style.setProperty('--w', String(w));
        barra.insertBefore(s, tirador);
      }
      progreso(barra);
      vigilarBarra(barra);
    }
  }

  // Dónde va el vídeo, en % de la barra: se copia del "tirador" de Twitch, así
  // el corte claro/oscuro coincide siempre con la parte morada (también al arrastrar).
  function progreso(barra) {
    if (!barra.hasAttribute('data-tvsm-on')) return;
    const tirador = barra.querySelector(':scope > span:not(.seekbar-segment):not(.tvsm-tramo)');
    let p = tirador ? parseFloat(tirador.style.insetInlineStart || tirador.style.left) : NaN;
    if (!isFinite(p)) {
      const video = document.querySelector('video');
      p = video && video.duration > 0 ? (video.currentTime / video.duration) * 100 : 0;
    }
    const valor = String(Math.round(p * 1000) / 1000);
    if (barra.style.getPropertyValue('--tvsm-p') !== valor) barra.style.setProperty('--tvsm-p', valor);
  }

  // Twitch mueve el tirador varias veces por segundo: se sigue con un observador
  // (barato, sin bucles de animación).
  const barrasVigiladas = new WeakSet();
  function vigilarBarra(barra) {
    if (barrasVigiladas.has(barra)) return;
    barrasVigiladas.add(barra);
    new MutationObserver(() => progreso(barra))
      .observe(barra, { subtree: true, attributes: true, attributeFilter: ['style'] });
  }

  // ───────────── 5. Audio guardado (IndexedDB, Opus comprimido) ─────────────
  let bdPromesa = null;
  function bd() {
    if (!bdPromesa) {
      bdPromesa = new Promise((ok, mal) => {
        const r = indexedDB.open('tvsm-audio', 1);
        r.onupgradeneeded = () => {
          const db = r.result;
          db.createObjectStore('trozos', { keyPath: 'clave' }).createIndex('vod', 'vod');
          db.createObjectStore('vods', { keyPath: 'vod' });
        };
        r.onsuccess = () => ok(r.result);
        r.onerror = () => { bdPromesa = null; mal(r.error); };
      });
    }
    return bdPromesa;
  }
  const pedir = (req) => new Promise((ok, mal) => { req.onsuccess = () => ok(req.result); req.onerror = () => mal(req.error); });
  const terminar = (tx) => new Promise((ok, mal) => { tx.oncomplete = () => ok(); tx.onerror = tx.onabort = () => mal(tx.error); });

  async function bdNumeros(vod) {
    const tx = (await bd()).transaction('trozos', 'readonly');
    const claves = await pedir(tx.objectStore('trozos').index('vod').getAllKeys(IDBKeyRange.only(vod)));
    return claves.map((c) => Number(String(c).split('|').pop()));
  }
  async function bdTrozo(vod, n) {
    const tx = (await bd()).transaction('trozos', 'readonly');
    return pedir(tx.objectStore('trozos').get(vod + '|' + n));
  }
  async function bdVods() {
    const tx = (await bd()).transaction('vods', 'readonly');
    return pedir(tx.objectStore('vods').getAll());
  }
  async function bdTocar(vod) {
    const tx = (await bd()).transaction('vods', 'readwrite');
    const s = tx.objectStore('vods');
    const x = await pedir(s.get(vod));
    if (x) { x.usado = Date.now(); s.put(x); }
    await terminar(tx);
  }
  async function bdBorrarVod(vod) {
    if (guardado.activo && guardado.vod === vod) pararGuardadoTodo();
    const tx = (await bd()).transaction(['trozos', 'vods'], 'readwrite');
    const t = tx.objectStore('trozos');
    const claves = await pedir(t.index('vod').getAllKeys(IDBKeyRange.only(vod)));
    for (const c of claves) t.delete(c);
    tx.objectStore('vods').delete(vod);
    await terminar(tx);
    const v = vods.get(vod);
    if (v) { v.guardados.clear(); v.lleno = false; }
    bc.postMessage({ tipo: 'guardados', vod, ns: [], reiniciar: true });
    reproductor.cache.clear();
    pedirPintado();
  }

  // Todo el audio guardado a un archivo, para llevarlo a otro navegador (el script
  // del móvil lo importa). Formato: "TVSMAUD1", tamaño de la cabecera (4 bytes),
  // cabecera JSON con los registros y, detrás, los datos de audio seguidos.
  async function exportarAudio() {
    const tx = (await bd()).transaction(['trozos', 'vods'], 'readonly');
    const lista = await pedir(tx.objectStore('vods').getAll());
    const trozos = await pedir(tx.objectStore('trozos').getAll());
    if (!trozos.length) return 0;
    const partes = [];
    let pos = 0;
    const meter = (b) => {
      if (!b || !b.byteLength) return null;
      partes.push(b);
      pos += b.byteLength;
      return [pos - b.byteLength, b.byteLength];
    };
    const cab = { formato: 'tvsm-audio', version: 1, creado: Date.now(), vods: lista,
      trozos: trozos.map((t) => Object.assign({}, t, { datos: meter(t.datos), tamanos: meter(t.tamanos), desc: meter(t.desc) })) };
    const json = new TextEncoder().encode(JSON.stringify(cab));
    const largo = new Uint8Array(4);
    new DataView(largo.buffer).setUint32(0, json.length, true);
    const blob = new Blob([new TextEncoder().encode('TVSMAUD1'), largo, json, ...partes], { type: 'application/octet-stream' });
    const a = el('a', { href: URL.createObjectURL(blob), download: 'audio-twitch-' + new Date().toISOString().slice(0, 10) + '.tvsm' });
    (document.body || document.documentElement).appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    return trozos.length;
  }

  function cargarGuardados(vod, v) {
    if (!v.cargaP) {
      v.cargaP = (async () => {
        try {
          const ns = await bdNumeros(vod);
          for (const n of ns) v.guardados.add(n);
          if (ns.length) {
            bc.postMessage({ tipo: 'guardados', vod, ns });
            bdTocar(vod).catch(() => {});
            pedirPintado();
          }
        } catch (e) {}
      })();
    }
    return v.cargaP;
  }

  // Título y canal del VOD, para la lista del menú.
  async function metaVod(v) {
    if (v.meta) return v.meta;
    // Por el número que dio el reproductor: el VOD puede estar sonando en la página del canal.
    const videoId = v.videoId || videoDeRuta();
    const meta = { videoId, canal: '', titulo: videoId === videoDeRuta() ? document.title.replace(/\s*-\s*Twitch\s*$/, '') : '' };
    if (videoId) {
      try {
        const j = await (await fetch('https://gql.twitch.tv/gql', {
          method: 'POST', headers: { 'Client-ID': 'kimne78kx3ncx6brgo4mv6wki5h1ko', 'Content-Type': 'application/json' },
          body: JSON.stringify({ query: 'query { video(id: "' + videoId + '") { title owner { displayName } } }' }),
          signal: AbortSignal.timeout(10000),
        })).json();
        const vid = j && j.data && j.data.video;
        if (vid) { meta.titulo = vid.title || meta.titulo; meta.canal = (vid.owner && vid.owner.displayName) || ''; }
      } catch (e) {}
    }
    return (v.meta = meta);
  }

  // AAC original -> Opus mono a CONFIG.kbpsGuardado (unas 6 veces más pequeño).
  async function comprimir(adts) {
    const oc = new OfflineAudioContext(1, 1, 48000);
    const ab = await oc.decodeAudioData(adts.buffer.slice(adts.byteOffset, adts.byteOffset + adts.byteLength));
    const n = ab.length, mono = new Float32Array(n);
    for (let c = 0; c < ab.numberOfChannels; c++) {
      const ch = ab.getChannelData(c);
      for (let i = 0; i < n; i++) mono[i] += ch[i] / ab.numberOfChannels;
    }
    const partes = [];
    let desc = null, durTrozo = 20000, error = null;
    const enc = new AudioEncoder({
      output: (trozo, meta) => {
        const b = new Uint8Array(trozo.byteLength);
        trozo.copyTo(b);
        partes.push(b);
        if (trozo.duration) durTrozo = trozo.duration;
        const dsc = meta && meta.decoderConfig && meta.decoderConfig.description;
        if (dsc && !desc) desc = (dsc instanceof ArrayBuffer ? dsc : dsc.buffer.slice(dsc.byteOffset, dsc.byteOffset + dsc.byteLength)).slice(0);
      },
      error: (e) => { error = e; },
    });
    enc.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: 1, bitrate: CONFIG.kbpsGuardado * 1000 });
    enc.encode(new AudioData({ format: 'f32-planar', sampleRate: 48000, numberOfFrames: n, numberOfChannels: 1, timestamp: 0, data: mono }));
    await enc.flush();
    enc.close();
    if (error) throw error;
    const total = partes.reduce((s, b) => s + b.length, 0);
    const datos = new Uint8Array(total), tamanos = new Uint16Array(partes.length);
    let o = 0;
    partes.forEach((b, i) => { datos.set(b, o); o += b.length; tamanos[i] = b.length; });
    return { datos: datos.buffer, tamanos: tamanos.buffer, durTrozo, desc };
  }

  // Devuelve una promesa: true si el trozo quedó guardado.
  let colaGuardado = Promise.resolve();
  function encolarGuardado(vod, v, n, adts, desfase) {
    if (!AJUSTES.guardarAudio || v.lleno || v.guardados.has(n) || !v.segs || !v.segs.has(n)) return Promise.resolve(false);
    v.guardados.add(n); // reservado: evita guardarlo dos veces
    return (colaGuardado = colaGuardado.then(async () => {
      try {
        const s = v.segs.get(n);
        // Con tope de tiempo: si un trozo se atasca, no se queda parada toda la cola.
        const c = await Promise.race([comprimir(adts),
          new Promise((ok, mal) => setTimeout(() => mal(new Error('tiempo')), 30000))]);
        const meta = await metaVod(v);
        const reg = { clave: vod + '|' + n, vod, n, ini: s.ini, dur: s.dur, desfase, datos: c.datos, tamanos: c.tamanos,
                      durTrozo: c.durTrozo, desc: c.desc, bytes: c.datos.byteLength + c.tamanos.byteLength };
        const tx = (await bd()).transaction(['trozos', 'vods'], 'readwrite');
        tx.objectStore('trozos').put(reg);
        const sv = tx.objectStore('vods');
        const x = (await pedir(sv.get(vod))) || { vod, videoId: meta.videoId, canal: meta.canal, titulo: meta.titulo,
                                                   bytes: 0, segundos: 0, trozos: 0, creado: Date.now() };
        x.bytes += reg.bytes; x.segundos += s.dur; x.trozos++; x.usado = Date.now();
        sv.put(x);
        await terminar(tx);
        bc.postMessage({ tipo: 'guardados', vod, ns: [n] });
        if (!(await aplicarLimite(vod))) {
          v.lleno = true;
          aviso('Límite de espacio alcanzado: ya no se guarda más audio de este VOD (cámbialo en el menú)');
        }
        refrescarPanel();
        pedirPintado();
        return true;
      } catch (e) {
        v.guardados.delete(n);
        if (CONFIG.debug) console.warn('[tvsm] no se pudo guardar', n, e);
        return false;
      }
    }));
  }

  // Si se pasa del límite, borra los VODs usados hace más tiempo (nunca el actual).
  async function aplicarLimite(vodClave) {
    const lista = (await bdVods()).sort((a, b) => (a.usado || 0) - (b.usado || 0));
    let total = lista.reduce((s, x) => s + x.bytes, 0);
    const limite = AJUSTES.limiteMB * 1048576;
    for (const x of lista) {
      if (total <= limite) break;
      if (x.vod === vodClave) continue;
      await bdBorrarVod(x.vod);
      total -= x.bytes;
    }
    return total <= limite;
  }

  // ── Guardar todo el VOD en segundo plano ──
  // Con "Guardar" activado, al abrir un VOD se guarda el audio de TODOS los
  // tramos que aún tienen el original (no solo de los que se reproducen). Cada
  // trozo se baja en la calidad más ligera que lo conserve (sin guardarlo en la
  // caché del navegador) y de él solo se queda el audio comprimido.
  const guardado = { id: 0, vod: null, activo: false, total: 0, hechos: 0, nuevos: 0, sin: 0 };
  const inicios = new Map(); // carpeta de calidad -> datos de su init-0.mp4

  function calidadesLigeras(vod, v) {
    const dirs = new Set(v.calidades.keys());
    if (v.dirActual) dirs.add(v.dirActual);
    dirs.add(vod + 'audio_only/'); // el reproductor no siempre la pide, pero suele existir
    const peso = (d) => {
      const s = nombreDir(v, d) + ' ' + d;
      if (/audio/i.test(s)) return 0;
      const m = /(\d{3,4})p(\d+)?/.exec(s);
      return m ? Number(m[1]) * 1000 + Number(m[2] || 30) : 1e9; // la "fuente" sin nombre, al final
    };
    return [...dirs].sort((a, b) => peso(a) - peso(b));
  }

  async function bajarAudio(dir, n, ext) {
    let r, buf;
    try {
      r = await fetch(dir + n + '.' + ext, { cache: 'no-store', signal: AbortSignal.timeout(90000) });
      if (!r.ok) { try { r.body && r.body.cancel(); } catch (e) {} return null; }
      buf = await r.arrayBuffer();
    } catch (e) { return null; }
    if (ext === 'ts') return AUDIO.audioDeTs(buf);
    if (!inicios.has(dir)) {
      inicios.set(dir, fetch(dir + 'init-0.mp4', { cache: 'no-store', signal: AbortSignal.timeout(30000) })
        .then((x) => (x.ok ? x.arrayBuffer() : null)).then((b) => b && AUDIO.leerInit(b)).catch(() => null)
        .then((x) => { if (!x) inicios.delete(dir); return x; }));
    }
    return AUDIO.audioDeMp4(buf, await inicios.get(dir));
  }

  function pararGuardadoTodo() {
    guardado.id++;
    guardado.activo = false;
    pintarProgreso();
  }

  async function guardarTodo(vod, v, forzar) {
    if (!AJUSTES.guardarAudio || !v.segs || v.lleno) return;
    if (guardado.activo && guardado.vod === vod) return;
    if (v.todoIntentado && !forzar) return;
    const id = ++guardado.id;
    await cargarGuardados(vod, v); // para no volver a bajar lo que ya está guardado
    const sigue = () => guardado.id === id && AJUSTES.guardarAudio && vodActual === vod && !v.lleno;
    if (!sigue()) return;
    const pendientes = new Set(v.orden.filter((n) => !v.guardados.has(n)));
    v.todoIntentado = true;
    if (!pendientes.size) return;
    // El porcentaje es del VOD entero: si ya había trozos guardados, se sigue desde ahí.
    const total = v.orden.length;
    Object.assign(guardado, { vod, activo: true, total, hechos: total - pendientes.size, nuevos: 0, sin: 0 });
    pintarProgreso();

    // Twitch borra el original en cuanto mutea y solo quedan copias sueltas en su
    // red: cada trozo puede estar en unas calidades y no en otras. Así que se
    // prueba trozo a trozo, de la calidad más ligera a la más pesada. Las que aún
    // no han dado ninguno y ya fallaron varias veces solo se prueban de vez en cuando.
    const dirs = calidadesLigeras(vod, v);
    const aciertos = new Map(dirs.map((d) => [d, 0]));
    const fallos = new Map(dirs.map((d) => [d, 0]));
    let vuelta = 0;
    const calidadesPara = (n) => {
      const tanteo = vuelta++ % 10 === 0;
      return dirs.filter((d) => {
        const e = estadosDe(v, d).get(n);
        return e !== 'no' && (e === 'ok' || aciertos.get(d) > 0 || fallos.get(d) < 6 || tanteo);
      });
    };
    // Primero los trozos que vienen a continuación de donde va el vídeo (para que
    // suenen cuanto antes) y luego los de atrás.
    const siguiente = () => {
      const video = document.querySelector('video');
      const t = video && isFinite(video.currentTime) && Math.abs(video.duration - v.total) <= 5 ? video.currentTime : 0;
      let atras = null;
      for (const n of v.orden) {
        if (!pendientes.has(n)) continue;
        const s = v.segs.get(n);
        if (s.ini + s.dur > t) return n;
        if (atras === null) atras = n;
      }
      return atras;
    };
    const contar = (bien) => {
      guardado.hechos++;
      if (bien) guardado.nuevos++; else guardado.sin++;
      pintarProgreso();
    };
    const trabajar = async () => {
      for (let n = siguiente(); n !== null && sigue(); n = siguiente()) {
        pendientes.delete(n);
        if (v.guardados.has(n)) { contar(true); continue; } // lo guardó el reproductor mientras tanto
        const ext = v.segs.get(n).ext;
        let a = null;
        for (const d of calidadesPara(n)) {
          try { a = await bajarAudio(d, n, ext); } catch (e) { a = null; }
          if (!sigue()) return;
          if (a) { aciertos.set(d, aciertos.get(d) + 1); break; }
          fallos.set(d, fallos.get(d) + 1);
        }
        contar(a ? await encolarGuardado(vod, v, n, a.adts, a.desfase) : false);
      }
    };
    await Promise.all([trabajar(), trabajar(), trabajar()]);

    if (guardado.id !== id) { v.todoIntentado = false; return; } // se canceló: se retoma al volver al VOD
    guardado.activo = false;
    pintarProgreso();
    if (!sigue()) { v.todoIntentado = false; return; }
    if (!CONFIG.mostrarEstado) return;
    const hay = v.orden.filter((n) => v.guardados.has(n));
    const min = Math.max(1, Math.round(hay.reduce((s, n) => s + v.segs.get(n).dur, 0) / 60)) + ' min';
    if (hay.length === v.orden.length) aviso('Audio de este VOD guardado: todos los tramos muteados (' + min + ')');
    else if (hay.length) aviso('Audio guardado en ' + hay.length + ' de ' + v.orden.length + ' trozos muteados (' + min + '); el resto ya no tiene el original en Twitch');
    else aviso('No se pudo guardar audio: Twitch ya no tiene el original de estos tramos');
  }

  // El mensajito con el círculo girando y la línea del menú.
  function pintarProgreso() {
    const activo = guardado.activo && guardado.vod === vodActual;
    const pct = guardado.total ? Math.floor((guardado.hechos / guardado.total) * 100) : 0;
    let p = document.getElementById('tvsm-progreso');
    if (!activo || !CONFIG.mostrarEstado) { if (p) p.remove(); }
    else {
      if (!p) {
        p = el('div', { id: 'tvsm-progreso' }, [el('div', { className: 'tvsm-circulo' }), el('div', {}, [el('b', {}, 'Guardando audio del VOD'), el('small')])]);
        cajaAvisos().append(p);
      }
      p.querySelector('.tvsm-circulo').textContent = pct + '%';
      p.querySelector('small').textContent = guardado.hechos + ' de ' + guardado.total + ' trozos';
    }
    const linea = panelAbierto() && panel.querySelector('#tvsm-estado-vod');
    if (linea) linea.replaceChildren(...estadoVod());
  }

  function estadoVod() {
    const v = vodActual ? vods.get(vodActual) : null;
    if (!v || !v.segs) return [];
    if (guardado.activo && guardado.vod === vodActual) {
      const pct = Math.floor((guardado.hechos / guardado.total) * 100);
      return [el('span', { className: 'tvsm-circulo' }, pct + '%'),
        el('span', {}, 'Guardando este VOD: ' + guardado.hechos + ' de ' + guardado.total + ' trozos')];
    }
    const total = v.orden.length, hay = v.orden.filter((n) => v.guardados.has(n)).length;
    if (hay) return [el('span', {}, 'Este VOD: audio guardado en ' + hay + ' de ' + total + ' trozos muteados')];
    if (!AJUSTES.guardarAudio && [...v.estados.values()].some((e) => [...e.values()].includes('ok'))) {
      return [el('span', {}, 'Este VOD tiene audio recuperable: activa la casilla de arriba para guardarlo')];
    }
    return [];
  }

  // ───────────── 6. Reproducir el audio guardado encima del VOD ─────────────
  // Solo en trozos donde Twitch ya no da el original. Se sincroniza con el
  // vídeo: si se pausa, se salta o se desfasa, se vuelve a cuadrar.
  const reproductor = { ctx: null, gain: null, fuentes: new Map(), ancla: null, cache: new Map(), cargando: new Set(), video: null };

  function pararTodo() {
    for (const f of reproductor.fuentes.values()) { try { f.stop(); } catch (e) {} }
    reproductor.fuentes.clear();
    reproductor.ancla = null;
  }

  async function prepararTrozo(vod, n) {
    const clave = vod + '|' + n;
    if (reproductor.cache.has(clave) || reproductor.cargando.has(clave)) return;
    reproductor.cargando.add(clave);
    try {
      const reg = await bdTrozo(vod, n);
      if (!reg) return;
      const frames = [];
      let error = null;
      const dec = new AudioDecoder({ output: (a) => frames.push(a), error: (e) => { error = e; } });
      dec.configure(Object.assign({ codec: 'opus', sampleRate: 48000, numberOfChannels: 1 }, reg.desc ? { description: reg.desc } : {}));
      const datos = new Uint8Array(reg.datos), tam = new Uint16Array(reg.tamanos);
      let p = 0;
      for (let i = 0; i < tam.length; i++) {
        dec.decode(new EncodedAudioChunk({ type: 'key', timestamp: i * reg.durTrozo, duration: reg.durTrozo, data: datos.subarray(p, p + tam[i]) }));
        p += tam[i];
      }
      await dec.flush();
      dec.close();
      if (error) throw error;
      let total = 0;
      for (const f of frames) total += f.numberOfFrames;
      const buf = new AudioBuffer({ length: Math.max(1, total), numberOfChannels: 1, sampleRate: 48000 });
      const canal = buf.getChannelData(0);
      let o = 0;
      for (const f of frames) {
        const tmp = new Float32Array(f.numberOfFrames);
        f.copyTo(tmp, { planeIndex: 0, format: 'f32-planar' });
        canal.set(tmp, o);
        o += f.numberOfFrames;
        f.close();
      }
      reproductor.cache.set(clave, { buf, desfase: reg.desfase || 0 });
      while (reproductor.cache.size > 12) reproductor.cache.delete(reproductor.cache.keys().next().value);
    } catch (e) {
      if (CONFIG.debug) console.warn('[tvsm] no se pudo leer el audio guardado', n, e);
    } finally {
      reproductor.cargando.delete(clave);
    }
  }

  function vigilarVideo(video) {
    if (reproductor.video === video) return;
    reproductor.video = video;
    for (const ev of ['pause', 'seeking', 'ratechange', 'waiting', 'emptied']) video.addEventListener(ev, pararTodo);
    for (const ev of ['playing', 'seeked']) video.addEventListener(ev, () => setTimeout(tic, 0));
  }

  function tic() {
    const v = vodActual ? vods.get(vodActual) : null;
    if (!v || !v.segs || !v.guardados.size) { if (reproductor.fuentes.size) pararTodo(); return; }
    const video = document.querySelector('video');
    if (!video) return pararTodo();
    vigilarVideo(video);
    if (video.paused || video.seeking || video.readyState < 3 || !video.playbackRate) return pararTodo();
    // Si la duración no cuadra, el reproductor aún tiene otro vídeo (justo al cambiar de VOD).
    if (isFinite(video.duration) && video.duration > 0 && Math.abs(video.duration - v.total) > 5) return pararTodo();
    const estados = estadosDe(v, v.dirActual);
    const t = video.currentTime;
    // ¿Hay algo que poner en los próximos segundos?
    const ventana = v.orden.filter((n) => {
      const s = v.segs.get(n);
      return s.ini + s.dur > t && s.ini < t + 6 && v.guardados.has(n) && estados.get(n) === 'no';
    });
    if (!ventana.length) { if (reproductor.fuentes.size) pararTodo(); return; }
    for (const n of ventana) prepararTrozo(vodActual, n);

    if (!reproductor.ctx) {
      reproductor.ctx = new AudioContext();
      reproductor.gain = reproductor.ctx.createGain();
      reproductor.gain.connect(reproductor.ctx.destination);
    }
    const ctx = reproductor.ctx;
    if (ctx.state !== 'running') { ctx.resume().catch(() => {}); return; }
    reproductor.gain.gain.value = video.muted ? 0 : video.volume;

    const A0 = reproductor.ancla;
    if (A0) {
      const esperado = A0.vid + (ctx.currentTime - A0.ctx) * A0.rate;
      if (Math.abs(esperado - t) > 0.15 || A0.rate !== video.playbackRate || A0.vod !== vodActual) pararTodo();
    }
    if (!reproductor.ancla) reproductor.ancla = { vid: t, ctx: ctx.currentTime, rate: video.playbackRate, vod: vodActual };
    const A = reproductor.ancla;

    for (const n of ventana) {
      if (reproductor.fuentes.has(n)) continue;
      const c = reproductor.cache.get(vodActual + '|' + n);
      if (!c) continue;
      const s = v.segs.get(n);
      const iniAudio = s.ini + c.desfase;      // segundo del vídeo donde empieza este audio
      const fin = s.ini + s.dur;
      const desde = Math.max(t, s.ini, iniAudio);
      const offset = desde - iniAudio;
      if (fin <= desde || offset >= c.buf.duration) continue;
      const src = ctx.createBufferSource();
      src.buffer = c.buf;
      src.playbackRate.value = A.rate;
      src.connect(reproductor.gain);
      src.start(Math.max(ctx.currentTime, A.ctx + (desde - A.vid) / A.rate), offset, Math.min(fin - desde, c.buf.duration - offset));
      src.onended = () => { if (reproductor.fuentes.get(n) === src) reproductor.fuentes.delete(n); };
      reproductor.fuentes.set(n, src);
    }
  }
  setInterval(tic, 250);

  // ───────────── 7. Menú en la barra superior ─────────────
  const SVGNS = 'http://www.w3.org/2000/svg';
  function el(tag, props, hijos) {
    const e = document.createElement(tag);
    if (props) for (const k in props) {
      if (k === 'style') e.style.cssText = props[k];
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), props[k]);
      else if (k in e && k !== 'list') e[k] = props[k];
      else e.setAttribute(k, props[k]);
    }
    for (const h of [].concat(hijos || [])) if (h != null) e.append(h);
    return e;
  }
  function icono() {
    const s = document.createElementNS(SVGNS, 'svg');
    s.setAttribute('width', '20'); s.setAttribute('height', '20'); s.setAttribute('viewBox', '0 0 24 24');
    s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor'); s.setAttribute('stroke-width', '2');
    s.setAttribute('stroke-linecap', 'round'); s.setAttribute('stroke-linejoin', 'round');
    for (const d of ['M4 9v6h4l5 4V5L8 9H4z', 'M16.5 8.5a5 5 0 0 1 0 7', 'M19.5 5.5a9 9 0 0 1 0 13']) {
      const p = document.createElementNS(SVGNS, 'path');
      p.setAttribute('d', d);
      s.append(p);
    }
    return s;
  }

  let panel = null;
  const panelAbierto = () => !!(panel && panel.isConnected);

  function montarBoton() {
    if (document.getElementById('tvsm-boton')) return montarClaqueta();
    const grupo = document.querySelector('.top-nav__menu > div:last-child');
    if (!grupo) return;
    const b = el('button', {
      id: 'tvsm-boton', type: 'button', title: 'Audio de VODs y anuncios', 'aria-label': 'Audio de VODs y anuncios',
      'aria-expanded': 'false', onclick: (e) => { e.stopPropagation(); panelAbierto() ? cerrarPanel() : abrirPanel(); },
    }, icono());
    grupo.insertBefore(b, grupo.firstChild);
    marcarBoton();
    montarClaqueta();
  }
  // Marca en <html> para el CSS de los anuncios en recuadro (según sea directo o VOD).
  function marcarRaiz() {
    document.documentElement.toggleAttribute('data-tvsm-sin-recuadros', quitarAnunciosAqui());
  }
  marcarRaiz();

  // Puntito morado en el botón mientras el modo incógnito está activado.
  function marcarBoton() {
    const b = document.getElementById('tvsm-boton');
    if (!b) return;
    b.toggleAttribute('data-incognito', !!AJUSTES.incognito);
    b.title = 'Audio de VODs y anuncios' + (AJUSTES.incognito ? ' · modo incógnito activado' : '');
  }
  setInterval(montarBoton, 1500);
  document.addEventListener('DOMContentLoaded', montarBoton);

  function cerrarPanel() {
    if (panel) panel.remove();
    panel = null;
    const b = document.getElementById('tvsm-boton');
    if (b) b.setAttribute('aria-expanded', 'false');
  }
  function abrirPanel() {
    if (panelOcAbierto()) cerrarPanelOc();
    const b = document.getElementById('tvsm-boton');
    panel = el('div', { id: 'tvsm-panel', role: 'dialog', 'aria-label': 'Audio de VODs y anuncios', onclick: (e) => e.stopPropagation() });
    document.body.append(panel);
    if (b) {
      b.setAttribute('aria-expanded', 'true');
      const r = b.getBoundingClientRect();
      panel.style.top = (r.bottom + 6) + 'px';
      panel.style.right = Math.max(8, window.innerWidth - r.right) + 'px';
    } else { panel.style.top = '56px'; panel.style.right = '8px'; }
    pintarPanel();
  }
  document.addEventListener('click', () => { if (panelAbierto()) cerrarPanel(); if (panelOcAbierto()) cerrarPanelOc(); });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (panelAbierto()) cerrarPanel();
    if (panelOcAbierto()) cerrarPanelOc();
  });

  const mb = (b) => (b / 1048576).toFixed(b < 10485760 ? 1 : 0).replace('.', ',') + ' MB';
  function hace(ms) {
    const m = Math.round((Date.now() - ms) / 60000);
    if (m < 60) return 'hace ' + Math.max(1, m) + ' min';
    const h = Math.round(m / 60);
    return h < 24 ? 'hace ' + h + ' h' : 'hace ' + Math.round(h / 24) + ' d';
  }
  function casilla(texto, clave, nota) {
    return el('label', {}, [
      el('input', { type: 'checkbox', checked: !!AJUSTES[clave], onchange: (e) => {
        AJUSTES[clave] = e.target.checked;
        guardarAjustes();
        if (clave === 'guardarAudio') {
          if (!AJUSTES.guardarAudio) pararGuardadoTodo();
          else if (vodActual && vods.get(vodActual)) guardarTodo(vodActual, vods.get(vodActual), true);
        }
        if (clave === 'incognito') {
          avisoIncognito = false;
          marcarBoton();
          reconectarChat();
          if (!AJUSTES.incognito && CONFIG.mostrarEstado) aviso('Modo incógnito desactivado: el chat vuelve a conectarse con tu cuenta');
        }
        if (clave === 'anunciosDirectos' || clave === 'anunciosVods') marcarRaiz();
        pintarPanel();
      } }),
      el('span', {}, [texto, nota ? el('div', { className: 'tvsm-nota' }, nota) : null]),
    ]);
  }

  // Mientras se guarda en segundo plano, la lista se refresca como mucho cada 2 s.
  let refresco = 0;
  function refrescarPanel() {
    if (!panelAbierto() || refresco) return;
    refresco = setTimeout(() => { refresco = 0; pintarPanel(); }, 2000);
  }

  async function pintarPanel() {
    if (!panelAbierto()) return;
    let lista = [];
    try { lista = (await bdVods()).sort((a, b) => (b.usado || 0) - (a.usado || 0)); } catch (e) {}
    if (!panelAbierto()) return;
    const total = lista.reduce((s, x) => s + x.bytes, 0);
    const limite = el('select', {
      onchange: (e) => { AJUSTES.limiteMB = Number(e.target.value); guardarAjustes(); aplicarLimite(vodActual).then(pintarPanel); },
    }, [50, 100, 200, 500, 1000].map((n) => el('option', { value: String(n), selected: AJUSTES.limiteMB === n }, n + ' MB')));

    const items = lista.length ? lista.map((x) => el('div', { className: 'tvsm-item' }, [
      el('div', {}, [
        el('b', { title: x.canal || '' }, x.canal || 'VOD ' + (x.videoId || '')),
        el('span', { title: x.titulo || '' }, x.titulo || ''),
        el('small', {}, Math.round(x.segundos / 60) + ' min · ' + mb(x.bytes) + ' · ' + hace(x.usado || x.creado)),
      ]),
      x.videoId ? el('a', { className: 'tvsm-btn', href: '/videos/' + x.videoId }, 'Ver') : null,
      el('button', { className: 'tvsm-peligro', onclick: () => bdBorrarVod(x.vod).then(pintarPanel) }, 'Borrar'),
    ])) : [el('p', { className: 'tvsm-nota' }, 'Todavía no hay audio guardado.')];

    panel.replaceChildren(
      el('section', {}, [
        el('h3', {}, 'Audio de VODs'),
        casilla('Guardar el audio recuperado', 'guardarAudio',
          'Al abrir un VOD guarda el audio de todos sus tramos recuperables: baja cada trozo en la calidad más ligera ' +
          'que lo tenga (≈1 MB cada 10 s) y se queda solo con el audio (≈40 KB). Cuando Twitch ya no tenga el original, ' +
          'se usa el guardado (verde amarillento en la barra).'),
        el('div', { id: 'tvsm-estado-vod', className: 'tvsm-nota' }, estadoVod()),
        el('label', {}, ['Límite de espacio: ', limite]),
        el('p', { className: 'tvsm-nota' }, 'Usado: ' + mb(total) + ' de ' + AJUSTES.limiteMB + ' MB · al llenarse se borra lo más antiguo'),
      ]),
      el('section', {}, [
        el('h3', {}, 'Audio guardado (' + lista.length + ')'),
        ...items,
        lista.length ? el('button', {
          className: 'tvsm-btn', style: 'margin-top:6px;margin-right:6px',
          onclick: async (e) => {
            const b = e.currentTarget;
            b.disabled = true;
            b.textContent = 'Exportando…';
            try {
              const n = await exportarAudio();
              aviso(n ? 'Audio exportado (' + mb(total) + '): impórtalo en el móvil desde el menú del script del móvil'
                : 'No hay audio guardado que exportar');
            } catch (x) {
              aviso('No se pudo exportar el audio');
              if (CONFIG.debug) console.warn('[tvsm] exportar', x);
            }
            b.disabled = false;
            b.textContent = 'Exportar';
          },
        }, 'Exportar') : null,
        lista.length ? el('button', {
          className: 'tvsm-peligro', style: 'margin-top:6px',
          onclick: async () => {
            if (!confirm('¿Borrar todo el audio guardado? No se puede deshacer.')) return;
            for (const x of lista) await bdBorrarVod(x.vod);
            pintarPanel();
          },
        }, 'Borrar todo') : null,
      ]),
      el('section', {}, [
        el('h3', {}, 'Directos'),
        casilla('Modo incógnito', 'incognito',
          'No sales en la lista de espectadores del chat. Puedes leer y escribir igual: tus mensajes salen con tu nombre, como siempre.'),
      ]),
      el('section', {}, [
        el('h3', {}, 'Anuncios'),
        casilla('Saltar anuncios en directos', 'anunciosDirectos'),
        casilla('Saltar anuncios en VODs', 'anunciosVods'),
      ]),
    );
  }

  // ───────────── 8. Mensajitos ─────────────
  let ultimoAnuncio = 0;
  function avisoAnuncio(msg) {
    if (!CONFIG.mostrarEstado || msg.fin) return;
    if (Date.now() - ultimoAnuncio < 30000) return;
    ultimoAnuncio = Date.now();
    aviso(msg.modo === 'respaldo' ? 'Anuncio evitado: se usa otra emisión del canal sin anuncios'
      : msg.modo === 'vacio' ? 'Anuncio evitado'
      : msg.modo === 'recuadro' ? 'Anuncio en recuadro evitado: ' + (enVod() ? 'el vídeo' : 'el directo') + ' sigue sin nada al lado'
      : msg.modo === 'saltado' ? 'Anuncio saltado'
      : 'Anuncio quitado: el directo sigue en cuanto termine');
  }

  function cajaAvisos() {
    let c = document.getElementById('tvsm-avisos');
    if (!c) {
      c = el('div', { id: 'tvsm-avisos' });
      (document.body || document.documentElement).appendChild(c);
    }
    return c;
  }

  function aviso(texto) {
    const c = cajaAvisos();
    c.querySelectorAll('.tvsm-aviso').forEach((n) => n.remove());
    const d = el('div', { className: 'tvsm-aviso' }, texto);
    c.insertBefore(d, c.firstChild); // encima del de "Guardando…", si está
    setTimeout(() => { d.style.opacity = '0'; }, 6500);
    setTimeout(() => d.remove(), 7000);
  }

  // ───────────── 9. VODs no publicados (botón de la claqueta) ─────────────
  // Twitch graba cada directo en una carpeta de su CDN, aunque el VOD no se publique:
  //   https://<dominio>.cloudfront.net/<sha1(canal_id_inicio)[0..20]>_<canal>_<id>_<inicio>/<calidad>/index-dvr.m3u8
  // y la conserva unas semanas. De los directos no publicados, Twitch solo deja ver
  // el ID (en los clips que alguien hizo), no la hora exacta de inicio (en segundos),
  // así que se prueba segundo a segundo hacia atrás desde el primer clip.
  // Todo lo de esta sección son funciones: el reproductor (pestaña aparte) las usa
  // antes de que se ejecute el resto del script.
  function ocDominiosBase() {
    return ['d2vi6trrdongqn', 'd2nvs31859zcd8', 'd3stzm2eumvgb4', 'd1m7jfoe9zdc1j', 'd3fi1amfgojobc', 'dgeft87wbj63p', 'd3vd9lfkzbru3h'];
  }
  function ocCalidades() {
    return [['chunked', 'Original'], ['1080p60', '1080p60'], ['1080p30', '1080p'], ['720p60', '720p60'], ['720p30', '720p'],
      ['480p30', '480p'], ['360p30', '360p'], ['160p30', '160p'], ['audio_only', 'Solo audio']];
  }
  async function ocSha1(s) {
    const h = new Uint8Array(await crypto.subtle.digest('SHA-1', new TextEncoder().encode(s)));
    return Array.from(h, (x) => x.toString(16).padStart(2, '0')).join('');
  }
  async function ocCarpeta(canal, id, ep) {
    return (await ocSha1(canal + '_' + id + '_' + ep)).slice(0, 20) + '_' + canal + '_' + id + '_' + ep;
  }
  function ocTotal(lista) {
    const m = /#EXT-X-TWITCH-TOTAL-SECS:([\d.]+)/.exec(lista);
    if (m) return parseFloat(m[1]);
    let t = 0;
    for (const l of lista.split('\n')) if (l.startsWith('#EXTINF:')) t += parseFloat(l.slice(8)) || 0;
    return t;
  }
  function ocHms(s) {
    s = Math.max(0, Math.floor(s || 0));
    const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = s % 60;
    return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0');
  }
  function ocDuracion(s) {
    const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60);
    return h ? h + ' h ' + m + ' min' : m + ' min';
  }
  // «Domingo 20/12/26», en la hora del ordenador.
  function ocFecha(seg) {
    const d = new Date(seg * 1000), dd = (x) => String(x).padStart(2, '0');
    const dia = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'][d.getDay()];
    return dia + ' ' + dd(d.getDate()) + '/' + dd(d.getMonth() + 1) + '/' + dd(d.getFullYear() % 100);
  }
  function ocLeerHms(t) {
    const p = String(t).trim().split(':').map(Number);
    if (!p.length || p.some((x) => !isFinite(x))) return NaN;
    return p.reduce((s, x) => s * 60 + x, 0);
  }
  // URL de la carpeta a partir de la de un VOD publicado (miniaturas de la barra).
  function ocDeVideo(url) {
    const m = /\/\/([^./]+)\.cloudfront\.net\/([0-9a-f]{20}_(.+)_(\d+)_(\d+))\//.exec(url || '');
    return m ? { dom: m[1], dir: m[2], id: m[4], inicio: +m[5] } : null;
  }

  // ── Búsqueda ──
  // cargando: pidiendo la lista a Twitch. procesando: buscando el inicio de los que
  // se pulsó «Recuperar», de uno en uno (actual) y por orden (turno).
  // pesos: probabilidad de cada dominio del CDN para el canal. vistos: dominios de los
  // directos ya encontrados en esta pestaña, por canal (solo en memoria).
  const oc = { login: '', nombre: '', items: [], pesos: new Map(), vistos: {}, cargando: false, busqueda: 0, procesando: false, actual: null, turno: 0, estado: '', error: '' };
  // Hasta la v2.7.0 se guardaba aquí lo encontrado. Ya no se guarda nada: se borra.
  try { localStorage.removeItem('tvsm-ocultos'); } catch (e) {}

  async function ocGql(query, variables) {
    const r = await fetch('https://gql.twitch.tv/gql', {
      method: 'POST', headers: { 'Client-ID': 'kimne78kx3ncx6brgo4mv6wki5h1ko' }, body: JSON.stringify({ query, variables }),
    });
    const j = await r.json();
    if (!j.data) throw new Error((j.errors && j.errors[0] && j.errors[0].message) || 'Twitch no respondió');
    return j.data;
  }
  // Lo que Twitch dice del canal: VODs publicados, directo actual, último directo y clips.
  async function ocDatosCanal(login) {
    const d = await ocGql(`query($l:String!){ user(login:$l){ login displayName
      stream{ id createdAt title }
      lastBroadcast{ id startedAt title game{ displayName } }
      videos(first:100, type:ARCHIVE, sort:TIME){ edges{ node{ id title createdAt lengthSeconds seekPreviewsURL game{ displayName } } } } } }`, { l: login });
    if (!d.user) throw new Error('No existe el canal «' + login + '»');
    const clips = [];
    for (const [periodo, paginas] of [['LAST_MONTH', 10], ['ALL_TIME', 3]]) {
      let tras = null;
      for (let i = 0; i < paginas; i++) {
        const c = await ocGql(`query($l:String!,$p:ClipsPeriod,$a:Cursor){ user(login:$l){ clips(first:100, after:$a, criteria:{period:$p}){
          edges{ cursor node{ title createdAt durationSeconds broadcast{ id } game{ displayName } } } pageInfo{ hasNextPage } } } }`,
        { l: login, p: periodo, a: tras }).catch(() => null);
        const cs = c && c.user && c.user.clips;
        if (!cs) break;
        for (const e of cs.edges) clips.push(e.node);
        if (!cs.pageInfo.hasNextPage || !cs.edges.length) break;
        tras = cs.edges[cs.edges.length - 1].cursor;
      }
    }
    return { user: d.user, clips };
  }
  // Cada canal graba casi siempre en el mismo dominio del CDN (a veces en dos, y cambia
  // con el tiempo). Peso de cada dominio: sobre todo los de sus VODs, más los recientes;
  // algo los que usa Twitch en general (canales grandes) y un poco todos.
  async function ocPesosDominios(videos) {
    const canal = new Map(), general = new Map();
    const sumar = (m, url, x) => { const v = ocDeVideo(url); if (v) m.set(v.dom, (m.get(v.dom) || 0) + x); };
    videos.slice().sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)).forEach((v, i) => sumar(canal, v.seekPreviewsURL, 1 / (i + 1)));
    try {
      const d = await ocGql(`query{ users(logins:["jynxzi","kaicenat","xqc","ibai","zeling","hasanabi","caseoh_","auronplay"]){
        videos(first:10, type:ARCHIVE){ edges{ node{ seekPreviewsURL } } } } }`);
      for (const u of d.users || []) for (const e of (u && u.videos && u.videos.edges) || []) sumar(general, e.node.seekPreviewsURL, 1);
    } catch (e) {}
    const parte = (m) => { const t = [...m.values()].reduce((a, b) => a + b, 0); return (d) => (t ? (m.get(d) || 0) / t : 0); };
    const c = parte(canal), g = parte(general);
    const doms = [...new Set([...canal.keys(), ...general.keys(), ...ocDominiosBase()])];
    return new Map(doms.map((d) => [d, (canal.size ? 0.75 * c(d) + 0.2 * g(d) : 0.95 * g(d)) + 0.05 / doms.length]));
  }
  // Si en esta pestaña ya apareció algún directo del canal, su dominio pasa a ser el más probable.
  function ocPesosAhora() {
    const v = oc.vistos[oc.login];
    if (!v) return oc.pesos;
    const t = Object.values(v).reduce((a, b) => a + b, 0);
    return new Map([...oc.pesos].map(([d, w]) => [d, 0.4 * w + 0.6 * (v[d] || 0) / t]));
  }

  // Lista los directos del canal: solo pregunta a Twitch, así que tarda segundos.
  // El inicio de un no publicado se busca después, al pulsar «Recuperar» en él.
  async function ocBuscar(entrada) {
    const login = String(entrada || '').trim().toLowerCase().replace(/^.*twitch\.tv\//, '').replace(/^@/, '').split(/[/?#\s]/)[0];
    if (!/^[a-z0-9_]{2,25}$/.test(login)) { oc.error = 'Escribe el nombre del canal, por ejemplo: ibai'; ocPintar(); return; }
    ocDetener();
    const busqueda = ++oc.busqueda;
    Object.assign(oc, { login, nombre: login, items: [], cargando: true, error: '', estado: 'Buscando los directos de ' + login + '…' });
    ocPintar();
    try {
      const { user, clips } = await ocDatosCanal(login);
      if (oc.busqueda !== busqueda) return;
      oc.nombre = user.displayName || login;
      const items = new Map();
      const ahora = Date.now() / 1000;
      const videos = user.videos.edges.map((e) => e.node);
      for (const v of videos) {
        const x = ocDeVideo(v.seekPreviewsURL);
        const id = x ? x.id : 'v' + v.id;
        items.set(id, { id, tipo: 'publico', videoId: v.id, titulo: v.title, juego: v.game && v.game.displayName,
          inicio: x ? x.inicio : Date.parse(v.createdAt) / 1000, total: v.lengthSeconds });
      }
      // Directos de los clips que no están entre los VODs publicados.
      for (const c of clips) {
        const id = c.broadcast && c.broadcast.id;
        if (!id || (items.has(id) && items.get(id).tipo === 'publico')) continue;
        const t = Date.parse(c.createdAt) / 1000;
        const it = items.get(id) || { id, tipo: 'oculto', cota: t, clips: 0, titulo: '', juegos: new Set() };
        it.clips++;
        if (t <= it.cota) { it.cota = t; it.clip = c.title; }
        if (c.game && c.game.displayName) it.juegos.add(c.game.displayName);
        items.set(id, it);
      }
      // El último directo: Twitch da su ID y, en «startedAt», más o menos la hora a la que terminó.
      const ult = user.lastBroadcast;
      if (ult && ult.id && !(items.get(ult.id) && items.get(ult.id).tipo === 'publico')) {
        const fin = Date.parse(ult.startedAt) / 1000 || ahora;
        const it = items.get(ult.id) || { id: ult.id, tipo: 'oculto', cota: fin, clips: 0, juegos: new Set() };
        it.titulo = ult.title || it.titulo;
        if (ult.game && ult.game.displayName) it.juegos.add(ult.game.displayName);
        items.set(ult.id, it);
      }
      if (user.stream && user.stream.id) {
        const it = items.get(user.stream.id) || { id: user.stream.id };
        Object.assign(it, { tipo: 'directo', titulo: user.stream.title, inicio: Date.parse(user.stream.createdAt) / 1000 });
        items.set(user.stream.id, it);
      }
      for (const it of items.values()) {
        if (it.tipo !== 'oculto') continue;
        it.juego = [...it.juegos].slice(0, 2).join(', ');
        it.estado = ahora - it.cota > CONFIG.ocultosDias * 86400 ? 'antiguo' : 'pendiente';
      }
      const pesos = await ocPesosDominios(videos);
      if (oc.busqueda !== busqueda) return;
      oc.pesos = pesos;
      oc.items = [...items.values()].sort((a, b) => (b.inicio || b.cota) - (a.inicio || a.cota));
      const ocultos = oc.items.filter((x) => x.tipo === 'oculto' && x.estado !== 'antiguo');
      oc.estado = !ocultos.length ? 'No hay directos sin publicar recientes en los clips del canal.'
        : ocultos.length + (ocultos.length === 1 ? ' directo no publicado' : ' directos no publicados') +
          ' de los últimos ' + CONFIG.ocultosDias + ' días. Pulsa «Recuperar» en el que quieras ver.';
    } catch (e) {
      if (oc.busqueda === busqueda) oc.error = 'No se pudo buscar: ' + (e && e.message || e);
    } finally {
      if (oc.busqueda === busqueda) oc.cargando = false;
      ocPintar();
    }
  }
  // Para todo (al buscar otro canal): lo que estaba en cola vuelve a quedar sin buscar.
  function ocDetener() {
    for (const it of oc.items) if (it.estado === 'cola' || it.estado === 'buscando') it.estado = 'pendiente';
    if (oc.actual && oc.actual.ctrl) oc.actual.ctrl.abort();
  }

  // Botón «Recuperar» (o «Reintentar»): el directo pasa a la cola, que se busca de uno en uno.
  function ocRecuperar(it) {
    if (it.estado === 'no') it.hechos = null;
    Object.assign(it, { estado: 'cola', turno: ++oc.turno, aviso: '' });
    ocDibujar();
    if (!oc.procesando) ocProcesarCola();
  }
  // Botón «Quitar» (de la cola) o «Detener» (el que se está buscando). Lo ya probado se
  // recuerda mientras siga la lista abierta.
  function ocQuitar(it) {
    it.estado = 'pendiente';
    if (it.ctrl) it.ctrl.abort();
    ocDibujar();
  }
  async function ocProcesarCola() {
    oc.procesando = true;
    try {
      for (;;) {
        const it = oc.items.filter((x) => x.estado === 'cola').sort((a, b) => a.turno - b.turno)[0];
        if (!it) break;
        oc.actual = it;
        await ocBuscarUno(it);
      }
    } finally {
      oc.procesando = false;
      oc.actual = null;
      ocPintar();
    }
  }

  // Busca el segundo en que empezó el directo. Twitch no lo da, y sin él no se puede
  // formar la dirección de la carpeta, así que se prueban direcciones: cada prueba es una
  // petición diminuta (no se descarga nada del vídeo hasta pulsar «Ver»).
  // El navegador hace solo unos cientos por segundo, así que lo que cuenta es probar
  // primero lo más probable: se reparte en trozos de 15 minutos por dominio y se van
  // probando de más a menos probables. Lo normal es que el directo empezara poco antes
  // del primer clip, en el dominio de siempre del canal. Sin clips (solo el último
  // directo), Twitch da más o menos la hora del final: lo probable es unas horas antes.
  const OC_TROZO = 900;
  function ocTrozos(it) {
    const n = Math.ceil(CONFIG.ocultosHoras * 3600 / OC_TROZO);
    const cuando = it.clips ? (k) => 1 / (1 + k / 3) : (k) => 1 / (1 + Math.abs(k - 12) / 4);
    const lista = [];
    // Raíz del peso: el dominio de siempre va primero, pero sin dejar los demás para el final.
    for (const [d, w] of ocPesosAhora()) for (let k = 0; k < n; k++) lista.push({ d, k, p: Math.sqrt(w) * cuando(k) });
    return lista.sort((a, b) => b.p - a.p);
  }

  // Las pruebas en sí. Se ejecuta en un worker, fuera de la página (en una pestaña de
  // Twitch con el vídeo y el chat va el doble de rápido), o aquí mismo si no se puede.
  // Por eso no usa nada de fuera: le llega todo en «datos» y responde con «avisar».
  async function ocProbar(datos, avisar, signal) {
    const { canal, id, top, trozo, trozos, aLaVez } = datos;
    const sha1 = async (s) => {
      let x = '';
      for (const b of new Uint8Array(await crypto.subtle.digest('SHA-1', new TextEncoder().encode(s)))) x += b.toString(16).padStart(2, '0');
      return x;
    };
    const quedan = trozos.map(() => trozo);
    const repetir = [];
    let i = 0, ep = null, ultimoOk = Date.now(), hallado = false, sinRed = false;
    const siguiente = () => {
      if (repetir.length) return repetir.pop();
      while (i < trozos.length) {
        if (ep === null) ep = top - trozos[i].k * trozo;
        if (ep > top - (trozos[i].k + 1) * trozo) return { t: i, ep: ep-- };
        i++; ep = null;
      }
      return null;
    };
    const obrero = async () => {
      while (!hallado && !sinRed && !(signal && signal.aborted)) {
        const x = siguiente();
        if (!x) return;
        const dir = (await sha1(canal + '_' + id + '_' + x.ep)).slice(0, 20) + '_' + canal + '_' + id + '_' + x.ep;
        try {
          const r = await fetch('https://' + trozos[x.t].d + '.cloudfront.net/' + dir + '/chunked/index-dvr.m3u8', { signal });
          if (r.ok) {
            const lista = await r.text();
            if (lista.startsWith('#EXTM3U') && !hallado) { hallado = true; avisar({ tipo: 'hallado', ep: x.ep, d: trozos[x.t].d, lista }); }
          }
          ultimoOk = Date.now();
          if (--quedan[x.t] === 0) avisar({ tipo: 'trozo', t: x.t });
        } catch (e) {
          if (signal && signal.aborted) return;
          // Sin conexión o Twitch frenando: se repite más tarde; a los 30 s sin respuesta, se para.
          repetir.push(x);
          if (Date.now() - ultimoOk > 30000) { sinRed = true; return; }
          await new Promise((r) => setTimeout(r, 1000));
        }
      }
    };
    await Promise.all(Array.from({ length: aLaVez }, obrero));
    avisar({ tipo: 'fin', sinRed, completo: !hallado && !sinRed && i >= trozos.length && !repetir.length });
  }

  async function ocBuscarUno(it) {
    if (!it.hechos) it.hechos = new Set(); // trozos ya probados enteros
    const trozos = ocTrozos(it).filter((t) => !it.hechos.has(t.d + '|' + t.k));
    const datos = { canal: oc.login, id: it.id, top: Math.floor(it.cota), trozo: OC_TROZO, trozos: trozos.map((t) => ({ d: t.d, k: t.k })), aLaVez: CONFIG.ocultosALaVez };
    Object.assign(it, { estado: 'buscando', desde: Date.now(), aviso: '' });
    ocPintar();
    const reloj = setInterval(ocPintar, 1000);
    let fin = null;
    await new Promise((listo) => {
      let w = null, url = null, hecho = false;
      const ctrl = new AbortController();
      const mio = { abort: () => parar() };
      // Una vez parado, lo que llegue tarde de esta búsqueda no cuenta (puede haber otra ya en marcha).
      const parar = () => {
        if (hecho) return;
        hecho = true;
        if (w) w.terminate();
        if (url) URL.revokeObjectURL(url);
        w = url = null;
        ctrl.abort();
        if (it.ctrl === mio) it.ctrl = null;
        listo();
      };
      const avisar = (m) => {
        if (hecho) return;
        if (m.tipo === 'trozo') it.hechos.add(trozos[m.t].d + '|' + trozos[m.t].k);
        else if (m.tipo === 'hallado') {
          if (it.estado === 'buscando') {
            Object.assign(it, { estado: 'hallado', inicio: m.ep, dom: m.d, total: ocTotal(m.lista) });
            const v = oc.vistos[oc.login] = oc.vistos[oc.login] || {};
            v[m.d] = (v[m.d] || 0) + 1;
          }
          parar();
        } else if (m.tipo === 'fin') { fin = m; parar(); }
      };
      const aqui = () => { if (hecho) return; if (w) w.terminate(); w = null; ocProbar(datos, avisar, ctrl.signal); };
      it.ctrl = mio; // «Detener», «Quitar» o buscar otro canal
      try {
        url = URL.createObjectURL(new Blob(['const ocProbar = ' + ocProbar.toString() +
          ';\nonmessage = (m) => ocProbar(m.data, (x) => postMessage(x));'], { type: 'text/javascript' }));
        w = new WorkerNativo(url);
        w.onmessage = (e) => avisar(e.data);
        w.onerror = aqui;
        w.postMessage(datos);
      } catch (e) { aqui(); }
    });
    clearInterval(reloj);
    if (it.estado === 'buscando') {
      if (fin && fin.sinRed) Object.assign(it, { estado: 'pendiente', aviso: 'Twitch no responde: prueba otra vez en un rato' });
      else it.estado = fin && fin.completo ? 'no' : 'pendiente';
    }
    ocPintar();
  }

  // ── Panel ──
  let panelOc = null;
  const panelOcAbierto = () => !!(panelOc && panelOc.isConnected);
  function iconoClaqueta() {
    const s = document.createElementNS(SVGNS, 'svg');
    for (const [k, v] of [['width', '20'], ['height', '20'], ['viewBox', '0 0 24 24'], ['fill', 'none'], ['stroke', 'currentColor'],
      ['stroke-width', '2'], ['stroke-linecap', 'round'], ['stroke-linejoin', 'round']]) s.setAttribute(k, v);
    // Claqueta de cine: la tabla de abajo y el brazo de arriba, abierto, con sus rayas.
    for (const d of ['M3 11h18v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z', 'M3 11 2.1 8.6a2 2 0 0 1 1.3-2.5l13.5-4a2 2 0 0 1 2.5 1.3L20.2 6',
      'm6.2 5.3 3.1 3.9', 'm12.4 3.4 3.1 4']) {
      const p = document.createElementNS(SVGNS, 'path');
      p.setAttribute('d', d);
      s.append(p);
    }
    return s;
  }
  function montarClaqueta() {
    if (document.getElementById('tvsm-claqueta')) return;
    const b0 = document.getElementById('tvsm-boton');
    if (!b0) return;
    const b = el('button', {
      id: 'tvsm-claqueta', type: 'button', title: 'VODs no publicados', 'aria-label': 'VODs no publicados', 'aria-expanded': 'false',
      onclick: (e) => { e.stopPropagation(); panelOcAbierto() ? cerrarPanelOc() : abrirPanelOc(); },
    }, iconoClaqueta());
    b0.after(b);
  }
  function cerrarPanelOc() {
    if (panelOc) panelOc.remove();
    panelOc = null;
    const b = document.getElementById('tvsm-claqueta');
    if (b) b.setAttribute('aria-expanded', 'false');
  }
  function abrirPanelOc() {
    if (panelAbierto()) cerrarPanel();
    const b = document.getElementById('tvsm-claqueta');
    const entrada = el('input', {
      type: 'text', placeholder: 'Nombre del canal', spellcheck: false, autocomplete: 'off',
      value: oc.login || (/^\/([a-z0-9_]{2,25})(?:\/|$)/i.exec(location.pathname) || [])[1] || '',
      onkeydown: (e) => { if (e.key === 'Enter') ocBuscar(entrada.value); },
    });
    panelOc = el('div', { id: 'tvsm-ocultos', role: 'dialog', 'aria-label': 'VODs no publicados', onclick: (e) => e.stopPropagation() }, [
      el('h3', {}, 'VODs no publicados'),
      el('div', { className: 'tvsm-oc-buscar' }, [entrada, el('button', { className: 'tvsm-oc-accion' })]),
      el('div', { className: 'tvsm-oc-estado' }),
      el('div', { className: 'tvsm-oc-lista' }),
      el('p', { className: 'tvsm-nota' }, 'Busca los directos de los últimos ' + CONFIG.ocultosDias + ' días. Los no publicados ' +
        'solo aparecen si alguien hizo un clip de ese directo. «Recuperar» busca dónde está guardado: de segundos a unos minutos. ' +
        'El chat no se puede recuperar.'),
    ]);
    document.body.append(panelOc);
    if (b) {
      b.setAttribute('aria-expanded', 'true');
      const r = b.getBoundingClientRect();
      panelOc.style.top = (r.bottom + 6) + 'px';
      panelOc.style.right = Math.max(8, window.innerWidth - r.right) + 'px';
    } else { panelOc.style.top = '56px'; panelOc.style.right = '8px'; }
    ocDibujar();
    entrada.focus();
  }
  let ocPendiente = false;
  function ocPintar() {
    if (ocPendiente) return;
    ocPendiente = true;
    setTimeout(() => { ocPendiente = false; ocDibujar(); }, 250);
  }
  function ocDibujar() {
    if (!panelOcAbierto()) return;
    const accion = panelOc.querySelector('.tvsm-oc-accion');
    accion.textContent = oc.cargando ? 'Buscando…' : 'Buscar';
    accion.disabled = oc.cargando;
    accion.onclick = () => ocBuscar(panelOc.querySelector('.tvsm-oc-buscar input').value);
    panelOc.querySelector('.tvsm-oc-estado').replaceChildren(
      oc.error ? el('p', { className: 'tvsm-oc-error' }, oc.error) : oc.estado ? el('p', { className: 'tvsm-nota' }, oc.estado) : '');
    // Las filas que no han cambiado no se tocan: así no se pierde un clic mientras se busca.
    const lista = panelOc.querySelector('.tvsm-oc-lista');
    const filas = oc.items.map(ocFila);
    if (filas.length !== lista.children.length || filas.some((f, i) => lista.children[i] !== f)) lista.replaceChildren(...filas);
  }
  function ocFila(it) {
    const firma = [it.estado, it.inicio, it.total].join('|');
    if (!it.fila || it.firma !== firma) { it.firma = firma; it.fila = ocFilaNueva(it); }
    if (it.tipo === 'oculto') {
      it.filaNota.textContent = ocNota(it);
    }
    return it.fila;
  }
  function ocFilaNueva(it) {
    const cuando = ocFecha(it.inicio || it.cota); // sin encontrar: el día del primer clip
    const dur = it.total ? ' · ' + ocDuracion(it.total) : '';
    const titulo = it.titulo || (it.clip ? 'Clip: ' + it.clip : 'Sin título');
    const boton = (texto, fn, peligro) => el('button', { className: peligro ? 'tvsm-peligro' : '', onclick: fn }, texto);
    const nota = el('small', {}, it.juego || '');
    let etiqueta, clase, extra = [];
    it.filaNota = nota;
    if (it.tipo === 'publico') {
      etiqueta = 'Público'; clase = 'pub';
      extra = [el('a', { className: 'tvsm-btn', href: '/videos/' + it.videoId, target: '_blank', rel: 'noopener' }, 'Ver en Twitch')];
    } else if (it.tipo === 'directo') {
      etiqueta = 'En directo'; clase = 'dir';
      extra = [el('a', { className: 'tvsm-btn', href: '/' + oc.login, target: '_blank', rel: 'noopener' }, 'Ver en Twitch')];
    } else {
      etiqueta = 'No publicado'; clase = 'oc';
      if (it.estado === 'buscando') {
        extra = [el('span', { className: 'tvsm-circulo', 'aria-hidden': 'true' }), boton('Detener', () => ocQuitar(it), true)];
      } else if (it.estado === 'hallado') extra = [boton('Ver', () => ocAbrir(it))];
      else if (it.estado === 'cola') extra = [boton('Quitar', () => ocQuitar(it))];
      else if (it.estado === 'pendiente') extra = [boton('Recuperar', () => ocRecuperar(it))];
      else if (it.estado === 'no') extra = [boton('Reintentar', () => ocRecuperar(it))];
    }
    return el('div', { className: 'tvsm-item' }, [
      el('div', {}, [
        el('b', {}, [el('i', { className: 'tvsm-oc-' + clase }, etiqueta), ' ' + cuando + dur]),
        el('span', { title: titulo }, titulo),
        nota,
      ]),
      ...extra,
    ]);
  }
  function ocNota(it) {
    const juego = it.juego ? ' · ' + it.juego : '';
    switch (it.estado) {
      case 'hallado': return 'Recuperado' + juego;
      case 'buscando': return 'Buscando la hora de inicio… ' + ocHms((Date.now() - it.desde) / 1000);
      case 'cola': return 'En cola: se busca cuando acabe el anterior';
      case 'pendiente': return it.aviso || (it.hechos && it.hechos.size
        ? 'Búsqueda a medias: «Recuperar» sigue donde se quedó' : 'Sin buscar' + juego);
      case 'antiguo': return 'Más de ' + CONFIG.ocultosDias + ' días: Twitch ya lo habrá borrado';
      default: return 'No encontrado: ya está borrado o empezó más de ' + CONFIG.ocultosHoras + ' h antes del primer clip';
    }
  }
  function ocAbrir(it) {
    const datos = { c: oc.login, n: oc.nombre, i: it.id, e: it.inicio, d: it.dom, t: it.titulo || '', g: it.juego || '' };
    window.open('https://www.twitch.tv/robots.txt#tvsm-vod=' + encodeURIComponent(JSON.stringify(datos)), '_blank', 'noopener');
  }

  // ── Reproductor (pestaña aparte) ──
  // Se abre en twitch.tv/robots.txt, una página de texto sin la web de Twitch:
  // el script la cambia por su propio reproductor (hls.js, de jsDelivr, comprobado
  // con su huella para que no se pueda colar otro código).
  async function ocCargarHls() {
    if (window.Hls) return window.Hls;
    const r = await fetch('https://cdn.jsdelivr.net/npm/hls.js@1.7.5/dist/hls.min.js');
    if (!r.ok) throw new Error('no se pudo descargar el reproductor (hls.js)');
    const datos = await r.arrayBuffer();
    const huella = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256', datos))));
    if (huella !== 'maQwL8IULTbCIas0qIoIBO/h9GcLRCDajipxL0932Fo=') throw new Error('el reproductor descargado no es el esperado');
    (0, eval)(new TextDecoder().decode(datos));
    if (!window.Hls || !window.Hls.isSupported()) throw new Error('este navegador no puede reproducir el vídeo');
    return window.Hls;
  }
  function ocSegmentos(lista, base) {
    const segs = [];
    let dur = 0, t = 0;
    for (let l of lista.split('\n')) {
      l = l.trim();
      if (l.startsWith('#EXTINF:')) dur = parseFloat(l.slice(8)) || 0;
      else if (l && !l.startsWith('#')) { segs.push({ url: base + l.replace('-unmuted', '-muted'), ini: t, dur }); t += dur; }
    }
    return segs;
  }
  // La lista de Twitch es de tipo «evento» (como un directo): se marca como VOD
  // cerrado para poder moverse por todo el vídeo, y cada trozo con su dirección completa.
  function ocListaHls(lista, base) {
    const out = [];
    for (let l of lista.split('\n')) {
      l = l.trim();
      if (!l || l === '#EXT-X-ENDLIST') continue;
      if (l.startsWith('#EXT-X-PLAYLIST-TYPE')) l = '#EXT-X-PLAYLIST-TYPE:VOD';
      else if (!l.startsWith('#')) l = base + l.replace('-unmuted', '-muted');
      out.push(l);
    }
    out.push('#EXT-X-ENDLIST');
    return out.join('\n');
  }

  function reproductorOculto() {
    let p;
    try { p = JSON.parse(decodeURIComponent(location.hash.slice('#tvsm-vod='.length))); } catch (e) { return; }
    if (!p || !/^[a-z0-9_]+$/.test(p.c) || !/^\d+$/.test(p.i) || !/^\d+$/.test(String(p.e)) || !/^[a-z0-9]+$/.test(p.d)) return;
    const iniciar = () => ocMontarReproductor(p).catch((e) => {
      const caja = document.querySelector('.tvsmr-error');
      if (caja) caja.textContent = 'No se pudo abrir: ' + (e && e.message || e);
    });
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciar);
    else iniciar();
  }

  async function ocMontarReproductor(p) {
    const fecha = ocFecha(p.e);
    document.title = (p.n || p.c) + ' · ' + fecha + ' (no publicado)';
    const estilo = el('style', {}, [
      'html,body{margin:0;background:#0e0e10;color:#efeff1;font:14px/1.4 Inter,Roobert,Arial,sans-serif;color-scheme:dark}',
      '.tvsmr{max-width:1280px;margin:0 auto;padding:16px}',
      '.tvsmr h1{font-size:18px;margin:0 0 2px}.tvsmr .sub{opacity:.7;margin:0 0 12px;font-size:13px}',
      '.tvsmr video{display:block;width:100%;aspect-ratio:16/9;background:#000;border-radius:6px}',
      '.tvsmr .barra{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:10px 0}',
      '.tvsmr button,.tvsmr select,.tvsmr input{font:inherit;font-size:13px;color:inherit;background:#2f2f35;border:0;border-radius:4px;padding:5px 10px}',
      '.tvsmr button{cursor:pointer;font-weight:600}.tvsmr button:hover{background:#3d3d44}.tvsmr button.prim{background:#9147ff}',
      '.tvsmr button.prim:hover{background:#772ce8}.tvsmr input{width:90px}.tvsmr select option{color:#000;background:#fff}',
      '.tvsmr .hueco{flex:1}.tvsmr .nota{opacity:.7;font-size:12px}.tvsmr .tvsmr-error{color:#ff8a80}',
      '.tvsmr fieldset{border:1px solid #2f2f35;border-radius:6px;padding:8px 12px;margin:12px 0}.tvsmr legend{opacity:.8;padding:0 4px}',
      '.tvsmr progress{width:220px;accent-color:#9147ff}',
    ].join('\n'));
    document.head.append(estilo);
    const video = el('video', { controls: true, playsInline: true, preload: 'auto' });
    const error = el('p', { className: 'tvsmr-error' });
    const selCal = el('select', { title: 'Calidad' });
    const selVel = el('select', { title: 'Velocidad' }, [0.5, 0.75, 1, 1.25, 1.5, 2].map((v) => el('option', { value: v, selected: v === 1 }, v + '×')));
    const reanudar = el('span', { className: 'nota' });
    const salto = (s) => { video.currentTime = Math.max(0, Math.min(video.duration || 0, video.currentTime + s)); };
    // Descarga
    const selBajar = el('select', { title: 'Calidad de la descarga' });
    const desde = el('input', { value: '0:00', title: 'Desde (h:mm:ss)' });
    const hasta = el('input', { title: 'Hasta (h:mm:ss)' });
    const bBajar = el('button', { className: 'prim' }, 'Descargar');
    const bCancelar = el('button', { hidden: true }, 'Cancelar');
    const barraBajar = el('progress', { max: 1, value: 0, hidden: true });
    const textoBajar = el('span', { className: 'nota' });
    document.body.replaceChildren(el('div', { className: 'tvsmr' }, [
      el('h1', {}, (p.n || p.c) + ' · ' + fecha),
      el('p', { className: 'sub' }, [p.t || 'Directo no publicado', p.g ? ' · ' + p.g : '', ' · No publicado en Twitch · sin chat (no se puede recuperar)']),
      video,
      el('div', { className: 'barra' }, [
        el('button', { title: 'Retroceder 10 s (←)', onclick: () => salto(-10) }, '« 10 s'),
        el('button', { title: 'Avanzar 10 s (→)', onclick: () => salto(10) }, '10 s »'),
        el('label', {}, ['Calidad ', selCal]),
        el('label', {}, ['Velocidad ', selVel]),
        reanudar,
        el('span', { className: 'hueco' }),
        el('span', { className: 'nota' }, 'Espacio: pausa · ←/→: 10 s · F: pantalla completa · M: silencio'),
      ]),
      error,
      el('fieldset', {}, [
        el('legend', {}, 'Descargar el VOD'),
        el('div', { className: 'barra' }, [
          el('label', {}, ['Calidad ', selBajar]), el('label', {}, ['Desde ', desde]), el('label', {}, ['Hasta ', hasta]),
          bBajar, bCancelar, barraBajar, textoBajar,
        ]),
        el('p', { className: 'nota' }, 'Se guarda como vídeo .ts (se abre con VLC, el reproductor de Windows y la mayoría de programas). ' +
          'Para no descargarlo entero, cambia «Desde» y «Hasta».'),
      ]),
    ]));

    const base = 'https://' + p.d + '.cloudfront.net/' + await ocCarpeta(p.c, p.i, p.e) + '/';
    // Qué calidades hay (cada una es una lista aparte en la carpeta).
    const listas = {};
    await Promise.all(ocCalidades().map(async ([q]) => {
      try { const r = await fetch(base + q + '/index-dvr.m3u8'); if (r.ok) { const t = await r.text(); if (t.startsWith('#EXTM3U')) listas[q] = t; } } catch (e) {}
    }));
    const cals = ocCalidades().filter(([q]) => listas[q]);
    if (!cals.length) throw new Error('Twitch ya no tiene este directo');
    for (const s of [selCal, selBajar]) s.replaceChildren(...cals.map(([q, n]) => el('option', { value: q }, n)));
    const preferida = localStorage.getItem('tvsm-ocultos-calidad');
    selCal.value = listas[preferida] ? preferida : cals[0][0];
    selBajar.value = selCal.value;
    const total = ocTotal(listas[cals[0][0]]);
    hasta.value = ocHms(total);

    const Hls = await ocCargarHls();
    let hls = null, urlLista = null;
    const clavePos = 'tvsm-pos-' + p.i;
    function poner(q, pos, jugar) {
      if (hls) hls.destroy();
      if (urlLista) URL.revokeObjectURL(urlLista);
      urlLista = URL.createObjectURL(new Blob([ocListaHls(listas[q], base + q + '/')], { type: 'application/vnd.apple.mpegurl' }));
      hls = new Hls({ startPosition: pos || 0, maxBufferLength: 60 });
      hls.on(Hls.Events.MANIFEST_PARSED, () => { if (jugar) video.play().catch(() => {}); });
      hls.on(Hls.Events.ERROR, (ev, d) => {
        if (!d.fatal) return;
        if (d.type === Hls.ErrorTypes.NETWORK_ERROR) hls.startLoad();
        else if (d.type === Hls.ErrorTypes.MEDIA_ERROR) hls.recoverMediaError();
        else error.textContent = 'Error del reproductor: ' + d.details;
      });
      hls.loadSource(urlLista);
      hls.attachMedia(video);
    }
    const guardada = +localStorage.getItem(clavePos) || 0;
    const empezar = guardada > 30 && guardada < total - 30 ? guardada : 0;
    if (empezar) reanudar.textContent = 'Sigues donde lo dejaste (' + ocHms(empezar) + ')';
    poner(selCal.value, empezar, true);
    selCal.onchange = () => {
      try { localStorage.setItem('tvsm-ocultos-calidad', selCal.value); } catch (e) {}
      poner(selCal.value, video.currentTime, !video.paused);
    };
    selVel.onchange = () => { video.playbackRate = +selVel.value; };
    video.addEventListener('ratechange', () => { selVel.value = String(video.playbackRate); });
    let ultimaPos = 0;
    video.addEventListener('timeupdate', () => {
      if (Math.abs(video.currentTime - ultimaPos) < 5) return;
      ultimaPos = video.currentTime;
      try { localStorage.setItem(clavePos, String(Math.floor(ultimaPos))); } catch (e) {}
    });
    document.addEventListener('keydown', (e) => {
      if (e.target && /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) || e.ctrlKey || e.metaKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === ' ' || k === 'k') { e.preventDefault(); video.paused ? video.play() : video.pause(); }
      else if (k === 'arrowleft') { e.preventDefault(); salto(-10); }
      else if (k === 'arrowright') { e.preventDefault(); salto(10); }
      else if (k === 'm') video.muted = !video.muted;
      else if (k === 'f') document.fullscreenElement ? document.exitFullscreen() : video.requestFullscreen().catch(() => {});
    });

    // ── Descarga: trozo a trozo, en orden, directa al disco si el navegador deja ──
    let cancelar = null;
    bCancelar.onclick = () => { if (cancelar) cancelar(); };
    bBajar.onclick = async () => {
      const q = selBajar.value, a = ocLeerHms(desde.value), b = ocLeerHms(hasta.value);
      if (!(a >= 0) || !(b > a)) { textoBajar.textContent = 'Revisa «Desde» y «Hasta» (por ejemplo 1:05:00).'; return; }
      const segs = ocSegmentos(listas[q], base + q + '/').filter((s) => s.ini + s.dur > a && s.ini < b);
      if (!segs.length) { textoBajar.textContent = 'No hay vídeo en ese tramo.'; return; }
      const d = new Date(p.e * 1000), dd = (x) => String(x).padStart(2, '0'); // hora local, como en la pantalla
      const nombre = (p.c + '_' + d.getFullYear() + '-' + dd(d.getMonth() + 1) + '-' + dd(d.getDate()) + '_' + dd(d.getHours()) + '-' + dd(d.getMinutes()) + '_' + q +
        (a > 0 || b < total - 1 ? '_' + ocHms(a).replace(/:/g, '-') + '_a_' + ocHms(b).replace(/:/g, '-') : '') + '.ts');
      let escribir, cerrar, abortar;
      if (window.showSaveFilePicker) {
        let h;
        try { h = await window.showSaveFilePicker({ suggestedName: nombre, types: [{ description: 'Vídeo MPEG-TS', accept: { 'video/mp2t': ['.ts'] } }] }); }
        catch (e) { return; } // ha cancelado la ventana
        const w = await h.createWritable();
        escribir = (x) => w.write(x); cerrar = () => w.close(); abortar = () => w.abort().catch(() => {});
      } else {
        const partes = [];
        escribir = (x) => { partes.push(x); };
        cerrar = () => {
          const url = URL.createObjectURL(new Blob(partes, { type: 'video/mp2t' }));
          const enlace = el('a', { href: url, download: nombre });
          document.body.append(enlace); enlace.click(); enlace.remove();
          setTimeout(() => URL.revokeObjectURL(url), 120000);
        };
        abortar = () => { partes.length = 0; };
      }
      let parado = false;
      const ctrl = new AbortController();
      cancelar = () => { parado = true; ctrl.abort(); };
      bBajar.disabled = selBajar.disabled = true; bCancelar.hidden = barraBajar.hidden = false;
      const bajar = async (s) => {
        for (let i = 0; ; i++) {
          try {
            let r = await fetch(s.url, { signal: ctrl.signal });
            if ((r.status === 403 || r.status === 404) && !/-muted\.(ts|mp4)$/.test(s.url)) r = await fetch(s.url.replace(/\.(ts|mp4)$/, '-muted.$1'), { signal: ctrl.signal });
            if (!r.ok) throw new Error('HTTP ' + r.status);
            return await r.blob();
          } catch (e) {
            if (parado || i >= 4) throw e;
            await new Promise((ok) => setTimeout(ok, 1000 * (i + 1)));
          }
        }
      };
      const prom = [];
      let lanzados = 0, bytes = 0;
      const t0 = Date.now();
      try {
        for (let i = 0; i < segs.length; i++) {
          while (lanzados < segs.length && lanzados < i + 6) { const j = lanzados++; prom[j] = bajar(segs[j]); prom[j].catch(() => {}); }
          const x = await prom[i];
          prom[i] = null;
          if (parado) throw new Error('cancelada');
          await escribir(x);
          bytes += x.size;
          barraBajar.value = (i + 1) / segs.length;
          const vel = bytes / Math.max(1, (Date.now() - t0) / 1000);
          const resta = (segs.length - i - 1) * (bytes / (i + 1)) / vel;
          textoBajar.textContent = 'Descargando: ' + Math.round((i + 1) / segs.length * 100) + ' % · ' + mbOc(bytes) +
            ' · quedan ' + (resta > 90 ? Math.round(resta / 60) + ' min' : Math.round(resta) + ' s');
        }
        await cerrar();
        textoBajar.textContent = 'Descarga terminada: ' + nombre + ' (' + mbOc(bytes) + ')';
      } catch (e) {
        await abortar();
        textoBajar.textContent = parado ? 'Descarga cancelada.' : 'La descarga falló: ' + (e && e.message || e) + '. Prueba otra vez.';
      } finally {
        cancelar = null;
        bBajar.disabled = selBajar.disabled = false; bCancelar.hidden = barraBajar.hidden = true;
      }
    };
  }
  function mbOc(b) {
    return b >= 1073741824 ? (b / 1073741824).toFixed(2).replace('.', ',') + ' GB' : Math.round(b / 1048576) + ' MB';
  }

  // Twitch redibuja la barra a menudo; se repasa cada segundo (es barato).
  if (CONFIG.marcarTramos) setInterval(pintar, 1000);
})();
