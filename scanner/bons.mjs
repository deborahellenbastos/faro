// 29/12 (Kerah: "a gente coloca devs e carteiras na lista negra, mas não deveríamos ter o contrário também?"): LISTA BOA.
//  pés-quentes = seguidas que compram cedo (30 min ou mais antes do topo) em moedas boas, bem acima das outras na mesma época
//  dev bom     = 2 ou mais moedas com 24 h de vida, fora da curva, que ainda têm liquidez e valor, e que não é fábrica de moeda
//  rever       = dev da lista negra cuja moeda segue viva e com valor: só sugestão, quem tira é a Kerah (devsLiberados)
// Moeda boa = subiu 1.000% ou mais desde o nascimento, com o topo depois de 1 h de vida (arquivo da simulação).
// SÓ AVISO: não compra, não passa por cima da segurança nem da lista negra. O aviso e a medição ficam em vigias.mjs
import { createReadStream, readFileSync, writeFileSync, renameSync, mkdirSync, readdirSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { createGunzip } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const EU = fileURLToPath(import.meta.url), DIA = 86400000, MIN = 60000;
export const G = { dias: 14, altaPct: 1000, topoMin: 60, antesMin: 30, minMoedas: 40, minBoas: 4, vezes: 3, maxPes: 12, devVivas: 2, devMax: 50, devTaxa: 0.2, liq: 5000, mcap: 30000, reverLiq: 10000, stDia: 20, devVale: 7, aCadaH: 6 };
const DIR = () => process.env.FARO_ESTADO || process.env.FARO_PUSH_DIR || '/var/lib/faro', SAIDA = () => process.env.FARO_BONS || path.join(path.dirname(EU), '..', 'docs', 'bons.json');
export const ARQ = () => path.join(DIR(), 'bons.json');
const ler = (a, v) => { try { return JSON.parse(readFileSync(a, 'utf8')); } catch { return v; } }, gravar = (a, j) => { mkdirSync(path.dirname(a), { recursive: true }); const t = `${a}.${process.pid}.tmp`; writeFileSync(t, JSON.stringify(j)); renameSync(t, a); };
export const ehBoa = (v, g = G) => !!v && v.topoPctNasc >= g.altaPct && v.minAteTopo >= g.topoMin;
// Só o que interessa de cada moeda: a 1ª compra de cada carteira e o topo
export function resumirMoeda(m, g = G) {
  const p = {}; for (const [w, t, at] of m.ev || []) if (t === 'c' && w[0] !== '_' && !(p[w] <= at)) p[w] = at;
  const v = m.vida || {}; return { mint: m.mint, sym: m.symbol || null, p, boa: ehBoa(v, g), topoAt: v.topoAt || 0, alta: v.topoPctNasc ?? null, nasc: v.nascAt || m.criada || 0 };
}
export async function lerMoedas(dir, agora, g = G) {
  const out = new Map(); let nomes = []; try { nomes = readdirSync(dir).filter((f) => /^\d{4}-\d\d-\d\d\.jsonl\.gz$/.test(f) && Date.parse(`${f.slice(0, 10)}T00:00:00Z`) > agora - (g.dias + 1) * DIA).sort(); } catch { return []; }
  for (const f of nomes) try { const r = createInterface({ input: createReadStream(path.join(dir, f)).pipe(createGunzip()), crlfDelay: Infinity }); for await (const l of r) { if (!l) continue; try { const m = JSON.parse(l); if (m.mint) out.set(m.mint, resumirMoeda(m, g)); } catch { /* linha cortada */ } } } catch { /* arquivo ruim: segue */ }
  return [...out.values()];
}
// A comparação é com as moedas que as OUTRAS seguidas compraram na mesma época, porque tem semana com muito mais moeda boa
export function medirPes(moedas, agora, g = G) {
  const W = new Map(), cedo = (m, at) => m.boa && at <= m.topoAt - g.antesMin * MIN;
  for (const m of moedas) for (const [w, at] of Object.entries(m.p)) { if (m.boa && !cedo(m, at)) continue; if (!W.has(w)) W.set(w, []); W.get(w).push([at, m]); }
  const datadas = moedas.map((m) => [Math.min(...Object.values(m.p)), m]).filter(([at]) => Number.isFinite(at)), out = [];
  for (const [w, l] of W) {
    const n = l.length, v = l.filter(([, m]) => m.boa).length; if (n < g.minMoedas || v < g.minBoas) continue;
    const de = Math.min(...l.map((x) => x[0])), ate = Math.max(...l.map((x) => x[0])), outras = datadas.filter(([at, m]) => at >= de && at <= ate && !(w in m.p)); if (outras.length < 100) continue;
    const base = outras.filter(([, m]) => m.boa).length / outras.length, taxa = v / n; if (taxa < g.vezes * Math.max(base, 0.002) || agora - ate > 3 * DIA) continue;
    // nas duas metades do período: uma sorte só não basta
    const s = [...l].sort((a, b) => a[0] - b[0]), h = Math.floor(n / 2); if (!s.slice(0, h).some(([, m]) => m.boa) || !s.slice(h).some(([, m]) => m.boa)) continue;
    out.push({ w, n, boas: v, taxa: +(taxa * 100).toFixed(1), base: +(base * 100).toFixed(1), de, moedas: s.filter(([, m]) => m.boa).slice(-6).map(([, m]) => m.sym) });
  }
  return out.sort((a, b) => b.taxa / Math.max(b.base, 0.2) - a.taxa / Math.max(a.base, 0.2)).slice(0, g.maxPes);
}
// Moedas do dev no Solana Tracker (/deployer/{carteira}): valor e liquidez de AGORA, então "viva" quer dizer que segurou
export function classificarDev(j, agora, g = G) {
  const ms = (t) => (t > 1e12 ? t : t * 1000), L = (j?.tokens || []).filter((t) => t?.mint), total = Math.max(Number(j?.total) || 0, L.length);
  const vivas = L.filter((t) => !/^pump-?fun$/i.test(t.market || '') && t.liquidityUsd >= g.liq && t.marketCapUsd >= g.mcap && agora - ms(t.createdAt || 0) >= DIA);
  const v = !total ? 'sem dados' : total > g.devMax ? 'fábrica' : vivas.length >= g.devVivas && vivas.length / total >= g.devTaxa ? 'bom' : vivas.length ? 'uma viva' : 'nada vivo';
  return { v, total, vivas: vivas.length, nomes: vivas.sort((a, b) => b.marketCapUsd - a.marketCapUsd).slice(0, 5).map((t) => t.symbol) };
}
const DURO = /dev com hist[óo]rico|golpe|sem liquidez|insiders/i; // motivos que não são só do gráfico
// Banidos cuja moeda boa segue viva com 24 h ou mais. negra: { dev: { mint, funil, at } }; P: preços do DexScreener
export function paraRever(boas, negra, P, agora, g = G) {
  const out = []; const por = new Map(boas.map((m) => [m.mint, m]));
  for (const [dev, x] of Object.entries(negra)) { const m = por.get(x?.mint), p = P[x?.mint]; if (!m || !(p?.liq >= g.reverLiq) || !(p.mcap >= g.mcap) || agora - (m.nasc || agora) < DIA) continue; out.push({ dev, mint: m.mint, sym: m.sym || p.sym, mcap: p.mcap, liq: Math.round(p.liq), funil: x.funil || null, banido: x.at || null, hist: DURO.test(x.funil || '') }); }
  return out.sort((a, b) => a.hist - b.hist || b.mcap - a.mcap).slice(0, 30);
}
// d: { moedas(), criador(mint), dev(carteira) ou null, precos(mints), negra(), log }
export async function passada(d, agora = Date.now(), g = G) {
  const E = ler(ARQ(), { devs: {} }), log = d.log || (() => {}); E.devs ||= {}; if (E.ver === 2 && agora - (E.at || 0) < g.aCadaH * 3600000) return null; E.ver = 2;
  const L = await d.moedas(); if (!L.length) return null; const boas = L.filter((m) => m.boa), hoje = new Date(agora - 3 * 3600000).toISOString().slice(0, 10); if (E.uso?.dia !== hoje) E.uso = { dia: hoje, n: 0 };
  E.pes = medirPes(L, agora, g); E.boas = boas.length; E.moedas = L.length; let criadores = 0;
  if (d.dev) for (const m of [...boas].sort((a, b) => b.topoAt - a.topoAt)) {
    if (E.uso.n >= g.stDia || criadores >= 60) break; criadores++; const c = await d.criador(m.mint).catch(() => null); if (!c || agora - (E.devs[c]?.at || 0) < g.devVale * DIA) continue;
    E.uso.n++; try { E.devs[c] = { at: agora, de: m.sym, ...classificarDev(await d.dev(c), agora, g) }; if (E.devs[c].v === 'bom') log(`🌟 dev bom: ${c.slice(0, 6)} (${E.devs[c].vivas} de ${E.devs[c].total} moedas vivas: ${E.devs[c].nomes.join(', ')})`); } catch (e) { log(`dev ${c.slice(0, 4)}: ${e.message}`); if (/HTTP (401|402|403|429)|limite/.test(e.message)) break; }
  }
  for (const [c, x] of Object.entries(E.devs)) if (agora - x.at > 30 * DIA) delete E.devs[c];
  const N = await d.negra(), mb = new Set(boas.map((m) => m.mint)), alvo = Object.values(N).map((x) => x?.mint).filter((m) => mb.has(m)); E.negraBoas = alvo.length; E.rever = paraRever(boas, N, alvo.length ? await d.precos(alvo) : {}, agora, g);
  E.at = agora; gravar(ARQ(), E); const bom = Object.entries(E.devs).filter(([, x]) => x.v === 'bom');
  gravar(SAIDA(), { at: agora, moedas: E.moedas, boas: E.boas, pes: E.pes, devs: bom.map(([dev, x]) => ({ dev, total: x.total, vivas: x.vivas, nomes: x.nomes })), devsMedidos: Object.keys(E.devs).length, fabricas: Object.values(E.devs).filter((x) => x.v === 'fábrica').length, negraBoas: E.negraBoas, rever: E.rever });
  log(`lista boa: ${E.boas} moedas boas em ${E.moedas}, ${E.pes.length} pés-quentes (${E.pes.map((p) => `${p.w.slice(0, 4)} ${p.taxa}% x ${p.base}%`).join(', ')}), ${bom.length} devs bons de ${Object.keys(E.devs).length} medidos, ${E.rever.length} banidos para rever`);
  return E;
}
// Leitura barata para os outros processos (relê a cada minuto)
let _c = { at: 0, j: null };
export function listaBoa(agora = Date.now()) { if (agora - _c.at > MIN || agora < _c.at) _c = { at: agora, j: ler(ARQ(), null) }; return { pes: new Map((_c.j?.pes || []).map((p) => [p.w, p])), devs: new Map(Object.entries(_c.j?.devs || {}).filter(([, x]) => x.v === 'bom')) }; }
