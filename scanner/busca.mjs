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
import { C, TIRO, porMoeda, precosDe, rajada, soTiro } from './criterio.mjs';
import { medirEntradas, velasDaCompra } from './passado.mjs';
import { REGRA, SALDO_MIN, clienteDx, comPaciencia, lerCarteira, lixoEm, vereditoAchar } from './achar.mjs';
import { lerVencedoras, funil } from './vencedoras.mjs';
const EU = fileURLToPath(import.meta.url), DIA = 86400000; // estado em busca-carteiras.json (busca.json já é da busca do painel, manual.mjs)
export const grupo = (m) => (/^copiar as últimas/.test(m || '') ? 'copiar daria prejuízo' : String(m || '').split(/[:(]/)[0].trim().slice(0, 60)); // junta os motivos iguais
// 24/12 02:10 (Kerah: "pode aumentar o número de consultas"): eram 100 por dia, 8 por hora e 500 de reserva. Quem segura é folga()
export const B = { farejaPassada: 40, farejaDia: 150, farejaRever: 2, stMes: 2300, stPassada: 60, stDia: 300, pouDias: 3, vizDia: 4, provaPassada: 6, porDia: 300, porPassada: 15, segueDia: 3, moedasDia: 4, simDia: 20, simAlta: 1000, rankMin: 60, rankGiro: 30, porMoeda: 6, reserva: 250, diaria: 150, valeDias: 14, naoDias: 30, guarda: 60 };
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
// 31/12 (Kerah: "pode analisar todas de uma vez"): mutirão do resgate. A cota da chave do servidor zera em 1/1 às 00:00 UTC (21:00 de 31/12 aqui). Daí em diante, por
// 3 dias, lê até 500 por passada em vez de 40. Só com a chave do servidor: com chave colada no painel vale o ritmo normal
export const MUTIRAO = { de: Date.UTC(2027, 0, 1, 0, 5), ate: Date.UTC(2027, 0, 4), farejaPassada: 500, farejaDia: 2000, porDia: 5500 };
export function comMutirao(cfg, agora, colada, m = MUTIRAO) { return colada || agora < m.de || agora >= m.ate ? cfg : { ...cfg, farejaPassada: m.farejaPassada, farejaDia: m.farejaDia, porDia: Math.max(cfg.porDia, m.porDia) }; }
// Quem medir primeiro. E.vistas guarda quem já foi medida: "não copiar" volta depois de 30 dias, o resto depois de 14
export function montarFila({ E, venc, sementes = [], historico = [], fora = new Set(), agora, cfg = B }) {
  // 28/12: quem está em "observar" e foi medida antes da conta do dobrar é lida de novo, na frente das outras
  const semDobra = new Set((E.linhas || []).filter((l) => l.hist?.passado && l.hist.dobra === undefined).map((l) => l.carteira));
  // 29/12: quem está em "observar" só por ter poucas moedas é lida de novo em 3 dias, não em 14
  const poucas = new Set((E.linhas || []).filter((l) => l.veredito?.v === 'obs' && (l.hist?.passado?.n ?? 0) < 15 && !(l.hist?.passado?.media < 0)).map((l) => l.carteira));
  // 28/12 (Kerah: "não tem nenhuma pra resgatar?"): as recusadas só porque o lucro veio de uma moeda são lidas de novo, uma vez (r = já relida)
  const resgate = Object.entries(E.vistas || {}).filter(([, x]) => x.v === 'nao' && x.m === TIRO && !x.r).map(([w]) => w), relerR = new Set(resgate);
  const visto = (w) => { if (semDobra.has(w) || relerR.has(w)) return false; const x = E.vistas?.[w]; return x && agora - x.at < (x.v === 'nao' ? cfg.naoDias : poucas.has(w) ? cfg.pouDias : cfg.valeDias) * DIA; }, H = {}; for (const x of historico) H[x.carteira] = x.veredito || '';
  const F = new Map(), por = (w, de, onde) => { if (w && !fora.has(w) && !visto(w) && !F.has(w)) F.set(w, { w, de, onde }); };
  for (const w of sementes) por(w, 'semente');
  for (const l of E.linhas || []) if (semDobra.has(l.carteira)) por(l.carteira, l.de, l.onde);
  for (const w of resgate) por(w, 'resgate');
  for (const w of poucas) { const l = E.linhas.find((y) => y.carteira === w); por(w, l.de, l.onde); }
  for (const x of [...historico].reverse()) if (/^(Candidata|Observar)/.test(H[x.carteira])) por(x.carteira, 'antiga');
  const ruim = (w) => /^(Sniper|Robô|Perde|Sorte)/.test(H[w] || ''), nome = (m) => venc.moedas?.[m]?.nome || m.slice(0, 4), T = Object.entries(venc.c || {}).filter(([w]) => !ruim(w)).map(([w, m]) => ({ w, m: Object.entries(m).sort((a, b) => a[1][0] - b[1][0]) }));
  const rep = T.filter((x) => x.m.length >= 2).sort((a, b) => b.m.length - a.m.length || b.m.reduce((s, y) => s + y[1][1], 0) - a.m.reduce((s, y) => s + y[1][1], 0)).map((x) => ({ w: x.w, de: 'repetida', onde: x.m.slice(0, 4).map(([k]) => nome(k)) }));
  const viv = [], cont = {}; for (const x of T.filter((y) => y.m.length === 1 && E.moedas?.[y.m[0][0]]?.viva).sort((a, b) => a.m[0][1][0] - b.m[0][1][0])) { const k = x.m[0][0]; if ((cont[k] = (cont[k] || 0) + 1) <= cfg.porMoeda) viv.push({ w: x.w, de: E.moedas[k].viz ? 'vizinha' : E.moedas[k].sim ? 'sim' : 'viva', onde: E.moedas[k].viz ? [`${nome(k)}, moeda da ${E.moedas[k].viz}`] : [nome(k)] }); }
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
// 30/12 23:53 (Kerah: "focar em carteiras ativas, que compram bastante e com pouco lixo; às vezes o método dela não funciona, mas ela é boa em filtrar moedas";
// "se der até para recuperar carteiras que tínhamos antes"): recusada só por ser rápida ou girar demais vira pista de farejadora. Aqui só separa quem compra
// moedas de verdade todo dia e guarda as compras em farejar.json; quem mede lixo e resultado, nos gráficos, é o farejadora.mjs
export const RITMO = /^(rápida demais|gira demais)/;
export function pista(tr, agora, solUsd = 60) {
  const M = porMoeda(tr), L = M.filter((m) => m.c.length && m.c[0] >= agora - 14 * DIA && m.solPrimeira >= C.minUsd / (solUsd || 60)), dias = new Set(L.map((m) => diaBr(m.c[0]))).size, porDia = dias ? L.length / dias : 0;
  if (!tr.length || agora - Math.max(...tr.map((t) => t.timestamp)) > 3 * DIA) return { fora: 'parada há mais de 3 dias' }; if (L.length < 10 || porDia < 3) return { fora: 'compra poucas moedas' }; if (porDia > 100) return { fora: 'compra de tudo' };
  const med = L.map((m) => m.c.length + m.v).sort((a, b) => a - b)[Math.floor(L.length / 2)]; if (med > C.operacoesRobo || L.filter((m) => rajada(m.c) >= C.rajada).length > L.length / 2) return { fora: 'robô' };
  return { compras: L.map((m) => [m.mint, m.c[0]]) };
}
// Ordem do resgate: quem lucrou em mais moedas guardadas primeiro. melhores = as que já estão indo bem e precisam de compras novas para confirmar
export function filaFarejar({ E, F, venc, melhores = [], fora = new Set(), agora, cfg = B }) {
  const n = (w) => Object.keys(venc.c?.[w] || {}).length, rever = melhores.filter((w) => F[w] && agora - F[w].at > cfg.farejaRever * DIA);
  return [...rever, ...Object.entries(E.vistas).filter(([w, x]) => x.v === 'nao' && RITMO.test(x.m || '') && !F[w] && !fora.has(w)).sort((a, b) => n(b[0]) - n(a[0]) || b[1].at - a[1].at).map(([w]) => w)];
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
// 29/12 (Kerah: "tem mais coisas que podemos fazer?"): recortes mais apertados primeiro, porque foi do ranking que vieram a 4o64, a 2dbG e a
// 3UED e cada carteira medida gasta 1 consulta. Os 3 de antes só entram quando os novos acabam
const APERTO = 'minWinRate=60&minRoi=10&minInvested=50&excludeArbitrage=true&limit=100';
export const LISTAS = [
  { id: 'acerto30', q: `days=30&minDays=12&minTrades=24&minClosedTokens=12&maxSingleTokenPct=35&${APERTO}`, s: 'trades', d: 'asc' }, // acerta 60%+, gira pouco
  { id: 'const90', q: `days=90&minDays=30&minTrades=60&minClosedTokens=30&maxSingleTokenPct=30&${APERTO}`, s: 'roi', d: 'desc' }, // constante há 3 meses
  { id: 'dias30', q: `days=30&minDays=18&minTrades=36&minClosedTokens=15&maxSingleTokenPct=40&minWinRate=50&minRoi=10&minInvested=50&excludeArbitrage=true&limit=100`, s: 'roi', d: 'desc' }, // quase todo dia
  { id: 'roi', q: RANK, s: 'roi', d: 'desc', velha: true }, { id: 'trades', q: RANK, s: 'trades', d: 'asc', velha: true }, { id: 'realized', q: RANK, s: 'realized', d: 'desc', velha: true },
]; // melhor retorno, quem gira menos, maior lucro
export function lerRanking(traders, cfg = B) {
  const n = (x) => (x == null || !Number.isFinite(+x) ? null : +x);
  return (traders || []).map((t) => { const i = t.identity || {}, dias = n(t.period?.tradingDays) || 0, ops = n(t.counts?.trades); return { w: t.wallet, dias, giro: ops && dias ? +(ops / dias).toFixed(1) : null, lucro: n(t.period?.realized), robo: !!(i.bot || i.pool || i.developer || i.hacker || i.exchange || i.spamDusting) }; })
    .filter((x) => END.test(x.w || '') && !x.robo && x.dias >= 8 && !(x.giro > cfg.rankGiro) && x.lucro > 0);
}
export async function puxarRanking(E, buscar, agora, log = () => {}, cfg = B) {
  const R = (E.rank ||= { cur: {}, cand: {} }); let novas = 0, lidas = 0, ok = 0;
  R.fim ||= {}; const novasL = LISTAS.filter((l) => !l.velha && !(agora - R.fim[l.id] < 7 * DIA)), usar = novasL.length ? novasL : LISTAS.filter((l) => l.velha);
  for (const { id: s, q, s: campo, d: dir } of usar) {
    const c = R.cur[s]; let j; try { j = await buscar(`/v2/pnl/leaderboard/top?${q}&sort=${campo}&direction=${dir}${c ? `&cursor=${encodeURIComponent(c)}` : ''}`); } catch (e) { log(`ranking (${s}): ${e.message}`); if (/HTTP 400/.test(e.message)) { if (c) delete R.cur[s]; else R.fim[s] = agora; } if (/HTTP (401|402|403|429)/.test(e.message)) break; continue; }
    ok++; lidas += j?.traders?.length || 0; R.cur[s] = j?.pagination?.hasMore ? j.pagination.nextCursor : null; if (!R.cur[s]) R.fim[s] = agora; else delete R.fim[s];
    for (const x of lerRanking(j?.traders, cfg)) if (!R.cand[x.w] && !E.vistas?.[x.w]) { R.cand[x.w] = { at: agora, dias: x.dias, l: s, ordem: (R.n = (R.n || 0) + 1) }; novas++; }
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
// Moedas das melhores: passou em tudo, ou copiar daria lucro mesmo sem as 3 melhores moedas. Uma de cada carteira por vez
export function moedasVizinhas(E, max) {
  const L = (E.linhas || []).filter((l) => l.hist?.moedas?.length && (l.veredito?.v === 'sim' || (l.hist.passado?.n >= 10 && l.hist.passado.sem3 > 0))), out = [], ja = new Set(Object.keys(E.moedas || {}));
  for (let i = 0; i < 30 && out.length < max; i++) for (const l of L) { const m = l.hist.moedas[i]; if (m && !ja.has(m) && out.length < max) { ja.add(m); out.push({ mint: m, nome: m.slice(0, 4), viz: l.carteira.slice(0, 4) }); } }
  return out;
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
export function comoDexploit(st, agora, dias = 14) {
  const M = {}, ler1 = async (w, cur) => {
    const j = await st(`/v2/wallet/${w}/trades?limit=500&fields=basic&time_from=${Math.floor((agora - dias * DIA) / 1000)}${cur ? `&cursor=${encodeURIComponent(cur)}` : ''}`); if (!Array.isArray(j?.trades)) throw new Error('resposta estranha do Solana Tracker');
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
// 29/12: PROVA DOS 30 DIAS, o filtro contra sorte. A carteira foi escolhida pelos últimos 14 dias; aqui a cópia é refeita só nas moedas que
// ela comprou ANTES disso (de 30 a 14 dias atrás), que não entraram na escolha. medir = lerAntes (trocável no teste)
export async function lerAntes(dx, w, { agora, solUsd, medirEntradas, velas, precosDe }) {
  let j = await dx(`/wallets/${w}/trades?limit=100`), tr = j.trades || []; for (let k = 0; k < 2 && j.next_before && tr.length; k++) { j = await dx(`/wallets/${w}/trades?limit=100&before=${j.next_before}`); tr = tr.concat(j.trades || []); }
  const ent = porMoeda(tr).filter((m) => m.c.length && m.c[0] < agora - 14 * DIA && m.solPrimeira >= C.minUsd / (solUsd || 60)).sort((a, b) => b.c[0] - a.c[0]).slice(0, C.entradas).map((m) => [m.mint, m.c[0], m.vs.filter((t) => t > m.c[0]).slice(0, 5)]);
  const recentes = porMoeda(tr).filter((m) => m.c.length && m.c[0] >= agora - 14 * DIA).sort((a, b) => b.c[0] - a.c[0]).slice(0, 30).map((m) => m.mint);
  if (!ent.length) return { n: 0, moedas: recentes }; const p = await precosDe(ent.map((e) => e[0]), solUsd || 1).catch(() => null), r = await medirEntradas(ent, velas(p || {}, agora), agora, p); return { ...r.passado, moedas: recentes, de: ent.length, dobra: r.dobra, lixo: r.lixo?.pct ?? null, copias: r.copias || [] };
}
export const sorte = (l) => !!(l?.antes?.n >= 8 && l.antes.media <= 0 && !(l.antes.dobra?.media > 0)); // nos dias anteriores, copiar dava prejuízo dos dois jeitos
// d: { dx, dxLimpo, buscarPools, guardarTop, medir, seguir, avisar, log, sementes, historico, venc(), fora } (tudo trocável no teste)
export async function passada(d, agora = Date.now(), cfg = B) {
  const arq = path.join(DIR(), 'busca-carteiras.json'), E = { vistas: {}, moedas: {}, linhas: [], uso: {}, ...ler(arq, {}) }, hoje = diaBr(agora), log = d.log || (() => {}); if (E.uso.dia !== hoje) E.uso = { dia: hoje, ch: 0, n: 0, segue: 0 };
  let saldo = null, ch = 0; const dx = async (rota) => { ch++; E.uso.ch++; return d.dx(rota); };
  const c = await dx('/credits'); saldo = c?.monthly_remaining ?? null; const pode = () => folga(saldo == null ? null : saldo - ch, E.uso.ch, agora, cfg);
  const lerTops = async (L, extra = {}) => { let n = 0; for (const m of L) { try { const tr = (await dx(`/v2/pnl/tokens/${m.mint}/traders?limit=100`))?.traders || []; E.moedas[m.mint] = { at: agora, nome: m.nome, viva: tr.length > 0, ok: funil(tr).boas.length, ...extra }; if (tr.length) { d.guardarTop(m.mint, m.nome, tr); n++; } } catch (e) { log(`${m.nome}: ${e.message}`); if (/429|cota/.test(e.message)) break; } } return n; };
  const mes = hoje.slice(0, 7); if (d.st && E.st?.mes !== mes) E.st = { mes, n: 0 };
  if (E.st && E.st.dia !== hoje) Object.assign(E.st, { dia: hoje, nd: 0 });
  const podeST = () => !!d.st && !(E.st.parado > agora) && E.st.n < cfg.stMes && (E.st.nd || 0) < cfg.stDia, contaST = async (rota) => { E.st.n++; E.st.nd = (E.st.nd || 0) + 1; return d.st(rota); }, dxST = d.st && comoDexploit(contaST, agora), dx30 = d.st && comoDexploit(contaST, agora, 30);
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
  // 1d. 29/12: vizinhas. As moedas que as melhores carteiras compraram têm o Top 100 lido: quem lucrou nelas entra na fila
  if (E.vizDia !== hoje && pode() >= cfg.vizDia) {
    const V = moedasVizinhas(E, cfg.vizDia); if (V.length) { E.vizDia = hoje; let n = 0; for (const x of V) n += await lerTops([x], { viz: x.viz }); log(`vizinhas: ${n} moedas das melhores carteiras lidas`); }
  }
  // 1c. ranking do Solana Tracker, uma vez por dia
  if (E.rank) for (const [w, x] of Object.entries(E.rank.cand)) if (E.vistas[w] || d.fora.has(w) || agora - x.at > cfg.valeDias * DIA) delete E.rank.cand[w];
  if (d.ranking && (E.rankDia !== hoje || (podeST() && agora - (E.rank?.ult?.at || 0) > 3600000)) && Object.keys(E.rank?.cand || {}).length < cfg.rankMin) { const r = await puxarRanking(E, d.st ? contaST : d.ranking, agora, log, cfg); if (r) { E.rankDia = hoje; log(`ranking: ${r.lidas} carteiras lidas, ${r.novas} novas para medir`); } }
  for (const [k, m] of Object.entries(E.moedas)) if (agora - m.at > 30 * DIA) delete E.moedas[k];
  const provar30 = async (l) => { try { const { moedas, copias, ...a } = await d.lerAntes(dx30, l.carteira); l.antes = { ...a, at: agora }; if (l.hist && !l.hist.moedas?.length) l.hist.moedas = moedas || null; log(`${l.carteira.slice(0, 4)}: nos dias 15 a 30, copiar daria ${l.antes.media ?? '-'}% em ${l.antes.n} moedas`); return true; } catch (e) { log(`${l.carteira.slice(0, 4)} (30 dias): ${e.message}`); if (/HTTP (401|402|403|429)/.test(e.message)) E.st.parado = agora + 6 * 3600000; return false; } };
  // 1e. 29/12: as que JÁ estão em teste (🧪 ⭐ 💎) também são medidas de novo, com a conta corrigida, e passam pela prova dos 30 dias. Vão para
  // E.final, que a tela das carteiras em teste lê (diamante.mjs). As mais novas primeiro, provaPassada por vez, e de novo a cada 14 dias
  // 29/12: guarda também cópia por cópia (x.copias: moeda -> [hora, %]), que o diamante.mjs soma à prova do 💎. x.desde = quando ela foi escolhida: as
  // moedas dos 14 dias antes disso ajudaram na escolha, as outras não. Quem foi medida antes desta regra é relida só se ainda puder subir
  const falta = (w) => { const x = E.final[w]; return x?.at && !x.copias && agora - (x.errou || 0) > 6 * 3600000 && (d.estrela?.has(w) || x.passado?.media > 0); };
  if (d.lerAntes && d.emTeste?.length) { E.final ||= {}; let k = 0; for (const w of d.emTeste) {
    if (k >= cfg.provaPassada || !podeST()) break; if (!falta(w) && (agora - (E.final[w]?.at || 0) < cfg.valeDias * DIA || agora - (E.final[w]?.tentou || 0) < 6 * 3600000)) continue; k++;
    const y = E.final[w], x = E.final[w] = { ...y, tentou: agora }, mt = {}; try { const h = await d.medir(async (r) => (mt[r] ??= await dxST(r)), w, true), { moedas, copias, ...a } = await d.lerAntes(dx30, w); const cp = {}; for (const [t, g, m] of [...(copias || []), ...(h?.copias || [])]) if (m) cp[m] = [t, g]; Object.assign(x, { at: agora, desde: y?.desde || y?.at || agora, copias: { ...cp, ...y?.copias }, passado: h?.passado || null, dobra: h?.dobra || null, antes: a }); log(`${w.slice(0, 4)} (em teste): copiar daria ${h?.passado?.media ?? '-'}% nos últimos 14 dias (${h?.passado?.n || 0} moedas) e ${a.media ?? '-'}% nos dias 15 a 30 (${a.n} moedas)`); }
    catch (e) { x.errou = agora; log(`${w.slice(0, 4)} (em teste): ${e.message}`); if (/HTTP (401|402|403|429)/.test(e.message)) E.st.parado = agora + 6 * 3600000; }
    gravar(arq, E);
  } }
  // 2. mede quem está na fila
  const fila = montarFila({ E, venc: d.venc(), sementes: d.sementes, historico: d.historico, fora: d.fora, agora, cfg }); let feitas = 0, falhas = 0;
  const arqF = path.join(DIR(), 'farejar.json'), Fj = ler(arqF, {}), farejou = (w, tr, de) => { const y = pista(tr, agora, d.solUsd), ant = new Map(Fj[w]?.compras || []); for (const [m, t] of y.compras || []) ant.set(m, Math.min(t, ant.get(m) || Infinity)); Fj[w] = { at: agora, de: Fj[w]?.de || de, fora: y.fora, compras: [...ant].filter((c1) => c1[1] >= agora - 14 * DIA) }; return !y.fora; };
  for (const [w, y] of Object.entries(Fj)) if (agora - y.at > cfg.naoDias * DIA) delete Fj[w];
  for (const x of fila) {
    const porST = podeST(); if (feitas >= (porST ? cfg.stPassada : cfg.porPassada) || falhas >= 3 || !(porST || pode() >= 5)) break;
    const memo = {}, dm = async (rota) => (memo[rota] ??= await (porST ? dxST : dx)(rota)); let h = null, v;
    try {
      const tr0 = (await dm(`/wallets/${x.w}/trades?limit=100`))?.trades || [], m = triar(tr0, agora); if (RITMO.test(m || '')) farejou(x.w, tr0, x.de); // a leitura já está na mão: não gasta nada a mais
      if (m) v = { v: 'nao', motivos: [m] }; else { h = await d.medir(dm, x.w); v = julgar({ hist: h }); }
    } catch (e) { log(`${x.w.slice(0, 4)}: ${e.message}`); if (porST && /HTTP (401|402|403|429)/.test(e.message)) E.st.parado = agora + 6 * 3600000; else falhas++; continue; }
    feitas++; E.uso.n++; E.vistas[x.w] = { at: agora, v: v.v, m: grupo(v.motivos[0]), r: 1 };
    const velha = E.linhas.find((l) => l.carteira === x.w); E.linhas = E.linhas.filter((l) => l.carteira !== x.w); const l = { ...(velha?.antes ? { antes: velha.antes } : {}),  carteira: x.w, at: agora, de: x.de, onde: x.onde || [], hist: h && { regra: REGRA, at: h.at, crit: h.crit, lixo: h.lixo, passado: h.passado, dobra: h.dobra || null, moedas: h.moedas || null }, veredito: v };
    if (v.v !== 'nao') E.linhas.unshift(l);
    // a mesma pessoa em duas carteiras dá o mesmo resultado, moeda por moeda: só uma entra em teste
    const gemea = v.v === 'sim' && E.linhas.find((y) => y !== l && y.hist?.passado && JSON.stringify(y.hist.passado) === JSON.stringify(h.passado)); if (gemea) v.motivos.push(`mesmos resultados da ${gemea.carteira.slice(0, 4)}, deve ser a mesma pessoa`);
    if (v.v === 'sim') {
      log(`${x.w.slice(0, 4)}: passou em tudo (copiar o passado dela daria ${h.passado.media}% em ${h.passado.n} moedas)`);
      if (d.lerAntes && !gemea && podeST()) await provar30(l);
      if (d.seguir && !gemea && !sorte(l) && E.uso.segue < cfg.segueDia && await d.seguir(x.w)) { E.uso.segue++; l.seguiu = agora; await d.avisar?.({ titulo: `🧪 Carteira nova em teste: ${x.w.slice(0, 4)}`, texto: `O Faro achou sozinho. Passou nos seus critérios, e copiar as últimas ${h.passado.n} moedas dela daria ${String(h.passado.media).replace('.', ',')}% por moeda, já com custos. Só simulação, nada foi comprado.`, chave: `busca-${x.w}` }); }
    }
    gravar(arq, E);
  }
  // 2b. 30/12: resgate das recusadas por ritmo, com o que sobrou da cota de hoje. Uma consulta cada no Solana Tracker, até 3 no Dexploit
  if (d.farejar !== false) { if (E.uso.fj == null) E.uso.fj = 0; let k = 0, boas = 0, err = 0; const q = filaFarejar({ E, F: Fj, venc: d.venc(), melhores: d.melhores?.() || [], fora: d.fora, agora, cfg });
    for (const w of q) { const porST = podeST(); if (k >= cfg.farejaPassada || E.uso.fj >= cfg.farejaDia || err >= 3 || !(porST || pode() >= 5)) break;
      try { let j = await (porST ? dxST : dx)(`/wallets/${w}/trades?limit=100`), tr = j?.trades || []; for (let i = 0; i < 2 && !porST && j?.next_before && tr.length; i++) { j = await dx(`/wallets/${w}/trades?limit=100&before=${j.next_before}`); tr = tr.concat(j?.trades || []); } k++; E.uso.fj++; if (farejou(w, tr, 'resgate')) boas++; if (k % 50 === 0) { gravar(arqF, Fj); gravar(arq, E); } }
      catch (e) { err++; log(`resgate ${w.slice(0, 4)}: ${e.message}`); if (porST && /HTTP (401|402|403|429)/.test(e.message)) E.st.parado = agora + 6 * 3600000; } }
    if (k) log(`resgate: ${k} recusadas relidas (${E.uso.fj} hoje), ${boas} compram moedas todo dia e vão para a medida de farejadora, faltam ${Math.max(0, q.length - k)}`); E.fj = { faltam: Math.max(0, q.length - k), lidas: Object.keys(Fj).length, pistas: Object.values(Fj).filter((y) => !y.fora).length }; }
  gravar(arqF, Fj);
  // 3. julga de novo as guardadas com os critérios de hoje (não gasta consulta) e põe em teste quem passou ou quase passou
  for (const l of E.linhas) if (l.hist?.crit) { l.veredito = julgar(l); if (E.vistas[l.carteira]) E.vistas[l.carteira].v = l.veredito.v; }
  E.linhas = E.linhas.filter((l) => l.veredito.v !== 'nao');
  // 3b. 29/12: prova dos 30 dias nas finalistas (as que entrariam em teste e as que já estão), poucas por passada
  if (d.lerAntes) { let k = 0; for (const l of E.linhas) { if (k >= cfg.provaPassada || !podeST()) break; if (l.antes || !(l.seguiu || l.veredito.v === 'sim' || quase(l) || perfil(l) || (l.hist?.passado?.n >= 10 && l.hist.passado.sem3 > 0))) continue; k++; await provar30(l); } }
  for (const l of [...E.linhas].sort((a, b) => (b.veredito.v === 'sim') - (a.veredito.v === 'sim') || (b.hist?.passado?.media ?? -999) - (a.hist?.passado?.media ?? -999))) {
    if (!d.seguir || E.uso.segue >= cfg.segueDia) break; const p = l.hist?.passado; if (l.seguiu || d.fora.has(l.carteira) || agora - l.at > cfg.valeDias * DIA || !(l.veredito.v === 'sim' || quase(l) || perfil(l)) || sorte(l)) continue;
    if (E.linhas.some((y) => y !== l && y.seguiu && y.hist?.passado && JSON.stringify(y.hist.passado) === JSON.stringify(p)) || !await d.seguir(l.carteira)) continue;
    E.uso.segue++; l.seguiu = agora; const pf = perfil(l), pq = l.veredito.v === 'sim' ? 'Passou nos seus critérios' : pf === 'limpa' ? `Compra pouco lixo (${l.hist.lixo.pct}%) e ganhou em ${l.hist.crit.ganhou} de ${l.hist.crit.vendidas} moedas` : pf === 'dobra' ? `${l.hist.dobra.sim} de ${l.hist.dobra.n} moedas dela dobraram depois da entrada` : 'Quase passou nos seus critérios'; log(`${l.carteira.slice(0, 4)}: entrou em teste. ${pq} (cópia ${p?.media}% em ${p?.n} moedas)`);
    await d.avisar?.({ titulo: `🧪 Carteira nova em teste: ${l.carteira.slice(0, 4)}`, texto: `${pq}. Copiar as últimas ${p?.n} moedas dela daria ${String(p?.media).replace('.', ',')}% por moeda, já com custos. Só simulação, nada foi comprado.`, chave: `busca-${l.carteira}` });
  }
  for (const [w, x] of Object.entries(E.vistas)) if (agora - x.at > cfg.naoDias * DIA) delete E.vistas[w];
  const O = { sim: 0, obs: 1 }; E.linhas = E.linhas.filter((l) => agora - l.at < cfg.naoDias * DIA && !(d.fora.has(l.carteira) && !l.seguiu)).sort((a, b) => O[a.veredito.v] - O[b.veredito.v] || (b.hist?.passado?.media ?? -999) - (a.hist?.passado?.media ?? -999)).slice(0, cfg.guarda);
  gravar(arq, E); const V = Object.values(E.vistas), mot = {}; for (const x of V) if (x.v === 'nao') mot[x.m] = (mot[x.m] || 0) + 1;
  const J = { at: agora, regra: cfg, hoje: E.uso, medidas: V.length, sim: V.filter((x) => x.v === 'sim').length, obs: V.filter((x) => x.v === 'obs').length, fila: Math.max(0, fila.length - feitas), motivos: Object.entries(mot).sort((a, b) => b[1] - a[1]).slice(0, 5), moedas: Object.values(E.moedas).sort((a, b) => b.at - a.at).slice(0, 8).map((m) => m.nome), semCota: pode() < 5 && !podeST(), st: E.st ? { n: E.st.n, max: cfg.stMes, parado: E.st.parado > agora } : null, sim1000: E.sim || null, ranking: E.rank?.ult || null, farejar: E.fj || null, linhas: E.linhas.map((l) => ({ ...l, hist: l.hist && { ...l.hist, moedas: undefined }, perfil: perfil(l), sorte: sorte(l) })) };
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
      const solUsd = await getSolUsd().catch(() => null), selet = ler(path.join(DIR(), 'seletividade.json'), {}).c || {}, porta = Number(process.env.FARO_PAINEL_PORTA || 8080), seg = await lerSeguidas([]), arq = await lerArquivo(), estrela = new Set(seg.filter((w) => /^(⭐|💎)/u.test(String(w.apelido || '').trim())).map((w) => w.endereco));
      // 29/12 (Kerah): lista boa (scanner/bons.mjs), a cada 6 h. Até 20 consultas de dev por dia, contadas junto com as do Solana Tracker
      if (cfg.listaBoa !== false) try {
        const L = await import('./bons.mjs'), K = await import('./bloqueio.mjs'), st = clienteST(chaveST()), aq = path.join(DIR(), 'busca-carteiras.json'), mes = diaBr(Date.now()).slice(0, 7), teto = { ...B, ...(cfg.limites || {}) }.stMes; await K.lerCriadores();
        await L.passada({ log, moedas: () => L.lerMoedas(process.env.FARO_SIM_ARQUIVO || path.join(DIR(), 'sim-arquivo'), Date.now()), criador: (m) => K.resolverCreator(m), precos: (await import('./vigias.mjs')).mercado, negra: async () => { const lib = K.liberadosDe(ler(path.join(path.dirname(EU), '..', 'listas', 'devs-bloqueados.json'), {})); return Object.fromEntries(Object.entries(ler(path.join(process.env.FARO_PUSH_DIR || DIR(), 'devs-bloqueados-auto.json'), {}).creators || {}).filter(([c, x]) => !K.livre(lib, c, x))); },
          dev: st && (async (w) => { const E = ler(aq, {}); if (E.st?.mes !== mes) E.st = { mes, n: 0 }; if (E.st.n >= teto || E.st.parado > Date.now()) throw new Error('limite do Solana Tracker'); E.st.n++; gravar(aq, E); return st(`/deployer/${w}?limit=100`); }) });
      } catch (e) { log(`lista boa: ${e.message}`); }
      await passada({ solUsd, melhores: () => (ler(path.join(path.dirname(EU), '..', 'docs', 'farejadora.json'), {}).linhas || []).filter((x) => x.de === 'busca' && (x.v === 'promissora' || x.v === 'confirmada')).map((x) => x.carteira), dx: clienteDx(KEY), log, avisar, moedas: (cfg.moedas || []).map((x) => END.exec(String(x))?.[0]).filter(Boolean), nomes: { Hu7o93UsaRNPFR6VYwBTZKbthdd9Yw3GgcWwZbCtpump: 'Hedwig', '9GC5eq7DFZsTaxni3443UTrNUdnH5X9VuudZwaFrpump': 'didi', '7SqL35iVZWKK2kKQBMAZXekUYTFG59Wjz9gvUcQpump': '3DDAMIEN', HhAzD3aDCJMjmtHmfFrtjxkj3dT2JBYDjNwnfyz8pump: 'Happyfeet' }, sementes: (cfg.carteiras || []).map((x) => END.exec(String(x))?.[0]).filter(Boolean), historico: ler(path.join(DIR(), 'dex-diario.json'), {}).historico || [], venc: () => lerVencedoras(DIR()),
        fora: new Set([...seg.map((w) => w.endereco), ...arq.carteiras.map((w) => w.endereco)]), guardarTop: (m, nome, tr) => guardarTop100(m, nome, tr, 'busca automática'),
        subiram: (E) => subiramNaSim(path.join(DIR(), 'sim-arquivo'), E, Date.now()), precos: precosAgora, ranking: clienteST(chaveST()), st: clienteST(chaveST()),
        buscarPools: async () => { const L = []; for (const p of [1, 2]) L.push(...((await getJson(`https://api.geckoterminal.com/api/v2/networks/solana/trending_pools?duration=24h&page=${p}`, { headers: { accept: 'application/json;version=20230302' }, retries: 0 }))?.data || [])); return L; },
        emTeste: seg.filter((w) => /^(🧪|⭐|💎)/u.test(String(w.apelido || '').trim()) && w.ligado !== false).map((w) => w.endereco).reverse().sort((a, b) => estrela.has(b) - estrela.has(a)), estrela,
        lerAntes: (dx, w) => lerAntes(dx, w, { agora: Date.now(), solUsd, medirEntradas, velas: (p, t) => comPaciencia(velasDaCompra(p, t)), precosDe }),
        medir: (dx, w, comCopias) => lerCarteira(dx, w, { agora: Date.now(), solUsd, comCopias, lixoDe: (x) => lixoEm(selet, x) }),
        seguir: cfg.seguirSozinho === false ? null : async (w) => { try { const r = await fetch(`http://127.0.0.1:${porta}/radar/seguir`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: `https://127.0.0.1:${porta}` }, body: JSON.stringify({ endereco: w, apelido: `🧪 ${w.slice(0, 4)} (em prova)` }), signal: AbortSignal.timeout(10000) }), j = await r.json().catch(() => ({})); if (!r.ok || !j.ok) throw new Error(j.erro || `HTTP ${r.status}`); return true; } catch (e) { log(`não consegui seguir ${w.slice(0, 4)} (${e.message})`); return false; } },
      }, Date.now(), comMutirao({ ...B, ...(cfg.limites || {}) }, Date.now(), !!(await import('./reserva.mjs')).chaveDex()));
    } catch (e) { log(`erro: ${e.message}`); } finally { rmSync(marca, { force: true }); }
  }
  process.exit(0);
}
