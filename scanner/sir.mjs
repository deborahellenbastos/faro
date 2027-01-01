// 01/01/2027 16:11 (Kerah: "quero conseguir surfar nessa onda"): moedas lançadas no sir.computer, o site dos robôs que mandam centavos para quem negocia (LM, SAM, faucet, SIR).
// SÓ MEDE, NÃO COMPRA NEM AVISA. Duas partes: o passado (gráfico de cada lançamento, como ela estava aos 2, 5, 10... min e o que fez depois) e o ao vivo (retratos nas
// mesmas idades, com o que o gráfico não guarda: compras, gente, donos, taxa paga e carteiras que receberam). Lê a lista pública do site 1 vez por minuto. Desligar: "sir": { "ligado": false }
import { readFileSync, writeFileSync, renameSync } from 'node:fs'; import { fileURLToPath } from 'node:url'; import path from 'node:path'; import { sairCom, J } from './meu-jeito.mjs'; import { passo as medirDespejo, ARQ as ARQD } from './despejo.mjs';
const MIN = 60000, EU = fileURLToPath(import.meta.url), DIR = () => process.env.FARO_ESTADO || process.env.FARO_PUSH_DIR || '/var/lib/faro'; export const ARQ = () => path.join(DIR(), 'sir.json');
export const IDADES = [2, 5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 360], HORAS = 6;
const n = (x, c = 0) => (Number.isFinite(x) ? +x.toFixed(c) : null);
// Linha do site: [id, tipo, mint, símbolo, nome, para quem, criada, estado, meta, nasceu, ?, mcap em SOL, taxa paga em SOL, carteiras que receberam, robôs, ...]. Campanha é anúncio de moeda de fora
export function lerLista(j) {
  const usd = Number(j?.usd) || 0, M = new Map(); for (const r of Array.isArray(j?.L) ? j.L : []) { if (!Array.isArray(r) || r[1] === 'campaign' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(r[2] || '') || !(r[9] > 0)) continue;
    const x = { m: r[2], s: String(r[3] || '').slice(0, 16), quem: String(r[5] || '').slice(0, 60), at: r[9], mc: n((r[11] || 0) * usd), paga: n(r[12] || 0, 3), inf: r[13] || 0, ag: r[14] || 0 }, y = M.get(x.m); if (!y || x.at < y.at) M.set(x.m, x); }
  return [...M.values()];
}
// c = velas de 1 min [ms, abre, máx, mín, fecha, volume US$]. Uma linha por idade em que já valia US$ 5 mil ou mais
export function retratos(c, at, ate = Infinity) {
  const fim = Math.min(at + HORAS * 3600000 + 10 * MIN, ate), v = c.filter((x) => x[0] >= at - 2 * MIN && x[0] <= fim && x.slice(1, 5).every((y) => y > 0)), out = []; if (v.length < 3) return out;
  for (const a of IDADES) { const t = at + a * MIN, i = v.findLastIndex((x) => x[0] + MIN <= t); if (i < 1 || t - v[i][0] > 4 * MIN || t > ate - 30 * MIN) continue; const px = v[i][4]; if (px * 1e9 < J.mcapMin) continue;
    const A = v.slice(0, i + 1), D = v.slice(i + 1), ent = px * 1.01, topo = Math.max(...A.map((x) => x[2])), soma = (de, ateM) => A.reduce((s, x) => s + (x[0] + MIN > t - de * MIN && x[0] + MIN <= t - ateM * MIN ? x[5] : 0), 0), pico = Math.max(ent, ...D.map((x) => x[2])), k = D.findIndex((x) => x[2] === pico), f = (S, stop) => n(sairCom(c, ent, t, S, { ...J, stop }, fim).r, 1);
    out.push({ a, mc: n(px * 1e9), queda: n((1 - px / topo) * 100), vol: n(soma(1e6, 0)), v5: n(soma(5, 0)), v5a: n(soma(10, 5)), s5: n((px / (v[Math.max(0, i - 5)][4]) - 1) * 100), verdes: A.slice(-5).filter((x) => x[4] > x[1]).length,
      topo: n((pico / ent - 1) * 100), antes: n((Math.min(ent, ...D.slice(0, Math.max(0, k)).map((x) => x[3])) / ent - 1) * 100), fim: D.length ? n((D[D.length - 1][4] / ent - 1) * 100) : -100, r15: f({ liga: 30, dist: 25, min: 5 }, 15), r30: f({ liga: 100, dist: 25, min: 5 }, 30), sem: f({ liga: 100, dist: 25, min: 5 }, 100) }); }
  return out;
}
export const viva = (x) => x.paga >= 0.08 || x.mc >= J.mcapMin; // abaixo disso quase ninguém negociou: conta como morta no começo, sem gastar consulta
// Passado: até 25 moedas por volta. Mede de novo quando completa 6 h
export async function passado(E, L, d, now) {
  const H = (E.H ||= {}); let k = 0; for (const x of [...L].sort((a, b) => b.paga - a.paga)) { if (k >= 25) break; const h = H[x.m], cheia = x.at + HORAS * 3600000 + 10 * MIN; if (now - x.at < 35 * MIN) continue;
    if (h && (h.ate >= cheia || h.morta && !viva(x) || (now < cheia && now - h.ate < 60 * MIN))) continue; const base = { s: x.s, quem: x.quem, at: x.at }; if (!viva(x)) { H[x.m] = { ...base, morta: 1, ate: now }; continue; }
    k++; const ate = Math.min(now, cheia); H[x.m] = { ...base, ate, R: retratos(await d.velas(x.m, ate), x.at, ate) }; await d.espera(600); }
  return k;
}
// Ao vivo: um retrato em cada idade, tirado até 90 s depois dela
export async function aoVivo(E, L, d, now) {
  const V = (E.V ||= {}), Q = []; for (const x of L) { const a = (now - x.at) / MIN; if (a > IDADES[IDADES.length - 1] + 2) continue; const v = (V[x.m] ||= { s: x.s, at: x.at, I: {} }); v.mx = Math.max(v.mx || 0, x.mc || 0); const i = IDADES.findLast((y) => a >= y); if (i && a - i <= 1.6 && !v.I[i] && viva(x)) Q.push([x, v, i]); }
  for (let i = 0; i < Q.length; i += 50) { const B = Q.slice(i, i + 50), R = await d.buscar(B.map(([x]) => x.m)); for (const [x, v, k] of B) { const j = R.find((y) => y?.id === x.m), s = j?.stats5m || {}, au = j?.audit || {};
    v.I[k] = { mc: n(j?.mcap) ?? x.mc, paga: x.paga, inf: x.inf, ag: x.ag, ...(j ? { e: n(s.buyVolume || 0), sai: n(s.sellVolume || 0), nc: s.numBuys || 0, nv: s.numSells || 0, gente: s.numTraders || 0, org: n((s.buyOrganicVolume || 0)), donos: j.holderCount || 0, top: n(au.topHoldersPercentage, 1), robos: n(au.botHoldersPercentage, 1), dev: n(au.devBalancePercentage, 1), criou: au.devMints ?? null } : {}) }; } }
  for (const [m, v] of Object.entries(V)) if (now - v.at > 14 * 86400000) delete V[m]; return Q.length;
}
if (process.argv[2] === 'rodar' && process.argv[1] && EU === path.resolve(process.argv[1])) {
  const log = (s) => console.log(`${new Date().toISOString().slice(11, 19)} [sir] ${s}`), espera = (ms) => new Promise((r) => setTimeout(r, ms)), ate = Date.now() + 9 * MIN; let E = {}; try { E = JSON.parse(readFileSync(ARQ(), 'utf8')); } catch { /* primeira vez */ }
  const pega = async (u) => { const r = await fetch(u, { signal: AbortSignal.timeout(12000) }); if (!r.ok) throw new Error(`${new URL(u).hostname} ${r.status}`); return r.json(); }, salvar = () => { const t = `${ARQ()}.tmp`; writeFileSync(t, JSON.stringify(E)); renameSync(t, ARQ()); };
  const d = { espera, buscar: (L) => pega(`https://datapi.jup.ag/v1/assets/search?query=${L.join(',')}`), velas: async (m, to) => ((await pega(`https://datapi.jup.ag/v2/charts/${m}?interval=1_MINUTE&to=${to}&candles=400&type=price&quote=usd`))?.candles || []).map((c) => [c.time * 1000, +c.open, +c.high, +c.low, +c.close, +c.volume || 0]) };
  // sir-lista.json = lançamentos com menos de 25 min, para o teste da onda (onda.mjs)
  let k = 0; while (Date.now() < ate) { const t0 = Date.now(); try { const L = lerLista(await pega('https://sir.computer/api/coins')); E.at = t0; E.total = L.length; { const t = path.join(DIR(), 'sir-lista.json'); writeFileSync(`${t}.tmp`, JSON.stringify({ at: t0, L: L.filter((x) => t0 - x.at < 25 * MIN) })); renameSync(`${t}.tmp`, t); } if (t0 < (E.pausa || 0)) { salvar(); await espera(Math.max(5000, MIN - (Date.now() - t0))); continue; } const v = await aoVivo(E, L, d, t0); salvar(); const h = await passado(E, L, d, t0); salvar(); if (Date.now() - t0 < 35000) { let P = {}; try { P = JSON.parse(readFileSync(ARQD(), 'utf8')); } catch { /* primeira vez */ } let q = 0; try { q = await medirDespejo(P, d, Date.now()); } finally { writeFileSync(`${ARQD()}.tmp`, JSON.stringify(P)); renameSync(`${ARQD()}.tmp`, ARQD()); } if (q && k % 3 === 0) log(`despejo: ${Object.keys(P.M).length} moedas; ${Object.entries(P.S).map(([a, x]) => `${a}%: ${x.n} (${x.h1}% em 1 h, ${x.dobrou} dobraram)`).join('; ')}`); } if (k++ === 0) log(`${L.length} lançamentos, ${L.filter(viva).length} com negócio; ${Object.keys(E.H || {}).length} medidos, ${h} agora; ${v} retratos ao vivo`); } catch (e) { salvar(); log(`erro: ${e.message}`); if (/^datapi\.jup\.ag (403|429)$/.test(e.message)) { E.pausa = Date.now() + 9 * MIN; salvar(); log('a Jupiter pediu para parar: gráficos voltam em 9 min, a lista da Onda segue'); } else if (/ (403|429)$/.test(e.message)) { log('o site ou a Jupiter pediu para parar: volto em 9 min'); await espera(Math.max(0, ate - Date.now())); break; } } await espera(Math.max(5000, MIN - (Date.now() - t0))); }
  process.exit(0);
}
