# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Investidor pessoa física que quer aprender/testar estratégia de compra e venda (manual e automática) sem arriscar dinheiro real. Usa desktop para acompanhar a rodada do robô e o celular para consulta rápida. Tarefa central: ver patrimônio simulado, operar ou deixar o robô operar, e ler o resultado (realizado, aberto e total) por ativo e no conjunto.

## Product Purpose

Monitor de mercado + carteira manual + robô 24/7 simulado por regras, num lugar só: cotações gratuitas ao vivo (scanner/Binance/AwesomeAPI), gráfico histórico, compra/venda fictícia manual sobre saldo de R$ 100.000 em `localStorage`, indicadores (MM9/MM21, RSI, retorno 20 barras, volatilidade) virando decisão automática auditável. **Um botão inicia/para job server-side**; frontend dispara `start/stop`, backend gerencia rodadas; estado server-side separado, nada de ordem real. Sucesso = usuário entende quanto ganhou/perdeu, por quê (motivo registrado em cada operação do robô) e quanto a regra aguenta antes de qualquer integração real. Educacional — sem recomendação de investimento.

## Positioning

Mesmas fontes gratuitas do `trading-stock` (sem token para cotar), zero dependência de runtime para a carteira/monitor local (só Vite/Wrangler no build). Diferente do `trading-stock` (só observar), aqui dá para operar — manualmente ou pelo robô server-side — sem conta e sem expor credencial no bundle. Carteira/monitor local fica no navegador; robô 24/7 usa **Cloudflare Durable Object**, estado server-side global, não sync, conta compartilhada, mesmas regras simuladas. Secrets server opcionais (`BRAPI_API_TOKEN`) nunca vão ao browser.

## Operating Context

Campo **Capital inicial** editável no topo (formatado, piso R$ 100): alterar reinicia a simulação e, se o robô estiver ligado, reinicia as rodadas e recompõe a carteira conforme o novo patrimônio e as oportunidades do mercado. Resetar mantém o capital definido e reaplica a config segura do robô (Tendência diária, sem top-up, sem limite fixo de posições e sem short).
 ao iniciar o robô, o servidor monta o monitor server-side com os ativos mais negociados da **carteira recomendada** (cripto por valor de mercado) e recompõe a cada 5 min; mostra a quantidade de ativos server-side. Posições abertas nunca saem do monitor; ao desligar, só elas ficam. Cada ativo mostra sua sessão (cripto 24h; B3 e EUA só em dias úteis, cada um no seu fuso), e operação fora do pregão fica bloqueada com o motivo na tela; mudanças de cotação aparecem em tempo real no monitor; horários exibidos na UI são de Brasília. O robô pode ser limitado por classe de mercado (cripto, B3, EUA, Ouro/CFD, Nenhum — sem entradas novas); os ajustes ficam recolhidos, com apenas o autopiloto à vista. Duas estratégias: tendência em velas diárias e intraday em velas de 15m. Botão único “Rodar 24/7 no servidor (simulado)” / “Parar robô no servidor” inicia/para `ScheduledRobot`; `start` copia `cfg`, `market`, `watch`, `cls`, `intervalSec`; backend agenda rodadas; piso 60s. Painel do robô informa P&L, `equity`, `runs`, intervalo, `priced`, `lastError`; Monitor/Posições/Histórico mostram por padrão a carteira server-side, com **Ver: servidor/local** para alternar para a carteira manual; controles em Ajustes ficam para próxima `start`; compras server-side ranqueadas por score. Desktop: monitor à esquerda; gráfico `#cv` **removido da tela principal**, abre em **popup `<dialog>`** ao clicar no mini-gráfico; robô e operar à direita (sticky). Mobile <1080px empilha. Login não existe no v1: sem sessão, nada é pedido — a tela abre direto na simulação local.

## Capabilities and Constraints

Confirmado: quotes por scanner (poll 20s) + WS cripto ~1s; histórico CoinGecko + Yahoo + Binance (cripto diário; Binance intraday) + Frankfurter/Brapi (+Yahoo via Worker p/ CFD); busca de símbolo via `/api/tssearch`; compra por valor em BRL com preço médio ponderado; venda por quantidade/percentual; botão “Vender” (tudo) por ativo na seção Posições; robô tendência+momentum com **regime** (em alta opera comprado; em baixa opera **short** se `shortEnabled`, com stop acima da entrada e trailing pelo fundo; repique em baixa é opt-in) com stop/alvo parcial/trailing/time-stop/rompimento/cooldown/limite de posições/ranking por score, risco por operação com caps por classe + `robotBudgetPct`, top-up (robô soma em posição aberta; botão “Aumentar” manual com popup de % sobre o valor atual, padrão 10%, +/−), custos simulados spread+slippage+**taxa de corretora** (0,1%/lado), desligado por padrão; PWA instalável (shell offline, cotação nunca em cache). Constraints: execução só com cotação fresca (≤10 min); USD sem câmbio não opera; sem D1/login; sem sync entre carteira/monitor local e robô server-side; taxa real zero (custo simulado de 0,1%/lado também na operação manual); frações liberadas. Robô 24/7: piso 60s, watchlist recomposta a cada 5 min, resultado `totalPnl/realized/unrealized/equity`, atomicidade por rodada, disponibilidade depende Cloudflare + fontes; CFD server-side best effort.

## Brand Commitments

Nome `Carteira Simulada`; logomarca reaproveitada provisoriamente do conjunto de ícones da casa (favicon de velas em fundo escuro) — placeholder, trocar por marca própria não muda nenhum contrato. Acento petróleo `#0e7490`; disclaimer educacional visível no rodapé e no painel do robô, sem promessa de lucro.

## Evidence on Hand

`README.md` (regras, fórmulas, fontes e limitações), `AGENTS.md`, `DESIGN.md`, `public/src/{portfolio,bot}.js` puros com testes (`tests/portfolio.test.js`, `tests/bot.test.js`, `tests/providers.test.js`), `worker.js` + `srv/`, build com hash `cs-v…` validado por `scripts/smoke.mjs`. Ausências que trabalho futuro não deve fabricar: rentabilidade passada do robô, depoimentos, taxa de corretora real, ou qualquer claim de lucro. Backtest simulado com custos + buy-and-hold existe (`scripts/backtest.mjs`, `runBacktest`); não é promessa.

## Product Principles

1. Simulado, sempre sinalizado: nada na tela deixa dúvida de que é fictício (badge “paper trading”, botões “(simulado)”, robô desligado por padrão).
2. Preço com horário e fonte: cotação velha bloqueia a operação em vez de fingir execução perfeita.
3. Decisão auditável: toda operação do robô guarda o motivo; o histórico mostra origem e regra.
4. Ausência não é zero: sem preço, o resultado é “—” e o patrimônio é marcado parcial.
5. Núcleo puro, tela fina: carteira e robô não dependem de DOM/rede — regra nova entra com teste antes de ir para a UI.

## Accessibility & Inclusion

Monitor operável por teclado (linha focável, Enter/Espaço seleciona), botões de ícone com `aria-label`, status e erros em regiões `aria-live`, alvos de toque ≥24px (controles principais 42px), texto de conteúdo ≥12px, contraste de texto ≥4.5:1 (`.up`/`.dn` escurecidos para isso), números sempre tabulares, `prefers-reduced-motion` zera animações.
