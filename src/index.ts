// uniterm — terminal compartilhado dos emuladores basic-m6502 e msdos-8086.
//
// O Worker serve:
//   /                      pagina de escolha da maquina
//   /msdos/ e /basic/      terminais reais (conectam nos backends dos
//                          emuladores, que guardam so API + documentacao)
//   /demo/                 pagina demo (maquina falsa, modos key e line)
//   /v<versao>/uniterm.js  componente (ES module) — imutavel por versao
//   /v<versao>/uniterm.css tema/layout — imutavel por versao
//   /health                sonda de saude
//
// Os emuladores referenciam uma versao exata dos assets; publicar uma
// versao nova nunca altera uma versao ja publicada.

const VERSION = "0.3.0";

interface Env {
  ASSETS: { fetch: (request: Request) => Promise<Response> };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health") {
      return Response.json({ ok: true, service: "uniterm", version: VERSION });
    }
    const res = await env.ASSETS.fetch(request);
    if (/^\/v\d+\.\d+\.\d+\//.test(url.pathname) && res.status === 200) {
      const headers = new Headers(res.headers);
      headers.set("cache-control", "public, max-age=31536000, immutable");
      headers.set("access-control-allow-origin", "*");
      return new Response(res.body, { status: res.status, headers });
    }
    return res;
  },
};
