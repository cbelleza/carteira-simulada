# Carteira Simulada — monitor, compra/venda fictícia e robô por regras

Paper trading no navegador + robô 24/7 no servidor: acompanhe cripto, B3 e EUA ao vivo (fontes gratuitas do `trading-stock`), opere com **saldo fictício de R$ 100.000** e deixe um robô simulado comprar/vender sozinho pelas regras abaixo. Carteira/monitor local fica em `localStorage`; robô automático server-side tem conta própria. A tela mostra por padrão a **carteira do servidor**; o alternador **Ver: servidor/local** mostra a carteira manual do navegador. **Um botão inicia/para job no backend.** Sem login, sem D1, sem ordem real, sem chave de corretora. Conteúdo educacional, sem recomendação de investimento e sem garantia de lucro. Para operar outro ativo, clique na linha do monitor ou escolha no seletor **Ativo** do painel Operar.

## Executar

```bash
./start.sh       # UI e API em http://localhost:5173 (Vite/HMR + Worker embutido)
npm test         # node:test, zero deps (carteira + robô + providers)
npm run check    # syntax de worker|srv|public|tests|scripts
npm run smoke    # GET root/sw.js e confere o hash PWA (SMOKE_URL personalize a URL)
```

Sem o Worker de pé (`npm run dev` sozinho), o monitor e o gráfico funcionam; só a **busca de símbolos** e CFDs (petróleo) ficam indisponíveis — adicionar pelo código (`PETR4`, `AAPL`, `BTC`) funciona direto.

## A carteira simulada

- Saldo inicial fictício **R$ 100.000** (botão “Resetar simulação” volta a ele, apaga posições/histórico deste navegador e reaplica a config segura do robô: Tendência diária, sem top-up, sem limite fixo de posições e sem short; stop/alvo/filtro atuais são mantidos).
- **Comprar pelo valor em R$** (mínimo R$ 100): quantidade = valor ÷ preço atual; campo com máscara pt-BR (os dois últimos dígitos são centavos) e atalhos R$ 1.000/5.000/10.000 preenchem o valor. **Vender por quantidade ou %** da posição (25/50/Tudo); na seção **Posições**, botão **Vender** vende tudo daquele ativo de uma vez (mesma exigência de cotação fresca/sessão aberta).
- Preço médio (PM) em BRL recalcula a cada compra; não muda na venda. Resultado realizado = `(preço da venda − PM) × quantidade`; resultado aberto = `(preço atual − PM) × quantidade`.
- Patrimônio = caixa + Σ(posição × preço atual). Ativo em dólar converte pelo câmbio AwesomeAPI (bid/ask realtime); sem câmbio publicado ou com mais de 10 min, o ativo em USD não opera — nada é inventado.
- Execução pelo **último preço válido, com horário na tela**. Cotação com mais de 10 min (ou ausente) bloqueia manual e robô. Fora de pregão, o preço é a última referência da fonte (B3 tem delay de ~15 min na origem).
- Campo **Capital inicial** no topo (valor formatado `100.000,00`): editar reinicia a simulação com o novo saldo e, com o autopiloto ligado, reinicia o robô e recompõe a carteira. Piso R$ 100.
- Frações de ativo liberadas; **taxa de corretora simulada** no robô/backtest (`feePct`, padrão 0,1% por lado — Binance spot; 0,075% com desconto BNB); **robô e backtest simulam spread+slippage** por lado (`spreadPct`/`slippagePct`, padrão 0,1%+0,1%; manual também com custo); sem IR, dividendos ou splits.
- Posição sem preço atualizado aparece sem resultado (nunca R$ 0 falso) e o patrimônio é marcado parcial.

## Pregão e cotações ao vivo

Cripto (BTC, ETH, SOL, DOGE, BNB, BTC-BRL) opera 24h e pode ser negociada a qualquer hora. B3 (PETR4, VALE3 etc.) só abre seg–sex das 10:00 às 17:00 no horário de Brasília; ações dos EUA (AAPL, MSFT etc.) só seg–sex das 09:30 às 16:00 no horário de Nova York, com ajuste automático de DST. GOLD/CFD seguem seg–sex.

Fora da janela a cotação continua aparecendo para marcar a carteira, mas compra, venda e robô ficam bloqueados: o monitor mostra o estado de cada ativo (“24h”, “Aberto”, “Antes da abertura”, “Após o fechamento”, “Fim de semana”) e os botões do painel Operar ficam desabilitados. O motivo aparece na mensagem ao tentar operar e no sinal do robô, que ignora ativos fechados na rodada. Feriados não têm calendário local: nesses dias a cotação fica antiga e a validade de 10 min bloqueia a operação.

Cada linha do monitor traz um minigráfico dos últimos preços recebidos (até 24 pontos, sem request extra), com linha tracejada no fechamento anterior quando a fonte informa. A tabela do monitor tem rolagem própria e cabeçalho fixo: navegar a lista não empurra os painéis ao lado para fora da tela. Variações percentuais mostram duas casas (`+6,87%`), mesma precisão do `trading-stock`. Mudanças de preço piscam por ~0,9 s nas colunas Preço e Variação (verde para alta, vermelho para baixa), com o mesmo realce do `trading-stock`. O WebSocket redesenha a lista em até 250 ms para o flash não ser perdido. Com “reduzir movimento” ligado no sistema, o flash vira um tint fixo de 0,9 s. O WebSocket de cripto empurra ticks de ~1 s; os demais ativos são consultados a cada 20 s.

## O robô simulado

Desligado por padrão. O **único botão automático** é **Rodar 24/7 no servidor (simulado)**; quando clicado, o frontend chama `POST /api/server-robot/start`, e o backend `ScheduledRobot` gerencia rodadas; **Parar robô no servidor** chama `stop`. Rodada = intervalo configurado (**piso server 60s** — o campo já nasce em 60) sobre watchlist; `market`, `watch`, `cls`, `cfg`, `intervalSec` são enviados ao iniciar. Em **Ajustes → Estratégia** escolha **Tendência (diário)** (histórico de 3M) ou **Intraday (15m)** (histórico de 1D, velas de 15m, com preset de stop 1,5%, alvo 3% e vol. máx. 1% — todos editáveis depois). A entrada exige retorno de 20 barras mínimo (2%) e preço a até 15% da MM21 — sinal fraco ou esticado fica de fora; as saídas são ancoradas no stop: alvo nunca abaixo de 1,5× o stop e trailing nunca menor que metade do stop. Acelerar a rodada não muda o sinal: MM9/MM21 e retorno 20b vêm de velas diárias, então movimentos curtos de preço seguem sem gerar entrada. Só opera no simulador, com cotação fresca, e registra cada operação. Ou abra `http://localhost:5173/?auto=1`. `enabled`, carteira server-side, operações e P&L persistem; `stop` só cancela próximas rodadas, não apaga histórico. Sem botão/parâmetro, segue desligado. Sem sync com carteira `localStorage`.

**Entrada** (sem posição no ativo), tudo junto:

- **regime pela média longa** (`regimeOf`, 200 barras; sem 200 usa a média disponível): em alta segue tendência comprada; em baixa abre **short** só com `shortEnabled` (padrão on; checkbox **Permitir short**; false = só compra; short já aberto pode ser coberto): MM9<MM21 + preço abaixo da MM21 + retorno 20b<0 + RSI≥25. Com `bounceEnabled` ligado, a baixa troca o short por **repique** comprado (RSI-14 cruza 30 para cima + preço na MM9, alvo MM21/RSI 60);
- tendência de alta: MM9 > MM21 e último fechamento acima da MM21;
- momentum: retorno das últimas 20 barras > 0;
- RSI-14 ≤ 75 (não persegue topo);
- volatilidade (desvio dos retornos das últimas 20 barras) ≤ 6%/barra;
- sem teto fixo de posições (`maxPositions` padrão 0 = automático): o robô abre quantas posições caibam nos limites de risco por ordem, por classe, orçamento total e caixa; fora do cooldown;
- **dimensionamento por risco** (`riskPct`, padrão 1%): ordem = risco% do patrimônio ÷ distância-até-o-stop; caps `maxOrderPct` 25% por ordem, `maxClassPct` 30% por classe, `robotBudgetPct` 100% total, caixa; piso R$ 100. Com `riskPct=0`, volta ao sizing automático (5% do caixa ajustado por momentum/volatilidade).
- compras **ranqueadas por score** (melhor oportunidade primeiro) até os limites da rodada, com no máx. **2 posições novas por rodada** (top-up livre) — a cesta monta ao longo das rodadas em vez de tudo de uma vez no restart; vendas saem antes das compras.

**Top-up (aumentar posição)**: com `robotTopUp` (padrão on), sem nenhuma saída, o robô também **soma capital** numa posição já aberta — mesmas condições de entrada e **mesmos caps** (`maxOrderPct`, `maxClassPct`, `robotBudgetPct`, caixa); `maxPositions` não bloqueia somar;não soma após venda parcial (`taken`); **só soma quando a posição já está em lucro** (`topUpMinPct`, padrão 3%) e no regime a favor (long em alta, short em baixa); recalcula PM. `robotBudgetPct` (**Alocação robô %**, padrão 100) = teto do **total investido** pelo robô em % do patrimônio (não só caixa), ajustável **mesmo com o robô rodando**. Manual: **Posições → Aumentar** (popup com % sobre o valor atual da posição, padrão 10%, +/−; piso R$ 100) ou **Operar → Comprar**. Aumentar posição não garante lucro.

**Saída** (com posição), nesta precedência:

1. **Stop loss** −8% sobre o preço médio (ou stop por ATR-14, padrão `atrStopMult` 3) → vende tudo;
2. **Trailing stop** `trailPct` 5%: % abaixo do pico desde a entrada, só protege ganho acima do preço médio; piso no preço médio (depois de ativar, não devolve abaixo da entrada) → vende tudo;
3. **Alvo de lucro** +15% → **venda parcial** `takeSellPct` 50% (0/100 = tudo); o resto segue trailing/tendência/tempo;
4. **Reversão** (short): MM9 acima da MM21 com o preço acima dela → **cobre** tudo;
5. **Repique concluído** (posição de repique): volta à MM21 ou RSI ≥ 60 → vende tudo;
6. **Tendência rompeu** (posição comprada): MM9 abaixo da MM21 com o preço abaixo dela → vende tudo;
7. **Time stop** `timeStopMin` (0 = off): posição aberta há mais que N min → vende/cobre tudo.

**Posições vendidas (short)**: com `shortEnabled`, o robô abre short no regime de baixa e a seção Posições mostra a linha como “vendido (short)”, com valor negativo (passivo) e botão **Cobrir**. O caixa recebe a venda na abertura e paga a recompra na cobertura; se faltar caixa, ele fica negativo (margem) em vez de travar o stop. O realizado aparece no Histórico. Sem liquidação forçada no simulador.

Depois de vender, o robô espera 60 min (configurável) para recomprar o mesmo ativo. Os parâmetros editáveis no painel são stop, alvo, **Alocação robô %**, cooldown, intervalo e volatilidade máxima; os demais (`trailPct`, `takeSellPct`, `atrStopMult`, `timeStopMin`, `riskPct`, `maxOrderPct`, `maxClassPct`, `spreadPct`, `slippagePct`, `feePct`, `topUpMinPct`, `minRet20Pct`, `maxDistSlowPct`) têm padrão sensato e ficam salvos. O valor da ordem não é cravado: é calculado a cada rodada. Os parâmetros ficam em **Ajustes** (recolhido por padrão). Em **Carteira recomendada**, escolha Mista (padrão), Cripto 24h, B3 ou EUA. O monitor começa vazio; ao ligar o autopiloto ele monta a carteira com os ativos mais negociados da escolha (cripto ordenada por valor de mercado, scanner TradingView), mostra a quantidade no cabeçalho e a recompõe a cada 5 min conforme o mercado muda. Posições abertas nunca saem do monitor; ao desligar, só elas ficam. A escolha é salva junto com a configuração.

O **score** da coluna “Sinal do robô” ranqueia a oportunidade: espalhamento MM9×MM21 (limitado a ±10 p.p., peso 2) + retorno 20 barras (limitado a ±25%, peso 0,8) + bônus/penalidade por zona de RSI. Não é recomendação — e na rodada **as compras são executadas do maior score ao menor** até os limites.

Estratégia de tendência/momentum simples: ela apanha em mercado lateral e em reversões bruscas. O objetivo do simulador é medir exatamente isso antes de qualquer integração real.

### Rodar 24/7 no servidor (simulado)

O mesmo botão **Rodar 24/7 no servidor (simulado)** inicia uma instância **global separada** no `ScheduledRobot` (Cloudflare Durable Object). Continua sem browser e sem ordem real; não lê nem altera a carteira `localStorage`; primeira conta server-side começa em **R$ 100.000**. A API devolve posições, trades, cotações, sinais e custos; a tela exibe isso por padrão em Monitor/Posições/Histórico, com **Ver: servidor/local** para alternar para a carteira manual. Config, mercado, watchlist inicial e `cls` são copiados ao iniciar; depois o servidor recompõe watchlist a cada 5 min. Pare com **Parar robô no servidor**. **Resetar simulação** zera carteira local **e** servidor (`POST /api/server-robot/reset` com o capital inicial atual: para o robô, apaga posições, trades, log e alarmes); `stop` sozinho não apaga histórico. A conta é compartilhada porque não há login.

Mesma `evaluate()`, `orderSells`/`orderBuys`, `portfolio`, regras de pregão, cotação fresca, histórico, stop/alvo, short, top-up, caps, custos e watchlist. **Piso server-side: rodada a cada 60s**; agendamento Cloudflare + alarmes Durable Object, não GitHub. Estado persiste em Durable Object; uma rodada é aplicada só se toda ela termina. Resultado `totalPnl`, `realized`, `unrealized`, `equity`, `initialCash`, `runs`, operações e `lastError`; `priced=false` = marcação incompleta.

API:
- `GET /api/server-robot` → status;
- `POST /api/server-robot/start` → `{cfg, market, watch, cls, intervalSec}`;
- `POST /api/server-robot/stop`.

Requisitos Cloudflare: **Durable Objects SQLite** + permissão deploy. CFD server-side é **best effort**; histórico/cotação CFD server-side não está garantido. Fontes externas gratuitas, disponibilidade, rate-limit e taxas da Cloudflare podem impedir rodadas; não é backtest retroativo nem promessa de lucro. A rodada server-side precisa caber no teto de subrequests por invocação do plano (free: 50): símbolos B3 e pares `*USDT`/`*USD` canônicos resolvem o exchange por seed determinístico no `resolve()` (sem sondar candidatos) e um erro de teto de subrequests aborta a cadeia de fontes do histórico em vez de repetir o mesmo erro nas outras. No servidor, o histórico cripto busca klines direto na Binance (1 subrequest por símbolo; falhou, cai pro Yahoo diário em mais 1 fetch — nada de cadeia CG/Yahoo/Binance-duplo por ativo), as barras ficam em cache no Durable Object (diário 15min, intraday 5min; cache velho serve se o fetch falhar), a rodada busca no máximo 16 fetches de histórico novos — o fallback conta junto (`histTruncated` no resumo quando a fila passa do teto) e as cotações do servidor rodam sem sonda por símbolo nem fallback Brapi por faltante (`quotes` com `noFallback`). Fontes Brapi: secret server `BRAPI_API_TOKEN`, nunca enviado ao browser. **Rotas do robô sem token por desenho:** app sem login e tudo simulado — `GET/POST /api/server-robot/*` ficam abertos (qualquer um pode start/stop/reset a simulação global; risco aceito pelo dono, nada de colar token pela tela).

### Custos simulados (spread + slippage + taxa)

Compra e venda do robô aplicam custo realista **por lado** (`spreadPct` metade do spread + `slippagePct` + `feePct`, padrão 0,1% + 0,1% + 0,1%): compra paga preço efetivo maior (qty menor), venda recebe menor (realizado e P&L refletem), e a marcação de `valuation` vira valor de **liquidação**. A taxa de 0,1% é a da Binance spot no nível comum (0,075% com desconto BNB). Custo zero = mercado perfeito (compatível). No núcleo: `buyByValue`/`sellQty`/`valuation` aceitam `costs`. Não inclui dividendos ou impostos — e nada é promessa de lucro.

### Backtest simulado

`node scripts/backtest.mjs SYMBOL [--range 3M] [--mode trend|intraday] [--spread 0.1] [--slippage 0.1] [--fee 0.1] [--cash 100000] [--file bars.json]`

Reusa `bot.js` + `portfolio.js`, roda a regra barra a barra sobre histórico OHLC (Binance/Frankfurter/Brapi/Yahoo via `providers`, ou `--file` com `[{t,o,h,l,c,v}]`/`[t,o,h,l,c,v]`), aplica os custos simulados, fecha posição no fim e imprime operações, realizado, patrimônio, retorno, **max drawdown**, **buy-and-hold** na mesma série e diferença. Núcleo puro `runBacktest(bars, opts)` (`scripts/backtest.mjs`), testado. No CLI, `BRAPI_TOKEN` opcional habilita histórico de EUA/BDR/IBOV. Preço na moeda da série (sem conversão de FX no backtest). Histórico passado não garante futuro.

## Futuro: corretora/Binance de verdade

Fora de escopo agora, por desenho: `bot.js:evaluate()` devolve a **decisão pura** (`buy`/`sell`/`hold` + motivo + quantidades) e o executor atual aplica no simulador (`portfolio.js`). Uma integração futura (Binance, corretora de stocks) seria um **segundo executor** recebendo a mesma decisão — com credenciais fora do bundle, confirmação humana e limites próprios. A decisão de hoje não muda.

## Fontes e frequência

| Dados | Fonte | Frequência | Delay |
|---|---|---|---|
| Cotações (EUA, B3, BDR, cripto, ouro, câmbio) | scanner de cotações (1 POST por região) + AwesomeAPI (câmbio bid/ask) + Binance bookTicker | poll 20s | nenhum (B3 ~15 min na fonte) |
| Tick cripto | Binance WebSocket miniTicker | ~1s (push) | nenhum |
| Histórico cripto/ouro diário | CoinGecko OHLC + Yahoo + Binance klines (ouro via PAXG); Binance `data-api.binance.vision` + `api.binance.com`; diagnóstico `historyErrors` | — | nenhum |
| Histórico câmbio | Frankfurter (BCE) | — | D-1 |
| Histórico B3 | Brapi (parcial sem token; EUA/BDR/IBOV só com token gratuito) | — | ~15 min |
| Busca de símbolo e CFD (Brent/WTI/gás) | Worker (`/api/tssearch`, `/api/tsq` via Yahoo) | — | — |

Token Brapi: **só no servidor** (secret `BRAPI_API_TOKEN` do Worker, o mesmo do `trading-stock`) — não há campo de token na tela. No browser a cotação vem igual; o gráfico de EUA/BDR/IBOV (e de várias B3 puras desde 10/2026) mostra o aviso em vez de falhar. Em dev, `BRAPI_API_TOKEN` no `.dev.vars` também vale (plugin do Vite injeta no `/env.js` local); em produção o Worker não serve token para visitante. Robô 24/7 server-side usa o secret server `BRAPI_API_TOKEN`.

## Estrutura

```text
public/index.html          # shell (ids da UI) — sem lógica
public/styles.css          # layout, cards, tabelas
public/src/main.js         # UI, polling, execução manual e controle robô server-side
public/src/portfolio.js    # PURO: saldo/posições/preço médio/P&L em BRL
public/src/bot.js          # PURO: indicadores + evaluate() (decisão do robô)
public/src/providers.js    # quotes/hist (herdado do trading-stock)
public/src/symbols.js      # norm/fmt/dec (puro)
public/src/registry.js     # universo inicial (código -> ticker TV)
public/src/config.js       # endpoints, RANGES, CLS_VERSION
public/src/store.js        # localStorage cs-* (estado/watchlist/cls/cfg/log/token)
public/src/chart.js        # Lightweight Charts v5 (vendor em public/vendor)
public/src/live.js         # WebSocket miniTicker (cripto ~1s)
public/src/yahoo.js        # tabela CFD -> Yahoo (Worker)
public/sw.js               # PWA: shell offline; cotações nunca em cache; update do SW checa em visibilitychange/online na hora, focus (5min), boot e 1h — abertura fria assume sem reload
worker.js + srv/           # estático + /api/health|tssearch|tsq|server-robot (CSP fechado)
scripts/build.mjs          # Vite + hash cs-v… no shell do SW
scripts/smoke.mjs          # GET root/sw.js e confere o hash
tests/                     # node:test: portfolio, bot, providers
```

## Deploy

```bash
./deploy.sh   # valida, gera hashes, publica Worker+assets e roda o smoke
```

O CI valida em Pull Requests e publica em pushes para `master` quando `CLOUDFLARE_API_TOKEN` existe; sem o secret, só valida. Deploy manual exige autenticação na Cloudflare (`cf auth login` ou `CLOUDFLARE_API_TOKEN=… ./deploy.sh`); a aplicação não tem login. O `cf deploy` cria o Worker no primeiro deploy. Só o Build Output do Vite (`public/.cloudflare/output`, espelhado em `dist/`) é publicado; `.dev.vars` nunca sobe.

## Limitações honestas

- Preço executado é o último válido da fonte gratuita — em B3, ~15 min de atraso; fora de pregão, é referência. Simulação não reproduz spread, fila de ordem nem slippage.
- Histórico gratuito limita ranges longos (Brapi free: teto ~3M em vários casos, avisado no gráfico).
- Sem token Brapi, gráfico de EUA/BDR/IBOV não carrega (cotação sim).
- Robô usa barras do histórico (1D no 3M p/ B3/Binance 1d) — decisão por rodada, não tick a tick.
- Carteira/monitor local: dados e símbolos ficam no navegador; trocar de aparelho/browser não sincroniza. Robô 24/7 server-side tem estado próprio no Cloudflare, não sincroniza com `localStorage`.
