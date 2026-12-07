// 06/12 21:45 (pedido da Kerah): golpes das compras automáticas viram lista negra, e a lista negra é conferida antes
// de entrar e nas moedas do Radar de carteiras.
// - registrarGolpesAuto: compra automática que saiu por golpe, despejo ou perigo nos donos (conservador): o dev
//   (criador na pump.fun) e os maiores vendedores durante a operação entram na lista negra (lista-negra.json, a mesma
//   que o raio-x e o Radar já usam). As carteiras seguidas e a nossa ficam de fora
// - devNaListaNegra: antes de comprar, o dev da moeda está na lista negra?
// - fotoEntrada: registro (não filtra nada) de liquidez, donos e dev no momento da entrada, para achar padrão de golpe
// - marcarSeguidas: moedas do Radar de carteiras com dev na lista negra ficam marcadas (o painel esconde)
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { getJson, getTrades, getOwnRugReport, getRugReport } from './api.mjs';
import { lerGolpistas, registrarGolpistas, lerSeguidas } from './manual.mjs';

const DIR = process.env.FARO_PUSH_DIR || '/var/lib/faro';
const ARQ_REG = path.join(DIR, 'golpes-auto.json');
const ARQ_AUTO = path.join(DIR, 'seguir-auto.json');
const MEM_VIGIA = '/tmp/faro-vigia.json';

const _criador = new Map();
// Criador da moeda: pump.fun e, se ela não responder (no servidor ela às vezes recusa), o RugCheck. null = não deu
export async function criadorDe(mint, { rug = true } = {}) {
  if (_criador.has(mint)) return _criador.get(mint);
  let c = null;
  try { const j = await getJson(`https://frontend-api-v3.pump.fun/coins/${mint}`, { timeoutMs: 3000, retries: 0 }); c = j?.creator || null; } catch { /* fora do ar */ }
  if (!c && rug) { try { c = (await getRugReport(mint))?.creator || null; } catch { /* RugCheck fora */ } }
  if (c) _criador.set(mint, c);
  return c;
}
const nomeGolpe = (x) => [...new Set((x?.moedas || []).map((m) => m.sym).filter(Boolean))].slice(0, 3).join(', ') || 'outra moeda';

// Antes de comprar: dev na lista negra? Devolve o motivo, ou null
export async function devNaListaNegra(mint, golpistas = null) {
  const lista = golpistas || (await lerGolpistas().catch(() => ({})));
  if (!Object.keys(lista).length) return null;
  const c = await criadorDe(mint);
  if (c && lista[c] && !(lista[c].moedas || []).some((m) => m.mint === mint)) return `dev já fez golpe antes (${nomeGolpe(lista[c])}): está na lista negra`;
  return null;
}

// Foto da moeda na entrada (só registro). info: { pair, dexId, liq, mcap }
export async function fotoEntrada(mint, info = {}, golpistas = null) {
  const out = { at: Date.now(), liq: info.liq ?? null, mcap: info.mcap ?? null, liqPctMcap: info.liq && info.mcap ? +((info.liq / info.mcap) * 100).toFixed(1) : null };
  try {
    const rep = await getOwnRugReport(mint, { pairAddress: info.pair || null, dexId: info.dexId || null });
    const lista = golpistas || (await lerGolpistas().catch(() => ({})));
    // Na curva da pump.fun o maior "dono" é a própria curva: fica de fora da soma dos donos
    const hs = (rep.topHolders || []).filter((h) => h.owner && h.owner !== info.pair);
    const semCurva = /pump$/.test(mint) && hs.length && hs[0].pct >= 15 ? hs.slice(1) : hs;
    out.criador = rep.creator || null;
    out.top1Pct = semCurva[0] ? +semCurva[0].pct.toFixed(1) : null;
    out.top10Pct = +semCurva.slice(0, 10).reduce((a, h) => a + h.pct, 0).toFixed(1);
    out.devPct = rep.creator ? +semCurva.filter((h) => h.owner === rep.creator).reduce((a, h) => a + h.pct, 0).toFixed(2) : null;
    out.donosListaNegra = semCurva.filter((h) => lista[h.owner]).length;
    out.devListaNegra = !!(rep.creator && lista[rep.creator]);
    out.mintAuthority = !!rep.mintAuthority; out.freezeAuthority = !!rep.freezeAuthority;
  } catch (e) { out.erro = e.message; }
  return out;
}

async function lerJson(arq, padrao) { try { return JSON.parse(await readFile(arq, 'utf8')); } catch { return padrao; } }
async function gravarReg(j) { await mkdir(DIR, { recursive: true }); const tmp = ARQ_REG + '.tmp'; await writeFile(tmp, JSON.stringify(j)); await rename(tmp, ARQ_REG); }

// Por que essa compra automática conta como golpe (ou null)
export function motivoGolpe(c, v) {
  if (!c?.ok || !v?.ok || !(v.at >= c.at)) return null;
  const why = String(v.why || '');
  if (v.kind === 'golpe') return 'golpe';
  if (/despejo/i.test(why)) return 'despejo';
  if (/perigo nos donos/i.test(why)) return 'perigo nos donos';
  // 06/12 22:02 (Kerah): perfil conservador. Queda grande sozinha (moeda que só morreu) NÃO entra na lista negra
  return null;
}

// Maiores vendedores da moeda entre de e ate (GeckoTerminal guarda as ~300 últimas negociações)
export function maioresVendedores(trades, de, ate, fora = new Set()) {
  const por = new Map();
  for (const t of trades || []) {
    if (t.kind !== 'sell' || !t.from || fora.has(t.from) || t.at < de || t.at > ate) continue;
    por.set(t.from, (por.get(t.from) || 0) + (t.usd || 0));
  }
  const tot = [...por.values()].reduce((a, b) => a + b, 0);
  return [...por.entries()].filter(([, usd]) => usd >= 30 && usd >= tot * 0.1).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([endereco, usd]) => ({ endereco, usd: Math.round(usd) }));
}

// Uma rodada: até max golpes novos das compras automáticas entram na lista negra
export async function registrarGolpesAuto({ cfg, log = console.log, max = 3 } = {}) {
  const auto = await lerJson(ARQ_AUTO, { compras: [] }), mem = await lerJson(MEM_VIGIA, {}), reg = await lerJson(ARQ_REG, { feitos: {} });
  reg.feitos = reg.feitos || {};
  const seguidas = await lerSeguidas(cfg?.seguir?.carteiras || []).catch(() => cfg?.seguir?.carteiras || []);
  const fora = new Set([...(seguidas || []).map((w) => w.endereco), (process.env.FARO_WALLET || '').trim()].filter(Boolean));
  let n = 0;
  for (const c of auto.compras || []) {
    if (n >= max) break;
    if (reg.feitos[c.mint] && (reg.feitos[c.mint].dev || reg.feitos[c.mint].tentouDev)) continue;
    const repetindo = !!reg.feitos[c.mint];
    const v = mem.sold?.[c.mint], motivo = motivoGolpe(c, v);
    if (!motivo) continue;
    n++;
    const novos = [];
    const dev = await criadorDe(c.mint);
    if (dev && !fora.has(dev)) novos.push({ endereco: dev, papel: 'dev', mint: c.mint, sym: c.symbol });
    let vend = [];
    try {
      const d = await getJson(`https://api.dexscreener.com/tokens/v1/solana/${c.mint}`, { timeoutMs: 8000, retries: 0 });
      const pair = (d || []).sort((a, b) => (b?.liquidity?.usd || 0) - (a?.liquidity?.usd || 0))[0]?.pairAddress;
      if (pair) vend = maioresVendedores(await getTrades(pair), c.at - 60000, v.at + 5 * 60000, new Set([...fora, dev].filter(Boolean)));
    } catch { /* sem as negociações: entra só o dev */ }
    for (const x of vend) novos.push({ endereco: x.endereco, papel: 'despejo', mint: c.mint, sym: c.symbol });
    let entrou = 0;
    try { entrou = await registrarGolpistas(novos); } catch (e) { log(`Lista negra (compra auto): falhou para ${c.symbol}: ${e.message}`); continue; }
    reg.feitos[c.mint] = { at: Date.now(), motivo, dev: dev || null, vendedores: repetindo ? reg.feitos[c.mint].vendedores : vend, tentouDev: repetindo };
    log(`LISTA NEGRA (compra auto): ${c.symbol} (${motivo}). ${entrou} ${entrou === 1 ? 'carteira entrou' : 'carteiras entraram'} (${dev ? 'dev' : 'dev não encontrado'}${vend.length ? ` + ${vend.length} maiores vendedores` : ''})`);
  }
  if (n) await gravarReg(reg);
  return n;
}

// Radar de carteiras: moedas com dev na lista negra ficam marcadas (t.listaNegra). Até max consultas por rodada
export async function marcarSeguidas(tokens, golpistas, { log = console.log, max = 20 } = {}) {
  if (!golpistas || !Object.keys(golpistas).length) return 0;
  let n = 0, marcadas = 0;
  for (const t of Object.values(tokens || {})) {
    if (!(t.seguidaEv || []).length || t.held) continue;
    if (t.criador === undefined) { if (n >= max) continue; n++; t.criador = (await criadorDe(t.mint, { rug: n <= 5 })) || null; if (!t.criador && n > 5) delete t.criador; }
    const x = t.criador && golpistas[t.criador];
    const msg = x && !(x.moedas || []).some((m) => m.mint === t.mint) ? `Dev já fez golpe antes (${nomeGolpe(x)})` : null;
    if (msg && !t.listaNegra) { marcadas++; log(`LISTA NEGRA: ${t.symbol || t.mint.slice(0, 6)} (das carteiras seguidas) escondida do Radar de carteiras: ${msg}`); }
    if (msg) t.listaNegra = msg; else delete t.listaNegra;
  }
  return marcadas;
}
