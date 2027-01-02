// 13/12 (pedido da Kerah): SINAL DE FORÇA DEPOIS DOS 15 MIN, só observação (nenhuma compra real).
//
// Análise de 13/12 (100 moedas que as ⭐ compraram em 12/12, gráfico minuto a minuto): as carteiras seguidas são
// snipers de lançamento; 62% das moedas novas que elas compram estão mortas aos 15 min de vida, e as que mais subiram
// (+254%, +143%, +126%) estavam feias nos primeiros 15 min e só decolaram entre 15 e 60 min. Então:
//   1. Fonte: as moedas que as carteiras seguidas compram (laço ao vivo). Anota quantas seguidas e quantas ⭐ entraram.
//   2. De 0 a 15 min de vida, só espera: nenhuma consulta, nenhum aviso.
//   3. Aos 15 min, triagem: caiu demais em relação ao preço que a carteira pagou ou parou de negociar, sai. Nas que
//      sobram, o dev é olhado uma vez (lista negra, histórico de moedas pelo RugCheck e se ele transferiu as moedas
//      para outra carteira, o truque para parecer limpo).
//   4. De 15 a janelaMin min de vida, acompanha a força a cada leituraSeg s (DexScreener, 30 moedas por chamada):
//      transações em 5 min acima do mínimo, mais compras que vendas, compras subindo leitura após leitura, market
//      cap mínimo. Quando isso bate, confere o gráfico de 1 min (Jupiter): sem 3 velas vermelhas seguidas, sem vela
//      gorda, correção acima do Fibonacci de 61,8% e sem "morrinhação" (sobe e desce igual, não fede nem cheira).
//   5. Passou em tudo: avisa no celular ("Força depois dos 15 min") e abre uma operação SIMULADA no preço do sinal
//      (stop -stopPct%, stop móvel de trailPct% do topo depois de +trailAPartirPct%, limite de limiteMin min), para
//      medir se o sinal acerta antes de pensar em comprar de verdade.
// Tudo fica em forca.json (pasta de dados) e vai para o arquivo da simulação (exporta-sim.mjs, chave "forca").
// Config: bloco "forca" no config.json ("ligado": false desliga tudo).
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { getRugReport, raioXDados, getCandlesFor, getJson } from './api.mjs';
import { unico } from './duplas.mjs'; import { nascimentos } from './fontes.mjs';
import { forca as checagensForca } from './teste-base.mjs';
import { devNaListaNegra, criadorDe } from './golpes-auto.mjs';
import { pedirAnalise, lerGolpistas } from './manual.mjs';
import { golpeCheck } from './analyze.mjs';
import { envolvidoEntre, registrarEnvolvido, lerBloqueio, motivoBloqueio, mintsDosDonos, registrarBloqueio, creatorLembrado, devLancDe } from './bloqueio.mjs';
// 19/12 (pedido da Kerah): LISTA NEGRA DE DEVS. Moeda com dev bloqueado ou carteira bloqueada entre os donos sai da força
// (Do seu jeito, Potencial, Segunda perna, Vigia Fibo) sem sinal nem aviso. Devolve o motivo, ou null
async function bloqueadaForca(mint, sym, dev, funil, log, aoBarrar = null) {
  const L = await lerBloqueio().catch(() => null); if (!L) return null;
  const c = dev?.dev || creatorLembrado(mint);
  const mot = motivoBloqueio({ mint, creator: c, holders: dev?.holders || null, donosMints: await mintsDosDonos().catch(() => null), devLanc: await devLancDe(mint).catch(() => null) }, L);
  if (mot) await registrarBloqueio({ mint, symbol: sym || null, creator: c || null, funil, motivo: mot }, log);
  if (mot && aoBarrar && /^Envolvido/.test(mot)) aoBarrar(mot); // 02/01 06:50: volta a esconder, e segue medida na sombra
  const env = mot ? null : envolvidoEntre(dev?.holders, L); if (env) { await registrarEnvolvido({ mint, symbol: sym || null, motivo: env }, log); aoBarrar?.(env); } // 01/01 22:07: não esconde mais, só alerta (e segue medido como "barrada" na sombra)
  return mot;
}
// 29/12 (Kerah: "cadê os sinais?"): SIMULAÇÃO DAS BARRADAS, em silêncio (sem aviso, sem compra, fora da lista de sinais). O "Do seu
// jeito" passou a barrar quase tudo porque entre os donos há um "envolvido em moeda que nasceu e morreu" (2.213 carteiras em 29/12).
// Para saber se a regra protege ou atrapalha, as barradas só por isso e as livres são simuladas do MESMO ponto: a primeira vez que o
// dev foi lido com 100+ compras em 5 min. Saída igual à do sinal (stop -15%, móvel de 25% depois de +15%, 120 min) e, à parte, o topo
// em 120 min, para saber quantas dobraram. Seguem até o fim mesmo se a moeda for banida ou sumir do DexScreener
export const SOMBRA = { ligado: true, minutos: 120, guardaDias: 14, max: 4000, abertasMax: 150, custoPct: 3.5 };
export function abrirSombra(j, { mint, sym, p, g, motivo = null, devOk = null, lpOk = null }, now) {
  j.sombra ||= []; if (!(p?.px > 0) || j.sombra.some((x) => x.mint === mint) || j.sombra.filter((x) => !x.fim).length >= SOMBRA.abertasMax) return false;
  j.sombra.push({ mint, sym: sym || null, g, at: now, px: p.px, pico: p.px, ult: p.px, mcap: Math.round(p.mcap || 0), b5: p.b5, s5: p.s5, motivo, devOk, lpOk }); return true;
}
export function andarSombra(x, px, now) {
  if (x.fim) return false; if (px > 0) { x.ult = px; x.pico = Math.max(x.pico, px); }
  const g = (x.ult / x.px - 1) * 100;
  if (x.r == null) { const saida = x.pico < x.px * 1.15 && g <= -15 ? 'stop de -15%' : x.pico >= x.px * 1.15 && x.ult <= x.pico * 0.75 ? 'stop móvel (25% do topo)' : null; if (saida) { x.r = +g.toFixed(1); x.saida = saida; } }
  if (now - x.at >= SOMBRA.minutos * 60000) { x.fim = now; x.topo = +((x.pico / x.px - 1) * 100).toFixed(1); x.fimPct = +g.toFixed(1); if (x.r == null) { x.r = x.fimPct; x.saida = `limite de ${SOMBRA.minutos} min`; } }
  return true;
}
export function resumoSombra(L = []) {
  const de = (g) => { const f = L.filter((x) => x.g === g && x.fim), n = f.length, c = SOMBRA.custoPct; return { n, abertas: L.filter((x) => x.g === g && !x.fim).length, ganhou: f.filter((x) => x.r > c).length, media: n ? +(f.reduce((a, x) => a + x.r - c, 0) / n).toFixed(1) : null, dobrou: f.filter((x) => x.topo >= 100).length }; };
  return { barradas: de('barrada'), livres: de('livre') };
}
async function rodadaSombra(j, now, log) {
  if (!j.sombra?.length) return false; const ab = j.sombra.filter((x) => !x.fim); if (!ab.length) return false;
  const px = await pares(ab.map((x) => x.mint)); for (const x of ab) andarSombra(x, px[x.mint]?.px, now);
  j.sombra = j.sombra.filter((x) => now - x.at < SOMBRA.guardaDias * 86400000).slice(-SOMBRA.max);
  if (now - (j.sombraLog || 0) >= 3600000) { j.sombraLog = now; const r = resumoSombra(j.sombra), t = (k, v) => `${k}: ${v.n} fechadas, ${v.ganhou} com lucro, média ${v.media ?? '-'}%, ${v.dobrou} dobraram, ${v.abertas} abertas`; log(`simulação das barradas (em silêncio): ${t('barradas', r.barradas)} | ${t('livres', r.livres)}`); }
  return true;
}
import { analisarDev, seguramAgora } from './dev-rede.mjs';

const DIR = process.env.FARO_PUSH_DIR || '/var/lib/faro';
const ARQ = path.join(DIR, 'forca.json');
const PADRAO = {
  ligado: true, esperaMin: 15, janelaMin: 60, leituraSeg: 60,
  minTxnsM5: 100, minMcapUsd: 3000, comprasSubindoLeituras: 2, mortaPctDoPrecoDela: 30, mortaMinTxnsM5: 10,
  vermelhasSeguidasMax: 2, velaGordaPct: 35, velasGordasMax: 1, fibo: 0.618, morrinhacaoFaixaPct: 15,
  stopPct: 15, trailPct: 25, trailAPartirPct: 15, limiteMin: 120,
  devMaxTokensAnteriores: 5, devAnterioresMcMinUsd: 30000, devTransferencia: true, avisar: true,
};
const SOL_MINT = 'So11111111111111111111111111111111111111112';

async function ler() { try { return JSON.parse(await readFile(ARQ, 'utf8')); } catch { return { moedas: {}, sinais: [], at: 0 }; } }
async function gravar(j) { await mkdir(DIR, { recursive: true }); const tmp = ARQ + '.tmp'; await writeFile(tmp, JSON.stringify(j)); await rename(tmp, ARQ); }

let solUsd = { v: 0, at: 0 };
async function precoSol() {
  if (Date.now() - solUsd.at < 10 * 60000 && solUsd.v > 0) return solUsd.v;
  try {
    const r = await fetch(`https://api.dexscreener.com/tokens/v1/solana/${SOL_MINT}`, { signal: AbortSignal.timeout(8000) });
    const ps = ((await r.json()) || []).filter((p) => p?.baseToken?.address === SOL_MINT && ['USDC', 'USDT'].includes(p?.quoteToken?.symbol)).sort((a, b) => (b?.liquidity?.usd || 0) - (a?.liquidity?.usd || 0));
    const v = Number(ps[0]?.priceUsd); if (v > 0) solUsd = { v, at: Date.now() };
  } catch { /* fica o último */ }
  return solUsd.v;
}

export const nascDe = (p, m) => Math.min(p.criada || m.primeira, m.nascJup || Infinity);
// DexScreener: o par mais líquido de cada moeda (até 30 por chamada)
async function pares(mints) {
  const out = {};
  for (let i = 0; i < mints.length; i += 30) {
    try {
      const r = await fetch(`https://api.dexscreener.com/tokens/v1/solana/${mints.slice(i, i + 30).join(',')}`, { signal: AbortSignal.timeout(10000) });
      for (const p of (await r.json()) || []) {
        const m = p?.baseToken?.address; if (!m) continue;
        if (out[m] && (out[m].liq || 0) >= (p.liquidity?.usd || 0)) continue;
        out[m] = { sym: p.baseToken.symbol, px: Number(p.priceUsd) || 0, mcap: p.marketCap || p.fdv || 0, liq: p.liquidity?.usd || 0, b5: Number(p.txns?.m5?.buys) || 0, s5: Number(p.txns?.m5?.sells) || 0, v5: Number(p.volume?.m5) || 0, criada: p.pairCreatedAt || null, pair: p.pairAddress || null };
      }
    } catch { /* tenta na próxima leitura */ }
  }
  return out;
}

// Velas de 1 min desde o nascimento (Jupiter, junta todos os pools; reserva: GeckoTerminal pelo par)
async function velas1m(mint, desde, pair) {
  const j = await velasJup(mint, desde); if (j?.length >= 5) return j;
  if (!pair) return j;
  try {
    const r = await getJson(`https://api.geckoterminal.com/api/v2/networks/solana/pools/${pair}/ohlcv/minute?aggregate=1&limit=${Math.min(240, Math.max(20, Math.ceil((Date.now() - desde) / 60000) + 2))}&currency=usd`, { headers: { accept: 'application/json;version=20230302' }, timeoutMs: 10000, retries: 0 });
    return (r?.data?.attributes?.ohlcv_list || []).map((c) => [c[0] * 1000, +c[1], +c[2], +c[3], +c[4]]).filter((c) => c.every(Number.isFinite) && c[4] > 0).sort((a, b) => a[0] - b[0]);
  } catch { return j; }
}
async function velasJup(mint, desde) {
  try {
    const n = Math.min(240, Math.max(20, Math.ceil((Date.now() - desde) / 60000) + 2));
    const r = await fetch(`https://datapi.jup.ag/v2/charts/${mint}?interval=1_MINUTE&to=${Date.now()}&candles=${n}&type=price&quote=usd`, { signal: AbortSignal.timeout(10000) });
    if (!r.ok) return null;
    return ((await r.json())?.candles || []).map((c) => [c.time * 1000, +c.open, +c.high, +c.low, +c.close]).filter((c) => c.every(Number.isFinite) && c[4] > 0).sort((a, b) => a[0] - b[0]);
  } catch { return null; }
}

// Regras de gráfico dela. Devolve a lista de problemas (vazia = gráfico saudável)
export function problemasGrafico(v, P) {
  const prob = [];
  if (!v || v.length < 5) return ['gráfico curto demais'];
  let seguidas = 0, maxSeg = 0, gordas = 0;
  // 14/12: vermelhas seguidas e velas gordas contam só na subida (até o topo). Na correção as vermelhas são esperadas
  const iTopo0 = v.reduce((b, c, i) => (c[2] > v[b][2] ? i : b), 0);
  for (const c of v.slice(0, iTopo0 + 1)) {
    if (c[4] < c[1]) { seguidas++; maxSeg = Math.max(maxSeg, seguidas); } else seguidas = 0;
    if (c[1] > 0 && Math.abs(c[4] / c[1] - 1) * 100 > P.velaGordaPct) gordas++;
  }
  if (maxSeg > P.vermelhasSeguidasMax) prob.push(`${maxSeg} velas vermelhas seguidas`);
  if (gordas > P.velasGordasMax) prob.push(`${gordas} velas gordas (mais de ${P.velaGordaPct}% num minuto)`);
  // Fibonacci: perna de alta do menor preço antes do topo até o topo; a correção depois do topo não pode passar de 61,8%
  const iTopo = v.reduce((b, c, i) => (c[2] > v[b][2] ? i : b), 0);
  const topo = v[iTopo][2], fundo = Math.min(...v.slice(0, iTopo + 1).map((c) => c[3]));
  if (topo > fundo) {
    const linha = topo - P.fibo * (topo - fundo), minDepois = Math.min(...v.slice(iTopo).map((c) => c[3]));
    if (minDepois < linha) prob.push(`corrigiu abaixo do Fibo de ${String(P.fibo * 100).replace('.', ',')}%`);
  }
  // 14/12 (Kerah, caso BCAT: todos os 7 sinais de 13/12 vieram no topo e bateram o stop): entrada na CORREÇÃO, não no
  // topo. Pela régua de Fibonacci da perna de alta (fundo antes do topo até o topo): o preço de agora tem de ter
  // devolvido entre correcaoMinPct% e o Fibo (61,8%) da subida, e a última vela tem de ser verde (as compras voltando)
  if (P.correcaoMinPct != null && topo > fundo) {
    const agoraPx = v[v.length - 1][4], ret = (topo - agoraPx) / (topo - fundo) * 100;
    if (ret < P.correcaoMinPct) prob.push(`ainda perto do topo (devolveu ${Math.round(ret)}% da subida; espera ${P.correcaoMinPct}%)`);
    else if (!(v[v.length - 1][4] > v[v.length - 1][1])) prob.push('correção ainda sem vela verde');
  }
  // Morrinhação: nos últimos 15 min a faixa de preço é estreita e o preço não andou
  // 14/12 (caso TWENIGHT: subiu devagar 1 h 20 min antes de explodir): só barra quem fica 30 min de lado SEM subir
  const ult = v.slice(-30), alto = Math.max(...ult.map((c) => c[2])), baixo = Math.min(...ult.map((c) => c[3]));
  if (ult.length >= 25 && baixo > 0 && (alto / baixo - 1) * 100 < P.morrinhacaoFaixaPct && ult[ult.length - 1][4] <= ult[0][1] * 1.02) prob.push('morrinhação (sobe e desce igual)');
  return prob;
}

async function devPelaRede(mint, rpc) {
  let antes = null, ultima = null;
  for (let i = 0; i < 6; i++) { // até 6.000 assinaturas para trás
    const sigs = (await rpc('getSignaturesForAddress', [mint, antes ? { limit: 1000, before: antes } : { limit: 1000 }])) || [];
    if (!sigs.length) break;
    ultima = sigs[sigs.length - 1]; antes = ultima.signature;
    if (sigs.length < 1000) break;
  }
  if (!ultima) return null;
  const tx = await rpc('getTransaction', [ultima.signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'confirmed' }]);
  const k = tx?.transaction?.message?.accountKeys?.find((x) => x.signer);
  return k ? (k.pubkey || k) : null;
}

// Dev: lista negra, histórico (RugCheck) e transferência das moedas para outra carteira
// 15/12 (Kerah): leitura das velas de 5 min para o "Do seu jeito". Topo = maior máxima desde o nascimento; fundo = menor
// mínima antes do topo; fibo 61,8% = topo - 61,8% da perna. Ok quando: houve correção (vela vermelha fechada depois do
// topo), a mínima depois do topo não furou a fibo 61,8% e a vela atual é a primeira verde depois da vermelha
// 15/12 13:21 (Kerah, BUCHO: "ainda tá mandando moeda que corrigiu abaixo da fibo de 60"): em moeda nova a vela de 5 min
// esconde o despejo dentro dela. A fibo (topo, fundo e o quanto a correção desceu) passa a ser medida nas velas de 1 min,
// mais o preço de agora; o padrão vermelha -> primeira verde continua no gráfico de 5 min
export function velaSeuJeito(c5, nasc, px, now = Date.now(), c1 = null) {
  const v = (c5 || []).filter((c) => c[0] >= nasc - 5 * 60000).map((c) => ({ t: c[0], o: c[1], h: c[2], l: c[3], c: c[4] }));
  if (v.length < 2) return { ok: false, motivo: 'poucas velas de 5 min' };
  const ult = v[v.length - 1], formando = now - ult.t < 5 * 60000;
  if (formando) { ult.c = px; ult.h = Math.max(ult.h, px); ult.l = Math.min(ult.l, px); } else v.push({ t: ult.t + 5 * 60000, o: ult.c, h: Math.max(ult.c, px), l: Math.min(ult.c, px), c: px });
  let iTopo = 0; v.forEach((c, i) => { if (c.h >= v[iTopo].h) iTopo = i; });
  let topo = v[iTopo].h, fundo = Math.min(...v.slice(0, iTopo + 1).map((c) => c.l));
  const atual = v[v.length - 1], ant = v[v.length - 2];
  const depois = v.slice(iTopo + 1);
  let minDepois = depois.length ? Math.min(...depois.map((c) => c.l)) : null;
  const u = (c1 || []).filter((c) => c[0] >= nasc - 60000 && [c[2], c[3]].every((x) => x > 0));
  if (u.length >= 3) {
    let k = 0; u.forEach((c, i) => { if (c[2] >= u[k][2]) k = i; });
    if (u[k][2] >= topo * 0.9) { // as duas fontes concordam no topo (mesma perna)
      topo = Math.max(topo, u[k][2]); fundo = Math.min(fundo, ...u.slice(0, k + 1).map((c) => c[3]));
      const m1 = Math.min(px, ...u.slice(k + 1).map((c) => c[3]));
      minDepois = minDepois == null ? m1 : Math.min(minDepois, m1);
    }
  }
  const fib = topo - 0.618 * (topo - fundo);
  const base = { topo, fundo, fib };
  if (iTopo === v.length - 1) return { ...base, ok: false, motivo: 'fazendo topo, ainda sem correção' };
  if (minDepois != null && minDepois < fib) return { ...base, ok: false, motivo: 'a correção desceu abaixo da fibo 61,8%' };
  const vermelhaDepois = v.slice(iTopo, v.length - 1).some((c) => c.c < c.o);
  if (!vermelhaDepois) return { ...base, ok: false, motivo: 'ainda sem vela vermelha de correção' };
  if (!(ant.c < ant.o)) return { ...base, ok: false, motivo: atual.c > atual.o ? 'a primeira verde depois da correção já passou' : 'corrigindo, esperando a vela verde' };
  if (!(atual.c > atual.o)) return { ...base, ok: false, motivo: 'corrigindo, esperando a vela verde' };
  return { ...base, ok: true, fundoCorrPct: Math.round(((minDepois - fib) / fib) * 100) };
}

// 15/12 (Kerah, caso COMMUNITY: "por que me mandou moeda que tinha carteira na lista negra como dono?"): donos grandes
// (0,5%+ cada, 1%+ somados) que são carteiras de despejo de golpes anteriores, pela mesma regra que tira do Radar
export async function donosNaListaNegra(mint, rep = null) {
  try {
    rep = rep || (await getRugReport(mint));
    const holders = (Array.isArray(rep?.topHolders) ? rep.topHolders : []).map((h) => ({ owner: h.owner, pct: Number(h.pct) || 0 }));
    if (!holders.length) return null;
    return golpeCheck({ creator: null, holders }, await lerGolpistas().catch(() => ({})), mint);
  } catch { return null; }
}

export async function olharDev(mint, P, rpc) {
  // 22/12: o trabalhador de análise chama só com o config, sem os limites padrão, e "dev em série" e "moedas que morreram"
  // nunca eram marcados (comparação com valor vazio dá sempre falso)
  P = { ...PADRAO, ...(P || {}) };
  const r = { ok: true, motivos: [], dev: null };
  // 14/12 (Kerah, caso TWENIGHT: dev em série da lista negra, moeda subiu ~10x): nada do dev barra o sinal. Lista negra e
  // dev em série viram ALTO RISCO (ela entra com valor pequeno sabendo que pode perder)
  r.alto = [];
  try { const n = await devNaListaNegra(mint); if (n) r.alto.push(n); } catch { /* sem lista */ }
  let rep = null; try { rep = await getRugReport(mint); } catch { rep = null; }
  { const ng = await donosNaListaNegra(mint, rep); if (ng) r.alto.push(`lista negra entre os donos: ${ng}`); }
  // 14/12 (Kerah): liquidez travada/queimada, em % (maior entre as pools do RugCheck). Na pump.fun/PumpSwap a liquidez
  // migrada é queimada (100%); pool com liquidez destravada pode ser puxada pelo dono a qualquer hora
  { const lp = (rep?.markets || []).map((mk) => Number(mk?.lp?.lpLockedPct)).filter(Number.isFinite); r.lpTravadaPct = lp.length ? Math.max(...lp) : (Number.isFinite(Number(rep?.lpLockedPct)) ? Number(rep.lpLockedPct) : null); }
  { const g = (rep?.risks || []).find((x) => /rugged/i.test(`${x?.name || ''} ${x?.description || ''}`)); if (g || rep?.rugged === true) r.rugGolpe = 'RugCheck: histórico de golpe do criador'; } // 02/01 01:13 (Kerah, SYMBIOSIS)
  const ants = Array.isArray(rep?.creatorTokens) ? rep.creatorTokens : null;
  if (ants) {
    const maxMc = ants.length ? Math.max(...ants.map((x) => Number(x?.marketCap) || 0)) : null;
    if (ants.length > P.devMaxTokensAnteriores) r.alto.push(`dev em série: já criou ${ants.length} moedas`);
    else if (ants.length > 0 && maxMc != null && maxMc < P.devAnterioresMcMinUsd) r.alto.push(`dev já lançou ${ants.length} moeda(s) que morreram`);
    else r.motivos.push(ants.length ? `dev com ${ants.length} moeda(s) anterior(es), a maior chegou a US$ ${Math.round(maxMc / 1000)}k` : 'primeira moeda do dev');
  }
  else if (rep?._proprio && rep._devMints > P.devMaxTokensAnteriores) r.alto.push(`dev em série: já criou ${rep._devMints} moedas`); // 30/12: RugCheck fora, a conta vem da Jupiter
  let dev = rep?.creator || (await criadorDe(mint, { rug: false }).catch(() => null));
  // 14/12: nos 8 sinais de 13/12 o dev veio vazio em todos (pump.fun e RugCheck sem dado da moeda nova). Reserva pela
  // blockchain: quem assinou a 1ª transação da moeda (a criação) é o dev
  r.dev = dev;
  // 14/12 (pedido da Kerah): análise do dev pela blockchain (scanner/dev-rede.mjs): compra no lançamento, quanto segura,
  // vendas, moedas transferidas para outras carteiras (escondidas) e carteiras abastecidas antes do lançamento (família)
  if (rpc && P.devRede?.ligado !== false) {
    try {
      const a = await analisarDev(mint, RPC_ROBO && !P.rpcDireto ? rpcRobo : rpc, P.devRede || {}, dev); // 30/12: rpcDireto (perfil Kerah) usa as reservas; o rpcRobo só fala com a Alchemy, que bateu o limite do mês
      r.rede = a; if (!r.dev && a.dev) r.dev = a.dev;
      if (a.resumo) r.motivos.push(a.resumo);
      // 14/12 (Kerah): família e moedas escondidas NÃO barram o sinal: vira sinal de RISCO, com alerta claro, e o grupo
      // do dev é acompanhado depois (se começar a vender, avisa). Ela quer ver se esse risco vale a pena antes de cortar
      if (!a.ok) { r.risco = [...(r.risco || []), ...a.motivos]; }
    } catch (e) { r.motivos.push(`análise do dev pela blockchain falhou (${e.message})`); }
  }
  // 14/12 (caso BCAT): sem histórico no RugCheck e sem dev identificado não é "ok": reprova
  if (!ants && !r.dev && P.devDesconhecidoReprova !== false) r.alto.push('dev desconhecido (sem dados)');
  if (dev && P.devTransferencia && rpc) {
    try {
      const sigs = (await rpc('getSignaturesForAddress', [dev, { limit: 25 }])) || [];
      let transf = 0;
      for (const s of sigs.filter((x) => !x.err).slice(0, 10)) {
        const tx = await rpc('getTransaction', [s.signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'confirmed' }]).catch(() => null);
        if (!tx?.meta) continue;
        const pre = tx.meta.preTokenBalances || [], pos = tx.meta.postTokenBalances || [];
        const saldo = (lst, dono) => lst.filter((b) => b.mint === mint && b.owner === dono).reduce((a, b) => a + Number(b.uiTokenAmount?.uiAmount || 0), 0);
        const saiuDev = saldo(pre, dev) - saldo(pos, dev);
        if (!(saiuDev > 0)) continue;
        const keys = tx.transaction?.message?.accountKeys || [], iDev = keys.findIndex((k) => (k.pubkey || k) === dev);
        const dSol = iDev >= 0 ? (tx.meta.postBalances[iDev] - tx.meta.preBalances[iDev]) / 1e9 : 0;
        // Moedas saíram do dev e ele não recebeu SOL por elas (só pagou a taxa): transferência, não venda
        const recebeu = new Set(pos.filter((b) => b.mint === mint && b.owner !== dev && Number(b.uiTokenAmount?.uiAmount || 0) > saldo(pre, b.owner)).map((b) => b.owner));
        if (dSol < 0.002 && recebeu.size) transf++;
      }
      if (transf) r.risco = [...(r.risco || []), `dev transferiu moedas para outra carteira (${transf}x)`];
    } catch { /* RPC fora: fica sem esta parte */ }
  }
  r.holders = (Array.isArray(rep?.topHolders) ? rep.topHolders : []).slice(0, 20).map((h) => ({ owner: h.owner, pct: Number(h.pct) || 0 })); // 19/12: lista negra de devs (donos)
  return r;
}

// 14/12: o RPC do laço ao vivo começa pelo publicnode, que recusa as consultas de histórico (getSignaturesForAddress:
// "Indexed requests require a personal token"). A análise do dev usa só o RPC do robô (Alchemy), com nova tentativa no 429
const RPC_ROBO = process.env.SOLANA_RPC_URL || '';
// 14/12 (etapa 1 dos robôs por passo): dev e rede rodam no trabalhador de análise (scanner/analista.mjs), fora do laço
// ao vivo. O sinal só pede (fila-analise.json) e usa o resultado (analises-forca.json) quando ficar pronto
const ARQ_FILA = path.join(DIR, 'fila-analise.json'), ARQ_RES = path.join(DIR, 'analises-forca.json');
let RES_CACHE = { at: 0, j: {} };
async function resultadoAnalise(mint, tipo, desde = 0) {
  if (Date.now() - RES_CACHE.at > 3000) { try { RES_CACHE = { at: Date.now(), j: JSON.parse(await readFile(ARQ_RES, 'utf8')) } } catch { RES_CACHE = { at: Date.now(), j: {} }; } }
  const r = RES_CACHE.j[`${tipo}:${mint}`];
  return r && r.at >= desde ? r : null;
}
async function pedirAnalista(mint, tipo, prio = 1, sym = null) {
  let f; try { f = JSON.parse(await readFile(ARQ_FILA, 'utf8')); } catch { f = { pedidos: {} }; }
  f.pedidos ||= {}; const k = `${tipo}:${mint}`, agora = Date.now();
  if (f.pedidos[k] && agora - f.pedidos[k].pedidoAt < 60000 && (f.pedidos[k].prio || 0) >= prio) return; // já pedido agora há pouco
  f.pedidos[k] = { mint, tipo, prio, sym, pedidoAt: agora };
  for (const [kk, v] of Object.entries(f.pedidos)) if (agora - v.pedidoAt > 6 * 3600000) delete f.pedidos[kk];
  await mkdir(DIR, { recursive: true }); const tmp = `${ARQ_FILA}.${process.pid}.tmp`; await writeFile(tmp, JSON.stringify(f)); await rename(tmp, ARQ_FILA);
}
const usarAnalista = () => process.env.FARO_ANALISTA !== '0';

export async function rpcRobo(method, params) {
  if (!RPC_ROBO) throw new Error('sem SOLANA_RPC_URL');
  for (let k = 0; k < 4; k++) {
    const r = await fetch(RPC_ROBO, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(15000) });
    if (r.status === 429) { await new Promise((ok) => setTimeout(ok, 1500 * (k + 1))); continue; }
    const j = await r.json(); if (j.error) throw new Error(j.error.message || 'erro no RPC'); return j.result;
  }
  throw new Error('RPC do robô ocupado (429)');
}

// 14/12 (pedido da Kerah): REDE DE CARTEIRAS antes do sinal (o raio-x do Radar: 20 maiores donos, compra combinada pela
// mesma origem de SOL, redes de insiders do RugCheck). Como o dev, não barra: vira RISCO no aviso, e a rede é reconferida
// a cada 10 min enquanto a moeda está na simulação
export function riscoRede(d, P) {
  const R = P.rede || {}, out = [];
  const comum = (d?.comum || []).reduce((a, x) => a + (x.pct || 0), 0), maxRede = Math.max(0, ...(d?.redes || []).map((x) => x.pct || 0));
  if (comum >= (R.comumMaxPct ?? 8)) out.push(`compra combinada: ${(d.comum || []).map((x) => `${x.n} carteiras com ${x.pct.toFixed(1)}%`).join(', ')} vindas da mesma origem de SOL`);
  if (maxRede >= (R.redeMaxPct ?? 8)) out.push(`rede de insiders segura ${maxRede.toFixed(1)}%`);
  if ((d?.insidersPct || 0) >= (R.insidersMaxPct ?? 20)) out.push(`insiders seguram ${d.insidersPct.toFixed(0)}%`);
  return { motivos: out, comumPct: +comum.toFixed(1), redePct: +maxRede.toFixed(1), insidersPct: +(d?.insidersPct || 0).toFixed(1) };
}

async function rodadaSegunda({ j, P, now, log, avisar, rpc }) {
  const S2 = { ligado: true, leituraSeg: 120, quedaMinPct: 50, baseMin: 60, rompePct: 3, comprasVezes: 2, minTxnsM5: 100, minVol5Usd: 800, vigiaHoras: 24, stopAbaixoBasePct: 5, trailPct: 25, trailAPartirPct: 15, limiteMin: 360, extras: [], ...(P.segunda || {}) };
  // 14/12 (pedido da Kerah, caso NostrFace/CHESHIRE/SOLCAT): vigia pela Fibonacci, só simulação. Mesma lista da vigia,
  // mas a correção pode ser menor que a da segunda perna, desde que não passe de 61,8% da perna de alta
  const F = { ligado: true, fibMax: 0.618, vidaMaxHoras: 24, minTxnsM5: 50, avisarCelular: false, ...(P.fibo || {}) };
  if (!S2.ligado) return false;
  j.vigia2 ||= {};
  let mudou = false;
  for (const x of S2.extras || []) { const mint = String(x).match(/[1-9A-HJ-NP-Za-km-z]{32,44}/)?.[0]; if (mint && !j.vigia2[mint] && !(j.vigia2Feitas || []).includes(mint)) { j.vigia2[mint] = { mint, sym: null, desde: now, origem: 'mandada pela Kerah', leituras: [] }; j.vigia2Feitas = [...(j.vigia2Feitas || []), mint].slice(-200); mudou = true; } }
  if (now - (j.lida2 || 0) < S2.leituraSeg * 1000) return mudou;
  j.lida2 = now;
  const lista = Object.values(j.vigia2);
  if (!lista.length) return mudou;
  const px = await pares(lista.map((v) => v.mint));
  for (const v of lista) {
    const p = px[v.mint];
    if (await bloqueadaForca(v.mint, v.sym, v.dev || null, 'Segunda perna / Vigia Fibo', log)) { delete j.vigia2[v.mint]; mudou = true; continue; }
    // simulação aberta
    if (v.sim && !v.sim.fim) {
      if (!p?.px) continue;
      const Si = v.sim; Si.pico = Math.max(Si.pico, p.px); const g = (p.px / Si.px - 1) * 100; let fim = null;
      if (p.px <= Si.stopPx) fim = `stop abaixo da base (${Math.round((Si.stopPx / Si.px - 1) * 100)}%)`;
      else if (Si.pico >= Si.px * (1 + S2.trailAPartirPct / 100) && p.px <= Si.pico * (1 - S2.trailPct / 100)) fim = `stop móvel (${S2.trailPct}% do topo)`;
      else if (now - Si.at >= S2.limiteMin * 60000) fim = `limite de ${S2.limiteMin} min`;
      if (fim) { Si.fim = now; Si.resultadoPct = +g.toFixed(1); Si.topoPct = +((Si.pico / Si.px - 1) * 100).toFixed(1); const sg = j.sinais.find((x) => x.mint === v.mint && x.at === Si.at); if (sg) Object.assign(sg, { resultadoPct: Si.resultadoPct, topoPct: Si.topoPct, saida: fim, fimAt: now }); log(`${Si.tipo === 'fibo' ? 'vigia Fibo' : 'segunda perna'} (simulação): ${v.sym} fechou ${g >= 0 ? '+' : ''}${g.toFixed(0)}% (${fim})`); delete j.vigia2[v.mint]; }
      mudou = true; continue;
    }
    if (now - v.desde > S2.vigiaHoras * 3600000) { delete j.vigia2[v.mint]; mudou = true; continue; }
    if (!p?.px) continue;
    if (!v.sym) v.sym = p.sym;
    v.leituras.push([now, p.px, p.b5, p.s5, Math.round(p.v5), Math.round(p.liq), Math.round(p.mcap)]); v.leituras = v.leituras.slice(-60); mudou = true;
    // topo da vida da moeda (uma vez, pelo gráfico)
    if (v.topo && v.piso == null) v.topo = null; // vigiada antes da vigia Fibo: refaz topo, piso e fundo pelo gráfico
    if (!v.topo) {
      const vel = await velas1m(v.mint, p.criada || now - 6 * 3600000, p.pair);
      if (vel?.length) { let iT = 0; vel.forEach((c, k) => { if (c[2] > vel[iT][2]) iT = k; }); v.topo = vel[iT][2]; v.piso = Math.min(...vel.slice(0, iT + 1).map((c) => c[3])); v.fundo = Math.min(...vel.slice(iT).map((c) => c[3])); }
      else { v.topo = p.px; v.piso = p.px; v.fundo = p.px; }
    }
    if (p.px >= v.topo) { v.topo = p.px; v.fundo = p.px; } else v.fundo = Math.min(v.fundo ?? p.px, p.px);
    // 19/12 01:23 (Kerah, AGI: "não me mostra segunda perna de moeda que caiu abaixo de 70%"): caiu 70%+ do topo = sai da vigia
    if (v.topo > 0 && v.fundo != null && (1 - v.fundo / v.topo) * 100 >= (S2.quedaFundoMaxPct ?? 70)) { log(`segunda perna: ${v.sym || v.mint.slice(0, 6)} caiu ${Math.round((1 - v.fundo / v.topo) * 100)}% do topo, fora da vigia`); delete j.vigia2[v.mint]; mudou = true; continue; }
    // passou da Fibonacci de 61,8% da perna (piso antes do topo até o topo): sai da vigia Fibo (a segunda perna continua)
    if (v.piso != null && v.topo > v.piso && v.fundo < v.topo - F.fibMax * (v.topo - v.piso)) v.foraFibo = true;
    const L = v.leituras, n = L.length;
    // morreu: parada por 5 leituras seguidas
    if (n >= 5 && L.slice(-5).every((r) => r[2] + r[3] < 3)) { delete j.vigia2[v.mint]; mudou = true; continue; }
    const baseLeit = Math.ceil((S2.baseMin * 60) / S2.leituraSeg);
    if (n < baseLeit + 2) continue;
    const base = L.slice(-(baseLeit + 2), -2), ult2 = L.slice(-2);
    const baseHi = Math.max(...base.map((r) => r[1])), baseLo = Math.min(...base.map((r) => r[1]));
    const queda = (1 - baseHi / v.topo) * 100;
    const viva = base.every((r) => r[2] + r[3] >= 5);
    const meio = Math.floor(base.length / 2), loIni = Math.min(...base.slice(0, meio).map((r) => r[1])), loFim = Math.min(...base.slice(meio).map((r) => r[1]));
    const semFundoNovo = loFim >= loIni * 0.97; // a metade final da base não fez fundo abaixo da primeira metade
    const mediaB5 = base.reduce((a, r) => a + r[2], 0) / base.length;
    const rompeu = ult2.every((r) => r[1] > baseHi * (1 + S2.rompePct / 100));
    const forca = p.b5 >= Math.max(1, mediaB5) * S2.comprasVezes && p.b5 > p.s5 && p.b5 + p.s5 >= S2.minTxnsM5 && p.v5 >= S2.minVol5Usd;
    const idadeH = (now - (p.criada || v.desde)) / 3600000;
    const forcaF = p.b5 >= Math.max(1, mediaB5) * S2.comprasVezes && p.b5 > p.s5 && p.b5 + p.s5 >= F.minTxnsM5 && p.v5 >= S2.minVol5Usd;
    const corrFib = v.topo > (v.piso ?? v.topo) ? (v.topo - v.fundo) / (v.topo - v.piso) : 0;
    v.estado = { queda: Math.round(queda), baseHi, baseLo, viva, rompeu, forca, mediaB5: Math.round(mediaB5), fibo: v.foraFibo ? 'passou de 61,8%' : `${Math.round(corrFib * 100)}% da perna` };
    const ehSegunda = queda >= S2.quedaMinPct && viva && semFundoNovo && rompeu && forca;
    const ehFibo = !ehSegunda && F.ligado && v.piso != null && v.topo > v.piso && !v.foraFibo && idadeH <= F.vidaMaxHoras && viva && semFundoNovo && rompeu && forcaF;
    if (!ehSegunda && !ehFibo) continue;
    const tipo = ehSegunda ? 'segunda' : 'fibo', nomeT = ehSegunda ? 'segunda perna' : 'vigia Fibo';
    // segurança (igual ao sinal normal): dev, liquidez destravada, rede
    let dev, rede = null;
    if (usarAnalista()) {
      const rd = await resultadoAnalise(v.mint, 'dev', v.devPedido || Infinity), rr = await resultadoAnalise(v.mint, 'rede', v.redePedido || Infinity);
      if (!rd || !rr) { if (!v.devPedido) { v.devPedido = now; mudou = true; await pedirAnalista(v.mint, 'dev', 2, v.sym); } if (!v.redePedido) { v.redePedido = now; mudou = true; await pedirAnalista(v.mint, 'rede', 2, v.sym); } continue; }
      dev = rd.r; rede = rr.r?.motivos ? rr.r : { motivos: [] };
    } else dev = await olharDev(v.mint, P, rpc);
    if (await bloqueadaForca(v.mint, v.sym, dev, 'Segunda perna / Vigia Fibo', log)) { delete j.vigia2[v.mint]; mudou = true; continue; }
    if (p.liq > 0 && dev.lpTravadaPct != null && dev.lpTravadaPct < (P.lpTravadaMinPct ?? 90)) { delete j.vigia2[v.mint]; log(`${nomeT}: ${v.sym} com liquidez destravada, sem aviso`); continue; }
    if (!usarAnalista()) { try { const d = await raioXDados(v.mint, { n: 20, cache: {} }); rede = riscoRede(d, P); } catch (e) { rede = { motivos: [], erro: e.message }; } }
    const alto = dev.alto?.length ? dev.alto : null, riscos = [...(dev.alto || []), ...(dev.risco || []), ...(rede?.motivos || [])], risco = riscos.length ? riscos : null;
    const stopPx = baseLo * (1 - S2.stopAbaixoBasePct / 100);
    v.sim = { at: now, px: p.px, pico: p.px, stopPx, tipo };
    // as 4 checagens de força (vermelhos, volume em escada, pavios, fundos) só ficam registradas, não barram (teste de 14/12)
    let checagens = null; try { const c5 = await getCandlesFor(v.mint, p.pair); if (c5?.length >= 12) { const vv = c5.map((c) => ({ t: c[0], o: c[1], h: c[2], l: c[3], c: c[4], v: c[5] || 0 })); checagens = checagensForca(vv, vv.length - 1, 6); } } catch { /* sem velas */ }
    const motivo = ehFibo ? `corrigiu ${Math.round(corrFib * 100)}% da perna de alta (sem passar da Fibonacci de 61,8%), ficou ${S2.baseMin}+ min sem fundo novo e rompeu com ${p.b5} compras x ${p.s5} vendas em 5 min (${(p.b5 / Math.max(1, mediaB5)).toFixed(1)}x a média), US$ ${Math.round(p.v5)} em 5 min, ${idadeH.toFixed(1)} h de vida, market cap US$ ${(p.mcap / 1000).toFixed(1)}k` : `corrigiu ${Math.round(queda)}% do topo, ficou ${S2.baseMin}+ min de lado e rompeu a base com ${p.b5} compras x ${p.s5} vendas em 5 min (${(p.b5 / Math.max(1, mediaB5)).toFixed(1)}x a média da base), US$ ${Math.round(p.v5)} em 5 min, market cap US$ ${(p.mcap / 1000).toFixed(1)}k`;
    j.sinais = [...j.sinais, { tipo, checagens, risco, riscoAlto: !!alto, at: now, mint: v.mint, sym: v.sym, mcap: Math.round(p.mcap), b5: p.b5, s5: p.s5, v5: Math.round(p.v5), quedaPct: Math.round(queda), stopPct: Math.round((stopPx / p.px - 1) * 100), origem: v.origem, carteiras: (v.carteiras || []).length, estrelas: v.estrelas || 0, fontes: v.fontes || 0, dev: (dev.motivos || []).join('; '), px: p.px }].slice(-500);
    mudou = true;
    log(`${ehFibo ? 'VIGIA FIBO' : 'SEGUNDA PERNA'}: ${v.sym} (${motivo}${checagens ? `; checagens de força: ${checagens.length ? checagens.join(', ') : 'todas ok'}` : ''}${risco ? `; risco: ${risco.join('; ')}` : ''})`);
    try { await pedirAnalise(v.mint, v.sym || ''); } catch { /* sem análise */ }
    if (P.avisar && avisar && (ehSegunda || F.avisarCelular)) await avisar({ titulo: `${ehFibo ? '📐 Vigia Fibo (teste)' : '🔁 Segunda perna'}${alto ? ' ALTO RISCO' : risco ? ' com RISCO' : ''}: ${v.sym || v.mint.slice(0, 6)}`, texto: `${alto ? `ALTO RISCO (só valor pequeno, ciente de que pode perder): ${alto.join('; ')}. ` : ''}${risco && risco.some((x) => !(alto || []).includes(x)) ? `RISCO: ${risco.filter((x) => !(alto || []).includes(x)).join('; ')}. ` : ''}${motivo}. Stop da simulação abaixo da base (${Math.round((stopPx / p.px - 1) * 100)}%). Análise de segurança do Faro já pedida. Só sinal: o robô acompanha na simulação.`, mint: v.mint, chave: `${tipo}-${v.mint}` }).catch(() => {});
  }
  return mudou;
}

// Uma volta (chamada pelo laço ao vivo a cada ~15 s). novas = compras das seguidas desta volta
export async function rodadaForca({ novas = [], cfg, log = console.log, avisar, rpc }) {
  const P = { ...PADRAO, ...(cfg?.forca || {}) };
  if (!P.ligado) return;
  const j = await ler(); j.moedas ||= {}; j.sinais ||= [];
  const now = Date.now();
  let mudou = false;
  // 1. Registra as compras das seguidas
  if (novas.length) {
    const sUsd = await precoSol();
    for (const c of novas) {
      const m = (j.moedas[c.mint] ||= { mint: c.mint, sym: c.symbol || null, primeira: c.at, carteiras: [], estrelas: 0, fontes: 0, fase: 'espera' });
      const pessoa = unico(c.carteira || c.apelido), outra = (m.quem ||= {})[pessoa]; // 23/12: dupla da mesma pessoa conta uma vez
      if (!m.carteiras.includes(c.apelido) && !(outra && outra !== c.apelido)) { m.quem[pessoa] = c.apelido; m.carteiras.push(c.apelido); const ap = String(c.apelido || '').trim(); if (/^(⭐|💎)/u.test(ap)) m.estrelas++; if (ap.startsWith('🎯')) m.fontes = (m.fontes || 0) + 1; }
      if (!m.precoDela && c.tokens > 0 && c.sol > 0 && sUsd > 0) m.precoDela = (c.sol / c.tokens) * sUsd;
      if (!m.sym && c.symbol) m.sym = c.symbol;
      mudou = true;
    }
  }
  // 2. Leitura (a cada leituraSeg s): moedas em acompanhamento e as que já passaram da espera
  if (now - (j.lida || 0) >= P.leituraSeg * 1000) {
    j.lida = now;
    try { if (await rodadaSombra(j, now, log)) mudou = true; } catch (e) { log(`simulação das barradas: ${e.message}`); }
    const esperaMs = P.esperaMin * 60000;
    const SJ = { ligado: true, minCompras5: 100, avisar: true, ...(P.seuJeito || {}) };
    const ler1 = Object.values(j.moedas).filter((m) => (m.fase === 'espera' && (SJ.ligado || now - m.primeira >= esperaMs)) || m.fase === 'acompanha' || (m.fase === 'sinal' && m.sim && !m.sim.fim) || (m.dsj && !m.dsj.fim && !m.dsj.pulado));
    if (ler1.length) {
      const px = await pares(ler1.map((m) => m.mint));
      // 01/01/2027 19:28 (Kerah, FROQ: nasceu em 31/12 e o aviso dizia 12 min de vida): o DexScreener dá a hora da migração. Vale o nascimento da Jupiter, lido uma vez por moeda
      { const F = ler1.filter((m) => !m.nascJup && now - (m.nascLido || 0) > 5 * 60000).slice(0, 50); if (F.length) { for (const m of F) m.nascLido = now; const N = await nascimentos(F.map((m) => m.mint)).catch(() => ({})); for (const m of F) if (N[m.mint]) m.nascJup = N[m.mint]; } }
      for (const m of ler1) {
        const p = px[m.mint];
        if (await bloqueadaForca(m.mint, m.sym, m.dev || null, 'Do seu jeito / Potencial', log)) { m.fase = 'descartada'; m.motivo = 'lista negra de devs'; if (m.dsj && !m.dsj.fim) m.dsj = { ...m.dsj, pulado: now, motivo: 'lista negra de devs' }; mudou = true; continue; }
        if (!p) { if (m.fase !== 'sinal' && now - m.primeira > 2 * esperaMs) { m.fase = 'descartada'; m.motivo = 'sem par no DexScreener'; } continue; }
        if (!m.sym) m.sym = p.sym;
        const nasc = nascDe(p, m), idadeMin = (now - nasc) / 60000;
        m.nasc = nasc;
        if (p.px > (m.topoVisto || 0)) m.topoVisto = p.px; // 15/12: maior preço visto (Do seu jeito confere a correção)
        // 15/12 (pedido da Kerah: "fico de olho no que eles compram e estão com dev ok e movimentação acima de 100 compras"):
        // sinal "🟢 Do seu jeito". Seguida comprou + dev ok + 100 compras ou mais em 5 min. Sem exigir correção, vela verde ou
        // market cap. Liquidez destravada (ou sem trava confirmada, com pool) não sinaliza. Simula US$ 1/2 com stop -15%,
        // stop móvel 25% depois de +15% e limite de 120 min. Independe do sinal Moeda com potencial
        if (SJ.ligado) {
          const D = m.dsj;
          if (D && D.at && !D.fim && !D.pulado) {
            D.pico = Math.max(D.pico, p.px); const g = (p.px / D.px - 1) * 100; let fim = null;
            if (D.pico < D.px * 1.15 && g <= -15) fim = 'stop de -15%';
            else if (D.pico >= D.px * 1.15 && p.px <= D.pico * 0.75) fim = 'stop móvel (25% do topo)';
            else if (now - D.at >= 120 * 60000) fim = 'limite de 120 min';
            if (fim) { Object.assign(D, { fim: now, saida: p.px, resultadoPct: +g.toFixed(1), topoPct: +((D.pico / D.px - 1) * 100).toFixed(1), motivo: fim }); const sg = j.sinais.find((x) => x.tipo === 'seujeito' && x.mint === m.mint && x.at === D.at); if (sg) Object.assign(sg, { resultadoPct: D.resultadoPct, topoPct: D.topoPct, saida: fim, fim: now }); log(`do seu jeito (simulação): ${m.sym} fechou ${D.resultadoPct}% (${fim}, topo +${D.topoPct}%)`); }
            mudou = true;
          } else if (D?.aguarda && now - D.aguarda >= (D.motivo === 'vela' ? (SJ.velaMaxMin ?? 60) : (SJ.releituraMaxMin ?? 30)) * 60000) {
            m.dsj = { pulado: now, motivo: D.motivo === 'vela' ? `sem vela verde depois de correção acima da fibo 61,8% em ${SJ.velaMaxMin ?? 60} min${D.detalhe ? ` (${D.detalhe})` : ''}` : `${D.motivo} por ${SJ.releituraMaxMin ?? 30} min` }; mudou = true; // desistiu
          } else if ((!D || (D.aguarda && (!m.dev || now - (D.lido || 0) >= (D.motivo === 'vela' ? (SJ.velaSeg ?? 30) * 1000 : (SJ.releituraMin ?? 2) * 60000))))
            && p.b5 >= (D?.motivo === 'vela' ? (SJ.vigiaMinCompras5 ?? 50) : SJ.minCompras5) && !(m.precoDela > 0 && p.px < m.precoDela * 0.3)) {
            // 15/12 (Kerah): sem leitura ou dev acima de 5%, relê o dev a cada 2 min por até 30 min (o dev pode vender depois)
            if (D?.aguarda && D.motivo !== 'vela' && m.dev && now - (D.lido || 0) >= (SJ.releituraMin ?? 2) * 60000) { m.dev = null; m.devPedido = null; }
            if (!m.dev) {
              if (usarAnalista()) { const r = await resultadoAnalise(m.mint, 'dev', m.devPedido || Infinity); if (r) m.dev = r.r; else if (!m.devPedido) { m.devPedido = now; mudou = true; await pedirAnalista(m.mint, 'dev', 3, m.sym); } }
              else m.dev = await olharDev(m.mint, P, rpc);
            }
            const sombra = (g, motivo = null) => { if (!SOMBRA.ligado || P.sombra === false || m.sombra) return; m.sombra = g; mudou = true; const sg = m.dev?.rede?.agoraPct ?? null;
              abrirSombra(j, { mint: m.mint, sym: m.sym, p, g, motivo, devOk: !m.dev?.alto?.length && !m.dev?.risco?.length && sg != null && sg <= (SJ.devMaxPct ?? 5), lpOk: !(p.liq > 0) || m.dev?.lpTravadaPct >= (P.lpTravadaMinPct ?? 90) }, now); };
            if (m.dev && await bloqueadaForca(m.mint, m.sym, m.dev, 'Do seu jeito / Potencial', log, (mot) => sombra('barrada', mot))) { m.fase = 'descartada'; m.motivo = 'lista negra de devs'; if (m.dsj && !m.dsj.fim) m.dsj = { ...m.dsj, pulado: now, motivo: 'lista negra de devs' }; mudou = true; continue; }
            if (m.dev) {
              sombra('livre');
              // 15/12 (Kerah, caso Ordisol com "dev sem leitura"): "só deve vir sinalização quando tá com status de dev ok".
              // Igual ao selo do painel: precisa ter LIDO quanto o dev segura agora e ser até 5% do supply. Sem leitura não apita
              const segura = m.dev.rede?.agoraPct ?? null, maxDev = SJ.devMaxPct ?? 5;
              const devOk = !(m.dev.alto?.length) && !(m.dev.risco?.length) && segura != null && segura <= maxDev;
              const lpOk = !(p.liq > 0) || (m.dev.lpTravadaPct != null && m.dev.lpTravadaPct >= (P.lpTravadaMinPct ?? 90));
              const releer = lpOk && !(m.dev.alto?.length) && !(m.dev.risco?.length) && !devOk; // só falta a leitura do quanto o dev segura
              if (releer) { const mot = segura == null ? 'dev sem leitura' : `dev segura ${segura}% (acima de ${maxDev}%)`; if (!D?.aguarda) log(`do seu jeito: ${m.sym} esperando o dev (${mot}), relê a cada ${SJ.releituraMin ?? 2} min`); m.dsj = { aguarda: D?.aguarda || now, lido: now, motivo: mot }; mudou = true; }
              else if (!devOk || !lpOk) { m.dsj = { pulado: now, motivo: !lpOk ? 'liquidez destravada ou sem trava confirmada' : `dev: ${[...(m.dev.alto || []), ...(m.dev.risco || [])].join('; ')}` }; mudou = true; }
              else {
                // 15/12 (Kerah, print das 12:13): acompanhar no gráfico de 5 min e só avisar na PRIMEIRA vela verde depois da
                // correção (vela vermelha), e só se a correção não desceu abaixo da fibo 61,8% da perna (fundo até o topo).
                // Vela verde = a vela de 5 min atual subindo (preço acima da abertura dela) logo depois de uma vermelha fechada.
                // Enquanto não acontece, confere a cada 30 s por até 60 min, com pelo menos 50 compras em 5 min
                let V = null; try { V = velaSeuJeito(await getCandlesFor(m.mint, p.pair), nasc, p.px, now, await velas1m(m.mint, nasc - 60000, p.pair).catch(() => null)); } catch { V = null; }
                const topo = V?.topo || Math.max(m.topoVisto || 0, p.px);
                if (!V?.ok) {
                  const mot = V?.motivo || 'sem velas de 5 min ainda';
                  if (!D?.aguarda || D.motivo !== 'vela' || D.detalhe !== mot) log(`do seu jeito: ${m.sym} dev ok, esperando a vela (${mot})`);
                  m.dsj = { aguarda: D?.motivo === 'vela' ? D.aguarda : now, lido: now, motivo: 'vela', detalhe: mot }; mudou = true;
                } else if ((m.negraNoAviso = await donosNaListaNegra(m.mint))) {
                  // 15/12: na hora do aviso confere de novo os donos (a carteira de despejo pode ter comprado depois da leitura do dev)
                  m.dsj = { pulado: now, motivo: `lista negra entre os donos: ${m.negraNoAviso}` }; mudou = true;
                  log(`do seu jeito: ${m.sym} pulada na hora do aviso (lista negra entre os donos: ${m.negraNoAviso})`);
                } else {
                m.dsj = { at: now, px: p.px, pico: p.px };
                const x = m.precoDela > 0 ? p.px / m.precoDela : null;
                // 15/12 (Kerah): insiders no aviso. Só alerta: 10%+ somados ou uma carteira insider com 3%+
                let ins = ''; try { const rp = await getRugReport(m.mint); const d = (Array.isArray(rp?.topHolders) ? rp.topHolders : []).filter((h) => h.insider && h.owner !== rp?.creator).map((h) => Number(h.pct) || 0); const so = d.reduce((a2, v2) => a2 + v2, 0), mx = Math.max(0, ...d); if (so >= 10 || mx >= 3) ins = `. ⚠️ Insiders: ${so.toFixed(1).replace('.', ',')}% somados${mx >= 3 ? `, um sozinho com ${mx.toFixed(1).replace('.', ',')}%` : ''}`; } catch { /* sem RugCheck */ }
                const motivo = `${m.carteiras.length} seguida${m.carteiras.length > 1 ? 's' : ''} (${m.carteiras.slice(0, 4).join(', ')}), ${p.b5} compras x ${p.s5} vendas em 5 min, market cap US$ ${(p.mcap / 1000).toFixed(1)}k${x ? `, ${x >= 1 ? `${x.toFixed(1)}x` : `${Math.round(x * 100)}%`} do preço que a seguida pagou` : ''}, ${Math.round(idadeMin)} min de vida, dev ok (segura ${segura}%), primeira vela verde de 5 min depois da correção, que parou ${V.fundoCorrPct}% acima da fibo 61,8%${ins}`;
                j.sinais = [...j.sinais, { tipo: 'seujeito', mint: m.mint, sym: m.sym, at: now, px: p.px, mcap: p.mcap, b5: p.b5, s5: p.s5, carteiras: m.carteiras.slice(0, 8), vezesPrecoDela: x ? +x.toFixed(2) : null, idadeMin: Math.round(idadeMin), motivo }].slice(-500);
                log(`DO SEU JEITO: ${m.sym} (${motivo})`); mudou = true;
                if (SJ.avisar && avisar) await avisar({ titulo: `🟢 Do seu jeito: ${m.sym || m.mint.slice(0, 6)}`, texto: `${motivo}. Simulação: US$ 1 a 2, stop -15%.`, mint: m.mint, chave: `seujeito-${m.mint}` });
                }
              }
            }
          }
        }
        if (m.fase === 'espera' && now - m.primeira < esperaMs) continue; // o sinal normal mantém a espera de 15 min
        // Simulação aberta: acompanha a saída
        if (m.fase === 'sinal' && m.sim && !m.sim.fim) {
          // 14/12: sinal de risco: a cada 3 min confere quanto o dev, as escondidas e a família seguram. Caiu 30% ou mais
          // do que seguravam no sinal: estão vendendo, avisa (uma vez) e registra no sinal
          const G = m.grupoDev;
          if (G && rpc && G.inicioPct > 0 && !G.avisado && now - G.lido >= 3 * 60000) {
            G.lido = now;
            const ag = await seguramAgora(m.mint, RPC_ROBO ? rpcRobo : rpc, G.a).catch(() => null);
            if (ag != null) {
              G.agoraPct = ag;
              if (ag <= G.inicioPct * 0.7) {
                G.avisado = now;
                const sg = j.sinais.find((x) => x.mint === m.mint && x.at === m.sim.at); if (sg) Object.assign(sg, { grupoVendeuAt: now, grupoDe: G.inicioPct, grupoPara: ag });
                log(`força: ${m.sym} - grupo do dev vendendo (${G.inicioPct}% para ${ag}%)`);
                if (P.avisar && avisar) await avisar({ titulo: `⚠️ Grupo do dev vendendo: ${m.sym || m.mint.slice(0, 6)}`, texto: `O dev, as carteiras escondidas e a família seguravam ${G.inicioPct}% no sinal e agora seguram ${ag}%. Estão saindo da moeda.`, mint: m.mint, chave: `forca-grupo-${m.mint}` }).catch(() => {});
              }
            }
          }
          // Rede reconferida a cada 10 min: apareceu compra combinada ou rede nova (ou cresceu 5 pontos), avisa uma vez
          if (P.rede?.ligado !== false && m.rede && !m.rede.avisado && now - (m.rede.at || 0) >= 10 * 60000) {
            try {
              let r2;
              if (usarAnalista()) {
                if (!m.redeRecheca) { m.redeRecheca = now; await pedirAnalista(m.mint, 'rede', 1, m.sym); throw new Error('aguardando'); }
                const r = await resultadoAnalise(m.mint, 'rede', m.redeRecheca); if (!r) throw new Error('aguardando');
                m.redeRecheca = null; r2 = r.r?.motivos ? r.r : { motivos: [] };
              } else { m.raioCache ||= {}; const d = await raioXDados(m.mint, { n: 20, cache: m.raioCache }); r2 = riscoRede(d, P); }
              const piorou = r2.motivos.length && (!m.rede.motivos?.length || r2.comumPct >= (m.rede.comumPct || 0) + 5 || r2.redePct >= (m.rede.redePct || 0) + 5);
              m.rede = { ...m.rede, ...r2, at: now };
              if (piorou) {
                m.rede.avisado = now;
                const sg = j.sinais.find((x) => x.mint === m.mint && x.at === m.sim.at); if (sg) Object.assign(sg, { redeApareceuAt: now, redeDepois: r2.motivos });
                log(`força: ${m.sym} - rede de carteiras apareceu depois do sinal (${r2.motivos.join('; ')})`);
                if (P.avisar && avisar) await avisar({ titulo: `⚠️ Rede de carteiras: ${m.sym || m.mint.slice(0, 6)}`, texto: `Depois do sinal apareceu: ${r2.motivos.join('; ')}. Pode ser distribuição combinada para despejar.`, mint: m.mint, chave: `forca-rede-${m.mint}` }).catch(() => {});
              }
            } catch (e) { if (e.message !== 'aguardando') m.rede.at = now; }
          }
          const S = m.sim; S.pico = Math.max(S.pico, p.px); const g = (p.px / S.px - 1) * 100;
          let fim = null;
          if (S.pico < S.px * (1 + P.trailAPartirPct / 100) && g <= -P.stopPct) fim = `stop de -${P.stopPct}%`;
          else if (S.pico >= S.px * (1 + P.trailAPartirPct / 100) && p.px <= S.pico * (1 - P.trailPct / 100)) fim = `stop móvel (${P.trailPct}% do topo)`;
          else if (now - S.at >= P.limiteMin * 60000) fim = `limite de ${P.limiteMin} min`;
          if (fim) { S.fim = now; S.saida = p.px; S.resultadoPct = +g.toFixed(1); S.topoPct = +((S.pico / S.px - 1) * 100).toFixed(1); S.motivo = fim; const s = j.sinais.find((x) => x.mint === m.mint && x.at === S.at); if (s) Object.assign(s, { resultadoPct: S.resultadoPct, topoPct: S.topoPct, saida: fim, fimAt: now }); log(`força (simulação): ${m.sym} fechou ${g >= 0 ? '+' : ''}${g.toFixed(0)}% (${fim}, topo +${S.topoPct}%)`); }
          mudou = true; continue;
        }
        if (idadeMin < P.esperaMin) continue; // moeda ainda nova: espera completar 15 min de vida
        // Triagem dos 15 min
        if (m.fase === 'espera') {
          const t5 = p.b5 + p.s5;
          const morta = (m.precoDela && p.px < m.precoDela * P.mortaPctDoPrecoDela / 100) ? `caiu para ${Math.round(p.px / m.precoDela * 100)}% do preço que a carteira pagou` : t5 < P.mortaMinTxnsM5 ? `parada (${t5} negociações em 5 min)` : null;
          if (morta) { m.fase = 'descartada'; m.motivo = `morta aos 15 min: ${morta}`; mudou = true; continue; }
          m.fase = 'acompanha'; m.leituras = []; mudou = true;
        }
        if (m.fase !== 'acompanha') continue;
        if (idadeMin > P.janelaMin) { m.fase = 'descartada'; m.motivo = `passou de ${P.janelaMin} min sem força`; mudou = true; j.vigia2 ||= {}; if (!j.vigia2[m.mint] && (p.b5 + p.s5) >= 5) j.vigia2[m.mint] = { mint: m.mint, sym: m.sym, desde: now, origem: 'saiu da janela do sinal', carteiras: m.carteiras, estrelas: m.estrelas, fontes: m.fontes || 0, leituras: [] }; continue; }
        m.leituras.push([now, p.px, p.mcap, p.b5, p.s5, Math.round(p.v5), Math.round(p.liq)]); m.leituras = m.leituras.slice(-30); mudou = true;
        // Força pelo fluxo
        const L = m.leituras, n = P.comprasSubindoLeituras;
        const subindo = L.length > n && L.slice(-n - 1).every((x, i, a) => i === 0 || x[3] > a[i - 1][3]);
        // 14/12 (caso BCAT): liquidez mínima e sem cair entre leituras; nada que já subiu mais de maxVezesPrecoDela vezes o
        // preço que as seguidas pagaram (a BCAT deu sinal 30x acima)
        const liqAnt = L.length > 1 ? L[L.length - 2][6] : null;
        // 14/12: na curva da pump.fun não há pool (liquidez 0 no DexScreener): a checagem de liquidez só vale com pool
        const liqOk = !(p.liq > 0) || (p.liq >= (P.minLiqUsd ?? 10000) && !(liqAnt > 0 && p.liq < liqAnt * 0.9));
        const caroDemais = m.precoDela > 0 && P.maxVezesPrecoDela > 0 && p.px > m.precoDela * P.maxVezesPrecoDela;
        const forcaOk = p.b5 + p.s5 >= P.minTxnsM5 && p.b5 > p.s5 && subindo && p.mcap >= P.minMcapUsd && liqOk && !caroDemais;
        if (!forcaOk) { if (caroDemais) m.ultimoVeto = { at: now, motivo: `já subiu ${Math.round(p.px / m.precoDela)}x o preço das seguidas` }; continue; }
        // Gráfico de 1 min
        const v = await velas1m(m.mint, nasc, p.pair);
        const prob = problemasGrafico(v, P);
        if (prob.length) { m.ultimoVeto = { at: now, motivo: prob.join('; ') }; continue; }
        // Dev (uma vez por moeda)
        if (!m.dev) {
          if (usarAnalista()) { const r = await resultadoAnalise(m.mint, 'dev', m.devPedido || Infinity); if (!r) { if (!m.devPedido) { m.devPedido = now; mudou = true; await pedirAnalista(m.mint, 'dev', 2, m.sym); } continue; } m.dev = r.r; }
          else m.dev = await olharDev(m.mint, P, rpc);
        }
        if (m.dev && await bloqueadaForca(m.mint, m.sym, m.dev, 'Do seu jeito / Potencial', log)) { m.fase = 'descartada'; m.motivo = 'lista negra de devs'; if (m.dsj && !m.dsj.fim) m.dsj = { ...m.dsj, pulado: now, motivo: 'lista negra de devs' }; mudou = true; continue; }
        // 14/12: o dev não barra mais (vira risco ou alto risco)
        // 14/12 (Kerah: "moeda que já passou pela curva e está com liquidez destravada nem precisa notificar, não vou entrar"):
        // com pool e liquidez travada/queimada abaixo de lpTravadaMinPct, sai sem aviso
        if (p.liq > 0 && m.dev.lpTravadaPct != null && m.dev.lpTravadaPct < (P.lpTravadaMinPct ?? 90)) { m.fase = 'descartada'; m.motivo = `liquidez destravada (${Math.round(m.dev.lpTravadaPct)}% travada)`; mudou = true; continue; }
        // Rede de carteiras (uma vez por moeda, antes do sinal)
        if (!m.rede && P.rede?.ligado !== false) {
          if (usarAnalista()) { const r = await resultadoAnalise(m.mint, 'rede', m.redePedido || Infinity); if (!r) { if (!m.redePedido) { m.redePedido = now; await pedirAnalista(m.mint, 'rede', 2, m.sym); } continue; } m.rede = { ...(r.r || { motivos: [] }), at: now }; }
          else {
            try { m.raioCache ||= {}; const d = await raioXDados(m.mint, { n: 20, cache: m.raioCache }); m.rede = riscoRede(d, P); }
            catch (e) { m.rede = { motivos: [], erro: e.message }; }
            m.rede.at = now;
          }
        }
        // SINAL
        m.fase = 'sinal';
        const motivo = `${p.b5} compras x ${p.s5} vendas em 5 min, compras voltando, market cap US$ ${(p.mcap / 1000).toFixed(1)}k, liquidez US$ ${(p.liq / 1000).toFixed(0)}k, ${Math.round(idadeMin)} min de vida; corrigiu e segurou acima do Fibo 61,8%${m.precoDela ? `, ${(p.px / m.precoDela).toFixed(1)}x o preço das seguidas` : ''}`;
        m.sim = { at: now, px: p.px, pico: p.px };
        const alto = m.dev.alto?.length ? m.dev.alto : null;
        const riscos = [...(m.dev.alto || []), ...(m.dev.risco || []), ...(m.rede?.motivos || [])];
        const risco = riscos.length ? riscos : null;
        if ((m.dev.risco || m.dev.alto?.length) && m.dev.rede) m.grupoDev = { a: m.dev.rede, inicioPct: await seguramAgora(m.mint, RPC_ROBO ? rpcRobo : rpc, m.dev.rede).catch(() => null), lido: now, avisado: false };
        const sinal = { risco, riscoAlto: !!alto, rede: m.rede ? { comumPct: m.rede.comumPct, redePct: m.rede.redePct, insidersPct: m.rede.insidersPct, erro: m.rede.erro } : null, at: now, mint: m.mint, sym: m.sym, idadeMin: Math.round(idadeMin), mcap: Math.round(p.mcap), b5: p.b5, s5: p.s5, v5: Math.round(p.v5), carteiras: m.carteiras.length, estrelas: m.estrelas, fontes: m.fontes || 0, dev: m.dev.motivos.join('; '), px: p.px, precoDelaPct: m.precoDela ? Math.round((p.px / m.precoDela - 1) * 100) : null };
        j.sinais = [...j.sinais, sinal].slice(-500);
        log(`FORÇA: ${m.sym} (${motivo}; ${m.carteiras.length} seguidas, ${m.fontes || 0} 🎯, ${m.estrelas} ⭐; ${m.dev.motivos.join('; ')})`);
        // 13/12 (pedido da Kerah): o sinal já pede a análise de segurança do Faro (o mesmo botão Analisar do painel).
        // Análise pedida passa na frente da fila (rugQueue em run.mjs) e o resultado chega no aviso 🕵️ Análise de...
        try { await pedirAnalise(m.mint, m.sym || ''); m.analisePedida = now; } catch (e) { log(`força: não consegui pedir a análise de ${m.sym}: ${e.message}`); }
        if (P.avisar && avisar) await avisar({ titulo: `${alto ? '🚨 Potencial ALTO RISCO' : risco ? '⚠️ Potencial com RISCO' : 'Moeda com potencial'}: ${m.sym || m.mint.slice(0, 6)}`, texto: `${alto ? `ALTO RISCO (só valor pequeno, ciente de que pode perder): ${alto.join('; ')}. ` : ''}${risco && risco.some((x) => !(alto || []).includes(x)) ? `RISCO: ${risco.filter((x) => !(alto || []).includes(x)).join('; ')}. ` : ''}${risco ? 'O grupo do dev está sendo acompanhado. ' : ''}${motivo}. ${m.carteiras.length} seguida(s) compraram${m.fontes ? `, ${m.fontes} 🎯` : ''}${m.estrelas ? `, ${m.estrelas} ⭐` : ''}. ${m.dev.motivos.join('; ')}. Análise de segurança do Faro já pedida (prioridade na fila). Só sinal: o robô acompanha na simulação.`, mint: m.mint, chave: `forca-${m.mint}` }).catch(() => {});
      }
    }
  }
  // 14/12: teste único da análise do dev pela blockchain nas moedas de forca.devRede.testar (os 8 sinais de 13/12)
  const T = P.devRede?.testar || [];
  // refaz se a última tentativa teve erro (até 3 vezes)
  if (rpc && T.length && (j.testeDev?.chave !== T.join(',') || ((j.testeDev?.res || []).some((x) => x.erro) && (j.testeDev?.tentativas || 1) < 3 && now - (j.testeDev?.at || 0) > 10 * 60000))) {
    const res = [];
    for (const mint of T.slice(0, 12)) { try { const a = await analisarDev(mint, RPC_ROBO ? rpcRobo : rpc, P.devRede || {}); res.push({ mint, ok: a.ok, resumo: a.resumo, motivos: a.motivos, dev: a.dev, compraInicialPct: a.compraInicialPct, agoraPct: a.agoraPct, vendeuPct: a.vendeuPct, escondidoPct: a.escondidoPct, familiaPct: a.familiaPct, destinos: a.destinos, abastecidas: a.abastecidas, txLidas: a.txLidas }); } catch (e) { res.push({ mint, erro: e.message }); } }
    j.testeDev = { chave: T.join(','), at: now, res, tentativas: j.testeDev?.chave === T.join(',') ? (j.testeDev.tentativas || 1) + 1 : 1 }; mudou = true;
    log(`força: teste do dev pela blockchain em ${res.length} moedas: ${res.map((x) => `${x.mint.slice(0, 4)} ${x.erro ? 'erro' : x.ok ? 'ok' : 'reprovado'}`).join(', ')}`);
  }
  // 2b. 14/12 (pedido da Kerah, caso NostrFace): SEGUNDA PERNA. Moeda que nasceu, deu pico, corrigiu fundo (queda do topo
  // >= quedaMinPct%), não morreu e ficou de lado (base de pelo menos baseMin min, sem fundo novo e negociando sempre), e
  // aí o volume de compra acorda e o preço rompe o topo da base em duas leituras seguidas: sinal "🔁 Segunda perna".
  // Vigia até 24 h as moedas que saíram da janela do sinal normal e as que ela mandar (forca.segunda.extras). Só simulação
  try { if (await rodadaSegunda({ j, P, now, log, avisar, rpc })) mudou = true; } catch (e) { log(`segunda perna: erro ${e.message}`); }

  // 3. Limpeza: moedas descartadas ou fechadas há mais de 6 h saem do arquivo (os sinais ficam na lista)
  for (const [k, m] of Object.entries(j.moedas)) {
    const fim = m.fase === 'descartada' ? m.primeira : m.sim?.fim;
    if ((m.fase === 'descartada' || m.sim?.fim) && now - (fim || now) > 6 * 3600000) { delete j.moedas[k]; mudou = true; }
    else if (m.fase === 'espera' && now - m.primeira > 6 * 3600000) { delete j.moedas[k]; mudou = true; }
  }
  j.at = now;
  if (mudou) await gravar(j);
}

// Para o arquivo da simulação: sinais com resultado e contagem das fases
export async function resumoForca() {
  const j = await ler();
  const fases = {}; const motivos = {};
  for (const m of Object.values(j.moedas || {})) { fases[m.fase] = (fases[m.fase] || 0) + 1; if (m.fase === 'descartada') { const k = String(m.motivo || '').split(':')[0]; motivos[k] = (motivos[k] || 0) + 1; } }
  return { at: j.at || null, fases, descartes: motivos, sinais: (j.sinais || []).slice(-300), testeDev: j.testeDev || null, sombra: { ...resumoSombra(j.sombra), lista: (j.sombra || []).slice(-800).map(({ pico, ult, ...x }) => x) }, vigia2: Object.values(j.vigia2 || {}).map((v) => ({ mint: v.mint, sym: v.sym, desde: v.desde, origem: v.origem, estado: v.estado || null, sim: v.sim || null })) };
}
