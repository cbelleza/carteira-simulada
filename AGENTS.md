# AGENTS.md — carteira-simulada

Responder em português, curto e direto. Projeto irmão do `trading-stock` (mesmas fontes de mercado); aqui o centro é carteira **simulada** + robô **simulado** por regras. Nada de ordem real, nenhuma chave de corretora/Binance no código — integração futura entra como outro executor sobre a decisão de `bot.js:evaluate()`, nunca com a UI chamando corretora direto.

- **NUNCA** faça deploy (nem `./deploy.sh` nem `npm run deploy`) sem pedido explícito — o mesmo vale p/ commit/push. Sem a ordem, só valida local.
- Antes de encerrar: `npm test` + `npm run check` + `npm run build` + `bash -n start.sh deploy.sh` + `git diff --check`.
- O CI fixa `TZ: America/Sao_Paulo`: o runner é UTC e qualquer carimbo de data local sairia no dia errado à noite.
- **NUNCA matar processo.** Nem por nome (`pkill -f`), nem por dono da porta (`ss`/`lsof` → kill). Todos os projetos usam a porta 8788 e o "dono da porta" é o `./start.sh` do usuário. Só se limpa o que você mesmo criou (guarde o PID, confirme o cmdline). Se não houver servidor no ar, peça ao usuário para subir `./start.sh`; não suba um em paralelo.
- Mudou fonte, regra do robô ou comportamento → atualiza `README.md` na mesma rodada; mudou produto/visual → `PRODUCT.md`/`DESIGN.md` junto; mudou comandos/estrutura → este arquivo. Nunca "depois".

## Comandos
- `./start.sh` (Vite/HMR :5173 + Worker :8788; aceita porta da API). **`start.sh` recusa subir com a porta ocupada** (`porta_ocupada`, `ss` com fallback `lsof`), mostrando o dono e a rota do **grupo** — nunca `pkill -f wrangler`, que casa com o Worker de qualquer projeto. **Não remover a guarda.**
- `npm run dev` (só Vite :5173; `/api` faz proxy p/ :8788 — busca de símbolo/CFD pedem o Worker de pé).
- `npm run dev:w` (Worker em :8788, sem D1).
- Botão “Ativar autopiloto (simulado)” e `?auto=1` na URL ligam o robô (opt-in explícito; padrão segue desligado, estado salvo mantém ligado depois).
- `npm test` (node:test, zero deps — núcleo puro + `providers` herdado) · `npm run check` (syntax de worker|srv|public|tests|scripts) · `npm run smoke` (GET root/sw + hash PWA; `SMOKE_URL` personaliza).
- Segredo: só `BRAPI_API_TOKEN` opcional em `.dev.vars` (dev, via plugin do Vite). Em produção o Worker **não** serve token (`/env.js` = `{}`): sem login, visitante queimaria a cota. Token do usuário vai no campo da tela, guardado em `cs-tok`.
- CI (`.github/workflows/ci.yml`): test+check+build em PR; push em `master` publica (`SKIP_VALIDATE=1`/`SKIP_BUILD=1` p/ não repetir o que o CI acabou de fazer). Deploy exige secret `CLOUDFLARE_API_TOKEN`.
- Dev: uma escrita por arquivo — cada escrita é um evento HMR e editar `public/index.html` recarrega a página inteira. Agrupar o diff numa passada por arquivo.

## Mapa
- `public/src/portfolio.js` **puro**: saldo/posições em BRL, `buyByValue`/`sellQty`/`openShort`/`coverShortQty`/`valuation`/`priceBRL`. Posição short = `qty` negativa (valuation marca como passivo, P&L = (PM − preço) × qty); sem liquidação forçada e a cobertura pode deixar o caixa negativo (margem). Toda regra de compra/venda nova entra aqui com teste.
- `public/src/bot.js` **puro**: indicadores (`sma`, `rsi`, `retPct`, `volatilityPct`) + `evaluate()` (decisão) + `DEFAULT_BOT_CFG`. Trocar estratégia = trocar `evaluate()`; executor (compra/venda simulada) mora no `main.js`.
- `public/src/discovery.js` (puro): `WATCH_PRESETS`/`universeFor` (carteira recomendada por mercado), `pickUniverse` (filtra por classe; cripto ordenada por valor de mercado e deduplicada por moeda base), `composeWatchlist` (descoberta + posições abertas, que nunca saem do monitor) e `discoverWatchlist` (scanner TV). Recompõe o monitor ao ligar o robô e a cada 5 min.
- `public/src/providers.js`, `symbols.js`, `registry.js`, `config.js`, `yahoo.js` herdados do `trading-stock` (quotes scanner TV + AwesomeAPI + Binance WS; histórico Binance/Frankfurter/Brapi/Yahoo). Mudança de fonte lá vale aqui — ver invariantes do AGENTS.md de lá antes de trocar fonte.
- `public/src/chart.js` Lightweight Charts v5 (vendorado), `live.js` WS miniTicker, `store.js` localStorage `cs-*` (estado, watchlist + `cs-watch-auto`, `cs-capital`, `cs-cls`+versão, cfg e log do robô, token). `main.js` = UI + loop do robô + polling 20s.
- `worker.js` + `srv/` (`http` com CSP fechado, `tvsearch`): só `/api/health`, `/api/tssearch`, `/api/tsq`. Sem D1, sem login.
- `scripts/build.mjs` (hash `cs-v…` + shell do SW), `smoke.mjs`, `backtest.mjs` (backtest simulado sobre histórico, núcleo puro `runBacktest`, zero deps); `tests/` espelha o núcleo puro.

## Invariantes
- **Só simulado.** Robô desligado por padrão; nenhuma regra promete lucro — copy mantém o disclaimer educacional.
- Dinheiro interno sempre em BRL: ativo USD converte na entrada via `priceBRL` (fx = bid AwesomeAPI USDBRL, buscado sempre, com a mesma validade de 10 min do preço). **Sem fx fresco, ativo USD não opera** (preço BRL = null, nunca chute). Preço médio guardado já é em BRL.
- Compra é **por valor em R$** (`qty = valor ÷ preço`); venda é por quantidade/%/tudo. PM recalcula na compra e **não muda na venda**; realizado = `(preço − PM) × qty`. Erro de validação não muta estado (saldo insuficiente, qty > posição) — coberto em `tests/portfolio.test.js`.
- Execução (manual ou robô) exige cotação **fresca** (≤10 min); preço velho/ausente = não opera e fica visível na tela com horário. LAST-good pinta o monitor, mas não conta como cotação operável velha demais. Compra manual também respeita `MIN_ORDER_BRL`; o painel usa os mesmos limites do HTML (stop 1–50%, alvo 1–100%, máx. 20 posições).
- `public/src/market.js` (puro) separa a classe do ativo: cripto 24/7; B3 seg–sex 10–17 `America/Sao_Paulo`; EUA seg–sex 9:30–16:00 `America/New_York` (DST via `Intl`); CFD seg–sex. Fora da janela `freshPrice` devolve `null` — compra, venda e robô não operam; o preço segue só para marcar carteira. Feriados dependem da fonte (sem calendário local). Mudança de cotação ganha realce de 0,9 s nas colunas Preço e Variação do monitor.
- `botCfg.markets` filtra classes no executor via `marketOf`/`MARKET_KINDS`; vazio = nenhuma ordem. Isso não entra em `evaluate()` — a decisão pura segue igual para qualquer filtro.
- `botCfg.mode` (`trend`/`intraday`) só escolhe a janela de histórico (`MODE_PRESETS`: 3M diário vs 1D de 15m) e os presets de risco; `evaluate()` é a mesma função pura nos dois. Intraday opera mais e erra mais.
- Valor da ordem é automático; **`riskPct`>0 (padrão 1) = risco por operação** (`riskOrderBRL`): order = risco% patrimônio ÷ (distância-stop + ida+volta custo), caps `maxOrderPct`(25%)/`maxClassPct`(30% por classe)/**`robotBudgetPct`(100% total)/caixa**, piso `MIN_ORDER_BRL`. `riskPct=0` cai em `autoOrderBRL` (5% caixa × momentum ±0,5 × vol piso 0,25, piso `MIN_ORDER_BRL`, teto caixa). Ordem arredondada p/ baixo. Sem campo manual de ordem; **`robotBudgetPct` UI `cfg-robot-budget`, ajustável com robô rodando**. Caps recheckados no executor; **entradas ranqueadas por força do score, novas antes de top-ups**, saídas antes; `maxPositions` padrão 0 = **automático** (sem teto fixo: risco por ordem, classe, orçamento e caixa decidem; só limita posição nova se configurado >0), não a quantidade de ativos no monitor (contada no cabeçalho); **um lado por classe** (não abre long numa classe com short, nem o contrário). **`robotTopUp`(padrão on): robô SOMA numa posição aberta** — sem saída + mesmas condições de entrada + caps, `!taken`, **só com lucro ≥ `topUpMinPct` (3%) e no regime a favor (long em alta, short em baixa)**, sem slot novo; PM recalcula; `addTo:true`. Manual: **Posições→Aumentar** (`data-pos-add`→popup `<dialog id=add-pos-dialog>`, ids `add-pos-*`: % sobre valor atual da posição, padrão 10, −/+, `value=valor×pct`, piso `MIN_ORDER_BRL`, cap caixa, `origin manual`, `addTo(sym,pct)`) ou Operar→Comprar; `maxPositions` não limita somar; robô `!sim.positions[sym]`.
- Robô: **stop loss → trailing stop → alvo → reversão → time stop**, nessa precedência; **regime** `regimeOf` (200 barras; sem 200, média disponível): em **alta** entrada comprada exige MM9>MM21 + preço>MM21 + retorno 20b>0 + RSI≤75 + volatilidade≤máx; em **baixa** abre **short** (espelho: MM9<MM21 + preço<MM21 + retorno 20b<0 + RSI≥25), saída espelhada (stop acima do PM, trailing pelo fundo `troughBRL`, alvo, reversão MM9>MM21, tempo); `bounceEnabled` (opt-in) troca o short por **repique comprado** (RSI-14 cruza 30 p/ cima + preço≥MM9, saída em MM21 ou RSI≥60, `bounce` na posição, sem top-up). Stop `stopPct`(8); **calibração por ATR-14** `atrStopMult`(padrão 3; 0=off, clamp 0,25–50, precisa h/l); **trailing** `trailPct`(5, só protege ganho acima da entrada, pico `peakBRL` em BRL mantido pelo executor, não baixa, piso no preço médio); **alvo parcial** `takeSellPct`(50, vende parte uma vez, `taken`, resto segue trailing/tendência/tempo; 0/100=tudo); **time stop** `timeStopMin`(0=off, `openedAt`). Cooldown conta só desde venda **do robô** (`origin:"bot"`). Ausência é `null`, nunca 0 (RSI/vol/retorno/ATR sem barras bastas). `evaluate()` puro; quem chama mantém `peakBRL`/`taken`/`bounce`.
- **Custo simulado** `spreadPct`/`slippagePct`/`feePct` (padrão 0,1/0,1/0,1; metade spread + derrapagem + taxa por lado; `portfolio.execCost`/`buyPriceBRL`/`sellPriceBRL`): compra paga mais (qty↓, PM↑), venda recebe menos (realizado/P&L↓), `valuation` marca liquidação; zero=perfeito. PM=total gasto/qty; PM não muda na venda; realizado=proceeds_efetivos−PM×qty; venda parcial preserva resto+campos; `openedAt` não reseta; `peakBRL` não baixa. Backtest usa os mesmos.
- CSP no `srv/http.js` com `connect-src` fechado: fonte nova de quote/histórico precisa entrar lá, senão o browser bloqueia o fetch.
- Mudou mapeamento símbolo→fonte → bump em `CLS_VERSION` (senão o `cs-cls` guardado quebra).
- `USDBRL`/`EURBRL` são referência de conversão, não ativos: fora da watchlist operável (a UI barra; busca sempre os dois p/ fx).
- Símbolo canônico: `norm()` aplica `canon()` (`LEGACY`: `BTCUSDT→BTCUSD`, `ETHUSDT→ETHUSD`, `BTC→BTCUSD`, `ETH→ETHUSD`); chave `sim.positions`/watch canônica; `loadState`/`loadWatch` canonizam ao carregar.
- SW nunca toca cross-origin; `/src/*` e `/styles.css` são network-first de propósito. O build gera hash comum (`cs-v<hash>`) p/ index/importmap/vendor e o `V` do SW.
- Vite: proxy `/api` em forma de objeto com `changeOrigin: false` (o atalho string reescreve o Host e a guarda de origem do Worker dá 403). Não voltar ao atalho string.
- UI: piso de fonte 12px, todo controle com `:focus-visible`, alvo de toque ≥24px, números tabulares, status/erro em região `aria-live` (sem mudança silenciosa). Botão só com ícone precisa de `aria-label`.
- Preço no monitor/painel/gráfico usa `priceDec(s, p)` (`symbols.js`): casas dinâmicas para cripto de baixo valor (PEPE ~0,0000035 mostra 8 casas; antes virava `0,00` e parecia sem cotação).

## Regras de casa (valem para todo projeto da família)

- **Responder em português, curto e direto.** Sem narração do que está fazendo.
- **NUNCA matar processo.** Nem por nome (`pkill -f`, laço com `pgrep -f`), nem por dono de porta (`ss`/`lsof` → kill). Os projetos dividem o mesmo padrão de nome e a mesma porta: o "dono da porta" é o servidor do usuário, e matá-lo derruba o ambiente dele. Só se limpa o que você mesmo criou (guarde o PID e confirme o cmdline antes).
- **Antes de encerrar:** `npm test` + `npm run typecheck`/`check` + conferir o diff.
- **Doc no mesmo commit do código:** mudou produto → `README.md` + `PRODUCT.md`/`DESIGN.md`; mudou contrato/dev → este arquivo. Nunca "depois".
- **Qualidade de teste:** o núcleo do domínio é **puro e testável** (sem DOM) e toda regra tem teste; framework é o do runner nativo (`node --test`) — a qualidade vem do domínio desacoplado, não do framework.
- **Padrão de UI:** tipografia ≥12px, `:focus-visible` em todo controle, alvo de toque ≥24px, números tabulares, e `scrollWidth` vs `clientWidth` medido em 320/390/768/1440 antes de dar por pronto.
- **Deploy só quando pedido**, e sempre com smoke no fim (`npm run smoke`).
- **Nada de segredo no código/bundle** (`.dev.vars` nunca versionado).

## Git: commit e push

Só execute `git commit` ou `git push` quando o usuário pedir explicitamente nessa virada. Pedidos como "faz tudo", "pode fazer" ou "implementa" não autorizam commit nem push. Quando em dúvida, pergunte antes.
