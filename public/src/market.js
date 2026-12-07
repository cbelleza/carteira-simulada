// Pregão por classe de ativo. Puro (sem DOM/rede), testado em tests/market.test.js.
// Janelas regulares; feriados ficam por conta da fonte (sem calendário local).
import { REGISTRY } from "./registry.js";

const TV = Object.fromEntries(REGISTRY.map((r) => [r.code, r.tv]));

export const MARKET_KINDS = ["crypto", "b3", "us", "cfd", "unknown"];
export const MARKET_LABELS = { crypto: "Cripto", b3: "B3", us: "EUA", cfd: "Ouro/CFD", unknown: "Outros" };
// Config salva pode vir de versão antiga do cs-botcfg: descarta classe desconhecida.
export function normalizeMarkets(v) {
  if (!Array.isArray(v)) return [...MARKET_KINDS];
  return [...new Set(v.filter((k) => MARKET_KINDS.includes(k)))];
}
// O painel expõe uma escolha só; config legada com mistura volta para "all".
export function marketsForChoice(choice) {
  if (choice === "none") return []; // nenhuma entrada nova (posições abertas seguem sendo avaliadas)
  return choice === "all" || !MARKET_KINDS.includes(choice) ? [...MARKET_KINDS] : [choice];
}
export function choiceForMarkets(v) {
  const list = normalizeMarkets(v);
  return list.length === 0 ? "none" : list.length === 1 ? list[0] : "all";
}

// Classe do ativo: o mapa autoritativo do registry manda; símbolo digitado cai
// no padrão do código. `cls` é o cs-cls resolvido pelo providers (tv:EXCHANGE:...).
export function marketOf(sym, cls) {
  const tv = String(cls || "").replace(/^tv:/, "") || TV[sym] || "";
  if (/^BINANCE:/.test(tv)) return "crypto";
  if (/^(BMFBOVESPA|B3):/.test(tv)) return "b3";
  if (/^(NASDAQ|NYSE|AMEX|DJ|SP):/.test(tv)) return "us";
  if (/^(OANDA|TVC|FX_IDC|FOREXEXCHANGE):/.test(tv)) return "cfd";
  if (/(USDT|USD|BRL)$/.test(sym || "")) return "crypto";
  if (/\d/.test(sym || "") || sym === "IBOV") return "b3";
  if (/^[A-Z]{1,5}$/.test(sym || "")) return "us";
  return "unknown";
}

const clock = (now, tz) => {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(now);
  const get = (t) => parts.find((p) => p.type === t)?.value;
  return { weekday: get("weekday"), minutes: Number(get("hour")) * 60 + Number(get("minute")) };
};
const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const weekend = (w) => w === "Sat" || w === "Sun";

// Devolve { open, market, label, detail } — label é curto para o pill da tela.
export function sessionStatus(sym, cls, now = new Date()) {
  const market = marketOf(sym, cls);
  if (market === "crypto") return { open: true, market, label: "24h", detail: "cripto opera sem fechamento" };
  if (market === "unknown") return { open: true, market, label: "Livre", detail: "sem regra de pregão" };

  const b3 = market === "b3";
  const tz = b3 ? "America/Sao_Paulo" : "America/New_York";
  const zone = b3 ? "BRT" : "NY";
  const start = b3 ? 10 * 60 : 9 * 60 + 30;
  const end = b3 ? 17 * 60 : 16 * 60;
  const { weekday, minutes } = clock(now, tz);

  if (market === "cfd") {
    return weekend(weekday)
      ? { open: false, market, label: "Fim de semana", detail: "CFD/moedas: seg–sex" }
      : { open: true, market, label: "Seg–sex", detail: "CFD/moedas: aberto" };
  }
  const window = `${hhmm(start)}–${hhmm(end)} ${zone}`;
  if (weekend(weekday)) return { open: false, market, label: "Fim de semana", detail: `${b3 ? "B3" : "EUA"} ${window}` };
  if (minutes < start) return { open: false, market, label: "Antes da abertura", detail: `abre ${hhmm(start)} ${zone}` };
  if (minutes >= end) return { open: false, market, label: "Após o fechamento", detail: `reabre amanhã ${hhmm(start)} ${zone}` };
  return { open: true, market, label: "Aberto", detail: `até ${hhmm(end)} ${zone}` };
}
