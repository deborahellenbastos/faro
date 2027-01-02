// 01/01/2027 21:19 (Kerah: "o Faro já tem histórico de moedas que foram top do dia; o robô deveria ter estudado os padrões de candle para antecipar, saber ler tendência e fazer as entradas").
// Tira "fotos" das velas de 1 min em até 14 momentos de cada uma das 1500 moedas guardadas (as que subiram E as que morreram: só olhar as campeãs ensinaria um padrão que as ruins também têm)
// e anota o que veio depois. O corte sai da comparação, aprendendo em uma parte das moedas e conferindo em outra, mais nova. Só leitura, não compra nada
import { readFileSync, writeFileSync, renameSync } from 'node:fs'; import { createHash } from 'node:crypto'; import { fileURLToPath } from 'node:url'; import path from 'node:path'; import { J, U5, ARQ2, passada, sairCom, retratoPavios } from './meu-jeito.mjs';
const MIN = 60000, EU = fileURLToPath(import.meta.url), DIR = () => process.env.FARO_ESTADO || process.env.FARO_PUSH_DIR || '/var/lib/faro'; export const ARQ = () => path.join(DIR(), 'estudo-velas.json'), FOTOS = 14;
export const CAMPOS = ['pavCima', 'pavCima3', 'pavCima5', 'pavBaixo', 'pavBaixo3', 'pavBaixo5', 'volXmed3', 'vol3X3', 'quedaVerm', 'recupera', 'vermSeguidas', 'vermXcorpos', 'var1', 'var3', 'var5', 'var10', 'verdes5', 'verdes10', 'corpo3', 'fundosSubindo', 'abaixoTopo', 'vezesNasc', 'desdeTopoMin', 'vol5', 'minSemNegocio10', 'idade', 'mcap', 'resultado', 'max30', 'max360'];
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
  const M = porMinuto(q), L = []; for (let i = 5; i < M.length; i++) { if (M[i][4] * 1e9 < base.mcapMin || M[i][0] - M[0][0] > 300 * MIN) continue; const v5 = M.slice(i - 4, i + 1).filter((x) => x[0] > M[i][0] - 5 * MIN).reduce((s, x) => s + x[5], 0); if (v5 >= base.vol5) L.push(i); }
  return L.map((i) => [hash(`${q[0][0]}|${i}`), i]).sort((a, b) => a[0] - b[0]).slice(0, FOTOS + 2).map(([, i]) => { const d = depois(q, M[i][0] + MIN, base, fim); return d && [...foto(M, i), ...d]; }).filter(Boolean).slice(0, FOTOS);
}
if (process.argv[2] === 'rodar' && process.argv[1] && EU === path.resolve(process.argv[1])) {
  const log = (x) => console.log(`${new Date().toISOString().slice(11, 19)} [estudo] ${x}`), salvar = (E) => { const t = `${ARQ()}.tmp`; writeFileSync(t, JSON.stringify(E)); renameSync(t, ARQ()); }; let E = {}; try { E = JSON.parse(readFileSync(ARQ(), 'utf8')); } catch { /* primeira vez */ }
  try {
    const moedas = JSON.parse(readFileSync(ARQ2(16), 'utf8')).moedas; E.campos = CAMPOS;
    const r = await passada({ moedas, E, salvar, log, VS: [{ id: 'acaso' }], horas: 6, pausa: 1500, sim: (c, fim) => { const f = fotografar(c, fim); return f.length ? { fotos: f, acaso: f.map((x) => x[x.length - 3]) } : {}; },
      buscar: async (m, to) => { const q = await fetch(`https://datapi.jup.ag/v2/charts/${m}?interval=15_SECOND&to=${to}&candles=1440&type=price&quote=usd`, { signal: AbortSignal.timeout(12000) }); if (!q.ok) throw new Error(`Jupiter ${q.status}`); return ((await q.json())?.candles || []).map((c) => [c.time * 1000, +c.open, +c.high, +c.low, +c.close, +c.volume || 0]); } });
    log(`${r.pronto ? 'PRONTO' : 'parcial'}, ${r.R.length} de ${moedas.length} moedas, ${r.R.reduce((s, c) => s + (c.v.fotos?.length || 0), 0)} fotos`);
  } catch (e) { log(`erro: ${e.message}`); }
  process.exit(0);
}
