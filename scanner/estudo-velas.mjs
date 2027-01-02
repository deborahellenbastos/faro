// 01/01/2027 21:19 (Kerah: "o Faro já tem histórico de moedas que foram top do dia; o robô deveria ter estudado os padrões de candle para antecipar, saber ler tendência e fazer as entradas").
// Tira "fotos" das velas de 1 min em até 14 momentos de cada uma das 1500 moedas guardadas (as que subiram E as que morreram: só olhar as campeãs ensinaria um padrão que as ruins também têm)
// e anota o que veio depois. O corte sai da comparação, aprendendo em uma parte das moedas e conferindo em outra, mais nova. Só leitura, não compra nada
import { readFileSync, writeFileSync, renameSync, readdirSync } from 'node:fs'; import { gunzipSync } from 'node:zlib'; import { createHash } from 'node:crypto'; import { fileURLToPath } from 'node:url'; import path from 'node:path'; import { J, U5, ARQ2, passada, sairCom, retratoPavios, simularPavio } from './meu-jeito.mjs'; import { PADROES, padroes, emBits, mme, juntarVelas } from './padroes.mjs';
const MIN = 60000, EU = fileURLToPath(import.meta.url), DIR = () => process.env.FARO_ESTADO || process.env.FARO_PUSH_DIR || '/var/lib/faro'; export const ARQ = () => path.join(DIR(), 'estudo-velas.json'), FOTOS = 14;
export const CAMPOS = ['pavCima', 'pavCima3', 'pavCima5', 'pavBaixo', 'pavBaixo3', 'pavBaixo5', 'volXmed3', 'vol3X3', 'quedaVerm', 'recupera', 'vermSeguidas', 'vermXcorpos', 'var1', 'var3', 'var5', 'var10', 'verdes5', 'verdes10', 'corpo3', 'fundosSubindo', 'abaixoTopo', 'vezesNasc', 'desdeTopoMin', 'vol5', 'minSemNegocio10', 'idade', 'mcap', 'padroes1', 'padroes5', 'resultado', 'max30', 'max360'];
const hash = (x) => parseInt(createHash('md5').update(x).digest('hex').slice(0, 8), 16);
export function porMinuto(q) { const M = []; for (const x of q) { const t = Math.floor(x[0] / MIN) * MIN, u = M[M.length - 1]; if (u && u[0] === t) { u[2] = Math.max(u[2], x[2]); u[3] = Math.min(u[3], x[3]); u[4] = x[4]; u[5] += x[5]; } else M.push([t, x[1], x[2], x[3], x[4], x[5]]); } return M; }
// Só com o que já dava para ver na hora: velas até i, todas fechadas
export function foto(M, i) {
  const c = M[i][4], v = (n) => { const a = M[Math.max(0, i - n)]; return Math.round((c / a[4] - 1) * 100); }, ult = (n) => M.slice(Math.max(0, i - n + 1), i + 1), verdes = (n) => ult(n).filter((x) => x[4] > x[1]).length; let topo = 0, it = 0; for (let k = 0; k <= i; k++) if (M[k][2] > topo) { topo = M[k][2]; it = k; }
  const corpo = ult(3).map((x) => (x[2] > x[3] ? Math.abs(x[4] - x[1]) / (x[2] - x[3]) * 100 : 0)), U = ult(5); let f = 0; for (let k = 1; k < U.length; k++) if (U[k][3] > U[k - 1][3]) f++;
  return [...retratoPavios(M, i), v(1), v(3), v(5), v(10), verdes(5), verdes(10), Math.round(corpo.reduce((s, x) => s + x, 0) / corpo.length), f, Math.round((1 - c / topo) * 100), +(c / M[0][1]).toFixed(1), Math.round((M[i][0] - M[it][0]) / MIN), Math.round(M.filter((x) => x[0] > M[i][0] - 5 * MIN && x[0] <= M[i][0]).reduce((s, x) => s + x[5], 0)), 10 - M.filter((x) => x[0] > M[i][0] - 10 * MIN && x[0] <= M[i][0]).length, Math.round((M[i][0] - M[0][0]) / MIN), Math.round(c * 1e9)];
}
// Depois: resultado com o stop e o stop móvel do perfil, e o máximo que subiu em 30 e em 360 min ANTES de bater -15%
export function depois(q, at, base = J, fim = Infinity) {
  const k = q.findIndex((x) => x[0] >= at); if (k < 0 || q[k][0] > at + MIN) return null; const ent = q[k][1] * 1.01, chao = ent * (1 - base.stop / 100); let m30 = 0, m360 = 0;
  for (let j = k; j < q.length && q[j][0] < at + 360 * MIN; j++) { if (q[j][3] <= chao) break; const p = Math.round((q[j][2] / ent - 1) * 100); if (q[j][0] < at + 30 * MIN) m30 = Math.max(m30, p); m360 = Math.max(m360, p); }
  return [+sairCom(q, ent, q[k][0], U5.saida, base, fim).r.toFixed(1), m30, m360];
}
export function fotografar(q, fim = Infinity, base = J) {
  const M = porMinuto(q), { B1, B5 } = leitor(M), L = []; for (let i = 5; i < M.length; i++) { if (M[i][4] * 1e9 < base.mcapMin || M[i][0] - M[0][0] > 300 * MIN) continue; const v5 = M.slice(i - 4, i + 1).filter((x) => x[0] > M[i][0] - 5 * MIN).reduce((s, x) => s + x[5], 0); if (v5 >= base.vol5) L.push(i); }
  return L.map((i) => [hash(`${q[0][0]}|${i}`), i]).sort((a, b) => a[0] - b[0]).slice(0, FOTOS + 2).map(([, i]) => { const d = depois(q, M[i][0] + MIN, base, fim); return d && [...foto(M, i), B1(i), B5(i), ...d]; }).filter(Boolean).slice(0, FOTOS);
}
// Padrões das aulas em velas de 1 e de 5 min. O de 5 min só conta com a vela de 5 já fechada
export function leitor(M) {
  const M5 = juntarVelas(M, 5), a = [mme(M, 9), mme(M, 21)], b = [mme(M5, 9), mme(M5, 21)], c1 = new Map(), c5 = new Map(), p5 = (k) => { if (!c5.has(k)) c5.set(k, k < 5 ? 0 : emBits(padroes(M5, k, ...b))); return c5.get(k); };
  return { M5, B1: (i) => { if (!c1.has(i)) c1.set(i, emBits(padroes(M, i, ...a))); return c1.get(i); }, B5: (i) => { const fim = M[i][0] + MIN; let k = M5.length - 1; while (k >= 0 && M5[k][0] + 5 * MIN > fim) k--; return p5(k); }, fechou5: (i) => (M[i][0] + MIN) % (5 * MIN) === 0 };
}
// Cada vez que um padrão aparece: [1 ou 5 min, padrão, idade, mcap, % abaixo do topo, vezes desde o nascimento, todos os padrões de 1, todos os de 5, resultado, máximo em 30, máximo em 360]. No máximo 3 vezes por moeda, com 15 min entre elas
export function aparicoes(q, fim = Infinity, base = J) {
  const M = porMinuto(q), { B1, B5, fechou5 } = leitor(M), L = [], ult = {}, n = {}; let topo = 0;
  for (let i = 0; i < M.length; i++) { topo = Math.max(topo, M[i][1], M[i][4]); if (i < 5 || M[i][4] * 1e9 < base.mcapMin || M[i][0] - M[0][0] > 300 * MIN) continue; const v5 = M.slice(i - 4, i + 1).filter((x) => x[0] > M[i][0] - 5 * MIN).reduce((s, x) => s + x[5], 0); if (v5 < base.vol5) continue;
    const b = { 1: B1(i), 5: fechou5(i) ? B5(i) : 0 }; let d; for (const tf of [1, 5]) PADROES.forEach((p, k) => { const id = `${tf}${p}`; if (!(Math.floor(b[tf] / 2 ** k) % 2) || (n[id] || 0) >= 3 || M[i][0] - (ult[id] || 0) < 15 * MIN) return; if (d === undefined) d = depois(q, M[i][0] + MIN, base, fim); if (!d) return; ult[id] = M[i][0]; n[id] = (n[id] || 0) + 1; L.push([tf, k, Math.round((M[i][0] - M[0][0]) / MIN), Math.round(M[i][4] * 1e9), Math.round((1 - M[i][4] / topo) * 100), +(M[i][4] / M[0][1]).toFixed(1), b[1], B5(i), ...d]); }); }
  return L;
}
// 21:28 (Kerah: "bate com algumas moedas dos tops pra ver os padrões"): as 60 que mais subiram nos últimos 14 dias, na frente, só para mostrar os padrões que apareceram nelas. O corte não sai daqui: sai da comparação com todas
export function campeas(dir, agora, n = 60) { const M = new Map(); for (const f of readdirSync(dir).filter((x) => /^\d{4}-\d\d-\d\d\.jsonl\.gz$/.test(x) && Date.parse(`${x.slice(0, 10)}T00:00:00Z`) > agora - 15 * 86400000)) for (const l of gunzipSync(readFileSync(path.join(dir, f))).toString().split('\n')) { if (!l) continue; let r; try { r = JSON.parse(l); } catch { continue; } const w = r.vida || {}, alto = w.nascPx * (1 + (w.topoPctNasc || 0) / 100) * 1e9; if (r.criada > 0 && alto >= 100000 && alto < 1e9) M.set(r.mint, { mint: r.mint, criada: r.criada, s: r.symbol || null, alto: Math.round(alto) }); } return [...M.values()].sort((a, b) => b.alto - a.alto).slice(0, n); }
const baixar = async (m, to) => { const q = await fetch(`https://datapi.jup.ag/v2/charts/${m}?interval=15_SECOND&to=${to}&candles=1440&type=price&quote=usd`, { signal: AbortSignal.timeout(12000) }); if (!q.ok) throw new Error(`Jupiter ${q.status}`); return ((await q.json())?.candles || []).map((c) => [c.time * 1000, +c.open, +c.high, +c.low, +c.close, +c.volume || 0]); };
if (process.argv[2] === 'tops' && process.argv[1] && EU === path.resolve(process.argv[1])) {
  const A = path.join(DIR(), 'estudo-tops.json'), log = (x) => console.log(`${new Date().toISOString().slice(11, 19)} [estudo] ${x}`); try {
    const L = campeas(process.env.FARO_SIM_ARQUIVO || path.join(DIR(), 'sim-arquivo'), Date.now()), o = []; let ruins = 0; for (const m of L) { try { const fim = m.criada + 6 * 3600000, q = (await baixar(m.mint, Math.min(Date.now(), fim))).filter((x) => x[0] >= m.criada - MIN && x.every(Number.isFinite)).sort((a, b) => a[0] - b[0]); if (q.length >= 8) { let k = 0; q.forEach((x, j) => { if (x[2] > q[k][2]) k = j; }); o.push({ ...m, topoMin: Math.round((q[k][0] - q[0][0]) / MIN), topoMc: Math.round(q[k][2] * 1e9), nascMc: Math.round(q[0][1] * 1e9), ap: aparicoes(q, fim) }); } } catch (e) { if (++ruins > 8) { log(`campeãs: parei (${e.message})`); break; } } await new Promise((r) => setTimeout(r, 2500)); }
    writeFileSync(`${A}.tmp`, JSON.stringify({ at: Date.now(), pronto: true, padroes: PADROES, moedas: o })); renameSync(`${A}.tmp`, A); log(`campeãs: ${o.length} de ${L.length} lidas`); } catch (e) { log(`campeãs: erro ${e.message}`); } process.exit(0);
}
// 23:35: sozinhos, os padrões não ganham do acaso (9.037 momentos; o melhor, fibo 38 a 62% em 5 min, -2,5% contra -10,8%). Falta ver se ajudam JUNTO com a entrada do perfil (2ª verde depois da correção):
// cada compra que a regra faria, com os padrões que já estavam formados no minuto anterior. [idade, mcap, pavio de cima %, volume da 1ª verde / média de 3, padrões de 1 min, de 5 min, resultado]
export function entradas(q, fim = Infinity, base = J) { const s = simularPavio(q, base, fim); if (!s.corpo0) return []; const M = porMinuto(q), { B1, B5 } = leitor(M); return s.corpo0.map((r, k) => { const t = s.retrato?.[k]; if (!t) return null; const i = M.findIndex((x) => Math.round((x[0] - q[0][0]) / MIN) === t[12]); return i > 0 ? [t[12], t[14], t[0], t[6], B1(i - 1), B5(i - 1), r] : null; }).filter(Boolean); }
if (process.argv[2] === 'entradas' && process.argv[1] && EU === path.resolve(process.argv[1])) {
  const A = path.join(DIR(), 'estudo-entradas.json'), log = (x) => console.log(`${new Date().toISOString().slice(11, 19)} [estudo] entradas: ${x}`), salvar = (E) => { const t = `${A}.tmp`; writeFileSync(t, JSON.stringify(E)); renameSync(t, A); }; let E = {}; try { E = JSON.parse(readFileSync(A, 'utf8')); } catch { /* primeira vez */ }
  try { const moedas = JSON.parse(readFileSync(ARQ2(16), 'utf8')).moedas; E.padroes = PADROES; const r = await passada({ moedas, E, salvar, log, VS: [{ id: 'todas' }], horas: 6, pausa: 1500, sim: (c, fim) => { const e = entradas(c, fim); return e.length ? { e, todas: e.map((x) => x[6]) } : {}; }, buscar: baixar }); log(`${r.pronto ? 'PRONTO' : 'parcial'}, ${r.R.length} moedas`); } catch (e) { log(`erro: ${e.message}`); } process.exit(0);
}
if (process.argv[2] === 'rodar' && process.argv[1] && EU === path.resolve(process.argv[1])) {
  const log = (x) => console.log(`${new Date().toISOString().slice(11, 19)} [estudo] ${x}`), salvar = (E) => { const t = `${ARQ()}.tmp`; writeFileSync(t, JSON.stringify(E)); renameSync(t, ARQ()); }; let E = {}; try { E = JSON.parse(readFileSync(ARQ(), 'utf8')); } catch { /* primeira vez */ }
  try {
    const moedas = JSON.parse(readFileSync(ARQ2(16), 'utf8')).moedas; E.campos = CAMPOS; E.padroes = PADROES;
    const r = await passada({ moedas, E, salvar, log, VS: [{ id: 'acaso' }], horas: 6, pausa: 1500, sim: (c, fim) => { const f = fotografar(c, fim); return f.length ? { fotos: f, ap: aparicoes(c, fim), acaso: f.map((x) => x[x.length - 3]) } : {}; },
      buscar: baixar });
    log(`${r.pronto ? 'PRONTO' : 'parcial'}, ${r.R.length} de ${moedas.length} moedas, ${r.R.reduce((s, c) => s + (c.v.fotos?.length || 0), 0)} fotos`);
  } catch (e) { log(`erro: ${e.message}`); }
  process.exit(0);
}
