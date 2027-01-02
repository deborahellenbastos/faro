// 31/12 18:48 (Kerah: "um ranking das moedas que passaram por ali, tipo DexScreener, com todas das carteiras, análise e recém-nascidas, filtros inteligentes e compra rápida").
// SÓ LEITURA: junta em docs/ranking.json as moedas que passaram pelo Faro nas últimas 24 h e atualiza os números na Jupiter. Não compra e não avisa.
// Moeda barrada (dev na lista negra, golpe, dev que comprou grande) não entra: regra dela de 19/12, "não aparece em lugar nenhum".
// Economia de consulta: as quentes a cada volta de 60 s (até 150), as outras a cada 5 min, as paradas a cada 30 min; 50 moedas por consulta. Recusou (429): para 2 min
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url'; import { barradas, envolvidas } from './analise-fonte.mjs';
const EU = fileURLToPath(import.meta.url), MIN = 60000, H = 60 * MIN, DIR = () => process.env.FARO_PUSH_DIR || '/var/lib/faro', ler = (a, v) => { try { return JSON.parse(readFileSync(a, 'utf8')); } catch { return v; } };
export const FONTE = () => path.join(DIR(), 'ranking-fonte.json'), ARQ = () => path.join(DIR(), 'ranking.json'), SAIDA = () => process.env.FARO_RANKING || path.join(path.dirname(EU), '..', 'docs', 'ranking.json');
export const R = { horas: 24, max: 1500, mostra: 400, quentes: 150, lote: 50, mcapMin: 2000 };
const grava = (a, o) => { mkdirSync(path.dirname(a), { recursive: true }); writeFileSync(`${a}.tmp`, JSON.stringify(o)); renameSync(`${a}.tmp`, a); };
// Moedas do painel (Análise, Radar, reprovadas e das carteiras). Roda dentro da rodada, que é quem tem a lista aberta
export function doPainel(tokens, now) {
  return Object.values(tokens || {}).filter((t) => t?.mint && !t.bloqueado && !t.listaNegra && !t.reprovadaManual && now - (t.firstSeen || 0) < R.horas * H)
    .map((t) => ({ mint: t.mint, symbol: t.symbol || null, name: t.name || null, icon: t.icon || null, at: t.firstSeen, criada: t.pairCreatedAt || null, st: t.status, w: [...new Set((t.seguidaEv || []).filter((x) => x.tipo !== 'venda').map((x) => x.carteira).filter(Boolean))] }));
}
export function gravarFonte(tokens, now) { grava(FONTE(), { at: now, moedas: doPainel(tokens, now) }); }
// E.m = { mint: ficha }. o = por onde passou: c (carteiras), a (Análise e Radar), n (Recém-lançadas)
export function juntar(E, { painel = [], vivo = [], novas = [], acordadas = [], baleias = [] }, now, fora = new Set()) {
  const M = (E.m ||= {}), poe = (mint, o, x) => {
    if (!mint || fora.has(mint)) return; const f = (M[mint] ||= { m: mint, o: '', v1: x.at || now, w: [] }); if (o && !f.o.includes(o)) f.o += o;
    f.s ||= x.symbol || null; f.n ||= x.name || null; f.i ||= x.icon || null; if (x.criada > 0 && !f.c) f.c = x.criada; if (x.st) f.st = x.st; for (const w of x.w || []) if (!f.w.includes(w)) f.w.push(w);
  };
  for (const t of painel) { if (t.w?.length) poe(t.mint, 'c', t); if (t.st !== 'seguida') poe(t.mint, 'a', t); else poe(t.mint, 'c', t); }
  for (const c of vivo) poe(c.mint, 'c', { symbol: c.symbol, icon: c.img, at: c.at, criada: c.criada, w: [c.carteira].filter(Boolean) });
  for (const m of novas) poe(m.mint, 'n', { symbol: m.symbol, name: m.name, icon: m.img, at: m.criada, criada: m.criada });
  // 01/01/2027 21:35 (Kerah, FROQ: "se teve um pico, ela deveria aparecer lá no ranking"): moeda parada que acordou (despertar.mjs) volta para o Ranking por 24 h, mesmo tendo chegado ao Faro há mais tempo
  for (const a of acordadas) { if (a.env || !(now - a.at < R.horas * H)) continue; poe(a.m, 'a', { symbol: a.s, at: a.visto }); if (M[a.m] && a.at >= (M[a.m].ac || 0)) { M[a.m].ac = a.at; M[a.m].ak = a.k || null; } }
  for (const f of Object.values(M)) delete f.bl; // 01/01 22:08 (Kerah): moeda que uma baleia do grupo das vigias comprou nas últimas 24 h ganha o selo e entra na lista
  for (const a of baleias) { if (!(now - a.at < R.horas * H)) continue; poe(a.mint, 'b', { symbol: a.sym, at: a.at }); const f = M[a.mint]; if (f) { f.bl = [...new Set([...(f.bl || []), ...(a.quem || []).map((q) => q.w)])]; f.ba = Math.max(f.ba || 0, a.at); } }
  for (const m of Object.keys(M)) if (fora.has(m) || now - Math.max(M[m].v1, M[m].ac || 0, M[m].bl ? M[m].ba : 0) > R.horas * H) delete M[m];
  const L = Object.values(M); if (L.length > R.max) for (const x of L.sort((a, b) => Number(viva(b, now)) - Number(viva(a, now)) || b.v1 - a.v1).slice(R.max)) delete M[x.m];
  return E;
}
export const viva = (f, now) => (f.u ? f.mc >= R.mcapMin && (f.b?.[1] || 0) + (f.x?.[1] || 0) > 0 : now - f.v1 < 20 * MIN);
export function escolher(E, now) { // o que consultar nesta volta
  const L = Object.values(E.m || {}), nova = L.filter((f) => !f.u && !(f.t > now - 5 * MIN)), v = L.filter((f) => f.u && viva(f, now)).sort((a, b) => (b.v?.[0] || 0) - (a.v?.[0] || 0) || (b.v?.[1] || 0) - (a.v?.[1] || 0));
  const quentes = v.slice(0, R.quentes).filter((f) => now - f.u >= 50000), mornas = v.slice(R.quentes).filter((f) => now - f.u >= 5 * MIN), frias = L.filter((f) => f.u && !viva(f, now) && now - f.u >= 30 * MIN);
  return [...new Set([...nova, ...quentes, ...mornas, ...frias])].map((f) => f.m);
}
const n1 = (x) => (Number.isFinite(Number(x)) ? +Number(x).toFixed(1) : 0), n0 = (x) => Math.round(Number(x) || 0);
export function aplicar(E, pedidas, lista, now, solUsd = 0) { // lista = resposta da Jupiter
  const por = new Map((Array.isArray(lista) ? lista : []).map((x) => [x?.id, x]));
  for (const mint of pedidas) { const f = E.m?.[mint], x = por.get(mint); if (!f) continue; f.t = now; if (!(Number(x?.usdPrice) > 0)) continue;
    const S = [x.stats5m, x.stats1h, x.stats6h, x.stats24h].map((s) => s || {}); f.u = now; f.p = Number(x.usdPrice); f.mc = n0(x.mcap || x.fdv); f.lq = n0(x.liquidity); f.h = x.holderCount || 0;
    f.s = x.symbol || f.s; f.n = x.name || f.n; f.i = f.i || x.icon || null; const c = Date.parse(x.firstPool?.createdAt || x.createdAt || ''); if (c > 0) f.c = c;
    f.g = S.map((s) => n1(s.priceChange)); f.v = S.map((s) => n0((s.buyVolume || 0) + (s.sellVolume || 0))); f.b = S.map((s) => s.numBuys || 0); f.x = S.map((s) => s.numSells || 0); f.e = [n0(S[0].buyVolume), n0(S[0].sellVolume)];
    f.dv = n1(x.audit?.devBalancePercentage); f.t10 = n1(x.audit?.topHoldersPercentage); f.top = Math.max(f.top || 0, f.p);
    // 31/12 19:30 (rug da ANTS PASSPORT e da NSA CIPHER GOBLIN na compra rápida): sem plataforma de lançamento, quem criou a moeda montou o mercado e pode tirar o dinheiro de dentro
    f.lp = x.launchpad ? 1 : 0; f.sus = x.audit?.isSus ? 1 : 0; if (x.launchpad !== 'pump.fun') delete f.px0;
    if (!f.px0 && x.launchpad === 'pump.fun' && /pump$/.test(mint) && solUsd > 0) f.px0 = 27.96 * solUsd / 1e9; // lançamento da pump.fun: 27,96 SOL de market cap, a mesma conta do painel
  }
  return E;
}
export function montar(E, now) { // o que o painel lê: só as vivas; as mais movimentadas e as que mais subiram
  const L = Object.values(E.m || {}).filter((f) => f.u && viva(f, now)), nasc = (f) => (f.px0 > 0 ? n1((f.p / f.px0 - 1) * 100) : null), S = new Set();
  const topo = (fn, k) => [...L].sort((a, b) => fn(b) - fn(a)).slice(0, k).forEach((f) => S.add(f));
  topo((f) => f.v[1], 150); topo((f) => f.v[0], 60); topo((f) => f.v[3], 80); topo((f) => f.g[0], 40); topo((f) => f.g[1], 60); topo((f) => f.g[3], 60); topo((f) => nasc(f) ?? -1, 60); topo((f) => f.c || 0, 60); topo((f) => f.w.length, 40); for (const f of L) if (now - (f.ac || 0) < 6 * H || f.bl) S.add(f);
  return { at: now, total: Object.keys(E.m || {}).length, vivas: L.length, moedas: [...S].sort((a, b) => Number(now - (b.ac || 0) < 6 * H || !!b.bl) - Number(now - (a.ac || 0) < 6 * H || !!a.bl)).slice(0, R.mostra).map((f) => ({ m: f.m, ...(now - (f.ac || 0) < 6 * H ? { ac: f.ac, ak: f.ak } : {}), ...(f.bl ? { bl: f.bl.length } : {}), s: f.s, n: f.n, i: f.i, c: f.c || null, v1: f.v1, o: f.o, w: f.w.length, st: f.st || null, p: f.p, mc: f.mc, lq: f.lq, h: f.h, g: [...f.g, nasc(f)], v: f.v, b: f.b, x: f.x, e: f.e, dv: f.dv, t10: f.t10, lp: f.lp, sus: f.sus, q: f.top > 0 ? n1((1 - f.p / f.top) * 100) : 0 })) };
}
export async function volta(E, d, now) {
  juntar(E, d.fontes(now), now, d.fora()); const alvo = escolher(E, now); let ok = 0;
  if (!(E.pausa > now)) for (let i = 0; i < alvo.length; i += R.lote) { const L = alvo.slice(i, i + R.lote); try { aplicar(E, L, await d.buscar(L), now, d.solUsd()); ok += L.length; } catch (e) { E.pausa = now + 2 * MIN; d.log(`parei por 2 min: ${e.message}`); break; } await d.espera(700); }
  const o = montar(E, now), env = d.envolvidas?.(); if (env) for (const x of o.moedas) if (env.has(x.m)) x.env = 1; d.salvar(E, o); return { alvo: alvo.length, ok, ...o };
}
if (process.argv[2] === 'rodar' && process.argv[1] && EU === path.resolve(process.argv[1])) {
  const log = (s) => console.log(`${new Date().toISOString().slice(11, 19)} [ranking] ${s}`), espera = (ms) => new Promise((r) => setTimeout(r, ms)), ate = Date.now() + 9 * MIN; // sai sozinho e a rodada religa: assim pega código novo
  let E = ler(ARQ(), {}), sol = 0, n = 0; const recente = (j, m) => (j?.at && Date.now() - j.at < m * MIN ? j : {});
  const d = { log, espera, fora: () => barradas(), envolvidas, /* 02/01 06:50: as de dono de golpe antigo saem do Ranking */ solUsd: () => sol, salvar: (E0, o) => { grava(ARQ(), E0); grava(SAIDA(), o); },
    fontes: () => ({ painel: recente(ler(FONTE(), {}), 30).moedas || [], vivo: recente(ler(path.join(DIR(), 'ao-vivo.json'), {}), 15).compras || [], novas: recente(ler(path.join(DIR(), 'nascimentos.json'), {}), 15).moedas || [], acordadas: ler(path.join(process.env.FARO_ESTADO || DIR(), 'despertar.json'), {}).ev || [], baleias: (ler(path.join(process.env.FARO_ESTADO || DIR(), 'vigias.json'), {}).avisos || []).filter((a) => a.g === 'baleias') }),
    buscar: async (L) => { const r = await fetch(`https://datapi.jup.ag/v1/assets/search?query=${L.join(',')}`, { signal: AbortSignal.timeout(10000) }); if (!r.ok) throw new Error(`Jupiter ${r.status}`); return r.json(); } };
  while (Date.now() < ate) {
    const t0 = Date.now(); try { if (!sol) sol = Number((await d.buscar(['So11111111111111111111111111111111111111112']))?.[0]?.usdPrice) || 0; const r = await volta(E, d, t0); if (n++ === 0) log(`${r.total} moedas nas últimas 24 h, ${r.vivas} vivas, ${r.moedas.length} no ranking (${r.ok} consultadas)`); } catch (e) { log(`erro: ${e.message}`); }
    await espera(Math.max(5000, MIN - (Date.now() - t0)));
  }
  process.exit(0);
}
