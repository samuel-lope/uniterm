// uniterm — terminal compartilhado dos emuladores basic-m6502 e msdos-8086.
// Worker standalone: servira a mesma implementacao de terminal (render,
// teclado fisico/virtual, temas) para os dois projetos.
//
// Estado atual: esqueleto. A pagina e um placeholder enquanto o terminal
// e extraido dos dois emuladores.

const VERSION = "0.1.0";

const PAGE = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>uniterm</title>
<style>
  html, body { margin: 0; height: 100%; background: #0a0f0a; }
  body {
    font-family: ui-monospace, "Cascadia Mono", Menlo, Consolas, monospace;
    color: #7dff8a; display: flex; align-items: center; justify-content: center;
  }
  main { max-width: 42rem; padding: 1.5rem; line-height: 1.55; font-size: 15px; }
  h1 { font-size: 15px; font-weight: normal; margin: 0 0 1rem; color: #baffc2; }
  .cursor { display: inline-block; width: .6em; height: 1.1em; background: #7dff8a;
            vertical-align: text-bottom; animation: blink 1.06s step-end infinite; }
  @keyframes blink { 50% { opacity: 0; } }
  .dim { color: #3f7a48; }
</style>
</head>
<body>
<main>
  <h1>uniterm v${VERSION}</h1>
  <p>Terminal compartilhado dos emuladores
     <span class="dim">basic-m6502</span> e <span class="dim">msdos-8086</span>.</p>
  <p>Em construcao: a implementacao unica de terminal (render, teclado,
     temas) sera extraida dos dois projetos para ca.</p>
  <p>&gt; <span class="cursor"></span></p>
</main>
</body>
</html>`;

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health") {
      return Response.json({ ok: true, service: "uniterm", version: VERSION });
    }
    if (url.pathname === "/" || url.pathname === "/index.html") {
      return new Response(PAGE, {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
    return new Response("Not found", { status: 404 });
  },
};
