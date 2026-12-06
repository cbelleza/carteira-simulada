# Design — carteira-simulada

Dialeto visual da casa (`trading-stock`/`renda-em-foco`): cards brancos sobre fundo `#f8fafc`, raio 16px em painéis, fio `#e0e3eb`, tipografia system stack sem webfont. Acento próprio **petróleo `#0e7490`** (azul do `trading-stock` fica lá; aqui o verde-azulado separa “operar” de “observar”).

## Tokens

- Cor: `--accent #0e7490` (primário/robô), `--accent-dark #155e75` (hover), `--accent-soft #eef7f9` (KPI principal/fundo leve), `--accent-line #b9dce6`, seleção de linha `#e8efff` + `#c9cfd9`, `--ink #131722`, `--muted #475467`, `--faint #667085`, `--line #e0e3eb`, `--line-soft #eef1f5`, fundo `#f8fafc`, cards `#ffffff`.
- Semântica: alta/lucro `#0b7d69`, baixa/prejuízo `#c8102e` (ambos ≥4.5:1 sobre branco); aviso de patrimônio parcial em âmbar claro (`#fff8e6`/`#e6c87a`) — âmbar só para aviso, nunca para valor.
- Tipografia: escala 12/13/14/15/16/18/20 + títulos `clamp(20px, 2.6vw, 26px)`; pesos 400/600/700. Piso de 12px em todo texto de conteúdo; nenhum campo declara corpo próprio (herda 16px — piso anti-zoom do iOS).
- Números sempre `font-variant-numeric: tabular-nums`; formatação pt-BR (`fmt` de `symbols.js`), percentual com duas casas via `fmtPct` (`+6,87%`, igual ao `trading-stock`), preço nativo com a moeda ao lado e sublinha “R$ …” quando convertido.

## Layout

- Topo sticky: marca + selo “paper trading”, conexão com ponto desenhado em CSS (`ao vivo/parcial` verde / `offline` vermelho), horário da última rodada, token Brapi em `<details>` e Resetar (vermelho fantasma). As cotações atualizam sozinhas; não há botão manual.
- Faixa de KPIs: uma superfície só com 6 células separadas por fios (Patrimônio, Caixa, Em posições, Realizado, Aberto, Total); Patrimônio leve tint de acento, valores positivos/negativos com a cor semântica.
- Grade principal `1fr 340px` (alvo 1360px): coluna esquerda = Monitor → Gráfico → Posições → Histórico; coluna direita sticky = Robô (borda superior de acento) + Operar. Posições tem coluna de ação com botões **Aumentar** (+R$100 manual `data-pos-add`, mesmas guardas da compra; painel robô tem **Alocação robô %** `cfg-robot-budget`) e **Vender** (vende tudo `data-pos-sell`), listener delegado no `tbody`, respeita cotação fresca/sessão.
- ≤1080px: colunas empilham (robô/operar abaixo do monitor) e KPIs viram 3×2; ≤680px: KPIs 2 colunas, gráfico 300px, paddings de 10–12px.

## Componentes

- Tabelas: cabeçalho 12px caixa-alta em `--faint`, fio suave entre linhas, linha selecionada com preenchimento `#e8efff`, contorno `2px solid #c9cfd9`, offset `-2`, `border-radius: 8px`, mantida no hover (`tr.is-sel:hover td`) — mesmo dialeto do `trading-stock` (`tr.sel`), hover das linhas `tr[data-sym]:hover td` em `#f5f8ff`, nome do ativo em forte + descrição em 12px com elipse. Coluna Mini traz o sparkline de 40×16 px do mesmo dialeto do `trading-stock` (área 15%, linha 1.4, ponto na ponta, tracejado na base). Coluna Sessão usa pill verde (aberto/24h) ou vermelho (fechado) com o motivo em `title`. A lista do monitor rola dentro do painel (`max-height` ~56vh, `overscroll-behavior: contain`) com cabeçalho sticky e o container focável por teclado; as demais tabelas seguem o fluxo da página. Linha do monitor é operável por teclado (`tabindex`, Enter/Espaço).
- Robô: na tela ficam só o botão “Ativar autopiloto (simulado)” em destaque (`aria-pressed`, ponto oco/desligado e sólido/ligado), o status da última rodada e uma linha pequena com a contagem de motivos (pregão fechado, fora do filtro, sem sinal etc.). O disclaimer educacional fica só no rodapé. Tudo o mais entra em `<details>` “Ajustes” recolhido: grade 2 colunas de parâmetros (sem valor de ordem: ele é automático) com o seletor **Estratégia** ocupando a linha inteira (Tendência diária / Intraday 15m), select “Mercado do robô” (Todos por padrão) com texto de apoio, botão “Analisar oportunidades agora” com estado de carregamento, melhores sinais e registro datado das operações. Saídas simuladas: stop→trailing→alvo parcial→tendência→tempo; risco por operação com caps; custo spread+slippage; compras ranqueadas por score. Não há chave separada: o botão é o único controle de ligar/desligar.
- Operar: seletor **Ativo** no topo (mesma seleção do monitor, sincronizado), preço grande do ativo com moeda, equivalente em R$ e horário da cotação; compra por valor com máscara pt-BR no input (`5.000,00`, centavos fixos), prévia de quantidade/caixa e atalhos R$ 1.000/5.000/10.000; venda com atalhos 25/50/Tudo; mensagens em região `aria-live`. Botões comprar/vender desabilitados sem cotação fresca.
- Gráfico: Lightweight Charts v5 (velas/linha), seletor de período nativo, OHLC do crosshair em texto 12px tabular ao lado dos controles.
- Foco visível: anel `2px solid var(--accent)` com offset em todo controle; alvos ≥24px (principais com `min-height: 42px`).

## Motion

Movimento só sinaliza estado: transição de 160ms nos controles e flash de 0,9s nas células Preço e Variação quando a cotação muda (verde `rgba(8,153,129,.45)` / vermelho `rgba(242,54,69,.45)`, voltando a transparente), igual ao `trading-stock`. O monitor reconstrói a cada poll e, no WebSocket, com throttle de 250ms; a animação recebe `animation-delay` negativo do tempo decorrido para continuar de onde estava entre redesenhos. Com `prefers-reduced-motion`, a animação é substituída por tint estático (`--up-soft`/`--dn-soft`) pelo mesmo 0,9 s — sinal sem movimento.
