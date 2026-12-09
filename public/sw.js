// Carteira Simulada — SW mínimo: shell instalável + offline p/ leitura.
// NUNCA intercepta cross-origin (todas as cotações) — só o shell same-origin.
// /src/* é network-first de propósito: JS cache-first misturava versões velhas/novas.
// O build atualiza V quando o shell ou os assets mudam.
const V = "cs-v000000000000";
const Q = V.slice(4);
const SHELL = [
  "/",
  `/styles.css?v=${Q}`,
  "/manifest.webmanifest",
  "/favicon.svg",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  `/src/main.js?v=${Q}`,
  `/src/config.js?v=${Q}`,
  `/src/registry.js?v=${Q}`,
  `/src/store.js?v=${Q}`,
  `/src/portfolio.js?v=${Q}`,
  `/src/bot.js?v=${Q}`,
  `/src/symbols.js?v=${Q}`,
  `/src/providers.js?v=${Q}`,
  `/src/chart.js?v=${Q}`,
  `/src/live.js?v=${Q}`,
  `/src/yahoo.js?v=${Q}`,
  `/src/market.js?v=${Q}`,
  `/src/discovery.js?v=${Q}`,
  `/vendor/lightweight-charts.standalone.production.js?v=${Q}`,
];

const stash = (req, res) => {
  if (!res.ok) return res; // erro transitório não vira resposta permanente no cache
  const copia = res.clone();
  return caches
    .open(V)
    .then((c) => c.put(req, copia))
    .catch(() => {})
    .then(() => res);
};

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches
      .open(V)
      .then((c) => Promise.all(SHELL.map((u) => c.add(u))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((ks) => Promise.all(ks.filter((k) => k !== V).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("message", (e) => {
  if (e.data === "skipWaiting") self.skipWaiting();
  if (e.data === "ver") e.source.postMessage({ v: V }); // rastro do update no cliente
});

self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== self.location.origin) return; // APIs: rede sempre
  if (u.pathname.startsWith("/api/") || u.pathname === "/env.js") return; // busca/token: nunca cachear
  const netFirst = u.pathname === "/" || u.pathname.endsWith(".html") || u.pathname.startsWith("/src/") || u.pathname === "/styles.css";
  // A URL do HTML e a do precache diferem no ?v=: casar por pathname, senão o offline dá cache miss.
  e.respondWith(
    netFirst
      ? fetch(e.request)
          .then((r) => stash(e.request, r))
          .catch(() => caches.match(e.request, { ignoreSearch: true }).then((hit) => hit || caches.match("/", { ignoreSearch: true })))
      : caches.match(e.request, { ignoreSearch: true }).then((hit) => hit || fetch(e.request).then((r) => stash(e.request, r))),
  );
});
