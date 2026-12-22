/* Rumo ao R1: funciona sem internet.
   - Arquivos do site (index.html, banco/, ícones): rede primeiro, para as atualizações chegarem na hora;
     sem internet, ou se a rede demorar mais de 4 s, usa a cópia guardada (e a resposta da rede, quando vier, atualiza a cópia).
   - Firebase (SDK) e fontes do Google: cópia guardada primeiro (os endereços têm a versão, não mudam).
   - Login e Firestore não passam por aqui: a página guarda tudo no localStorage e sobe quando a conexão volta.
   Não precisa mudar a versão a cada publicação: o index.html e o banco já vêm sempre da rede quando há internet. */
const CACHE = "rr1-v1";
const BASE = [
  "./", "index.html", "manifest.webmanifest", "favicon.ico", "banco/indice.json",
  "icones/favicon-32.png", "icones/apple-touch-icon.png", "icones/icon-192.png", "icones/icon-512.png", "icones/icon-maskable-512.png"
];
const FBV = "13.4.0";
const FORA = ["firebase-app", "firebase-auth", "firebase-firestore"].map(n => "https://www.gstatic.com/firebasejs/" + FBV + "/" + n + ".js");

self.addEventListener("install", ev => {
  ev.waitUntil((async () => {
    const c = await caches.open(CACHE);
    await c.addAll(BASE.map(u => new Request(u, { cache: "reload" })));
    await Promise.all(FORA.map(u => c.add(new Request(u, { mode: "cors" })).catch(() => {})));
    await self.skipWaiting();
  })());
});
self.addEventListener("activate", ev => {
  ev.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith("rr1-") && k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

const doSite = u => u.origin === self.location.origin;
const fixo = u => (u.hostname === "www.gstatic.com" && u.pathname.startsWith("/firebasejs/")) || u.hostname === "fonts.gstatic.com";
const fontesCss = u => u.hostname === "fonts.googleapis.com";

async function redePrimeiro(req, chave) {
  const c = await caches.open(CACHE);
  const rede = fetch(req).then(r => { if (r && r.ok) c.put(chave, r.clone()); return r; });
  const guardado = () => c.match(chave, { ignoreSearch: true });
  let tm = 0;
  try {
    return await Promise.race([
      rede.then(async r => r.status >= 500 && await guardado() || r), /* site fora do ar: usa a cópia guardada */
      new Promise((_, no) => { tm = setTimeout(() => no(new Error("lenta")), 4000); })
    ]);
  } catch (e) {
    const g = await guardado();
    if (g) { rede.catch(() => {}); return g; }
    return rede; /* nada guardado: espera a rede mesmo */
  } finally { clearTimeout(tm); }
}
async function guardadoPrimeiro(req) {
  const c = await caches.open(CACHE);
  const g = await c.match(req);
  if (g) return g;
  const r = await fetch(req);
  if (r && (r.ok || r.type === "opaque")) c.put(req, r.clone());
  return r;
}
async function guardadoEAtualiza(req) {
  const c = await caches.open(CACHE);
  const g = await c.match(req);
  const rede = fetch(req).then(r => { if (r && r.ok) c.put(req, r.clone()); return r; });
  if (g) { rede.catch(() => {}); return g; }
  return rede;
}

/* a página manda a lista das provas (cada uma: [questões, comentários]); guarda o que falta e conta o progresso */
self.addEventListener("message", ev => {
  const d = ev.data || {};
  if (d.tipo !== "guardar" || !Array.isArray(d.grupos)) return;
  const quem = ev.source;
  ev.waitUntil((async () => {
    const c = await caches.open(CACHE), total = d.grupos.length;
    let feitos = 0, ultimo = 0;
    const avisa = (x = {}) => { if (quem) quem.postMessage({ tipo: "guardar", feitos, total, ...x }); };
    for (const g of d.grupos) {
      try {
        for (const url of g) {
          if (await c.match(url)) continue;
          const r = await fetch(url, { cache: "no-cache" });
          if (r.ok) await c.put(url, r);
          else if (r.status !== 404) throw new Error(r.status); /* prova sem comentário: 404, segue */
        }
      } catch (e) { avisa({ erro: true, fim: true }); return; }
      feitos++;
      if (Date.now() - ultimo > 400) { ultimo = Date.now(); avisa(); }
    }
    avisa({ fim: true });
  })());
});

self.addEventListener("fetch", ev => {
  const req = ev.request;
  if (req.method !== "GET") return;
  const u = new URL(req.url);
  if (doSite(u)) {
    if (u.pathname.endsWith("/sw.js")) return;
    /* a página (com ou sem ?d=, #aba) fica guardada como index.html; abrir outro arquivo do site direto na barra
       (banco/indice.json, um ícone) não pode tomar o lugar da página guardada */
    const pag = u.pathname.endsWith("/") || u.pathname.endsWith("/index.html");
    const chave = pag ? new URL("index.html", self.registration.scope).href : u.origin + u.pathname;
    ev.respondWith(redePrimeiro(req, chave));
  } else if (fixo(u)) ev.respondWith(guardadoPrimeiro(req));
  else if (fontesCss(u)) ev.respondWith(guardadoEAtualiza(req));
});
