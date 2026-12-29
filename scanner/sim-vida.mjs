// 06/12 22:13 (pedido da Kerah): SIMULAÇÃO COMPLETA. Não compra nada.
// Para toda moeda que uma carteira seguida compra, o robô guarda a vida inteira da moeda (velas de 1 min do
// GeckoTerminal, do nascimento até morrer ou completar 24 h) e as negociações da 1ª hora (quem comprou e vendeu).
// Com isso simula, sem estimativa (a ordem real dos preços é conhecida), várias entradas x várias saídas x filtros,
// e monta o ranking. Também caça carteiras que lucram e compram fundo nessas moedas (candidatas a seguir).
// Custo: no máximo GT_POR_RODADA consultas ao GeckoTerminal por rodada (~2 min). Para desligar: FARO_SIMVIDA=0
import { readFile, writeFile, rename, mkdir, appendFile, stat, readdir, rm } from 'node:fs/promises';
import { gzipSync, gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { getJson, ritmoDaCarteira } from './api.mjs';
import { marcarNascimento } from './nascimento.mjs';
import { contarPessoas, gravarDuplas, duplas } from './duplas.mjs';
import * as SL from './seletividade.mjs';
import { anotarCopias } from './diamante.mjs';
import { velasJup } from './velas.mjs';
import { espelhadas, veredito, liquida, ORDEM, REGRAS } from './candidata.mjs';

const DIR = process.env.FARO_PUSH_DIR || '/var/lib/faro';
const ARQ = path.join(DIR, 'sim-vida.json');
// 07/12 18:45 (Kerah, medo de pesar a plataforma): toda moeda encerrada e analisada vai para um arquivo compactado
// por dia (sim-arquivo/AAAA-MM-DD.jsonl.gz, só números: vida, compras das carteiras e resultado de cada entrada x saída).
// O arquivo de trabalho (sim-vida.json) fica leve: das encerradas some o que só servia para analisar. O arquivo vai
// para o GitHub (ramo sim-arquivo, pelo exporta-sim.mjs), então nada se perde mesmo quando a moeda sai do ranking
export const DIR_ARQUIVO = path.join(DIR, 'sim-arquivo');
const registroArquivo = (m) => ({
  mint: m.mint, symbol: m.symbol || null, criada: m.criada || null, nota: m.nota ?? null, fim: m.fim || null,
  vida: m.an?.vida ? (({ spark, ...v }) => v)(m.an.vida) : null,
  ev: (m.ev || []).map((e) => [e.w, e.t, e.at, e.sol || 0]),
  linhas: (m.an?.linhas || []).map((L) => ({ w: L.w, e: L.e, at: L.at, r: Object.fromEntries(Object.entries(L.r || {}).map(([k, v]) => [k, +Number(v).toFixed(1)])), tags: L.tags || {} })),
  topos: m.an?.topos || null, cwCopia: m.cwCopia || null,
});
async function arquivar(moedas, agora) {
  if (!moedas.length) return 0;
  await mkdir(DIR_ARQUIVO, { recursive: true });
  const dia = new Date(agora - 3 * 3600000).toISOString().slice(0, 10);
  const txt = moedas.map((m) => JSON.stringify(registroArquivo(m))).join('\n') + '\n';
  await appendFile(path.join(DIR_ARQUIVO, `${dia}.jsonl.gz`), gzipSync(txt)); // pedaços gzip emendados = um .gz válido
  return moedas.length;
}
const GT = 'https://api.geckoterminal.com/api/v2/networks/solana';
const HDR = { accept: 'application/json;version=20230302' };
// 06/12 23:45: o GeckoTerminal é dividido com o resto do robô (fila única em api.mjs, ~3 s entre consultas). A simulação
// usa no máximo 10 por rodada e para na 1ª recusa
// 24/12: os gráficos passaram para a Jupiter (velas.mjs), até 25 por rodada e no máximo 30 s. No GeckoTerminal ficaram as
// negociações dos primeiros minutos (a cada ~10 s na fila, por isso 4 por rodada) e o gráfico de quem a Jupiter não tem
const GT_POR_RODADA = Number(process.env.FARO_SIMVIDA_GT || 4), JUP_POR_RODADA = Number(process.env.FARO_SIMVIDA_JUP || 25), JUP_TEMPO = 30000;
const MAX_MOEDAS = 3000; // 07/12: só as já analisadas contam (antes 450 e apagava as mais antigas, que tinham os dados)
const JANELA_TRADES = 35 * 60000;   // negociações: 3 amostras (com ~10, ~20 e ~30 min), cada uma traz as ~300 últimas
const VIDA_MAX = 16 * 3600000;      // acompanha no máximo 16 h (uma consulta de velas traz 1000 min = a vida inteira até aí)
export const TAXA_USD = 0.035;      // custo fixo por operação (medido nas vendas reais de 06/12)

export const ENTRADAS = [['5s', 5e3], ['15s', 15e3], ['30s', 30e3], ['1m', 60e3], ['3m', 180e3], ['5m', 300e3], ['10m', 600e3]];
export const RECUOS = [15, 20, 30];
// 06/12 23:23 (Kerah): moedas do Radar e entradas dos perfis simulados (mesmas saídas). Cada um vira uma "carteira" de mentira
export const PERFIS = { sim: 'Conservador', simAgr: 'Agressivo', simSeg: 'Segurar', simLouco: 'Crazy', simRapida: 'Entrada rápida', simScalp: 'Scalp', simGrupo: 'Grupo entrando' };
const ENTRADAS_RADAR = [['0s', 0], ['1m', 60e3], ['3m', 180e3], ['5m', 300e3], ['10m', 600e3]];
// Saídas simuladas. stop: % de perda que vende antes de liberar; lib: % que libera o degrau/stop móvel
export const SAIDAS = {
  deg: { nome: 'Stop -15% + degrau (+50%, 25 pts)', stop: -15, lib: 50, pts: 25 },
  seg: { nome: 'Segura (-40%) + degrau', stop: -40, lib: 50, pts: 25 },
  mov20: { nome: 'Stop -15% + stop móvel 20%', stop: -15, lib: 50, pct: 20 },
  mov25: { nome: 'Stop -15% + stop móvel 25%', stop: -15, lib: 50, pct: 25 },
  a35: { nome: 'Stop -15% + vende em +35%', stop: -15, alvo: 35 },
  a50: { nome: 'Stop -15% + vende em +50%', stop: -15, alvo: 50 },
  a75: { nome: 'Stop -15% + vende em +75%', stop: -15, alvo: 75 },
  a100: { nome: 'Stop -15% + vende em +100%', stop: -15, alvo: 100 },
  m150: { nome: 'Segurar até +150% (sem stop)', alvo: 150 },
  m200: { nome: 'Segurar até +200% (sem stop)', alvo: 200 },
  m500: { nome: 'Segurar até +500% (sem stop)', alvo: 500 },
  m100: { nome: 'Segurar até +100% (sem stop)', alvo: 100 },
  // 07/12 10:49 (Kerah): todos os modos do Segurar do painel, o Recuperar e o "só manual" (vender num tempo fixo)
  m300: { nome: 'Segurar até +300% (sem stop)', alvo: 300 },
  inf: { nome: 'Segurar Infinito (stop móvel 15% a partir de +500%)', lib: 500, pct: 15 },
  rec75: { nome: 'Recuperar 75%: caiu 15%, vende ao voltar a -25%', stop: -15, lib: 50, pts: 25, rec: 75 },
  rec100: { nome: 'Recuperar 100%: caiu 15%, vende ao voltar ao preço de compra', stop: -15, lib: 50, pts: 25, rec: 100 },
  h10: { nome: 'Só manual: vende com 10 min', hora: 10 },
  h20: { nome: 'Só manual: vende com 20 min', hora: 20 },
  h30: { nome: 'Só manual: vende com 30 min', hora: 30 },
  h60: { nome: 'Só manual: vende com 1 h', hora: 60 },
  h120: { nome: 'Só manual: vende com 2 h', hora: 120 },
  s150: { nome: 'Segura (-40%) até +150%', stop: -40, alvo: 150 },
  t15: { nome: 'Degrau + sai em 15 min se < +20%', stop: -15, lib: 50, pts: 25, tempo: 15, tempoMin: 20 },
  t30: { nome: 'Degrau + sai em 30 min se < +20%', stop: -15, lib: 50, pts: 25, tempo: 30, tempoMin: 20 },
  emp: { nome: 'Degrau + stop no zero depois de +30%', stop: -15, lib: 50, pts: 25, empate: 30 },
  esc: { nome: 'Escada: 1/3 em +50%, 1/3 em +100%, resto degrau', stop: -15, lib: 50, pts: 25, escada: true },
  junto: { nome: 'Degrau + sai junto com a carteira', stop: -15, lib: 50, pts: 25, junto: true },
};
export const FILTROS = {
  todas: 'Todas as entradas',
  dentro: 'Carteira ainda dentro',
  conf: 'Preço acima do da carteira',
  consenso: '2+ carteiras compraram',
  grande: 'Carteira pôs 1 SOL ou mais',
  notaBaixa: 'Radar: nota até 60',
  notaAlta: 'Radar: nota acima de 60',
  // 07/12 (Kerah): idade da moeda na hora da entrada. A GzzN compra muita moeda de dias atrás e ela quer ver o ganho
  // só nas novas (primeiras velas) contra as antigas
  nova: 'Moeda nova (até 1 h de vida)',
  dia: 'Moeda de 1 h a 1 dia',
  antiga: 'Moeda antiga (mais de 1 dia)',
  // 07/12 (Kerah, depois da QKey): 3 ou mais carteiras seguidas já tinham comprado na hora da entrada
  consenso3: '3+ carteiras compraram',
};
// Nascimento da moeda: o mais cedo entre a criação informada, os pares (o da pump.fun nasce junto com a moeda) e a 1ª vela
export const nascReal = (m) => { const a = [m.criada, ...(m.pares || []).map((p) => p.criada), m.an?.vida?.nascAt].filter((x) => x > 0); return a.length ? Math.min(...a) : null; };
const faixaIdade = (min) => (min == null || !isFinite(min) ? null : min <= 60 ? 'nova' : min <= 1440 ? 'dia' : 'antiga');

const curto = (e) => (e ? `${e.slice(0, 4)}...${e.slice(-4)}` : '?');
const falsa = (w) => String(w || '').startsWith('_');
let NOME_VARIANTE = {};
export function rotulo(w, seguidas) {
  if (w === '_radar') return 'Radar (aprovação)';
  if (String(w).startsWith('_perfil:')) { const k = w.slice(8); return `Perfil ${PERFIS[k] || NOME_VARIANTE[k] || k}`; }
  return seguidas?.get(w) || curto(w);
}
// 23/12: '🎯 5Wd8 (sniper)' virava só '🎯' e todas as 🎯 apareciam somadas como uma carteira. Agora é '🎯 5Wd8'
const ap = (s) => String(s || '').replace(/\(.*/, '').trim().split(/\s+/).slice(0, 2).join(' ');
async function lerDb() { try { return JSON.parse(await readFile(ARQ, 'utf8')); } catch { return { moedas: {}, cart: {} }; } }
async function gravarDb(db) { await mkdir(DIR, { recursive: true }); const tmp = ARQ + '.tmp'; await writeFile(tmp, JSON.stringify(db)); await rename(tmp, ARQ); }

// ---------- motor: uma operação sobre as velas ----------
// velas: [[tsSeg, o, h, l, c, v], ...] em ordem; ent: preço de entrada; t0: ms da entrada; opts: SAIDAS[x] + sairAt
// Numa vela que toca o stop e o alvo, conta o stop (não infla o resultado)
export function simular(velas, ent, t0, o) {
  if (!(ent > 0)) return null;
  const g = (p) => (p / ent - 1) * 100;
  let pk = 0, lib = false, piso = o.stop ?? null, partes = [], resto = 1, pkPx = ent, armado = false;
  const fim = (r, por) => ({ r: +(partes.reduce((a, [f, x]) => a + f * x, 0) + resto * r).toFixed(1), por });
  for (const [ts, op, hi, lo, cl] of velas) {
    const t = ts * 1000; if (t < t0) continue; // a vela da entrada fica de fora (a mínima dela pode ter sido antes)
    const min = (t - t0) / 60000;
    if (o.junto && o.sairAt && t >= o.sairAt) return fim(g(op), 'saiu junto');
    if (o.hora && t >= t0 + o.hora * 60000) return fim(g(op), `vendeu à mão com ${o.hora} min`);
    // Recuperar: o stop não vende, arma; depois vende quando o preço voltar a rec% do preço de compra
    if (armado) { if (g(hi) >= o.rec - 100) return fim(Math.max(o.rec - 100, g(op)), `recuperou ${o.rec}%`); continue; }
    // 1) o que vende na baixa (stop, degrau, stop móvel), com o nível da vela anterior
    let nivel = null, por = '';
    if (!lib && piso != null) { nivel = piso; por = piso === 0 ? 'empate' : `stop ${piso}%`; }
    if (lib && o.pts) { nivel = pk - o.pts; por = `degrau (topo +${pk.toFixed(0)}%)`; }
    if (lib && o.pct) { nivel = g(pkPx * (1 - o.pct / 100)); por = `stop móvel ${o.pct}% (topo +${pk.toFixed(0)}%)`; }
    if (o.empate && pk >= o.empate && !lib) { nivel = Math.max(nivel ?? 0, 0); por = 'empate'; }
    if (nivel != null && g(lo) <= nivel) { if (o.rec && !lib) { armado = true; continue; } return fim(Math.min(nivel, g(op)), por); }
    // 2) o que vende na alta (alvos, escada)
    if (o.escada) {
      if (resto > 0.67 && g(hi) >= 50) { partes.push([1 / 3, Math.max(50, g(op))]); resto -= 1 / 3; }
      if (resto > 0.34 && resto < 0.67 && g(hi) >= 100) { partes.push([1 / 3, Math.max(100, g(op))]); resto -= 1 / 3; }
    }
    if (o.alvo && g(hi) >= o.alvo) return fim(Math.max(o.alvo, g(op)), `alvo +${o.alvo}%`);
    if (hi > pkPx) { pkPx = hi; pk = g(hi); }
    if (o.lib && pk >= o.lib) lib = true;
    if (o.tempo && !lib && min >= o.tempo && g(cl) < o.tempoMin) return fim(g(cl), `${o.tempo} min sem subir`);
  }
  const ult = velas[velas.length - 1];
  return ult ? { ...fim(g(ult[4]), 'aberta'), aberta: true } : null;
}

// 29/12: moeda que PAROU de negociar numa pool comum (fora da curva e sem o final "pump", cuja liquidez é queimada). Conferido em 30 de
// 28/12: as 30 com liquidez zero. Quem ficou dentro não vende, então o resultado é perda total, não o último preço do gráfico
export const congelou = (m) => m?.fim?.motivo === 'parou de negociar' && !/pump$/.test(m.mint || '') && (m.pares || []).some((p) => p.dex && p.dex !== 'pumpfun');
// Preço em t (ms): 1ª negociação depois de t, senão o fechamento da vela que contém t
export function precoEm(t, velas, trades) {
  if (trades?.length) { const x = trades.find((y) => y[0] >= t && y[0] - t < 60000 && y[4] > 0); if (x) return { px: x[4], por: 'negociação' }; }
  const v = velas.find((y) => y[0] * 1000 <= t && t < y[0] * 1000 + 60000) || velas.find((y) => y[0] * 1000 >= t);
  return v ? { px: v[0] * 1000 <= t ? v[4] : v[1], por: 'vela' } : null;
}

// ---------- coleta ----------
async function paresDe(mints) {
  const out = {};
  for (let i = 0; i < mints.length; i += 30) {
    const r = await getJson(`https://api.dexscreener.com/tokens/v1/solana/${mints.slice(i, i + 30).join(',')}`, { timeoutMs: 10000, retries: 0 }).catch(() => null);
    for (const p of r || []) {
      const m = p.baseToken?.address; if (!m || !p.pairAddress) continue;
      (out[m] ||= []).push({ addr: p.pairAddress, dex: p.dexId, criada: p.pairCreatedAt || null, liq: p.liquidity?.usd || 0, sym: p.baseToken.symbol });
    }
  }
  for (const m of Object.keys(out)) out[m] = out[m].sort((a, b) => (a.criada || 0) - (b.criada || 0)).filter((p, i, arr) => p.dex === 'pumpfun' || p.dex === 'pumpswap' || arr.indexOf(p) < 2).slice(0, 3);
  return out;
}
async function velasGT(pool) {
  const j = await getJson(`${GT}/pools/${pool}/ohlcv/minute?aggregate=1&limit=1000&currency=usd&token=base`, { headers: HDR, timeoutMs: 12000, retries: 0 });
  return (j?.data?.attributes?.ohlcv_list || []).map((x) => x.map(Number)).filter((x) => x[0] > 0 && x[4] > 0);
}
async function tradesGT(pool) {
  const j = await getJson(`${GT}/pools/${pool}/trades`, { headers: HDR, timeoutMs: 12000, retries: 0 });
  return (j?.data || []).map((d) => d?.attributes || {}).filter((a) => a.tx_hash).map((a) => {
    const buy = a.kind === 'buy';
    return [Date.parse(a.block_timestamp) || 0, buy ? 'b' : 's', a.tx_from_address || '', +Number(a.volume_in_usd || 0).toFixed(2), Number(buy ? a.price_to_in_usd : a.price_from_in_usd) || 0, a.tx_hash];
  });
}
const juntarVelas = (a = [], b = []) => { const m = new Map(a.map((x) => [x[0], x])); for (const x of b) { const y = m.get(x[0]); m.set(x[0], y ? [x[0], y[1], Math.max(y[2], x[2]), Math.min(y[3], x[3]), x[4], (y[5] || 0) + (x[5] || 0)] : x); } return [...m.values()].sort((p, q) => p[0] - q[0]); };

// ---------- análise de uma moeda ----------
export function analisarMoeda(m, seguidas, agora) {
  const V = m.velas || []; if (!V.length) return null;
  const trades = (m.tr || []).slice().sort((a, b) => a[0] - b[0]);
  const compras = (m.ev || []).filter((e) => e.t === 'c').sort((a, b) => a.at - b.at);
  if (!compras.length) return null;
  const t1 = compras[0].at;
  // vida: nascimento, topo, tempo até o topo, morte
  const nascPx = V[0][1], nascAt = V[0][0] * 1000;
  let topo = V[0], topoDepois = null;
  for (const v of V) { if (v[2] > topo[2]) topo = v; if (v[0] * 1000 >= t1 && (!topoDepois || v[2] > topoDepois[2])) topoDepois = v; }
  const pxT1 = precoEm(t1, V, trades)?.px;
  let morte = null; { const lim = topo[2] * 0.1; const i = V.findIndex((v) => v[0] >= topo[0] && v[4] <= lim); if (i >= 0 && V.slice(i).every((v) => v[4] <= topo[2] * 0.15)) morte = V[i][0] * 1000; }
  let despencou = false; { const iT = V.indexOf(topo); despencou = V.slice(iT, iT + 60).some((v) => v[3] <= topo[2] * 0.1); }
  const mig = (m.pares || []).find((p) => p.dex === 'pumpswap' && p.criada);
  const vida = {
    nascAt, nascPx, topoAt: topo[0] * 1000, topoPctNasc: +((topo[2] / nascPx - 1) * 100).toFixed(0),
    // 07/12: sem vela depois da 1ª compra/aprovação (gráfico parou antes), fica sem topo em vez de derrubar a rodada
    topoPctCarteira: pxT1 && topoDepois ? +((topoDepois[2] / pxT1 - 1) * 100).toFixed(0) : null, minAteTopo: pxT1 && topoDepois ? Math.round((topoDepois[0] * 1000 - t1) / 60000) : null,
    morteAt: morte, despencou, migrouAt: mig?.criada || null, ultimaAt: V[V.length - 1][0] * 1000,
    spark: V.filter((_, i) => i % Math.max(1, Math.floor(V.length / 60)) === 0).map((v) => +v[4].toPrecision(4)),
  };
  // entradas: para cada carteira seguida, a 1ª compra dela na moeda
  const linhas = [], porCart = new Map();
  for (const c of compras) if (!porCart.has(c.w)) porCart.set(c.w, c);
  const vendaDe = (w, depois) => (m.ev || []).filter((e) => e.t === 'v' && e.w === w && e.at > depois).sort((a, b) => a.at - b.at)[0]?.at || null;
  const rodar = (w, chave, tEnt, px, tags) => {
    if (!(px > 0) || tEnt > agora) return;
    const r = {}; const sairAt = vendaDe(w, tEnt);
    for (const [k, o] of Object.entries(SAIDAS)) { const x = simular(V, px, tEnt, { ...o, sairAt }); if (x) r[k] = x.aberta && congelou(m) ? -100 : x.r; }
    linhas.push({ w, e: chave, at: tEnt, px, tags, r, aberta: agora - tEnt < 60 * 60000 && !m.fim });
  };
  // 07/12 10:53 (Kerah): topo de cada carteira/perfil desde a 1ª compra dela (para as faixas do Segurar)
  const topos = {};
  for (const [w, c] of porCart) {
    const ref = precoEm(c.at, V, trades)?.px; if (!(ref > 0)) continue;
    let hi = null; for (const v of V) if (v[0] * 1000 >= c.at && (!hi || v[2] > hi[2])) hi = v;
    if (hi) topos[rotulo(w, seguidas)] = { pct: +((hi[2] / ref - 1) * 100).toFixed(0), min: Math.max(0, Math.round((hi[0] * 1000 - c.at) / 60000)) };
  }
  for (const [w, c] of porCart) {
    m.entPx ||= {};
    const pr = (chave, t) => { const salvo = m.entPx[chave]; if (salvo) return { px: salvo, por: 'negociação' }; const p = precoEm(t, V, trades); if (p?.por === 'negociação') m.entPx[chave] = p.px; return p; };
    const ref = pr(`${w}|ref`, c.at)?.px;
    const lista = String(w).startsWith('_perfil:') ? [['0s', 0]] : w === '_radar' ? ENTRADAS_RADAR : ENTRADAS;
    for (const [k, d] of lista) {
      const tEnt = c.at + d, p = pr(`${w}|${k}`, tEnt); if (!p) continue;
      const antes = compras.filter((x) => x.at <= tEnt && !falsa(x.w));
      rodar(w, k, tEnt, p.px, {
        notaBaixa: falsa(w) && m.nota != null && m.nota <= 60, notaAlta: falsa(w) && m.nota != null && m.nota > 60, nota: m.nota ?? null,
        dentro: !(m.ev || []).some((e) => e.t === 'v' && e.w === w && e.at > c.at && e.at <= tEnt),
        conf: ref ? p.px > ref : null, consenso: contarPessoas(antes.map((x) => x.w)) >= 2, grande: (c.sol || 0) >= 1,
        sol: c.sol || 0, mcap: /pump$/.test(m.mint) ? Math.round(p.px * 1e9) : null, hora: new Date(tEnt - 3 * 3600000).getUTCHours(),
        idade: Math.round((tEnt - nascAt) / 60000), aprox: p.por !== 'negociação' && d < 60000,
      });
    }
    // recuo: 1ª vez, nos 15 min depois da compra dela, que o preço cai X% do topo desde a compra
    for (const q of String(w).startsWith('_perfil:') ? [] : RECUOS) {
      let top = ref || 0, ent = null;
      for (const v of V) { const t = v[0] * 1000; if (t < c.at) continue; if (t > c.at + 15 * 60000) break; top = Math.max(top, v[2]); if (top > 0 && v[3] <= top * (1 - q / 100)) { ent = { t: t + 30000, px: top * (1 - q / 100) }; break; } }
      if (ent) rodar(w, `recuo${q}`, ent.t, ent.px, { dentro: true, conf: null, consenso: false, grande: (c.sol || 0) >= 1 });
    }
  }
  // por moeda: comprar no nascimento e na migração (referência, sem carteira)
  rodar('_moeda', 'nasc', nascAt, nascPx, {});
  if (mig?.criada) { const p = precoEm(mig.criada + 30000, V, trades); if (p) rodar('_moeda', 'migracao', mig.criada + 30000, p.px, {}); }
  return { vida, linhas, topos, seguidasNaMoeda: [...porCart.keys()].map((w) => rotulo(w, seguidas)) };
}

// ---------- caçador de carteiras: quem lucrou e comprou fundo nesta moeda ----------
export function carteirasDaMoeda(m) {
  const tr = (m.tr || []).slice().sort((a, b) => a[0] - b[0]); if (tr.length < 10) return {};
  const px = tr.filter((x) => x[4] > 0); if (!px.length) return {};
  const ultimo = px[px.length - 1][4], fundo = Math.min(...px.map((x) => x[4]));
  const out = {};
  for (const [at, k, who, usd, p] of tr) {
    if (!who || !(p > 0)) continue;
    const s = (out[who] ||= { bUsd: 0, sUsd: 0, tokB: 0, tokS: 0, n: 0, b1: null, s1: null, rapidas: 0, ultB: null, pxMinB: null });
    s.n++;
    if (k === 'b') { s.bUsd += usd; s.tokB += usd / p; s.b1 ??= at; s.ultB = at; s.pxMinB = Math.min(s.pxMinB ?? p, p); }
    else { s.sUsd += usd; s.tokS += usd / p; if (s.b1 && at > s.b1) s.s1 ??= at; if (s.ultB && at - s.ultB < 15000) s.rapidas++; }
  }
  const res = {};
  for (const [who, s] of Object.entries(out)) {
    if (!(s.bUsd > 0)) continue;
    // quem vendeu mais do que comprou na janela tinha moedas de antes: só conta a parte das compras que vimos
    const sUsd = s.tokS > s.tokB ? s.sUsd * (s.tokB / s.tokS) : s.sUsd;
    const lucro = sUsd + Math.max(0, s.tokB - s.tokS) * ultimo - s.bUsd;
    const pmB = s.bUsd / s.tokB;
    const depois = px.filter((x) => x[0] >= s.b1).reduce((a, x) => Math.max(a, x[4]), 0);
    res[who] = { b: +s.bUsd.toFixed(1), l: +lucro.toFixed(1), n: s.n, b1: s.b1, hold: s.s1 ? Math.round((s.s1 - s.b1) / 1000) : null, fundo: pmB <= fundo * 1.3 && depois >= pmB * 1.5, sand: s.rapidas >= 3 };
  }
  return res;
}

// ---------- agregados para o painel ----------
// 23/12: resultado acima de 100.000% é preço quebrado, não entra em soma. Robusta: 30+ moedas, igual no painel e na API
export const pctOk = (v) => v != null && Number.isFinite(v) && Math.abs(v) <= 1e5;
export const ROBUSTA_MIN = 30;
const med = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
function resumo(vals, ats) {
  const n = vals.length; if (!n) return null;
  const soma = vals.reduce((a, b) => a + b, 0), ord = [...vals].sort((a, b) => b - a);
  const corte = med(ats), h1 = vals.filter((_, i) => ats[i] <= corte).reduce((a, b) => a + b, 0), h2 = soma - h1;
  return { n, acerto: +(vals.filter((x) => x > 0).length / n * 100).toFixed(1), soma: Math.round(soma), media: +(soma / n).toFixed(1), mediana: med(vals), semTop1: Math.round(soma - ord[0]),
    h1: Math.round(h1), h2: Math.round(h2), usd1: +(soma / 100 - n * TAXA_USD).toFixed(2), usd3: +(soma * 3 / 100 - n * TAXA_USD).toFixed(2), usd5: +(soma * 5 / 100 - n * TAXA_USD).toFixed(2) };
}
export function agregar(db, seguidas) {
  const moedas = Object.values(db.moedas).filter((m) => m.an && !m.an.aberta);
  const grupos = new Map();
  const add = (k, v, at) => { const g = grupos.get(k) || { v: [], at: [] }; g.v.push(v); g.at.push(at); grupos.set(k, g); };
  for (const m of moedas) for (const L of m.an.linhas) {
    if (L.aberta) continue;
    const quem = L.w === '_moeda' ? '_moeda' : rotulo(L.w, seguidas);
    for (const [s, v] of Object.entries(L.r)) {
      if (!pctOk(v)) continue; // 23/12: preço quebrado (Grupo entrando chegou a somar 80 bilhões %)
      for (const f of Object.keys(FILTROS)) {
        if (f === 'nova' || f === 'dia' || f === 'antiga') { const n0 = nascReal(m); if (!n0 || faixaIdade((L.at - n0) / 60000) !== f) continue; }
        else if (f === 'consenso3') { if (contarPessoas((m.ev || []).filter((e) => e.t === 'c' && !falsa(e.w) && e.at <= L.at).map((e) => e.w)) < 3) continue; }
        else if (f !== 'todas' && !L.tags?.[f]) continue;
        add(`${quem}|${L.e}|${s}|${f}`, v, L.at);
        if (!falsa(L.w)) add(`*|${L.e}|${s}|${f}`, v, L.at);
      }
    }
  }
  const linhas = [];
  for (const [k, g] of grupos) { const [quem, e, s, f] = k.split('|'); const r = resumo(g.v, g.at); if (r && r.n >= 5) linhas.push({ quem, e, s, f, ...r }); }
  // 07/12: até 25 melhores de cada carteira/perfil EM CADA FILTRO (antes 50 por carteira juntando os filtros, e a visão
  // padrão do painel, todas as entradas, podia ficar vazia)
  const porQuem = new Map(); for (const x of linhas) if (x.quem !== '_moeda') { const k = `${x.quem}|${x.f}`; (porQuem.get(k) || porQuem.set(k, []).get(k)).push(x); }
  const escolhidas = new Set([...porQuem.values()].flatMap((a) => a.sort((p, q) => q.usd3 - p.usd3).slice(0, 25)));
  // 07/12: e a melhor entrada de cada saída de cada carteira (todas as entradas), para o filtro de saída do painel sempre achar
  const melhorSaida = new Map(); for (const x of linhas) if (x.quem !== '_moeda' && x.f === 'todas') { const k = `${x.quem}|${x.s}`; const y = melhorSaida.get(k); if (!y || x.usd3 > y.usd3) melhorSaida.set(k, x); }
  for (const x of melhorSaida.values()) escolhidas.add(x);
  const ranking = [...escolhidas].sort((a, b) => b.usd3 - a.usd3);
  const robustas = ranking.filter((x) => x.n >= ROBUSTA_MIN && x.semTop1 > 0 && x.h1 > 0 && x.h2 > 0).slice(0, 40);
  const referencia = linhas.filter((x) => x.quem === '_moeda' && x.f === 'todas').sort((a, b) => b.usd3 - a.usd3).slice(0, 40);
  const porCarteira = [...new Set(linhas.map((x) => x.quem))].filter((q) => q !== '_moeda' && q !== '*').map((q) => linhas.filter((x) => x.quem === q && x.f === 'todas').sort((a, b) => b.usd3 - a.usd3)[0]).filter(Boolean).sort((a, b) => b.usd3 - a.usd3);
  // faixas (mcap, hora, idade, tamanho da compra) para a melhor combinação geral
  const top = linhas.filter((x) => x.quem === '*' && x.f === 'todas' && x.n >= 15).sort((a, b) => b.usd3 - a.usd3)[0];
  const faixas = {};
  if (top) {
    const fx = { mcap: (t) => (t.mcap == null ? null : t.mcap < 6000 ? 'até $6 mil' : t.mcap < 10000 ? '$6 a 10 mil' : t.mcap < 30000 ? '$10 a 30 mil' : 'acima de $30 mil'),
      hora: (t) => (t.hora == null ? null : `${String(Math.floor(t.hora / 3) * 3).padStart(2, '0')}h a ${String(Math.floor(t.hora / 3) * 3 + 2).padStart(2, '0')}h59`),
      idade: (t) => (t.idade == null ? null : t.idade < 2 ? 'menos de 2 min' : t.idade < 10 ? '2 a 10 min' : t.idade < 60 ? '10 a 60 min' : 'mais de 1 h'),
      sol: (t) => (t.sol == null ? null : t.sol < 0.5 ? 'carteira pôs < 0,5 SOL' : t.sol < 2 ? '0,5 a 2 SOL' : '2 SOL ou mais') };
    for (const [nome, fn] of Object.entries(fx)) {
      const g = new Map();
      for (const m of moedas) for (const L of m.an.linhas) { if (L.aberta || falsa(L.w) || L.e !== top.e || L.r[top.s] == null) continue; const b = fn(L.tags || {}); if (!b) continue; const x = g.get(b) || { v: [], at: [] }; x.v.push(L.r[top.s]); x.at.push(L.at); g.set(b, x); }
      faixas[nome] = [...g].map(([b, x]) => ({ faixa: b, ...resumo(x.v, x.at) })).sort((a, b) => b.usd3 - a.usd3);
    }
  }
  return { ranking, robustas, referencia, porCarteira, faixas, base: top ? { e: top.e, s: top.s } : null };
}
export function candidatas(db, seguidas, golpistas, { real = {}, ritmo = {} } = {}) {
  const fora = new Set([...seguidas.keys(), (process.env.FARO_WALLET || '').trim()]);
  const ag = new Map();
  for (const m of Object.values(db.moedas)) {
    const pools = new Set((m.pares || []).map((p) => p.addr));
    for (const [who, s] of Object.entries(m.cw || {})) {
      if (pools.has(who) || golpistas?.[who]) continue;
      const a = ag.get(who) || { moedas: 0, lucro: 0, ganhou: 0, fundos: 0, b: 0, holds: [], ns: [], sand: 0, copia: [], ult: 0, melhor: 0, onde: {}, lx: [] };
      a.melhor = Math.max(a.melhor, s.l); a.onde[m.mint] = [s.b1 || 0, s.hold];
      a.moedas++; a.lucro += s.l; a.b += s.b; if (s.l > 0) a.ganhou++; if (s.fundo) a.fundos++; if (s.hold != null) a.holds.push(s.hold); a.ns.push(s.n); if (s.sand) a.sand++; a.ult = Math.max(a.ult, s.b1 || 0);
      // cópia: entrando 15 s depois da 1ª compra dela, com stop -15% + degrau
      if (m.cwLixo?.[who] != null) a.lx.push(m.cwLixo[who]);
      if (pctOk(m.cwCopia?.[who])) a.copia.push(m.cwCopia[who]);
      ag.set(who, a);
    }
  }
  const todas = [...ag].filter(([, a]) => a.moedas >= 3).map(([who, a]) => {
    const n = a.copia.length, soma = Math.round(a.copia.reduce((x, y) => x + y, 0));
    return { endereco: who, segue: fora.has(who), moedas: a.moedas, lucroUsd: Math.round(a.lucro), acerto: Math.round(a.ganhou / a.moedas * 100), fundos: a.fundos, investidoUsd: Math.round(a.b),
      holdMedSeg: med(a.holds), negMed: med(a.ns), robo: a.sand >= 2 || (med(a.ns) || 0) > 40, copiaN: n, copiaSoma: soma, copiaLiq: liquida(soma, n), copiaSemTop: n ? liquida(soma - Math.max(...a.copia), n - 1) : null,
      pesoMelhor: a.lucro > 0 ? +(a.melhor / a.lucro).toFixed(2) : null, ultimaAt: a.ult, onde: a.onde, lixo: a.lx.length ? { n: a.lx.length, pct: Math.round(a.lx.reduce((x, y) => x + y, 0) / a.lx.length * 100) } : null };
  }).filter((x) => !x.robo);
  // 23/12: antes entravam só as 60 de maior lucro (o lucro premia justamente o robô). Agora as 40 de maior lucro e as 40
  // que melhor sobrevivem à cópia já com os custos, com o veredito na frente
  const L = [...new Set([...[...todas].sort((x, y) => y.lucroUsd - x.lucroUsd).slice(0, 40), ...[...todas].filter((x) => x.copiaN >= 3).sort((x, y) => y.copiaLiq - x.copiaLiq).slice(0, 40)])];
  const esp = espelhadas(L);
  return L.map(({ onde, ...x }, i) => {
    const r = real[x.endereco] || null, g = ritmo[x.endereco] || null, y = { ...x, espelho: esp[i], giro: g ? { dia: g.dia, dias: g.dias } : null, real: r ? { lucroUsd: r.lucroUsd, moedas: r.moedas, holdMin: r.holdMin, diasAtivos: r.diasAtivos, veredito: r.veredito, dia: r.dia } : null };
    return { ...y, veredito: veredito(y, { real: r, giro: g }) };
  }).sort((x, y) => ORDEM[x.veredito.v] - ORDEM[y.veredito.v] || y.copiaLiq - x.copiaLiq);
}

// ---------- 23/12 (pedido da Kerah: "ontem eu não entrei e queria ver as moedas de ontem"): histórico por dia ----------
// docs/sim-dias/AAAA-MM-DD.json, um por dia (dia da 1ª compra da carteira ou da aprovação), que o painel abre sob demanda.
// Fica fora do git (.gitignore) e guarda DIAS_MAX dias. Os dias de antes vêm do sim-arquivo, um arquivo por rodada
const DIR_DIAS = () => process.env.FARO_SIM_DIAS || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'docs', 'sim-dias');
const DIAS_MAX = 21, diaBr = (ms) => new Date(ms - 3 * 3600000).toISOString().slice(0, 10);
export function linhaDia({ mint, sym, vida, linhas = [], topos, carteiras, fim, aberta, seguidas, at }) {
  const rs = {}; // resultado de copiar cada carteira: entrada 15 s depois (na hora, nos perfis e no Radar), stop -15% + degrau
  for (const x of linhas) if (x.w !== '_moeda' && x.e === (falsa(x.w) ? '0s' : '15s') && pctOk(x.r?.deg)) rs[rotulo(x.w, seguidas)] = +Number(x.r.deg).toFixed(1);
  if (!topos && carteiras?.length === 1 && vida?.topoPctCarteira != null) topos = { [carteiras[0]]: { pct: vida.topoPctCarteira, min: vida.minAteTopo } };
  const v = Object.values(rs), { spark, ...vd } = vida || {};
  return { mint, sym, ...vd, ...(spark ? { spark: spark.filter((_, i) => i % 2 === 0) } : {}), at, carteiras, fim: fim || null, aberta: !!aberta, topos: topos || null, rs, resultado: v.length ? Math.max(...v) : null };
}
const doDb = (m, seguidas) => ({ mint: m.mint, sym: m.symbol, vida: m.an.vida, linhas: m.an.linhas, topos: m.an.topos, carteiras: m.an.seguidasNaMoeda, fim: m.fim?.motivo, aberta: m.an.aberta, seguidas, at: Math.min(...m.ev.filter((e) => e.t === 'c').map((e) => e.at)) });
const doArquivo = (x, seguidas) => { const c = (x.ev || []).filter((e) => e[1] === 'c'); if (!c.length || !x.vida) return null;
  return { mint: x.mint, sym: x.symbol, vida: x.vida, linhas: x.linhas, topos: x.topos, carteiras: [...new Set(c.map((e) => rotulo(e[0], seguidas)))], fim: x.fim?.motivo, aberta: false, seguidas, at: Math.min(...c.map((e) => e[2])) }; };
async function juntarNoDia(dir, dia, linhas) {
  const arq = path.join(dir, `${dia}.json`); let j = { dia, moedas: [] }; try { j = JSON.parse(await readFile(arq, 'utf8')); } catch { /* dia novo */ }
  const m = new Map(j.moedas.map((x) => [x.mint, x])); for (const x of linhas) m.set(x.mint, { ...x, spark: x.spark || m.get(x.mint)?.spark });
  const moedas = [...m.values()].sort((a, b) => b.at - a.at), tmp = `${arq}.tmp`;
  await writeFile(tmp, JSON.stringify({ dia, at: Date.now(), moedas })); await rename(tmp, arq); return moedas.length;
}
export async function gravarDias(db, seguidas, agora, { dir = DIR_DIAS(), arquivo = DIR_ARQUIVO } = {}) {
  await mkdir(dir, { recursive: true });
  const E = (db.dias ||= { at: 0, n: {}, feitos: [] }), corte = diaBr(agora - (DIAS_MAX - 1) * 86400000);
  let tem = new Set(); try { tem = new Set((await readdir(dir)).filter((n) => /^\d{4}-\d{2}-\d{2}\.json$/.test(n)).map((n) => n.slice(0, 10))); } catch { /* vazio */ }
  if (!tem.size) Object.assign(E, { at: 0, n: {}, feitos: [] }); // pasta apagada: refaz tudo
  const por = new Map(), por1 = (x) => { if (!x || !(x.at > 0) || !Number.isFinite(x.at)) return; const d = diaBr(x.at); if (d >= corte) (por.get(d) || por.set(d, []).get(d)).push(linhaDia(x)); };
  const falta = await readdir(arquivo).then((l) => l.filter((n) => /^\d{4}-\d{2}-\d{2}\.jsonl\.gz$/.test(n) && n.slice(0, 10) >= corte && n.slice(0, 10) < diaBr(agora) && !E.feitos.includes(n)).sort().reverse()).catch(() => []);
  if (falta.length) {
    const txt = gunzipSync(await readFile(path.join(arquivo, falta[0]))).toString();
    for (const l of txt.split('\n')) if (l) { try { por1(doArquivo(JSON.parse(l), seguidas)); } catch { /* linha ruim */ } }
    E.feitos.push(falta[0]);
  }
  for (const m of Object.values(db.moedas)) if (m.an && (m.anAt || 0) > E.at) por1(doDb(m, seguidas)); // depois do arquivo: a leitura mais nova vale
  for (const [d, l] of por) E.n[d] = await juntarNoDia(dir, d, l);
  E.at = agora; E.feitos = E.feitos.filter((n) => n.slice(0, 10) >= corte);
  for (const d of new Set([...tem, ...Object.keys(E.n)])) if (d < corte) { delete E.n[d]; await rm(path.join(dir, `${d}.json`), { force: true }); }
  return Object.entries(E.n).map(([dia, n]) => ({ dia, n })).sort((a, b) => (a.dia < b.dia ? 1 : -1));
}

// 23/12 (Kerah): pista em teste, só simulação. Nos dados de 07 a 22/12 a H9ku comprando com market cap de US$ 15 a 50 mil
// deu +10,5% por moeda (100 moedas), mas era 1 entre 33 grupos olhados: pode ser sorte. Conta só moedas novas, já com custo
export const PISTAS = [{ id: 'h9ku-15-50', carteira: 'H9kuqGKNYgPFYCA17uUTkaqXGum7MK8y1GwbS7cxsjDg', nome: 'H9ku entre US$ 15 e 50 mil de market cap', min: 15000, max: 50000, alvo: 30, antes: { n: 100, media: 10.5 } }];
// 24/12 (Kerah): a H9ku saiu das seguidas e o teste segue só medindo. As compras vêm das vigias (E.medir em vigias.json) e as
// moedas ficam em db.pistaMoedas, fora do ranking, das candidatas, dos dias, dos sinais e do arquivo. Para de entrar no alvo
export function entrarPista(db, medir, agora) {
  const M = (db.pistaMoedas ||= {}); let n = 0;
  for (const p of PISTAS) {
    if (Object.keys(db.pistas?.[p.id]?.c || {}).length >= p.alvo) continue;
    for (const c of medir?.[p.id] || []) {
      if (c.w !== p.carteira || M[c.mint] || db.pistaVistas?.[c.mint] || db.pistas?.[p.id]?.c?.[c.mint] || agora - c.at > 2 * 3600000) continue;
      M[c.mint] = { mint: c.mint, symbol: c.sym || null, criada: c.criada || null, vistaAt: agora, ev: [{ w: c.w, t: 'c', at: c.at, sol: c.sol || 0, sig: `pista:${c.mint}` }] }; (db.pistaVistas ||= {})[c.mint] = agora; n++;
    }
  }
  for (const [k, at] of Object.entries(db.pistaVistas || {})) if (agora - at > 3 * 86400000) delete db.pistaVistas[k];
  return n;
}
// Fora da faixa de market cap, encerrada ou sem gráfico: já deu o que tinha que dar (o resultado fica em db.pistas)
export function limparPista(db, agora) {
  for (const m of Object.values(db.pistaMoedas || {})) {
    const p = PISTAS.find((x) => x.carteira === m.ev[0].w), L = m.an?.linhas?.find((l) => l.e === '15s' && l.w === p?.carteira), mc = L?.tags?.mcap;
    if (!p || m.fim || (m.an && !(mc >= p.min && mc < p.max)) || (!m.an && agora - m.ev[0].at > 4 * 3600000)) delete db.pistaMoedas[m.mint];
  }
}
export function anotarPistas(db, agora) {
  const B = (db.pistas ||= {});
  for (const p of PISTAS) {
    const x = (B[p.id] ||= { desde: agora, c: {} });
    for (const m of [...Object.values(db.moedas), ...Object.values(db.pistaMoedas || {})]) for (const L of m.an?.linhas || []) {
      if (L.w !== p.carteira || L.e !== '15s' || L.aberta || L.at < x.desde || !pctOk(L.r?.deg)) continue;
      const mc = L.tags?.mcap; if (mc >= p.min && mc < p.max) x.c[m.mint] = [L.at, +(L.r.deg - REGRAS.custoPct).toFixed(1)];
    }
  }
  return PISTAS.map((p) => { const v = Object.values(B[p.id].c).map((x) => x[1]).sort((a, b) => b - a), n = v.length, md = (a) => (a.length ? +(a.reduce((q, y) => q + y, 0) / a.length).toFixed(1) : null);
    return { id: p.id, nome: p.nome, desde: B[p.id].desde, alvo: p.alvo, antes: p.antes, n, media: md(v), semTop3: n > 3 ? md(v.slice(3)) : null, acerto: n ? Math.round(v.filter((y) => y > 0).length / n * 100) : null }; });
}

export function montarPainel(db, seguidas, golpistas, agora, gt = 0, extra = {}) {
  const ag = agregar(db, seguidas);
  const cand = candidatas(db, seguidas, golpistas, extra);
  const todas = Object.values(db.moedas);
  // 07/12: faixas do Segurar por carteira/perfil (quantas chegaram a +20%, +50%... desde a 1ª compra dela)
  const tg = {};
  for (const m of todas) { if (!m.an || m.an.aberta) continue; const T = m.an.topos || (m.an.seguidasNaMoeda?.[0] && m.an.vida?.topoPctCarteira != null ? { [m.an.seguidasNaMoeda[0]]: { pct: m.an.vida.topoPctCarteira, min: m.an.vida.minAteTopo } } : {});
    for (const [q, x] of Object.entries(T)) if (pctOk(x?.pct)) (tg[q] ||= []).push(x); }
  const FX = [20, 50, 100, 150, 200, 300, 500];
  const topoCarteiras = Object.entries(tg).filter(([, a]) => a.length >= 5).map(([quem, a]) => { const v = a.map((x) => x.pct);
    return { quem, n: a.length, mediana: med(v), media: Math.round(v.reduce((p, q) => p + q, 0) / a.length), minTopoMed: med(a.map((x) => x.min)), nunca: Math.round(v.filter((x) => x < 5).length / a.length * 100),
      faixas: Object.fromEntries(FX.map((f) => [f, Math.round(v.filter((x) => x >= f).length / a.length * 100)])) }; }).sort((p, q) => q.n - p.n);
  return {
    topoCarteiras,
    at: agora, moedas: todas.length, comGrafico: todas.filter((m) => m.an).length, fechadas: todas.filter((m) => m.an && !m.an.aberta).length,
    encerradas: todas.filter((m) => m.fim).length, gtRodada: gt, taxaUsd: TAXA_USD,
    saidas: Object.fromEntries(Object.entries(SAIDAS).map(([k, o]) => [k, o.nome])), filtros: FILTROS,
    ...ag, candidatas: cand,
    lista: todas.filter((m) => m.an).sort((a, b) => b.vistaAt - a.vistaAt).slice(0, 250).map((m) => {
      const base = ag.base, minhas = m.an.linhas.filter((L) => !falsa(L.w) && (!base || L.e === base.e));
      const melhor = base ? minhas.map((L) => L.r[base.s]).filter((x) => x != null) : [];
      return { mint: m.mint, sym: m.symbol, ...m.an.vida, carteiras: m.an.seguidasNaMoeda, fim: m.fim?.motivo || null, aberta: m.an.aberta, resultado: melhor.length ? Math.max(...melhor) : null };
    }),
  };
}

// 07/12 08:38 (Kerah): quanto cada moeda do Radar subiu da aprovação até o topo. Usa o que o robô já guarda de cada moeda
// (preço na aprovação, maior preço visto e o topo das velas do gráfico), sem consulta nenhuma
export function radarTopo(tokens, agora) {
  const L = [];
  for (const t of Object.values(tokens || {})) {
    const ap = t.approvedAt, px0 = t.entryPriceUsd; if (!ap || !(px0 > 0)) continue;
    let pk = t.maxPriceUsd || px0, pkAt = t.maxAt || ap;
    if (t.ath?.px > pk && t.ath.at * (t.ath.at < 1e12 ? 1000 : 1) >= ap) { pk = t.ath.px; pkAt = t.ath.at * (t.ath.at < 1e12 ? 1000 : 1); }
    const agoraPct = t.priceUsd > 0 ? +((t.priceUsd / px0 - 1) * 100).toFixed(1) : null;
    L.push({ mint: t.mint, sym: t.symbol || null, at: ap, score: t.approvalScore ?? null, mcap: t.entryMcapUsd ? Math.round(t.entryMcapUsd) : null,
      topo: +((pk / px0 - 1) * 100).toFixed(1), minTopo: Math.max(0, Math.round((pkAt - ap) / 60000)), agora: agoraPct, horas: +((agora - ap) / 3600000).toFixed(1),
      despencou: agoraPct != null && agoraPct <= -80 }); // 07/12: caiu 80%+ desde a aprovação (golpe ou morreu)
  }
  L.sort((a, b) => b.at - a.at);
  const v = L.map((x) => x.topo), n = v.length;
  const pct = (lim) => (n ? Math.round(v.filter((x) => x >= lim).length / n * 100) : 0);
  const resumo = n ? { n, mediana: med(v), media: +(v.reduce((a, b) => a + b, 0) / n).toFixed(1), minTopoMed: med(L.map((x) => x.minTopo)),
    nuncaSubiu: Math.round(v.filter((x) => x < 5).length / n * 100), p20: pct(20), p50: pct(50), p100: pct(100), p200: pct(200), desde: L[n - 1].at } : { n: 0 };
  // 07/12 14:45 (Kerah): comparação por nota de aprovação
  const faixaNota = (n) => (n == null ? null : n < 56 ? 'até 55' : n < 61 ? '56 a 60' : n < 66 ? '61 a 65' : n < 71 ? '66 a 70' : '71 ou mais');
  const g = new Map(); for (const x of L) { const f = faixaNota(x.score); if (f) (g.get(f) || g.set(f, []).get(f)).push(x); }
  const porNota = ['até 55', '56 a 60', '61 a 65', '66 a 70', '71 ou mais'].filter((f) => g.has(f)).map((f) => { const a = g.get(f), t = a.map((x) => x.topo);
    return { faixa: f, n: a.length, mediana: med(t), minTopoMed: med(a.map((x) => x.minTopo)), p20: Math.round(t.filter((x) => x >= 20).length / a.length * 100), p50: Math.round(t.filter((x) => x >= 50).length / a.length * 100),
      p100: Math.round(t.filter((x) => x >= 100).length / a.length * 100), nunca: Math.round(t.filter((x) => x < 5).length / a.length * 100), despencou: Math.round(a.filter((x) => x.despencou).length / a.length * 100) }; });
  return { resumo: { ...resumo, despencou: n ? Math.round(L.filter((x) => x.despencou).length / n * 100) : 0 }, porNota, lista: L.slice(0, 500) };
}

// ---------- uma rodada ----------
export async function rodadaSimVida({ tokens, state, cfg = {}, log = console.log, golpistas = {}, solUsd = null }) {
  if (process.env.FARO_SIMVIDA === '0') return null;
  const agora = Date.now(), db = await lerDb(); db.moedas ||= {};
  const seguidas = new Map(Object.entries(state?.seguir || {}).map(([e, w]) => [e, ap(w.apelido) || curto(e)]));
  // 06/12 23:30 (Kerah): as duas partes ligam e desligam separadas no config (simulacao.completa.carteiras / .radar).
  // Quando ela estiver usando a compra das carteiras de verdade, desliga a parte das carteiras e a do Radar segue
  const CF = cfg.simulacao?.completa || {}, ligCart = CF.carteiras !== false, ligRadar = CF.radar !== false;
  // 1. moedas novas e eventos das carteiras seguidas (t.seguidaEv, os mesmos das marcas do gráfico)
  for (const t of Object.values(tokens || {})) {
    if (!ligCart) break;
    const evs = (t.seguidaEv || []).filter((e) => e.at); if (!evs.some((e) => e.tipo === 'compra')) continue;
    let m = db.moedas[t.mint];
    if (!m) { const prim = Math.min(...evs.filter((e) => e.tipo === 'compra').map((e) => e.at)); if (agora - prim > 2 * 3600000) continue; m = db.moedas[t.mint] = { mint: t.mint, symbol: t.symbol || null, vistaAt: agora, ev: [] }; }
    m.symbol = t.symbol || m.symbol; m.criada ||= t.createdAt || t.criada || t.pairCreatedAt || null;
    const tem = new Set(m.ev.map((e) => `${e.sig}|${e.w}`));
    for (const e of evs) if (!tem.has(`${e.sig}|${e.carteira}`)) m.ev.push({ w: e.carteira, t: e.tipo === 'compra' ? 'c' : 'v', at: e.at, sol: +(e.sol || 0).toFixed(3), sig: e.sig });
  }
  // 1b. moedas do Radar (na hora da aprovação) e entradas dos perfis simulados (Conservador, Agressivo, Segurar, Crazy...)
  const garantir = (mint, sym, at) => { if (db.moedas[mint]) return db.moedas[mint]; if (agora - at > 2 * 3600000) return null; return (db.moedas[mint] = { mint, symbol: sym || null, vistaAt: agora, ev: [] }); };
  const addEv = (m, w, at) => { if (m && !m.ev.some((e) => e.w === w)) m.ev.push({ w, t: 'c', at, sol: 0, sig: w }); };
  if (ligRadar) for (const t of Object.values(tokens || {})) if (t.approvedAt && agora - t.approvedAt < 2 * 3600000) { const m = garantir(t.mint, t.symbol, t.approvedAt); addEv(m, '_radar', t.approvedAt); if (m && t.approvalScore != null) m.nota = t.approvalScore; }
  const variantes = (cfg.perfis?.radar?.variantes?.lista || []).map((v) => v.chave).filter(Boolean);
  NOME_VARIANTE = Object.fromEntries((cfg.perfis?.radar?.variantes?.lista || []).map((v) => [v.chave, `Radar ${v.nome || v.chave}`]));
  for (const k of ligRadar ? [...Object.keys(PERFIS), ...variantes.slice(0, 1)] : []) {
    const S = state?.[k]; if (!S) continue;
    for (const o of [...(S.open || []), ...(S.closed || [])]) if (o?.mint && o.at && agora - o.at < 2 * 3600000) addEv(garantir(o.mint, o.symbol, o.at), `_perfil:${k}`, o.at);
  }
  try { entrarPista(db, JSON.parse(await readFile(path.join(DIR, 'vigias.json'), 'utf8')).medir, agora); } catch { /* sem vigias */ }
  const lista = [...Object.values(db.moedas), ...Object.values(db.pistaMoedas || {})];
  // 2. pares (DexScreener, de graça) para quem ainda não tem ou acabou de migrar
  const semPar = lista.filter((m) => !m.fim && (!m.pares || (!m.pares.some((p) => p.dex === 'pumpswap') && agora - (m.paresAt || 0) > 30 * 60000))).slice(0, 60);
  if (semPar.length) { const p = await paresDe(semPar.map((m) => m.mint)); for (const m of semPar) { if (p[m.mint]) m.pares = p[m.mint]; m.paresAt = agora; m.symbol ||= p[m.mint]?.[0]?.sym; } }
  // 3. GeckoTerminal com orçamento: negociações da 1ª hora (a cada 2 min), depois velas (a cada 30 min)
  // orçamento que se ajusta: recusa do GeckoTerminal na rodada = metade na próxima (mínimo 3); rodada limpa = +1
  const orc = Math.max(3, Math.min(GT_POR_RODADA, db.orcamento ?? GT_POR_RODADA));
  let gt = 0, pausado = false;
  const doRadar = (m) => m.ev.some((e) => falsa(e.w));
  const ativa = (m) => (doRadar(m) && ligRadar) || (m.ev.some((e) => !falsa(e.w)) && ligCart);
  const t1 = (m) => Math.min(...m.ev.filter((e) => e.t === 'c').map((e) => e.at));
  const poolAtivo = (m) => (m.pares || []).find((p) => p.dex === 'pumpswap' && p.criada && p.criada <= agora) || (m.pares || [])[0];
  // 07/12: velas em poucas consultas. Cada uma traz 1000 min (a vida inteira da moeda até 16 h), então as velas NÃO ficam
  // guardadas: baixa, analisa e apaga. 1ª com 75 min; depois só as moedas vivas, a cada 3 h, até 16 h
  const idade = (m) => agora - t1(m);
  const prio = (m) => (!m.velasAt && idade(m) >= 75 * 60000 ? 0 : m.velasAt && m.viva && agora - m.velasAt >= 3 * 3600000 ? 1 : 9);
  const querVelas = lista.filter((m) => !m.fim && m.pares?.length && prio(m) < 9 && ativa(m)).sort((a, b) => prio(a) - prio(b) || (doRadar(b) - doRadar(a)) || t1(a) - t1(b));
  let jup = 0, jupPausa = false; const jupFim = Date.now() + JUP_TEMPO;
  for (const m of querVelas) {
    let daJup = null;
    if (!jupPausa) { if (jup >= JUP_POR_RODADA || Date.now() > jupFim) break; jup++; try { daJup = await velasJup(m.mint); } catch (e) { jupPausa = !!e.rateLimited; } }
    const pools = (m.pares || []).filter((p) => p.dex === 'pumpfun' || p.dex === 'pumpswap' || m.pares.length === 1).slice(0, 2);
    if (!daJup && (pausado || gt + pools.length > orc)) { if (jupPausa) break; continue; }
    let velas = daJup || [], recusou = false;
    if (!daJup) for (const p of pools) { gt++; try { velas = juntarVelas(velas, await velasGT(p.addr)); } catch (e) { if (e.rateLimited || /429/.test(e.message)) { pausado = recusou = true; break; } } }
    if (recusou) { if (jupPausa) break; continue; }
    if (!velas.length) { m.falhas = (m.falhas || 0) + 1; if (m.falhas >= 3) m.fim = { at: agora, motivo: 'sem gráfico' }; continue; }
    m.velas = velas; m.velasAt = agora;
    // viva? (negociou nos últimos 20 min e está acima de 20% do topo). Senão encerra; 16 h também encerra
    const topo = Math.max(...velas.map((v) => v[2])), ult = velas[velas.length - 1];
    m.viva = agora - ult[0] * 1000 < 20 * 60000 && ult[4] >= topo * 0.2;
    if (idade(m) > VIDA_MAX) m.fim = { at: agora, motivo: '16 h' };
    else if (!m.viva) m.fim = { at: agora, motivo: ult[4] <= topo * 0.1 ? 'morreu (-90% e parada)' : 'parou de negociar' };
  }
  // negociações com o que sobrou do orçamento: amostras com ~10, ~20 e ~30 min de vida
  const querTrades = lista.filter((m) => { if (m.fim || !m.pares?.length || !ativa(m)) return false; const id = agora - t1(m); const n = m.trN0 || 0; return id < JANELA_TRADES && n < 3 && id >= (n + 1) * 10 * 60000 - 2 * 60000; }).sort((a, b) => (doRadar(b) - doRadar(a)) || t1(a) - t1(b));
  for (const m of querTrades) {
    if (gt >= orc || pausado) break;
    gt++; m.trAt = agora;
    try { const novos = await tradesGT(poolAtivo(m).addr); const tem = new Set((m.tr || []).map((x) => x[5])); m.tr = [...(m.tr || []), ...novos.filter((x) => !tem.has(x[5]))].slice(-4000); m.trN0 = (m.trN0 || 0) + 1; }
    catch (e) { if (e.rateLimited || /429/.test(e.message)) pausado = true; }
  }
  const selet = await SL.lerSelet(DIR); // 23/12: quanto lixo cada carteira compra
  // 4. análise das moedas com gráfico; caçador quando a janela de negociações acabou
  for (const m of lista) {
    const janelaAcabou = agora - t1(m) > JANELA_TRADES + 5 * 60000;
    if (janelaAcabou && m.tr && !m.cw) { m.cw = carteirasDaMoeda(m); m.trN = m.tr.length; }
    if (m.velas?.length) {
      const an = analisarMoeda(m, seguidas, agora); if (an) { m.an = { ...an, aberta: !m.fim && agora - t1(m) < 60 * 60000 }; m.anAt = agora; }
      // cópia de cada carteira que negociou (entrando 15 s depois da 1ª compra dela, stop -15% + degrau)
      if (m.cw) { m.cwCopia = {}; for (const [who, s] of Object.entries(m.cw)) { if (!s.b1) continue; const p = precoEm(s.b1 + 15000, m.velas, null); const x = p && simular(m.velas, p.px, s.b1 + 15000, SAIDAS.deg); if (x) m.cwCopia[who] = x.r; } }
      SL.anotar(selet, m, m.velas, agora);
      if (m.cw) { m.cwLixo = {}; for (const [who, s] of Object.entries(m.cw)) { const r = s.b1 && s.b >= 5 ? SL.classificar(m.velas, s.b1, agora, !!m.fim) : null; if (r) m.cwLixo[who] = r === 'ok' ? 0 : 1; } }
      m.velas = null; // não guarda as velas (o arquivo fica pequeno)
    }
    if (m.cw && m.tr) delete m.tr; // negociações só até virar o resumo por carteira
  }
  db.orcamento = pausado ? Math.max(3, Math.floor(orc / 2)) : Math.min(GT_POR_RODADA, orc + 1);
  // 5. limpeza: tira moedas que nunca tiveram gráfico depois de 4 h; das analisadas, guarda as MAX_MOEDAS mais novas
  for (const m of lista) if (!m.an && idade(m) > 4 * 3600000 && db.moedas[m.mint] === m) delete db.moedas[m.mint];
  // 07/12 18:45: encerrada e analisada vai para o arquivo do dia (uma vez) e perde o que só servia para analisar
  let arquivadas = 0;
  try {
    const prontas = Object.values(db.moedas).filter((m) => m.an && m.fim && !m.arq && !m.an.aberta);
    arquivadas = await arquivar(prontas, agora);
    for (const m of prontas) { m.arq = agora; delete m.entPx; delete m.tr; }
  } catch (e) { log(`Simulação: não consegui gravar o arquivo (${e.message})`); }
  for (const m of Object.values(db.moedas)) if (m.arq && agora - m.arq > 24 * 3600000 && m.an?.vida?.spark) delete m.an.vida.spark;
  const anal = Object.values(db.moedas).filter((m) => m.an).sort((a, b) => b.vistaAt - a.vistaAt);
  // passou do limite: as mais antigas saem do ranking, mas antes garantem o lugar no arquivo
  try { const sair = anal.slice(MAX_MOEDAS); await arquivar(sair.filter((m) => !m.arq), agora); for (const m of sair) delete db.moedas[m.mint]; } catch (e) { log(`Simulação: não consegui arquivar as antigas (${e.message}); ficam para a próxima rodada`); }
  // 23/12: o preço de nascimento lido no gráfico vai para a moeda (aparece em todas as listas do painel)
  for (const m of lista) if (m.an?.vida?.nascPx > 0 && tokens?.[m.mint]) marcarNascimento(tokens[m.mint], { px0: m.an.vida.nascPx, at: m.an.vida.nascAt, solUsd });
  let dias = db.dias?.n ? Object.entries(db.dias.n).map(([dia, n]) => ({ dia, n })).sort((a, b) => (a.dia < b.dia ? 1 : -1)) : [];
  try { dias = await gravarDias(db, seguidas, agora); } catch (e) { log(`Simulação por dia: ${e.message}`); }
  let resumoSelet = {}; try { await SL.lerAntigos(selet, DIR_ARQUIVO, agora); resumoSelet = Object.fromEntries(Object.entries(SL.resumir(selet, agora)).filter(([w]) => seguidas.has(w))); await SL.gravarSelet(DIR, selet); } catch (e) { log(`Seletividade: ${e.message}`); }
  try { gravarDuplas(resumoSelet, agora); } catch (e) { log(`Duplas: ${e.message}`); }
  // histórico completo das carteiras (análise diária do Dexploit) e ritmo na blockchain (1 consulta por carteira por dia)
  const real = {}; for (const x of state?.dexDiario?.historico || []) real[x.carteira] = x;
  db.ritmo ||= {}; for (const [w, x] of Object.entries(db.ritmo)) if (agora - x.at > 7 * 86400000) delete db.ritmo[w];
  // 6. agregados para o painel (state.simVida) e para o sim-dados.json
  try { anotarCopias(db, agora, DIR); } catch (e) { console.log(`cópias testadas: ${e.message}`); } // 23/12: prova 2 do 💎 (scanner/diamante.mjs)
  const pistas = anotarPistas(db, agora); limparPista(db, agora);
  for (const p of pistas) if (p.n >= p.alvo && !db.pistas[p.id].avisou) {
    db.pistas[p.id].avisou = agora; const v = (x) => `${x > 0 ? '+' : ''}${String(x).replace('.', ',')}%`;
    try { const { avisar } = await import('./push.mjs'); await avisar({ titulo: '🔬 Teste da H9ku terminou', texto: `${p.n} moedas: ${v(p.media)} por moeda com custos, ${v(p.semTop3)} sem as 3 melhores, ${p.acerto}% deram lucro. Era só medição, nada foi comprado.`, chave: `pista-${p.id}` }); } catch (e) { log(`Pista: aviso não saiu (${e.message})`); }
  }
  const painel = { ...montarPainel(db, seguidas, golpistas, agora, gt, { real, ritmo: db.ritmo }), dias, pistas, selet: resumoSelet, duplas: duplas(agora), radarTopo: radarTopo(tokens, agora), partes: { carteiras: ligCart, radar: ligRadar }, orcamento: db.orcamento, recusa: pausado };
  for (const c of painel.candidatas.filter((x) => agora - (db.ritmo[x.endereco]?.at || 0) > 86400000).slice(0, 5)) { try { db.ritmo[c.endereco] = { ...(await ritmoDaCarteira(c.endereco, agora)), at: agora }; } catch { break; } }
  // as que ainda podem ser boas vão para a análise do histórico completo (Dexploit diário, dentro do limite de sempre)
  try { await writeFile(path.join(DIR, 'sim-candidatas.json'), JSON.stringify(painel.candidatas.filter((x) => x.veredito.v !== 'nao' && !x.real && !x.segue).map((x) => x.endereco).slice(0, 10))); } catch { /* próxima rodada */ }
  await gravarDb(db);
  let tamMb = null; try { tamMb = +((await stat(ARQ)).size / 1048576).toFixed(1); } catch {}
  log(`Simulação completa (arquivo de trabalho ${tamMb ?? '?'} MB${arquivadas ? `, ${arquivadas} encerradas foram para o arquivo do dia` : ''}): ${painel.moedas} moedas (${painel.comGrafico} com gráfico, ${painel.fechadas} com 1 h ou mais, ${painel.encerradas} encerradas), ${jup} gráficos da Jupiter${jupPausa ? ' (pediu pausa)' : ''}, ${gt} consultas ao GeckoTerminal (limite ${orc}${pausado ? ', recusou: próxima rodada com menos' : ''}), partes: carteiras ${ligCart ? 'ligada' : 'desligada'} e Radar ${ligRadar ? 'ligado' : 'desligado'}, ${painel.candidatas.length} carteiras candidatas`);
  return painel;
}
