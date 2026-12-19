// Respostas JSON + erro padrão {error:codigo}. Sem deps.
export const SEC = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "same-origin",
  // Sem includeSubDomains: HSTS é pegajoso e subdomínio ainda HTTP ficaria travado.
  "strict-transport-security": "max-age=63072000",
  "permissions-policy": "accelerometer=(), camera=(), geolocation=(), microphone=(), payment=(), usb=()",
  // script/style 'unsafe-inline' de propósito: o index.html tem script inline e
  // a lib do gráfico seta style attribute. O ganho real é o connect-src fechado
  // (fonte nova de dados = entra aqui, senão o browser bloqueia o fetch).
  "content-security-policy":
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self'; connect-src 'self' https://scanner.tradingview.com https://data-api.binance.vision https://api.binance.com https://api.coingecko.com https://query1.finance.yahoo.com wss://data-stream.binance.vision https://economia.awesomeapi.com.br https://api.frankfurter.dev https://brapi.dev; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
};

export function json(data, status = 200, extra) {
  // no-store: resposta de API (inclusive 401/429) nunca vai para cache.
  const h = new Headers({ "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  if (extra) for (const [k, v] of Object.entries(extra)) h.append(k, v);
  if (status === 204) {
    h.delete("content-type");
    return new Response(null, { status, headers: h });
  }
  return new Response(JSON.stringify(data), { status, headers: h });
}

export function err(status, code) {
  return json({ error: code }, status);
}
