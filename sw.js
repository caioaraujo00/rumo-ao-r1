/* Rumo ao R1: funciona sem internet.
   - Página e índice do banco: rede primeiro, para as atualizações chegarem na hora;
     sem internet, ou se a rede demorar mais de 2,5 s, usa a cópia guardada (e a resposta da rede, quando vier, atualiza a cópia).
   - Provas (banco/q e banco/c): cópia guardada na hora e, em seguida, confere na rede; se a prova mudou, troca a cópia
     e avisa a página, que atualiza a questão e o comentário já abertos.
   - Firebase (SDK) e fontes do Google: cópia guardada primeiro (os endereços têm a versão, não mudam).
   - Login e Firestore não passam por aqui: a página guarda tudo no localStorage e sobe quando a conexão volta.
   Não precisa mudar a versão a cada publicação: o index.html e o índice vêm da rede quando há internet, e as provas são conferidas a cada uso. */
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
      new Promise((_, no) => { tm = setTimeout(() => no(new Error("lenta")), 2500); })
    ]);
  } catch (e) {
    const g = await guardado();
    if (g) { rede.catch(() => {}); return g; }
    return rede; /* nada guardado: espera a rede mesmo */
  } finally { clearTimeout(tm); }
}
/* provas do banco: responde com a cópia guardada e confere na rede por trás */
async function provaGuardada(ev, chave) {
  const c = await caches.open(CACHE), g = await c.match(chave);
  if (!g) return redePrimeiro(ev.request, chave);
  const antes = g.clone();
  ev.waitUntil((async () => {
    try {
      const r = await fetch(ev.request);
      if (!r.ok) return;
      const et = r.headers.get("etag");
      if (et && et === antes.headers.get("etag")) return;
      const nova = r.clone(), mudou = await r.text() !== await antes.text();
      await c.put(chave, nova);
      if (mudou) for (const p of await self.clients.matchAll()) p.postMessage({ tipo: "nova", url: chave });
    } catch (e) {} /* sem internet: fica a cópia */
  })());
  return g;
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
    const tem = new Set((await c.keys()).map(r => r.url)); /* uma consulta só, em vez de uma por arquivo */
    let feitos = 0, ultimo = 0;
    const avisa = (x = {}) => { if (quem) quem.postMessage({ tipo: "guardar", feitos, total, ...x }); };
    for (const g of d.grupos) {
      try {
        for (const [indice,url] of g.entries()) {
          if (tem.has(url)) continue;
          const r = await fetch(url, { cache: "no-cache" });
          if (r.ok) await c.put(url, r);
          else if (indice === 0 || r.status !== 404) throw new Error(r.status); /* só o comentário é opcional */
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
    const prova = /\/banco\/[qc]\/[^/]+\.json$/.test(u.pathname) && u.searchParams.get("rede") !== "1"; /* ?rede=1: a página pede a da rede */
    ev.respondWith(prova ? provaGuardada(ev, chave) : redePrimeiro(req, chave));
  } else if (fixo(u)) ev.respondWith(guardadoPrimeiro(req));
  else if (fontesCss(u)) ev.respondWith(guardadoEAtualiza(req));
});
