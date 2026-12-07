// 06/12 (pedido da Kerah): compra automática nas moedas que as carteiras seguidas compram ("Compraram agora").
// Roda dentro do laço ao vivo (scanner/ao-vivo.mjs, a cada 15 s).
//
// Teste 1 (06/12 11:28): comprava 9 a 15 s depois da carteira. 5 compras, 0 acertos, -36%: as 5 foram atrás da nnnL,
// que compra 1 a 1,8 SOL (é ela que empurra o preço) e vende em 1 a 3 min com +3% a +8%. A gente virava a saída dela.
//
// Teste 2 (06/12 11:50, ideia da Kerah):
//   - carteiras de giro rápido (depoisDaVenda, ex.: nnnL): a compra dela só marca a moeda. Espera ela VENDER e, até
//     janelaMin minutos depois da venda, compra se o dinheiro continuar entrando (recompra dela não impede)
//   - as outras carteiras: compra logo depois da compra delas (até compraHaMaxSeg s), também só com o dinheiro entrando
//   - em todas: minComprasM5 compras em 5 min, market cap de minMcapUsd ou mais e, no último minuto, mais dinheiro
//     entrando do que saindo (negociações do GeckoTerminal, em dólar; sem esse dado, não compra)
//   - uma vez por moeda (nunca repete, nem entre testes). US$ usd por compra. Pausa sozinha em maxOperacoes do teste
// Saída: a vigia trata essas moedas como compra do perfil Radar de carteira seguida (stop de -15%, stop móvel a partir
// de +50% com queda de 25% do topo, metade em +100%) e anota quando o "Saia" apareceria (sem vender).
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { getTrades } from './api.mjs';
import { fluxoDinheiro } from './analyze.mjs';
import { devNaListaNegra, fotoEntrada } from './golpes-auto.mjs';
import { definirSegurar } from './manual.mjs';

const DIR = process.env.FARO_PUSH_DIR || '/var/lib/faro';
export const ARQ_AUTO = path.join(DIR, 'seguir-auto.json');
const SOL_MINT = 'So11111111111111111111111111111111111111112';

export async function lerAuto() {
  try { return JSON.parse(await readFile(ARQ_AUTO, 'utf8')); } catch { return { compras: [], tentativas: [], pausado: false }; }
}
async function gravarAuto(j) { await mkdir(DIR, { recursive: true }); const tmp = ARQ_AUTO + '.tmp'; await writeFile(tmp, JSON.stringify(j, null, 1)); await rename(tmp, ARQ_AUTO); }

// Mints que a automação comprou (para a vigia aplicar as regras de carteira seguida)
export async function mintsAuto() { return new Set((await lerAuto()).compras.filter((c) => c.ok).map((c) => c.mint)); }
// 06/12 14:12 (teste 8): compras que seguram sem stop até ficar segurarAtePct% acima da entrada. mint -> pct
export async function seguradasPct() {
  const m = new Map();
  for (const c of (await lerAuto()).compras) if (c.ok && c.segurarAtePct > 0) m.set(c.mint, c.segurarAtePct);
  return m;
}
// 06/12 14:48 (teste 9): segurada TOTAL: na segurada até +X%, nem moeda parada nem "sair junto" vendem (só golpe)
export async function seguradasTotal() { return new Set((await lerAuto()).compras.filter((c) => c.ok && c.seguraTotal).map((c) => c.mint)); }
// 06/12 15:31 (MoneyMon): quanto SOL a automação pagou em cada moeda (reserva para a entrada, se a blockchain não achar)
export async function pagoAuto() { return new Map((await lerAuto()).compras.filter((c) => c.ok && c.sol > 0).map((c) => [c.mint, c.sol])); }
// 06/12 13:58: moedas em que a carteira prioritária seguida saiu (vendeu tudo). Devolve mint -> { at, motivo }
export async function sairAuto() { return new Map(Object.entries((await lerAuto()).sair || {})); }
// 06/12 12:55 (teste 3): compras com "segurada" (segurarSeg). Devolve mint -> até quando segura (ms)
export async function seguradasAuto() {
  const m = new Map();
  for (const c of (await lerAuto()).compras) if (c.ok && c.segurarSeg > 0) m.set(c.mint, c.at + c.segurarSeg * 1000);
  return m;
}

// 06/12 13:18 (Wiggles e wQH8XS perdidas): o preço do SOL vinha só da Jupiter e, quando ela falhava, nada era comprado.
// Agora: Jupiter, depois DexScreener, e por último o último preço bom (até 30 min)
let solBom = { v: 0, at: 0 };
async function precoSol() {
  try {
    const r = await fetch(`https://lite-api.jup.ag/price/v3?ids=${SOL_MINT}`, { signal: AbortSignal.timeout(5000) });
    const v = Number((await r.json())?.[SOL_MINT]?.usdPrice); if (v > 0) { solBom = { v, at: Date.now() }; return v; }
  } catch { /* tenta o DexScreener */ }
  try {
    const r = await fetch(`https://api.dexscreener.com/tokens/v1/solana/${SOL_MINT}`, { signal: AbortSignal.timeout(6000) });
    const ps = ((await r.json()) || []).filter((p) => p?.baseToken?.address === SOL_MINT && ['USDC', 'USDT'].includes(p?.quoteToken?.symbol)).sort((a, b) => (b?.liquidity?.usd || 0) - (a?.liquidity?.usd || 0));
    const v = Number(ps[0]?.priceUsd); if (v > 0) { solBom = { v, at: Date.now() }; return v; }
  } catch { /* usa o último bom */ }
  if (solBom.v > 0 && Date.now() - solBom.at < 30 * 60000) return solBom.v;
  throw new Error('sem preço do SOL');
}

// Nome, compras/vendas em 5 min, market cap e par (DexScreener, uma consulta para até 30 moedas)
async function infosDex(mints) {
  const out = {};
  for (let i = 0; i < mints.length; i += 30) {
    try {
      const r = await fetch(`https://api.dexscreener.com/tokens/v1/solana/${mints.slice(i, i + 30).join(',')}`, { signal: AbortSignal.timeout(10000) });
      for (const p of (await r.json()) || []) {
        const m = p.baseToken?.address; if (!m) continue;
        if (out[m] && (out[m].liq || 0) >= (p.liquidity?.usd || 0)) continue;
        out[m] = { symbol: p.baseToken.symbol, mcap: p.marketCap || p.fdv || null, liq: p.liquidity?.usd || 0, buys5: Number(p.txns?.m5?.buys) || 0, sells5: Number(p.txns?.m5?.sells) || 0, pair: p.pairAddress || null, criada: p.pairCreatedAt || null };
      }
    } catch { /* sem dado: não compra nesta volta */ }
  }
  return out;
}

// Preço agora (Jupiter, uma consulta para todas)
async function precosJup(mints) {
  const r = await fetch(`https://lite-api.jup.ag/price/v3?ids=${mints.join(',')}`, { signal: AbortSignal.timeout(5000) });
  const j = await r.json(); const out = {};
  for (const m of mints) { const v = Number(j?.[m]?.usdPrice); if (v > 0) out[m] = v; }
  return out;
}
// 06/12 12:00 (Kerah): velas de 1 min montadas com o preço lido a cada ~15 s (sem depender do GeckoTerminal)
export function addPreco(velas, px, at = Date.now()) {
  const t = Math.floor(at / 60000) * 60000, v = velas[velas.length - 1];
  if (v && v.t === t) { v.h = Math.max(v.h, px); v.l = Math.min(v.l, px); v.c = px; }
  else velas.push({ t, o: v ? v.c : px, h: Math.max(px, v ? v.c : px), l: Math.min(px, v ? v.c : px), c: px });
  return velas.slice(-40);
}
// Fundo depois da correção: velas FECHADAS (sem a do minuto atual). Pede vermelhasMin velas vermelhas seguidas, a
// queda do maior preço até o fundo de pelo menos quedaMinPct%, e a última fechada verde, fechando acima da anterior.
// Devolve null se ainda não é a hora, ou { quedaPct, fundo, fecho }.
export function fundoPronto(velas, A, now = Date.now()) {
  const f = velas.filter((v) => v.t + 60000 <= now);
  if (f.length < (A.vermelhasMin ?? 2) + 1) return null;
  const ult = f[f.length - 1], ant = f[f.length - 2];
  if (!(ult.c > ult.o && ult.c > ant.c)) return null;
  let red = 0; for (let i = f.length - 2; i >= 0 && f[i].c < f[i].o; i--) red++;
  if (red < (A.vermelhasMin ?? 2)) return null;
  const topo = Math.max(...f.map((v) => v.h)), fundo = Math.min(...f.slice(-(red + 1)).map((v) => v.l));
  const quedaPct = (1 - fundo / topo) * 100;
  if (quedaPct < (A.quedaMinPct ?? 15)) return null;
  return { quedaPct, fundo, fecho: ult.c, vermelhas: red };
}
const curto = (s) => String(s || '').split(' ')[0];
// 06/12 16:21 (Kerah): SIMULAÇÃO de tempo de entrada (não compra nada). Para cada moeda que a nnnL compra, anota o
// preço 3, 5 e 10 min depois da 1ª compra dela e simula a saída com as regras atuais: stop de emergência -40% antes de
// +50%; depois de +50%, degrau de 25 pontos; fecha no preço da hora depois de 40 min. Resultado em seguir-auto.json
// (simTempo) e no log ("SIM tempo")
export const SIM_TEMPOS = [3, 5, 10];
// 06/12 16:30 (Kerah): cada entrada simula DUAS saídas: "seg" (segura até +50%, emergência -40%) e "nor" (modo normal
// desde a compra: stop -15%, degrau depois de +50%). Na "nor", depois do stop, segue olhando se a moeda subiria depois
export function simPasso(p, px, now, modo = 'seg') {
  if (!(p.ent > 0)) return;
  const g = (px / p.ent - 1) * 100;
  if (p.fim != null) { if (modo === 'nor' && now - p.at <= 40 * 60000) p.depoisMax = Math.max(p.depoisMax ?? g, g); return; }
  p.min = Math.min(p.min ?? g, g); p.max = Math.max(p.max ?? g, g);
  if (!p.lib) {
    if (modo === 'nor' && g <= -15) { p.fim = -15; p.por = 'stop -15%'; return; }
    if (modo === 'seg' && g <= -40) { p.fim = -40; p.por = 'emergência -40%'; return; }
    if (g >= 50) p.lib = true;
  }
  if (p.lib) { p.pk = Math.max(p.pk ?? g, g); if (g <= p.pk - 25) { p.fim = +(p.pk - 25).toFixed(1); p.por = `degrau (topo +${p.pk.toFixed(0)}%)`; return; } }
  if (now - p.at > 40 * 60000) { p.fim = +g.toFixed(1); p.por = '40 min'; }
}
const fxTxt = (f, m) => (f ? `${m} min: entrou US$ ${f.compraUsd} (${f.nC}) x saiu US$ ${f.vendaUsd} (${f.nV}), saldo ${f.saldoUsd >= 0 ? '+' : ''}${f.saldoUsd}` : `${m} min: sem dado`);

// Filtro de mercado (sem rede, para testar): devolve o motivo de não comprar, ou null
export function motivoMercado(i, A) {
  if (!i) return 'sem dado do DexScreener';
  if (!((i.buys5 ?? 0) >= (A.minComprasM5 ?? 50))) return `${i.buys5 ?? '?'} compras em 5 min (pede ${A.minComprasM5 ?? 50})`;
  if (!((i.mcap ?? 0) >= (A.minMcapUsd ?? 5000))) return `market cap ${i.mcap ? `US$ ${Math.round(i.mcap)}` : '?'} (pede US$ ${A.minMcapUsd ?? 5000})`;
  return null;
}
// Dinheiro no último minuto: entrando mais do que saindo, com pelo menos minNegociacoes negociações
export function motivoDinheiro(f1, A) {
  if (!f1) return 'sem as negociações (GeckoTerminal)';
  if (f1.nC + f1.nV < (A.minNegociacoes ?? 5)) return `poucas negociações no último minuto (${f1.nC + f1.nV})`;
  if (!(f1.saldoUsd > 0)) return `saindo mais dinheiro do que entrando (${fxTxt(f1, 1)})`;
  return null;
}

export async function autoComprar({ novas = [], vendas = [], cfg, trader, log, avisar, saldoDe }) {
  const A = cfg.seguir?.compraAuto || {};
  let teste = A.teste ?? 1, max = A.maxOperacoes ?? 5;
  const now = Date.now();
  const auto = await lerAuto();
  // 06/12 14:12 (Kerah): SEQUÊNCIA de testes. Cada fase tem teste, maxOperacoes e, se quiser, segurarAtePct. Vale a
  // primeira fase que ainda não completou as compras dela; quando todas completam, pausa
  let fase = null;
  if (Array.isArray(A.sequencia) && A.sequencia.length) {
    const feitasDe = (n) => (auto.compras || []).filter((c) => c.ok && (c.teste ?? 1) === n).length;
    fase = A.sequencia.find((f) => feitasDe(f.teste) < (f.maxOperacoes ?? 5)) || A.sequencia[A.sequencia.length - 1];
    teste = fase.teste; max = fase.maxOperacoes ?? 5;
  } auto.compras = auto.compras || []; auto.tentativas = auto.tentativas || []; auto.espera = auto.espera || {}; auto.sair = auto.sair || {};
  // 06/12 13:58 (pedido da Kerah, Quantus): SAIR JUNTO. Moeda que a automação comprou seguindo uma carteira prioritária
  // (H9ku): se ela vender tudo, a vigia vende a nossa também (até na segurada). Confere o saldo dela na moeda; se não
  // der para conferir, vale a venda dela. Roda mesmo com a compra automática desligada ou pausada
  const prioS = new Map((A.prioridade || []).filter((x) => x.sairJunto !== false).map((x) => [x.endereco, x]));
  for (const v of vendas) {
    if (!prioS.has(v.carteira) || auto.sair[v.mint]) continue;
    const nossa = auto.compras.find((c) => c.ok && c.mint === v.mint && (c.carteiraEnd === v.carteira || (!c.carteiraEnd && curto(c.carteira) === curto(prioS.get(v.carteira).apelido))));
    if (!nossa) continue;
    let resto = null; try { resto = saldoDe ? await saldoDe(v.carteira, v.mint) : null; } catch { resto = null; }
    if (resto != null && resto > 1e-6) { log(`compra auto (carteiras): ${curto(nossa.carteira)} vendeu parte de ${nossa.symbol}; ainda tem ${resto}. Seguimos dentro`); continue; }
    auto.sair[v.mint] = { at: Date.now(), motivo: `${curto(nossa.carteira)} vendeu tudo de ${nossa.symbol}${resto == null ? ' (saldo dela não conferido)' : ''}: saindo junto` };
    log(`compra auto (carteiras): ${auto.sair[v.mint].motivo}`);
    await gravarAuto(auto);
  }
  if (!A.ligado) return;
  // 06/12 15:55: interruptor "Compra auto" do painel desligado = não compra (o "sair junto" acima continua valendo)
  try { const sw = JSON.parse(await readFile(path.join(DIR, 'compra-auto.json'), 'utf8')); if (sw.on === false) { if (!autoComprar.pausaLog || Date.now() - autoComprar.pausaLog > 600000) { autoComprar.pausaLog = Date.now(); log('compra auto (carteiras): desligada pelo botão "Compra auto" do painel; sem compras novas'); } return; } } catch { /* sem arquivo: segue o config */ }
  // Teste novo no config: zera a pausa (as compras antigas ficam, para nunca repetir a moeda)
  if ((auto.teste ?? 1) !== teste) { auto.teste = teste; auto.pausado = false; auto.espera = {}; log(`compra auto (carteiras): começou o teste ${teste} (${max} operações)`); await gravarAuto(auto); }
  const feitas = () => auto.compras.filter((c) => c.ok && (c.teste ?? 1) === teste).length;
  // 06/12 15:02: se o limite do teste aumentou no config depois da pausa, volta a comprar
  if (auto.pausado && feitas() < max) { auto.pausado = false; log(`compra auto (carteiras): teste ${teste} saiu da pausa (limite agora ${max})`); await gravarAuto(auto); }
  if (auto.pausado || feitas() >= max) return;
  // 06/12 13:08 (teste 4, Kerah): entrada 'junto' = a nnnL comprou, a gente compra junto (sem esperar venda nem fundo)
  const depois = new Set(A.entrada === 'junto' ? [] : A.depoisDaVenda || []);
  const jaComprou = new Set(auto.compras.filter((c) => c.ok).map((c) => c.mint));
  const tentouAgora = (m) => auto.tentativas.some((c) => c.mint === m && now - c.at < 2 * 60000);
  const janela = (A.janelaMin ?? 20) * 60000;
  let mudou = false;

  // 1. Carteiras de giro rápido: a compra marca a moeda (espera a venda); a venda abre a janela
  // 06/12 13:35 (teste 5, Kerah): entrada 'recompra' = a 1ª compra e a 1ª venda dela só marcam a moeda (é ela que cria e
  // derruba o 1º pico). Compra junto quando ela RECOMPRA depois de ter vendido (sinal de que ela ainda quer a moeda).
  // As vendas são lidas antes das compras, para a venda e a recompra que chegam na mesma volta ficarem na ordem certa
  const recompra = A.entrada === 'recompra', recompras = [];
  for (const v of vendas) {
    const e = auto.espera[v.mint]; if (!e || v.carteira !== e.carteira) continue;
    if (v.at > (e.vendaAt || 0)) { e.vendaAt = v.at; mudou = true; log(`compra auto (carteiras): ${curto(e.apelido)} vendeu ${e.symbol || v.mint.slice(0, 6)}; ${recompra ? 'esperando ela recomprar' : `esperando a correção e o fundo por até ${A.janelaMin ?? 20} min`}`); }
  }
  for (const c of [...novas].sort((a, b) => a.at - b.at)) {
    if (!depois.has(c.carteira) || jaComprou.has(c.mint)) continue;
    const e = (auto.espera[c.mint] = auto.espera[c.mint] || { mint: c.mint, carteira: c.carteira, apelido: c.apelido, desde: c.at });
    if (recompra && e.vendaAt && c.at > e.vendaAt && !recompras.some((x) => x.mint === c.mint)) recompras.push({ mint: c.mint, carteira: c.carteira, apelido: c.apelido, symbol: c.symbol, at: c.at, modo: 'recompra' });
    e.compraAt = Math.max(e.compraAt || 0, c.at); e.symbol = c.symbol || e.symbol; mudou = true;
  }
  for (const [m, e] of Object.entries(auto.espera)) if (now - (e.vendaAt || e.compraAt || e.desde || 0) > Math.max(janela, 30 * 60000) || jaComprou.has(m)) { delete auto.espera[m]; mudou = true; }

  // 2. Candidatas desta volta
  // 06/12 11:56 (Kerah): recompra da nnnL depois da venda NÃO impede (o peso dela é no pico inicial).
  // 06/12 12:00 (Kerah): depois da venda dela, espera a CORREÇÃO (velas vermelhas) e compra no fundo: a primeira vela
  // verde que fecha acima da anterior depois de vermelhasMin vermelhas seguidas, com queda de quedaMinPct%+ do topo.
  // O preço é lido da Jupiter a cada volta (~15 s) durante janelaMin minutos depois da venda
  const cand = [...recompras.filter((x) => !tentouAgora(x.mint) && now - x.at <= (A.compraHaMaxSeg ?? 120) * 1000)];
  // 06/12 12:23 (pedido da Kerah): carteiras PRIORITÁRIAS (ex.: H9ku: compra pouco, mas o que compra costuma subir muito,
  // sem correção funda). Compra logo depois dela, na frente das outras, sem os filtros de compras/market cap/dinheiro.
  // Compras pequenas dela (abaixo de minSol, tipo teste) não contam. A trava de impacto no preço (5%) continua
  const prio = new Map((A.prioridade || []).map((x) => [x.endereco, x]));
  for (const c of [...novas].sort((a, b) => b.at - a.at)) {
    const pr = prio.get(c.carteira); if (!pr || jaComprou.has(c.mint) || tentouAgora(c.mint)) continue;
    { const k = cand.findIndex((x) => x.mint === c.mint); if (k >= 0) cand.splice(k, 1); } // prioritária vale mais que a recompra
    if ((c.sol || 0) < (pr.minSol ?? 0.1)) { log(`compra auto (carteiras): ${curto(c.apelido)} comprou ${c.symbol || c.mint.slice(0, 6)} com só ${c.sol} SOL (pede ${pr.minSol ?? 0.1}); não entra`); continue; }
    if (now - c.at > (A.compraHaMaxSeg ?? 120) * 1000) continue;
    cand.push({ mint: c.mint, carteira: c.carteira, apelido: c.apelido, symbol: c.symbol, at: c.at, modo: 'prioritária', prio: true });
  }
  // 06/12 12:55 (teste 3, Kerah): com entrada 'fundo-depois-da-compra', não espera a venda dela: depois da COMPRA da nnnL
  // entra no próximo fundo, mesmo com ela ainda dentro. A janela conta da última compra ou venda dela
  const daCompra = A.entrada === 'fundo-depois-da-compra';
  const refEsp = (e) => (daCompra ? Math.max(e.compraAt || 0, e.vendaAt || 0) : e.vendaAt || 0);
  // 06/12 14:11 (teste 6, Kerah): entrada 'vermelho' = depois da compra da nnnL, compra no PRIMEIRO candle de 1 min que
  // fecha vermelho (a primeira correção), sem esperar a virada. Sem segurada nesse modo
  const vermelho = A.entrada === 'vermelho';
  // 06/12 23:09 (Kerah, pela simulação): entrada 'tempo' = compra atrasoMin min depois da 1ª compra da carteira (nnnL),
  // sem esperar candle nem fundo. Melhor combinação da simulação de 06/12: 3 min + stop -15% + degrau depois de +50%
  if (A.entrada === 'tempo') {
    const atraso = (A.atrasoMin ?? 3) * 60000;
    for (const e of Object.values(auto.espera)) {
      const t0 = e.desde || e.compraAt; if (!t0 || jaComprou.has(e.mint) || tentouAgora(e.mint)) continue;
      if (now >= t0 + atraso && now <= t0 + atraso + 90000) cand.push({ mint: e.mint, carteira: e.carteira, apelido: e.apelido, symbol: e.symbol, at: t0, modo: 'tempo' });
    }
  }
  const vigiar = recompra || A.entrada === 'tempo' ? [] : Object.values(auto.espera).filter((e) => (vermelho ? e.compraAt && now - e.compraAt <= janela : refEsp(e) && now - refEsp(e) <= janela) && !tentouAgora(e.mint));
  // simulação de tempo de entrada (nnnL): cria na 1ª compra dela e acompanha por até ~50 min
  auto.simTempo = auto.simTempo || {}; auto.simRes = auto.simRes || [];
  for (const c of novas) if (depois.has(c.carteira) && !auto.simTempo[c.mint] && !auto.simRes.some((r) => r.mint === c.mint)) auto.simTempo[c.mint] = { mint: c.mint, symbol: c.symbol || c.mint.slice(0, 6), compraAt: c.at, pts: {} };
  const simAbertas = Object.values(auto.simTempo);
  // 06/12 21:45 (Kerah): foto da moeda na entrada de 3 min (liquidez, donos, dev, lista negra), só registro, até 4 por volta
  { const semFoto = simAbertas.filter((x) => !x.foto && now >= x.compraAt + 3 * 60000).slice(0, 4);
    if (semFoto.length) { const inf = await infosDex(semFoto.map((x) => x.mint)).catch(() => ({}));
      for (const x of semFoto) { const i = inf[x.mint] || {}; x.foto = await fotoEntrada(x.mint, { pair: i.pair, liq: i.liq, mcap: i.mcap }).catch((e) => ({ erro: e.message })); } } }
  const pxMints = [...new Set([...vigiar.map((e) => e.mint), ...simAbertas.map((x) => x.mint)])];
  let pxAll = {};
  if (pxMints.length) { try { pxAll = await precosJup(pxMints); } catch { /* sem preço nesta volta */ } }
  for (const x of simAbertas) {
    const px = pxAll[x.mint]; if (!px) continue;
    for (const m of SIM_TEMPOS) {
      if (!x.pts[m] && now >= x.compraAt + m * 60000) x.pts[m] = { ent: px, at: now };
      if (!x.ptsN) x.ptsN = {};
      if (!x.ptsN[m] && x.pts[m]) x.ptsN[m] = { ent: x.pts[m].ent, at: x.pts[m].at };
      if (x.pts[m]) simPasso(x.pts[m], px, now, 'seg');
      if (x.ptsN[m]) simPasso(x.ptsN[m], px, now, 'nor');
    }
    if (now - x.compraAt > 55 * 60000) {
      const pac = (q) => (q ? { fim: q.fim ?? (q.max != null ? null : null), por: q.por || 'aberta', min: q.min != null ? +q.min.toFixed(1) : null, max: q.max != null ? +q.max.toFixed(1) : null, depoisMax: q.depoisMax != null ? +q.depoisMax.toFixed(1) : null } : null);
      const r = { mint: x.mint, symbol: x.symbol, compraAt: x.compraAt, foto: x.foto || null, ...Object.fromEntries(SIM_TEMPOS.map((m) => [`m${m}`, pac(x.pts[m])])), ...Object.fromEntries(SIM_TEMPOS.map((m) => [`n${m}`, pac(x.ptsN?.[m])])) };
      auto.simRes = [...auto.simRes, r].slice(-300); delete auto.simTempo[x.mint];
      const t = (q) => (q?.fim != null ? `${q.fim >= 0 ? '+' : ''}${q.fim}%` : 'sem dado');
      log(`SIM tempo ${x.symbol}: ${SIM_TEMPOS.map((m) => `+${m} min: segura ${t(r[`m${m}`])} / stop15 ${t(r[`n${m}`])}${r[`n${m}`]?.por === 'stop -15%' && r[`n${m}`]?.depoisMax >= 50 ? ' (subiu +50% depois do stop)' : ''}`).join(' | ')}`);
    }
  }
  if (simAbertas.length) mudou = true;
  if (vigiar.length) {
    const px = pxAll;
    for (const e of vigiar) {
      if (px[e.mint]) e.velas = addPreco(e.velas || [], px[e.mint], now);
      if (vermelho) {
        const fechadas = (e.velas || []).filter((v) => v.t + 60000 <= now && v.t >= Math.floor((e.desde || 0) / 60000) * 60000);
        // 06/12 16:19 (Kerah): só candle vermelho que caiu vermelhoMinPct% ou mais (no teste 9 as vencedoras entraram com
        // queda média de 29% no candle e as perdedoras com 11%). Pega o primeiro vermelho fundo dentro da janela
        const red = fechadas.find((v) => v.c < v.o && (1 - v.c / v.o) * 100 >= (A.vermelhoMinPct ?? 0));
        if (red) cand.push({ mint: e.mint, carteira: e.carteira, apelido: e.apelido, symbol: e.symbol, at: e.compraAt, modo: 'vermelho', vermelhoPct: (1 - red.c / red.o) * 100 });
        continue;
      }
      const fp = fundoPronto(e.velas || [], A, now);
      if (fp) cand.push({ mint: e.mint, apelido: e.apelido, symbol: e.symbol, at: refEsp(e), modo: daCompra ? 'fundo depois da compra' : 'fundo depois da venda', fundo: fp });
    }
    mudou = true;
  }
  // 07/12 16:00 (Kerah, teste 11): a compra 'junto' de qualquer carteira seguida só vale com juntoTodas: true no config.
  // Antes comprava junto com toda carteira seguida que não fosse a da entrada nem prioritária (comprou QKey pela STor)
  for (const c of A.juntoTodas ? [...novas].sort((a, b) => b.at - a.at) : []) {
    if (depois.has(c.carteira) || prio.has(c.carteira) || jaComprou.has(c.mint) || cand.some((x) => x.mint === c.mint) || tentouAgora(c.mint)) continue;
    if (now - c.at > (A.compraHaMaxSeg ?? 120) * 1000) continue;
    cand.push({ mint: c.mint, carteira: c.carteira, apelido: c.apelido, symbol: c.symbol, at: c.at, modo: 'junto' });
  }
  if (mudou) await gravarAuto(auto);
  if (!cand.length) return;

  // 3. Checa mercado e dinheiro (no máximo 1 consulta ao GeckoTerminal por moeda a cada 20 s)
  const info = await infosDex(cand.map((c) => c.mint));
  // 06/12 13:18: moeda nova que o DexScreener ainda não listou ("sem dado do DexScreener"): na pump.fun o total é
  // 1 bilhão de moedas, então o market cap é o preço da Jupiter x 1 bilhão. Sem a contagem de compras (vale 0)
  const faltam = cand.filter((c) => !info[c.mint] && /pump$/.test(c.mint)).map((c) => c.mint);
  if (faltam.length) { try { const px = await precosJup(faltam); for (const m of faltam) if (px[m]) info[m] = { symbol: null, mcap: px[m] * 1e9, buys5: 0, sells5: 0, pair: null, semDex: true }; } catch { /* sem preço */ } }
  const ok = [];
  for (const c of cand) {
    const i = info[c.mint], nome = i?.symbol || c.symbol || c.mint.slice(0, 6);
    const e = auto.espera[c.mint];
    const nega = (m) => { const k = m.split(' ')[0]; if (e) { if (e.ultimo !== k) log(`compra auto (carteiras): ainda não comprou ${nome} (${c.modo}): ${m}`); e.ultimo = k; } else log(`compra auto (carteiras): não comprou ${nome}: ${m}`); };
    if (c.prio) { ok.push({ ...c, symbol: nome, pair: i?.pair, liq: i?.liq, mcap: i?.mcap, buys5: i?.buys5, sells5: i?.sells5, criada: i?.criada, semDex: i?.semDex || !i, dinheiroPor: 'prioritária (sem filtro)' }); continue; }
    const mm = motivoMercado(i, A); if (mm) { nega(mm); continue; }
    if (e && !c.fundo && now - (e.fluxoAt || 0) < 20000) continue;
    if (e) e.fluxoAt = now;
    let tr = null;
    if (!(A.dinheiroNaEntrada === false && (c.modo === 'junto' || c.modo === 'recompra' || c.modo === 'vermelho' || c.modo === 'tempo'))) { try { tr = i.pair ? await getTrades(i.pair) : null; } catch { tr = null; } }
    const f1 = fluxoDinheiro(tr, Date.now(), 1), f5 = fluxoDinheiro(tr, Date.now(), 5);
    // Sem as negociações (GeckoTerminal sobrecarregado), na entrada pelo fundo vale a vela verde: na curva da pump.fun
    // o preço só sobe se entrar mais dinheiro do que sai. Com as negociações, o saldo tem que ser positivo
    const semDin = A.dinheiroNaEntrada === false && (c.modo === 'junto' || c.modo === 'recompra' || c.modo === 'vermelho' || c.modo === 'tempo');
    const md = semDin ? null : motivoDinheiro(f1, A);
    if (md && !(c.fundo && !f1)) { nega(md); continue; }
    ok.push({ ...c, symbol: nome, pair: i.pair, liq: i.liq, mcap: i.mcap, buys5: i.buys5, sells5: i.sells5, f1, f5, criada: i.criada, semDex: i.semDex, dinheiroPor: f1 ? 'negociações' : 'vela verde' });
  }
  await gravarAuto(auto);
  if (!ok.length) return;
  if (!trader?.comprar) { log('compra auto (carteiras): compra automática desligada ou sem a chave do robô; nada comprado'); return; }
  let solUsd;
  try { solUsd = await precoSol(); } catch (e) { log(`compra auto (carteiras): ${e.message}; nada comprado`); return; }

  // 07/12 (Kerah, teste 11): no máximo maxAbertas operações abertas, e trava da banca: se o valor da carteira do robô
  // (SOL livre + custo das abertas) ficar abaixo de travaBancaUsd, pausa a compra automática e avisa
  let memV = {}; try { memV = JSON.parse(await readFile('/tmp/faro-vigia.json', 'utf8')); } catch { /* sem vigia */ }
  // 07/12 16:20: aberta = a moeda ainda está na carteira do robô (antes contava só as vendas do vigia: as vendidas à mão
  // ficavam como abertas e travavam as compras novas). Sem conseguir ler a carteira, volta para a conta do vigia
  const lidaEm = Date.now(); let naCarteira = null; try { naCarteira = trader.moedasNaCarteira ? await trader.moedasNaCarteira() : null; } catch { /* RPC fora */ }
  const abertas = () => auto.compras.filter((c) => c.ok && (c.teste ?? 1) === teste && (naCarteira ? (naCarteira.has(c.mint) || c.at >= lidaEm) : !(memV.sold?.[c.mint]?.at >= c.at))).length;
  if (A.travaBancaUsd && trader.saldoSol) {
    try {
      const banca = (await trader.saldoSol()) * solUsd + abertas() * (A.usd ?? 3);
      // a trava não mexe na pausa do teste: enquanto a banca estiver abaixo, só não compra. Avisa uma vez por episódio;
      // quando a banca voltar acima (depósito ou venda com lucro), libera sozinha e avisa
      if (banca < A.travaBancaUsd) {
        if (!auto.trava) {
          auto.trava = { at: Date.now(), banca: +banca.toFixed(2) }; await gravarAuto(auto);
          log(`compra auto (carteiras): TRAVA DA BANCA. Carteira do robô em US$ ${banca.toFixed(2)} (limite US$ ${A.travaBancaUsd}); sem compras novas até a banca voltar acima`);
          await avisar?.({ titulo: 'Compra automática travada (banca baixa)', texto: `A carteira do robô está em US$ ${banca.toFixed(2)}, abaixo de US$ ${A.travaBancaUsd}. Nada novo será comprado até a banca voltar acima disso.`, chave: `trava-${auto.trava.at}` }).catch(() => {});
        }
        return;
      }
      if (auto.trava) { log(`compra auto (carteiras): trava da banca liberada (carteira do robô em US$ ${banca.toFixed(2)})`); delete auto.trava; await gravarAuto(auto); }
    } catch (e) { log(`compra auto (carteiras): não consegui ler o saldo para a trava (${e.message}); nada comprado`); return; }
  }
  // 4. Compra
  for (const c of ok) {
    if (feitas() >= max) break;
    if (A.maxAbertas && abertas() >= A.maxAbertas) { log(`compra auto (carteiras): não comprou ${c.symbol}: já tem ${abertas()} operações abertas (máximo ${A.maxAbertas})`); break; }
    const usd = A.usd ?? 3, sol = +(usd / solUsd).toFixed(4);
    // 06/12 13:21 (Kerah): a segurada (sem stop nos primeiros minutos) só vale para moeda NOVA, com menos de
    // segurarAteIdadeMin min de vida. Moeda que já está rolando há mais tempo entra direto nas regras normais.
    // Moeda que o DexScreener ainda nem listou conta como nova
    const idadeMin = c.criada ? (Date.now() - c.criada) / 60000 : c.semDex ? 0 : null;
    const segurarSeg = c.modo !== 'vermelho' && c.modo !== 'tempo' && A.segurarSeg && idadeMin != null && idadeMin < (A.segurarAteIdadeMin ?? 15) ? A.segurarSeg : 0;
    cfg.compra.solPorCompra = sol; // o trader lê o valor da compra daqui
    const reg = { teste, segurarAtePct: fase?.segurarAtePct || 0, seguraTotal: !!fase?.seguraTotal, mint: c.mint, symbol: c.symbol, carteira: c.apelido, carteiraEnd: c.carteira || null, modo: c.modo, at: Date.now(), usd, sol, mcap: c.mcap, buys5: c.buys5, sells5: c.sells5, fluxo1: c.f1, fluxo5: c.f5, fundo: c.fundo, vermelhoPct: c.vermelhoPct != null ? +c.vermelhoPct.toFixed(1) : null, filtro20: c.vermelhoPct != null ? c.vermelhoPct >= 20 : null, dinheiroPor: c.dinheiroPor, segurarSeg, idadeMin: idadeMin != null ? Math.round(idadeMin) : null, atrasoSeg: Math.round((Date.now() - c.at) / 1000) };
    // 06/12 21:45 (Kerah): dev da moeda na lista negra (golpes anteriores) não compra
    const negra = await devNaListaNegra(c.mint).catch(() => null);
    if (negra) {
      Object.assign(reg, { ok: false, erro: `lista negra: ${negra}` }); auto.tentativas = [...auto.tentativas, reg].slice(-50);
      log(`compra auto (carteiras): não comprou ${c.symbol}: ${negra}`); await gravarAuto(auto); continue;
    }
    try {
      const r = await trader.comprar(c.mint);
      Object.assign(reg, { ok: true, sig: r.sig });
      // 06/12 21:45: foto da entrada (liquidez, donos, dev), só registro para achar padrão de golpe
      reg.entrada = await fotoEntrada(c.mint, { pair: c.pair, liq: c.liq, mcap: c.mcap }).catch((e) => ({ erro: e.message }));
      // 07/12 (teste 11): moeda entra no modo Segurar (alvo e prazo do config), como se ela escolhesse no painel
      if (A.segurarAlvo) { try { await definirSegurar(c.mint, A.segurarAlvo, { ateHoras: A.segurarHoras || null, origem: 'compra auto' }); reg.segurar = { alvo: A.segurarAlvo, horas: A.segurarHoras || null }; } catch (e) { log(`compra auto (carteiras): não marquei ${c.symbol} no Segurar (${e.message})`); } }
      auto.compras.push(reg); delete auto.espera[c.mint];
      const n = feitas();
      const seg = segurarSeg ? `; moeda com ${Math.round(idadeMin)} min de vida, segura ${Math.round(segurarSeg / 60)} min sem stop` : A.segurarSeg ? `; moeda com ${idadeMin != null ? Math.round(idadeMin) + ' min' : 'idade desconhecida'}, sem segurada (regras normais)` : '';
      if ((c.modo === 'junto' || c.modo === 'recompra' || c.modo === 'vermelho' || c.modo === 'tempo') && !c.prio) c.dinheiroPor = c.f1 ? 'negociações' : 'sem checar (compra junto)';
      const seg2 = reg.segurarAtePct ? `; segura sem stop até +${reg.segurarAtePct}%` : '; sem segurada';
      const quando = c.modo === 'tempo' ? `${Math.round(reg.atrasoSeg / 60)} min depois da 1ª compra da ${curto(c.apelido)} (entrada por tempo${reg.segurar ? `; Segurar até +${reg.segurar.alvo}%${reg.segurar.horas ? ` ou ${reg.segurar.horas} h` : ''}` : ', sem segurada'})` : c.modo === 'vermelho' ? `no 1º candle vermelho depois da compra da ${curto(c.apelido)} (caiu ${c.vermelhoPct.toFixed(0)}% no candle, ${Math.round(reg.atrasoSeg / 60)} min depois dela${A.vermelhoMinPct ? `; filtro de ${A.vermelhoMinPct}% ligado` : `; filtro de 20% ${c.vermelhoPct >= 20 ? 'PASSARIA' : 'barraria'}`})${seg2}` : c.modo === 'recompra' ? `${reg.atrasoSeg} s depois da RECOMPRA da ${curto(c.apelido)} (depois de ela já ter vendido)${seg}` : c.modo === 'junto' && !c.prio ? `${reg.atrasoSeg} s depois da compra da ${curto(c.apelido)}${seg}` : c.fundo && daCompra ? `no fundo, ${Math.round(reg.atrasoSeg / 60)} min depois da ${curto(c.apelido)} (${c.fundo.vermelhas} velas vermelhas, queda de ${c.fundo.quedaPct.toFixed(0)}% do topo)${A.segurarSeg ? `; segura ${Math.round(A.segurarSeg / 60)} min sem stop` : ''}` : c.prio ? `${reg.atrasoSeg} s depois da compra da ${curto(c.apelido)} (prioritária)` : c.fundo ? `no fundo, ${Math.round(reg.atrasoSeg / 60)} min depois da VENDA da ${curto(c.apelido)} (${c.fundo.vermelhas} velas vermelhas, queda de ${c.fundo.quedaPct.toFixed(0)}% do topo)` : `${reg.atrasoSeg} s depois da compra da ${curto(c.apelido)}`;
      log(`COMPRA AUTO (carteiras) teste ${teste}, ${n}/${max}: ${c.symbol} por US$ ${usd} (${sol} SOL), ${quando}; ${c.buys5} compras x ${c.sells5} vendas em 5 min, mcap US$ ${Math.round(c.mcap || 0)} (tx ${r.sig.slice(0, 8)}...)`);
      log(`COMPRA AUTO (carteiras) teste ${teste}, ${n}/${max} dinheiro na entrada de ${c.symbol} (pela ${c.dinheiroPor}): ${fxTxt(c.f1, 1)} | ${fxTxt(c.f5, 5)}`);
      await avisar?.({ titulo: `Robô comprou ${c.symbol} (${n}/${max})`, texto: `US$ ${usd}, ${quando}, com mais dinheiro entrando que saindo. ${segurarSeg ? `Segura ${Math.round(segurarSeg / 60)} min (só golpe vende); depois, ` : reg.segurarAtePct ? `Sem stop até +${reg.segurarAtePct}% (só golpe vende); depois, ` : ''}${reg.segurar ? `Modo Segurar até +${reg.segurar.alvo}% (sem stop; só golpe vende)${reg.segurar.horas ? `, e vende em ${reg.segurar.horas} h se não bater` : ''}.` : 'Stop de -15%, stop móvel a partir de +50%.'}`, mint: c.mint, chave: `seg-auto-${c.mint}` }).catch(() => {});
    } catch (e) {
      Object.assign(reg, { ok: false, erro: e.message });
      auto.tentativas = [...auto.tentativas, reg].slice(-50);
      log(`compra auto (carteiras): compra de ${c.symbol} falhou: ${e.message}`);
    }
    await gravarAuto(auto);
  }
  const proxFase = fase && A.sequencia.find((f) => f.teste !== teste && auto.compras.filter((c) => c.ok && (c.teste ?? 1) === f.teste).length < (f.maxOperacoes ?? 5) && A.sequencia.indexOf(f) > A.sequencia.indexOf(fase));
  if (feitas() >= max && proxFase) { log(`compra auto (carteiras): teste ${teste} completo (${max} operações); a próxima compra já é do teste ${proxFase.teste}`); return; }
  if (feitas() >= max && !auto.pausado) {
    auto.pausado = true; auto.pausadoAt = Date.now(); await gravarAuto(auto);
    log(`compra auto (carteiras): teste ${teste} com ${max} operações feitas. PAUSADA até a Kerah revisar`);
    await avisar?.({ titulo: 'Compra automática das carteiras pausada', texto: `As ${max} operações do teste ${teste} foram feitas. Agora é ver o resultado e ajustar.`, chave: `seg-auto-pausa-${auto.pausadoAt}` }).catch(() => {});
  }
}
