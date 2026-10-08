/**
 * Sentry de mentira: acepta los envelopes del SDK y los imprime.
 * Sirve para comprobar que la app REALMENTE envía, sin tocar el Sentry real.
 *
 *   node sentry-falso.js            # escucha en 9911
 *   DSN = http://llavefalsa@127.0.0.1:9911/1
 */
const http = require("http");
const fs = require("fs");
const zlib = require("zlib");

const PUERTO = Number(process.env.PUERTO || 9911);
const SALIDA = process.env.SALIDA || "/tmp/sentry-falso-eventos.jsonl";

http
  .createServer((req, res) => {
    const trozos = [];
    req.on("data", (c) => trozos.push(c));
    req.on("end", () => {
      let cuerpo = Buffer.concat(trozos);
      // El SDK comprime los envelopes.
      try {
        if (req.headers["content-encoding"] === "gzip") cuerpo = zlib.gunzipSync(cuerpo);
        else if (req.headers["content-encoding"] === "deflate") cuerpo = zlib.inflateSync(cuerpo);
      } catch { /* se deja tal cual */ }

      const texto = cuerpo.toString("utf8");
      // Un envelope son varias líneas JSON: cabecera, tipo de item, payload.
      const lineas = texto.split("\n").filter(Boolean);
      const eventos = [];
      for (const l of lineas) {
        try {
          const o = JSON.parse(l);
          if (o.exception || o.message || o.level) eventos.push(o);
        } catch { /* no era JSON */ }
      }

      for (const e of eventos) {
        const valor = e.exception?.values?.[0];
        const resumen = {
          hora: new Date().toISOString(),
          ruta: req.url,
          tipo: valor?.type ?? e.level ?? "?",
          mensaje: valor?.value ?? e.message ?? "",
          entorno: e.environment,
          release: e.release,
          servicio: e.tags?.servicio,
          request: e.request ? { url: e.request.url, data: e.request.data, tieneCookies: !!e.request.cookies, tieneHeaders: !!e.request.headers } : undefined,
          extra: e.extra,
        };
        console.log("EVENTO " + JSON.stringify(resumen));
        fs.appendFileSync(SALIDA, JSON.stringify(resumen) + "\n");
      }
      if (eventos.length === 0 && texto.trim()) {
        console.log("ENVELOPE sin evento (" + lineas.length + " líneas) en " + req.url);
      }

      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "0".repeat(32) }));
    });
  })
  .listen(PUERTO, "127.0.0.1", () => {
    fs.writeFileSync(SALIDA, "");
    console.log(`sentry-falso escuchando en http://127.0.0.1:${PUERTO} → ${SALIDA}`);
  });
