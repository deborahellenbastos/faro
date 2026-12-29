// 24/12 (Kerah: "quero solução para aumentar bastante esse número de 💎"): BUSCA AUTOMÁTICA DE CARTEIRAS. De hora em hora, sem
// ela pedir, mede carteiras novas com os critérios dela e com a cópia no passado (scanner/passado.mjs). De onde elas vêm:
//  semente  = as que apareceram nas análises (config buscaCarteiras.carteiras)
//  antiga   = "Candidata" e "Observar" da análise diária, dadas pela regra velha
//  repetida = lucrou em 2 ou mais moedas guardadas (vencedoras.json)
//  viva     = lucrou numa moeda de 3 a 60 dias que subiu e continua negociando (fora do lançamento, dá tempo de copiar)
//  sim      = lucrou numa moeda da Simulação que subiu mais de 1.000% desde o nascimento e continua viva (ideia da Kerah, 24/12)
//  ranking  = ranking de 30 dias do Solana Tracker (conta grátis dela, 24/12), já filtrado por dias ativos, moedas e giro
// Quem passa em TUDO entra nas seguidas como 🧪, no máximo segueDia por dia. Não compra nada: o dinheiro segue só nas 💎.
// Gasto no Dexploit: porDia chamadas, sempre guardando a parte da análise diária e do Achar carteiras até o fim do mês
import { readFileSync, readdirSync, writeFileSync, renameSync, mkdirSync, rmSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { C, TIRO, porMoeda, soTiro } from './criterio.mjs';
import { REGRA, SALDO_MIN, clienteDx, lerCarteira, lixoEm, vereditoAchar } from './achar.mjs';
import { lerVencedoras, funil } from './vencedoras.mjs';
const EU = fileURLToPath(import.meta.url), DIA = 86400000; // estado em busca-carteiras.json (busca.json já é da busca do painel, manual.mjs)
export const grupo = (m) => (/^copiar as últimas/.test(m || '') ? 'copiar daria prejuízo' : String(m || '').split(/[:(]/)[0].trim().slice(0, 60)); // junta os motivos iguais
// 24/12 02:10 (Kerah: "pode aumentar o número de consultas"): eram 100 por dia, 8 por hora e 500 de reserva. Quem segura é folga()
export const B = { stMes: 2300, stPassada: 60, porDia: 300, porPassada: 15, segueDia: 3, moedasDia: 4, simDia: 20, simAlta: 1000, rankMin: 60, rankGiro: 30, porMoeda: 6, reserva: 250, diaria: 150, valeDias: 14, naoDias: 30, guarda: 60 };
const DIR = () => process.env.FARO_ESTADO || process.env.FARO_PUSH_DIR || '/var/lib/faro';
const SAIDA = () => process.env.FARO_BUSCA || path.join(path.dirname(EU), '..', 'docs', 'busca.json');
const ler = (a, v) => { try { return JSON.parse(readFileSync(a, 'utf8')); } catch { return v; } };
const gravar = (a, j) => { mkdirSync(path.dirname(a), { recursive: true }); const t = `${a}.${process.pid}.tmp`; writeFileSync(t, JSON.stringify(j)); renameSync(t, a); };
const diaBr = (t) => new Date(t - 3 * 3600000).toISOString().slice(0, 10), END = /[1-9A-HJ-NP-Za-km-z]{32,44}/;

// Quanto a busca ainda pode gastar hoje sem faltar para o resto do mês
export function folga(saldo, usadas, agora, cfg = B) {
  if (saldo == null) return Math.max(0, cfg.porDia - usadas);
  const d = new Date(agora - 3 * 3600000), dias = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate() - d.getUTCDate();
  return Math.max(0, Math.min(cfg.porDia - usadas, saldo - SALDO_MIN - cfg.reserva - cfg.diaria * dias));
}
// Quem medir primeiro. E.vistas guarda quem já foi medida: "não copiar" volta depois de 30 dias, o resto depois de 14
export function montarFila({ E, venc, sementes = [], historico = [], fora = new Set(), agora, cfg = B }) {
  // 28/12: quem está em "observar" e foi medida antes da conta do dobrar é lida de novo, na frente das outras
  const semDobra = new Set((E.linhas || []).filter((l) => l.hist?.passado && l.hist.dobra === undefined).map((l) => l.carteira));
  // 28/12 (Kerah: "não tem nenhuma pra resgatar?"): as recusadas só porque o lucro veio de uma moeda são lidas de novo, uma vez (r = já relida)
  const resgate = Object.entries(E.vistas || {}).filter(([, x]) => x.v === 'nao' && x.m === TIRO && !x.r).map(([w]) => w), relerR = new Set(resgate);
  const visto = (w) => { if (semDobra.has(w) || relerR.has(w)) return false; const x = E.vistas?.[w]; return x && agora - x.at < (x.v === 'nao' ? cfg.naoDias : cfg.valeDias) * DIA; }, H = {}; for (const x of historico) H[x.carteira] = x.veredito || '';
  const F = new Map(), por = (w, de, onde) => { if (w && !fora.has(w) && !visto(w) && !F.has(w)) F.set(w, { w, de, onde }); };
  for (const w of sementes) por(w, 'semente');
  for (const l of E.linhas || []) if (semDobra.has(l.carteira)) por(l.carteira, l.de, l.onde);
  for (const w of resgate) por(w, 'resgate');
  for (const x of [...historico].reverse()) if (/^(Candidata|Observar)/.test(H[x.carteira])) por(x.carteira, 'antiga');
  const ruim = (w) => /^(Sniper|Robô|Perde|Sorte)/.test(H[w] || ''), nome = (m) => venc.moedas?.[m]?.nome || m.slice(0, 4), T = Object.entries(venc.c || {}).filter(([w]) => !ruim(w)).map(([w, m]) => ({ w, m: Object.entries(m).sort((a, b) => a[1][0] - b[1][0]) }));
  const rep = T.filter((x) => x.m.length >= 2).sort((a, b) => b.m.length - a.m.length || b.m.reduce((s, y) => s + y[1][1], 0) - a.m.reduce((s, y) => s + y[1][1], 0)).map((x) => ({ w: x.w, de: 'repetida', onde: x.m.slice(0, 4).map(([k]) => nome(k)) }));
  const viv = [], cont = {}; for (const x of T.filter((y) => y.m.length === 1 && E.moedas?.[y.m[0][0]]?.viva).sort((a, b) => a.m[0][1][0] - b.m[0][1][0])) { const k = x.m[0][0]; if ((cont[k] = (cont[k] || 0) + 1) <= cfg.porMoeda) viv.push({ w: x.w, de: E.moedas[k].sim ? 'sim' : 'viva', onde: [nome(k)] }); }
  const rank = Object.entries(E.rank?.cand || {}).filter(([w]) => !ruim(w)).sort((a, b) => a[1].ordem - b[1].ordem).map(([w, x]) => ({ w, de: 'ranking', onde: [`${x.dias} dias ativos em 30`] }));
  for (let i = 0; i < Math.max(rep.length, viv.length, rank.length); i++) for (const x of [rep[i], viv[i], rank[i]]) if (x) por(x.w, x.de, x.onde); // uma de cada vez
  return [...F.values()];
}
// 1 chamada para tirar quem gira ou vende rápido demais, antes de gastar o histórico inteiro. null = segue para a medida completa
export function triar(tr, agora) {
  if (!tr.length) return 'sem negociações para ler';
  if (agora - Math.max(...tr.map((t) => t.timestamp)) > 7 * DIA) return 'parada há mais de 7 dias';
  const dias = new Set(tr.map((t) => diaBr(t.timestamp))).size, giro = tr.length / dias; if (tr.length >= 60 && giro > C.giroRobo) return `gira demais: ${Math.round(giro)} operações por dia`;
  const h = porMoeda(tr).filter((m) => m.primeiraVenda >= m.c[0]).map((m) => (m.primeiraVenda - m.c[0]) / 60000).sort((a, b) => a - b); if (h.length >= 5 && h[Math.floor(h.length / 2)] < C.holdMin) return `rápida demais: segura ${h[Math.floor(h.length / 2)] < 1 ? 'menos de 1 min' : `${Math.round(h[Math.floor(h.length / 2)])} min`}`;
  return null;
}
// Moedas de 3 a 60 dias, em alta no dia e ainda vivas. pools: resposta do GeckoTerminal (2 pedidos por dia)
export function escolherVivas(pools, E, agora, max = B.moedasDia) {
  const v = new Set(), n = (x) => Number(x) || 0;
  return pools.map((p) => { const a = p.attributes || {}; return { mint: String(p.relationships?.base_token?.data?.id || '').replace(/^solana_/, ''), nome: String(a.name || '').split(' / ')[0], idade: (agora - (Date.parse(a.pool_created_at) || agora)) / DIA, liq: n(a.reserve_in_usd), vol: n(a.volume_usd?.h24), mcap: n(a.market_cap_usd) || n(a.fdv_usd), h24: n(a.price_change_percentage?.h24) }; })
    .filter((m) => END.test(m.mint) && !/^(So1111|EPjFWdd5|Es9vMFrz)/.test(m.mint) && m.idade >= 3 && m.idade <= 60 && m.liq >= 30000 && m.vol >= 100000 && m.mcap >= 200000 && m.h24 > -30 && !E.moedas?.[m.mint] && !v.has(m.mint) && v.add(m.mint))
    .sort((a, b) => b.vol - a.vol).slice(0, max);
}
// Ranking do Solana Tracker: 3 listas, uma página de cada por dia (no máximo 3 das 2.500 consultas do mês), e só quando sobram
// menos de rankMin para medir. O marcador guarda a página de cada lista: no dia seguinte continua de onde parou
const RANK = 'days=30&minDays=8&minTrades=20&minClosedTokens=10&maxSingleTokenPct=50&minWinRate=35&minRoi=10&minInvested=100&excludeArbitrage=true&limit=100';
export const LISTAS = [['roi', 'desc'], ['trades', 'asc'], ['realized', 'desc']]; // melhor retorno, quem gira menos, maior lucro
export function lerRanking(traders, cfg = B) {
  const n = (x) => (x == null || !Number.isFinite(+x) ? null : +x);
  return (traders || []).map((t) => { const i = t.identity || {}, dias = n(t.period?.tradingDays) || 0, ops = n(t.counts?.trades); return { w: t.wallet, dias, giro: ops && dias ? +(ops / dias).toFixed(1) : null, lucro: n(t.period?.realized), robo: !!(i.bot || i.pool || i.developer || i.hacker || i.exchange || i.spamDusting) }; })
    .filter((x) => END.test(x.w || '') && !x.robo && x.dias >= 8 && !(x.giro > cfg.rankGiro) && x.lucro > 0);
}
export async function puxarRanking(E, buscar, agora, log = () => {}, cfg = B) {
  const R = (E.rank ||= { cur: {}, cand: {} }); let novas = 0, lidas = 0, ok = 0;
  for (const [s, dir] of LISTAS) {
    const c = R.cur[s]; let j; try { j = await buscar(`/v2/pnl/leaderboard/top?${RANK}&sort=${s}&direction=${dir}${c ? `&cursor=${encodeURIComponent(c)}` : ''}`); } catch (e) { log(`ranking (${s}): ${e.message}`); if (c && /HTTP 400/.test(e.message)) delete R.cur[s]; if (/HTTP (401|402|403|429)/.test(e.message)) break; continue; }
    ok++; lidas += j?.traders?.length || 0; R.cur[s] = j?.pagination?.hasMore ? j.pagination.nextCursor : null;
    for (const x of lerRanking(j?.traders, cfg)) if (!R.cand[x.w] && !E.vistas?.[x.w]) { R.cand[x.w] = { at: agora, dias: x.dias, ordem: (R.n = (R.n || 0) + 1) }; novas++; }
  }
  if (ok) R.ult = { at: agora, lidas, novas }; return ok ? R.ult : null;
}
// Moedas do arquivo da Simulação (21 dias) que subiram simAlta% ou mais desde o nascimento e não morreram enquanto eram seguidas
export function subiramNaSim(dirArq, E, agora, cfg = B) {
  const out = new Map(); let nomes = []; try { nomes = readdirSync(dirArq).filter((f) => /^\d{4}-\d\d-\d\d\.jsonl\.gz$/.test(f) && Date.parse(`${f.slice(0, 10)}T00:00:00Z`) > agora - 22 * DIA); } catch { return []; }
  for (const f of nomes) { let t; try { t = gunzipSync(readFileSync(path.join(dirArq, f))).toString('utf8'); } catch { continue; }
    for (const l of t.split('\n')) { if (!l.includes('"topoPctNasc"')) continue; let m; try { m = JSON.parse(l); } catch { continue; } const v = m.vida; if (v?.topoPctNasc >= cfg.simAlta && !v.morteAt && v.nascPx > 0 && END.test(m.mint) && !E.moedas?.[m.mint]) out.set(m.mint, { mint: m.mint, nome: m.symbol || m.mint.slice(0, 4), nascPx: v.nascPx, alta: v.topoPctNasc }); } }
  return [...out.values()];
}
// Continua viva hoje: ainda vale 3 vezes o nascimento ou mais, com liquidez de US$ 10 mil e US$ 5 mil negociados em 24 h
export async function aindaVivas(L, precos) {
  const P = L.length ? await precos(L.map((m) => m.mint)) : {};
  return L.map((m) => ({ ...m, ...(P[m.mint] || {}) })).filter((m) => m.px >= m.nascPx * 3 && m.liq >= 10000 && m.vol >= 5000).sort((a, b) => b.mcap - a.mcap);
}
async function precosAgora(mints) {
  const P = {}; let ok = 0;
  for (let i = 0; i < mints.length; i += 30) { const r = await fetch(`https://api.dexscreener.com/tokens/v1/solana/${mints.slice(i, i + 30).join(',')}`, { signal: AbortSignal.timeout(12000) }).catch(() => null); if (!r?.ok) continue; ok++;
    for (const p of (await r.json().catch(() => null)) || []) { const m = p.baseToken?.address, liq = Number(p.liquidity?.usd) || 0, vol = Number(p.volume?.h24) || 0; if (!m) continue; if (P[m]?.liq >= liq) { P[m].vol += vol; continue; } P[m] = { px: Number(p.priceUsd) || 0, liq, vol: vol + (P[m]?.vol || 0), mcap: Number(p.marketCap || p.fdv) || 0 }; } }
  if (mints.length && !ok) throw new Error('DexScreener não respondeu'); return P;
}
// 27/12 (Kerah: "importante é lucrar"): quem quase passa não fica parada em "observar". Entra no teste 🧪 (só simulação) se copiar o
// passado dela deu lucro de verdade: 15 moedas ou mais, +10% por moeda já com custos e lucro nas duas metades do período
export function quase(l) {
  const c = l?.hist?.crit, p = l?.hist?.passado, x = l?.hist?.lixo; if (l?.veredito?.v !== 'obs' || !c || !p) return false;
  return p.n >= 15 && p.media >= 10 && p.m1 > 0 && p.m2 > 0 && c.usdDia >= C.usdDiaMin && c.giro <= C.giroMax && c.holdMin >= C.holdMin && x?.n >= C.lixoMinN && x.pct <= C.lixoMax;
}
// 28/12 (Kerah: "opera todos os dias, compra pouquíssimo lixo e lucra nas operações, independente da porcentagem"): dois perfis que
// entram em teste mesmo rendendo pouco por dia. O valor por dia depende do dinheiro DELA; quem copia com US$ 5 olha o ganho por moeda
//  limpa = ativa em 9+ dos 14 dias, até 15% de lixo, ganhou em 60%+ das que vendeu e não esconde prejuízo sem vender
//  dobra = copiando com 15 s de atraso, 40%+ das moedas chegaram a +100% (empata perto de 27%)
export const L = { diasMin: 9, lixoMax: 15, acerto: 0.6, dobraN: 15, dobraPct: 40 };
export function perfil(l) {
  const h = l?.hist, c = h?.crit, x = h?.lixo, d = h?.dobra; if (!c || l.veredito?.v === 'nao' || !(c.giro <= C.giroMax && c.holdMin >= C.holdMin)) return null;
  if (c.dias >= L.diasMin && x?.n >= C.lixoMinN && x.pct <= L.lixoMax && c.vendidas >= C.moedasMin && c.ganhou / c.vendidas >= L.acerto && c.usdDia > 0 && c.gestao?.media > 0 && (!(c.pesoMelhor >= C.tiroUnico) || c.gestao.semMelhor > 0) && c.nuncaVendeu <= (c.vendidas + c.nuncaVendeu) * 0.2) return 'limpa';
  return d?.n >= L.dobraN && d.pct >= L.dobraPct && d.media > 0 && x?.pct <= C.lixoMax ? 'dobra' : null;
}
// Quem foi recusada SÓ porque o lucro veio de uma moeda volta para "observar" se couber num dos dois perfis: em "dobra" o ganho por
// moeda é limitado a +100%, então uma moeda sozinha não sustenta a conta; em "limpa" ela precisa dar lucro também sem a melhor moeda
export function julgar(l) {
  const v = vereditoAchar(l.hist); if (v.v !== 'nao' || !soTiro(v.motivos)) return v;
  return perfil({ ...l, veredito: { v: 'obs' } }) ? { v: 'obs', motivos: ['o lucro dela veio de uma moeda só, mas copiando o ganho se repete em outras'] } : v;
}
// 28/12 (Kerah: "essa análise tá muito lenta"): lê o histórico das carteiras no Solana Tracker, com a conta dela (2.500 consultas por
// mês no plano grátis). Uma consulta traz até 500 negociações, contra 1 a 4 no Dexploit. Devolve no formato do Dexploit, para a
// medida ser a mesma. Compra repartida em vários pares na mesma transação vira uma só; SOL e dólar não contam como moeda
const MOEDA_BASE = new Set(['So11111111111111111111111111111111111111112', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB']);
export function comoDexploit(st, agora) {
  const M = {}, ler1 = async (w, cur) => {
    const j = await st(`/v2/wallet/${w}/trades?limit=500&fields=basic&time_from=${Math.floor((agora - 14 * DIA) / 1000)}${cur ? `&cursor=${encodeURIComponent(cur)}` : ''}`); if (!Array.isArray(j?.trades)) throw new Error('resposta estranha do Solana Tracker');
    const G = new Map(); let usd = 0;
    for (const t of j.trades) {
      if (!t.token || MOEDA_BASE.has(t.token)) continue; if (!/^(buy|sell)$/.test(t.type) || !(t.time > 1e12) || !Number.isFinite(+t.amount) || !Number.isFinite(+t.volumeSol)) throw new Error('formato diferente no Solana Tracker');
      const k = `${t.tx || `${t.slot}:${t.txIndex}`}:${t.token}:${t.type}`, x = G.get(k) || { signature: k, mint: t.token, is_buy: t.type === 'buy', sol_amount: 0, token_amount: 0, timestamp: +t.time };
      x.sol_amount += +t.volumeSol; x.token_amount += +t.amount; usd += (x.is_buy ? -1 : 1) * (+t.volumeUsd || 0); G.set(k, x);
    }
    return { trades: [...G.values()].sort((a, b) => b.timestamp - a.timestamp), next_before: j.hasNextPage ? j.nextCursor : null, usd };
  };
  return async (rota) => {
    const w = /^\/wallets\/([^/]+)\//.exec(rota)?.[1], cur = /[?&]before=(.+)$/.exec(rota)?.[1]; if (!w) throw new Error(`rota sem tradução: ${rota}`);
    if (cur) return ler1(w, cur); const j = await (M[w] ||= ler1(w)); return /\/pnl\/basic/.test(rota) ? { realized_usd: j.usd, win_rate: null, sell_count: j.trades.filter((t) => !t.is_buy).length } : j;
  };
}
// d: { dx, dxLimpo, buscarPools, guardarTop, medir, seguir, avisar, log, sementes, historico, venc(), fora } (tudo trocável no teste)
export async function passada(d, agora = Date.now(), cfg = B) {
  const arq = path.join(DIR(), 'busca-carteiras.json'), E = { vistas: {}, moedas: {}, linhas: [], uso: {}, ...ler(arq, {}) }, hoje = diaBr(agora), log = d.log || (() => {}); if (E.uso.dia !== hoje) E.uso = { dia: hoje, ch: 0, n: 0, segue: 0 };
  let saldo = null, ch = 0; const dx = async (rota) => { ch++; E.uso.ch++; return d.dx(rota); };
  const c = await dx('/credits'); saldo = c?.monthly_remaining ?? null; const pode = () => folga(saldo == null ? null : saldo - ch, E.uso.ch, agora, cfg);
  const lerTops = async (L, extra = {}) => { let n = 0; for (const m of L) { try { const tr = (await dx(`/v2/pnl/tokens/${m.mint}/traders?limit=100`))?.traders || []; E.moedas[m.mint] = { at: agora, nome: m.nome, viva: tr.length > 0, ok: funil(tr).boas.length, ...extra }; if (tr.length) { d.guardarTop(m.mint, m.nome, tr); n++; } } catch (e) { log(`${m.nome}: ${e.message}`); if (/429|cota/.test(e.message)) break; } } return n; };
  const mes = hoje.slice(0, 7); if (d.st && E.st?.mes !== mes) E.st = { mes, n: 0 };
  const podeST = () => !!d.st && !(E.st.parado > agora) && E.st.n < cfg.stMes, contaST = async (rota) => { E.st.n++; return d.st(rota); }, dxST = d.st && comoDexploit(contaST, agora);
  // 0. moedas que a Kerah pediu (config buscaCarteiras.moedas): cada uma lida uma vez só, na frente das outras
  const pedidas = (d.moedas || []).filter((m) => !E.moedas[m]).slice(0, Math.max(0, pode() - 5));
  if (pedidas.length) { const n = await lerTops(pedidas.map((m) => ({ mint: m, nome: d.nomes?.[m] || m.slice(0, 4) })), { sim: true }); log(`moedas pedidas: ${n} de ${pedidas.length} lidas`); }
  // 1. moedas vivas, uma vez por dia
  if (E.vivasDia !== hoje && pode() >= cfg.moedasDia) {
    const pools = await d.buscarPools().catch((e) => { log(`moedas vivas: ${e.message}`); return null; });
    if (pools?.length) { E.vivasDia = hoje; await lerTops(escolherVivas(pools, E, agora, cfg.moedasDia)); }
  }
  // 1b. moedas da Simulação que subiram 1.000% e seguem vivas, também uma vez por dia (as que sobram ficam para o dia seguinte)
  if (d.subiram && E.simDia !== hoje && pode() >= cfg.simDia) {
    const S = d.subiram(E), V = await aindaVivas(S, d.precos).catch((e) => { log(`moedas da simulação: ${e.message}`); return null; });
    if (V) { E.simDia = hoje; const n = await lerTops(V.slice(0, cfg.simDia), { sim: true }); E.sim = { at: agora, subiram: S.length, vivas: V.length, lidas: n }; log(`simulação: ${S.length} moedas subiram ${cfg.simAlta}% ou mais, ${V.length} continuam vivas, ${n} lidas hoje`); }
  }
  // 1c. ranking do Solana Tracker, uma vez por dia
  if (E.rank) for (const [w, x] of Object.entries(E.rank.cand)) if (E.vistas[w] || d.fora.has(w) || agora - x.at > cfg.valeDias * DIA) delete E.rank.cand[w];
  if (d.ranking && (E.rankDia !== hoje || (podeST() && agora - (E.rank?.ult?.at || 0) > 3600000)) && Object.keys(E.rank?.cand || {}).length < cfg.rankMin) { const r = await puxarRanking(E, d.st ? contaST : d.ranking, agora, log, cfg); if (r) { E.rankDia = hoje; log(`ranking: ${r.lidas} carteiras lidas, ${r.novas} novas para medir`); } }
  for (const [k, m] of Object.entries(E.moedas)) if (agora - m.at > 30 * DIA) delete E.moedas[k];
  // 2. mede quem está na fila
  const fila = montarFila({ E, venc: d.venc(), sementes: d.sementes, historico: d.historico, fora: d.fora, agora, cfg }); let feitas = 0, falhas = 0;
  for (const x of fila) {
    const porST = podeST(); if (feitas >= (porST ? cfg.stPassada : cfg.porPassada) || falhas >= 3 || !(porST || pode() >= 5)) break;
    const memo = {}, dm = async (rota) => (memo[rota] ??= await (porST ? dxST : dx)(rota)); let h = null, v;
    try {
      const m = triar((await dm(`/wallets/${x.w}/trades?limit=100`))?.trades || [], agora);
      if (m) v = { v: 'nao', motivos: [m] }; else { h = await d.medir(dm, x.w); v = julgar({ hist: h }); }
    } catch (e) { log(`${x.w.slice(0, 4)}: ${e.message}`); if (porST && /HTTP (401|402|403|429)/.test(e.message)) E.st.parado = agora + 6 * 3600000; else falhas++; continue; }
    feitas++; E.uso.n++; E.vistas[x.w] = { at: agora, v: v.v, m: grupo(v.motivos[0]), r: 1 };
    E.linhas = E.linhas.filter((l) => l.carteira !== x.w); const l = { carteira: x.w, at: agora, de: x.de, onde: x.onde || [], hist: h && { regra: REGRA, at: h.at, crit: h.crit, lixo: h.lixo, passado: h.passado, dobra: h.dobra || null }, veredito: v };
    if (v.v !== 'nao') E.linhas.unshift(l);
    // a mesma pessoa em duas carteiras dá o mesmo resultado, moeda por moeda: só uma entra em teste
    const gemea = v.v === 'sim' && E.linhas.find((y) => y !== l && y.hist?.passado && JSON.stringify(y.hist.passado) === JSON.stringify(h.passado)); if (gemea) v.motivos.push(`mesmos resultados da ${gemea.carteira.slice(0, 4)}, deve ser a mesma pessoa`);
    if (v.v === 'sim') {
      log(`${x.w.slice(0, 4)}: passou em tudo (copiar o passado dela daria ${h.passado.media}% em ${h.passado.n} moedas)`);
      if (d.seguir && !gemea && E.uso.segue < cfg.segueDia && await d.seguir(x.w)) { E.uso.segue++; l.seguiu = agora; await d.avisar?.({ titulo: `🧪 Carteira nova em teste: ${x.w.slice(0, 4)}`, texto: `O Faro achou sozinho. Passou nos seus critérios, e copiar as últimas ${h.passado.n} moedas dela daria ${String(h.passado.media).replace('.', ',')}% por moeda, já com custos. Só simulação, nada foi comprado.`, chave: `busca-${x.w}` }); }
    }
    gravar(arq, E);
  }
  // 3. julga de novo as guardadas com os critérios de hoje (não gasta consulta) e põe em teste quem passou ou quase passou
  for (const l of E.linhas) if (l.hist?.crit) { l.veredito = julgar(l); if (E.vistas[l.carteira]) E.vistas[l.carteira].v = l.veredito.v; }
  E.linhas = E.linhas.filter((l) => l.veredito.v !== 'nao');
  for (const l of [...E.linhas].sort((a, b) => (b.veredito.v === 'sim') - (a.veredito.v === 'sim') || (b.hist?.passado?.media ?? -999) - (a.hist?.passado?.media ?? -999))) {
    if (!d.seguir || E.uso.segue >= cfg.segueDia) break; const p = l.hist?.passado; if (l.seguiu || d.fora.has(l.carteira) || agora - l.at > cfg.valeDias * DIA || !(l.veredito.v === 'sim' || quase(l) || perfil(l))) continue;
    if (E.linhas.some((y) => y !== l && y.seguiu && y.hist?.passado && JSON.stringify(y.hist.passado) === JSON.stringify(p)) || !await d.seguir(l.carteira)) continue;
    E.uso.segue++; l.seguiu = agora; const pf = perfil(l), pq = l.veredito.v === 'sim' ? 'Passou nos seus critérios' : pf === 'limpa' ? `Compra pouco lixo (${l.hist.lixo.pct}%) e ganhou em ${l.hist.crit.ganhou} de ${l.hist.crit.vendidas} moedas` : pf === 'dobra' ? `${l.hist.dobra.sim} de ${l.hist.dobra.n} moedas dela dobraram depois da entrada` : 'Quase passou nos seus critérios'; log(`${l.carteira.slice(0, 4)}: entrou em teste. ${pq} (cópia ${p?.media}% em ${p?.n} moedas)`);
    await d.avisar?.({ titulo: `🧪 Carteira nova em teste: ${l.carteira.slice(0, 4)}`, texto: `${pq}. Copiar as últimas ${p?.n} moedas dela daria ${String(p?.media).replace('.', ',')}% por moeda, já com custos. Só simulação, nada foi comprado.`, chave: `busca-${l.carteira}` });
  }
  for (const [w, x] of Object.entries(E.vistas)) if (agora - x.at > cfg.naoDias * DIA) delete E.vistas[w];
  const O = { sim: 0, obs: 1 }; E.linhas = E.linhas.filter((l) => agora - l.at < cfg.naoDias * DIA && !(d.fora.has(l.carteira) && !l.seguiu)).sort((a, b) => O[a.veredito.v] - O[b.veredito.v] || (b.hist?.passado?.media ?? -999) - (a.hist?.passado?.media ?? -999)).slice(0, cfg.guarda);
  gravar(arq, E); const V = Object.values(E.vistas), mot = {}; for (const x of V) if (x.v === 'nao') mot[x.m] = (mot[x.m] || 0) + 1;
  const J = { at: agora, regra: cfg, hoje: E.uso, medidas: V.length, sim: V.filter((x) => x.v === 'sim').length, obs: V.filter((x) => x.v === 'obs').length, fila: Math.max(0, fila.length - feitas), motivos: Object.entries(mot).sort((a, b) => b[1] - a[1]).slice(0, 5), moedas: Object.values(E.moedas).sort((a, b) => b.at - a.at).slice(0, 8).map((m) => m.nome), semCota: pode() < 5 && !podeST(), st: E.st ? { n: E.st.n, max: cfg.stMes, parado: E.st.parado > agora } : null, sim1000: E.sim || null, ranking: E.rank?.ult || null, linhas: E.linhas.map((l) => ({ ...l, perfil: perfil(l) })) };
  gravar(SAIDA(), J); log(`${feitas} medidas agora, ${J.sim} vale testar, ${J.obs} para observar, ${J.fila} na fila, ${ch} chamadas (${E.uso.ch} hoje)${E.st ? `, Solana Tracker ${E.st.n} de ${cfg.stMes} no mês${E.st.parado > agora ? ' (em pausa)' : ''}` : ''}`); return J;
}

// Chave do Solana Tracker: fica só no servidor, no mesmo arquivo das outras
const chaveST = () => { if (process.env.SOLANATRACKER_KEY) return process.env.SOLANATRACKER_KEY; try { return /^SOLANATRACKER_KEY=['"]?([^'"\s]+)/m.exec(readFileSync(process.env.FARO_ENV_FILE || '/etc/faro/faro.env', 'utf8'))?.[1] || null; } catch { return null; } };
const clienteST = (k) => (k ? async (rota) => { await new Promise((r) => setTimeout(r, 500)); const r = await fetch(`https://data.solanatracker.io${rota}`, { headers: { 'x-api-key': k }, signal: AbortSignal.timeout(20000) }).catch(() => { throw new Error('Solana Tracker não respondeu'); }); if (!r.ok) throw new Error(`HTTP ${r.status} no Solana Tracker`); return r.json(); } : null);

if (process.argv[2] === 'rodar' && process.argv[1] && EU === path.resolve(process.argv[1])) {
  const log = (s) => console.log(`${new Date().toISOString().slice(11, 19)} [busca] ${s}`), marca = path.join(DIR(), 'busca.rodando');
  let vivo = false; try { process.kill(Number(readFileSync(marca, 'utf8')) || 1e9, 0); vivo = true; } catch { /* livre */ }
  if (!vivo) {
    mkdirSync(DIR(), { recursive: true }); writeFileSync(marca, String(process.pid));
    try {
      const [{ lerSeguidas }, { lerArquivo }, { chave, guardarTop100 }, { getJson, getSolUsd }, { avisar }] = await Promise.all([import('./manual.mjs'), import('./prova.mjs'), import('./dexploit-diario.mjs'), import('./api.mjs'), import('./push.mjs')]);
      const cfg = ler(path.join(path.dirname(EU), '..', 'config.json'), {}).buscaCarteiras || {}, KEY = chave(); if (!KEY) throw new Error('sem a chave do Dexploit no servidor');
      const solUsd = await getSolUsd().catch(() => null), selet = ler(path.join(DIR(), 'seletividade.json'), {}).c || {}, porta = Number(process.env.FARO_PAINEL_PORTA || 8080), seg = await lerSeguidas([]), arq = await lerArquivo();
      await passada({ dx: clienteDx(KEY), log, avisar, moedas: (cfg.moedas || []).map((x) => END.exec(String(x))?.[0]).filter(Boolean), nomes: { Hu7o93UsaRNPFR6VYwBTZKbthdd9Yw3GgcWwZbCtpump: 'Hedwig', '9GC5eq7DFZsTaxni3443UTrNUdnH5X9VuudZwaFrpump': 'didi', '7SqL35iVZWKK2kKQBMAZXekUYTFG59Wjz9gvUcQpump': '3DDAMIEN', HhAzD3aDCJMjmtHmfFrtjxkj3dT2JBYDjNwnfyz8pump: 'Happyfeet' }, sementes: (cfg.carteiras || []).map((x) => END.exec(String(x))?.[0]).filter(Boolean), historico: ler(path.join(DIR(), 'dex-diario.json'), {}).historico || [], venc: () => lerVencedoras(DIR()),
        fora: new Set([...seg.map((w) => w.endereco), ...arq.carteiras.map((w) => w.endereco)]), guardarTop: (m, nome, tr) => guardarTop100(m, nome, tr, 'busca automática'),
        subiram: (E) => subiramNaSim(path.join(DIR(), 'sim-arquivo'), E, Date.now()), precos: precosAgora, ranking: clienteST(chaveST()), st: clienteST(chaveST()),
        buscarPools: async () => { const L = []; for (const p of [1, 2]) L.push(...((await getJson(`https://api.geckoterminal.com/api/v2/networks/solana/trending_pools?duration=24h&page=${p}`, { headers: { accept: 'application/json;version=20230302' }, retries: 0 }))?.data || [])); return L; },
        medir: (dx, w) => lerCarteira(dx, w, { agora: Date.now(), solUsd, lixoDe: (x) => lixoEm(selet, x) }),
        seguir: cfg.seguirSozinho === false ? null : async (w) => { try { const r = await fetch(`http://127.0.0.1:${porta}/radar/seguir`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: `https://127.0.0.1:${porta}` }, body: JSON.stringify({ endereco: w, apelido: `🧪 ${w.slice(0, 4)} (em prova)` }), signal: AbortSignal.timeout(10000) }), j = await r.json().catch(() => ({})); if (!r.ok || !j.ok) throw new Error(j.erro || `HTTP ${r.status}`); return true; } catch (e) { log(`não consegui seguir ${w.slice(0, 4)} (${e.message})`); return false; } },
      }, Date.now(), { ...B, ...(cfg.limites || {}) });
    } catch (e) { log(`erro: ${e.message}`); } finally { rmSync(marca, { force: true }); }
  }
  process.exit(0);
}
