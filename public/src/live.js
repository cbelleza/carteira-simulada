// Push realtime: miniTicker (~1/símbolo/s). Primitiva burra — chave/reconnect moram na ui.
// Caiu? onDrop agenda o retry; o poll de providers.js segue como backup.
import { WS_URL } from "./config.js";

export function connectMiniTicker(symbols, onTick, onDrop) {
  const ws = new WebSocket(`${WS_URL}/stream?streams=` + symbols.map((s) => s.toLowerCase() + "@miniTicker").join("/"));
  let closed = false; // closer intencional não dispara onDrop (senão o retry anula o socket novo e vaza)
  ws.onmessage = (e) => {
    try {
      const m = JSON.parse(e.data).data;
      if (m?.s) onTick({ symbol: m.s, price: +m.c, open: +m.o });
    } catch {}
  };
  ws.onclose = () => {
    if (!closed) onDrop();
  };
  ws.onerror = () => {
    try {
      ws.close();
    } catch {}
  };
  return () => {
    closed = true;
    try {
      ws.close();
    } catch {}
  };
}
