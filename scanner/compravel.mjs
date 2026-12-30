// 30/12 (Kerah: "se eu colocasse 15 dólares hoje, quais as melhores?"): a cópia testada contava moedas que a compra de verdade NUNCA compraria
// (dev da lista negra ou dev em série). E a 4o64, a melhor do teste, só comprava moedas de UM dev (168 moedas criadas), 2 s depois de nascerem:
// ligada a ele, quem copia é quem paga a saída dela. Aqui cada moeda ganha o dev (Jupiter) e saem duas contas:
//   compra: a mesma prova, só com as moedas que o Faro compraria. mesmoDev: quantas moedas dela são do mesmo dev
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import path from 'node:path';
const DIR = () => process.env.FARO_ESTADO || process.env.FARO_PUSH_DIR || '/var/lib/faro', ARQ = () => path.join(DIR(), 'devs-moedas.json');
export const K = { maxAnt: 5, minN: 8, devN: 4, devPct: 50, segundos: 10, porVez: 50, chamadas: 12, valeDias: 60 };
const DIA = 86400000, md = (a) => (a.length ? +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(1) : null);
const ler = () => { try { return JSON.parse(readFileSync(ARQ(), 'utf8')); } catch { return {}; } };
// Dev de cada moeda: { mint: [dev, quantas moedas ele já criou, hora em que ela nasceu, lida em] }. Guarda em arquivo; a que não veio tenta de novo em 1 dia
export async function lerDevs(mints, { buscar = fetch, agora = Date.now(), log = () => {} } = {}) {
  const E = ler(); for (const [m, x] of Object.entries(E)) if (agora - x[3] > (x[0] ? K.valeDias : 1) * DIA) delete E[m];
  const faltam = [...new Set(mints)].filter((m) => !E[m]); let n = 0;
  for (let i = 0; i < faltam.length && n < K.chamadas; i += K.porVez, n++) {
    const L = faltam.slice(i, i + K.porVez);
    try {
      const r = await buscar(`https://datapi.jup.ag/v1/assets/search?query=${L.join(',')}`, { signal: AbortSignal.timeout(12000) }); if (!r.ok) throw new Error(`Jupiter respondeu ${r.status}`);
      const j = await r.json(); if (!Array.isArray(j)) throw new Error('resposta sem lista'); const v = Object.fromEntries(j.map((a) => [a.id, a]));
      for (const m of L) { const a = v[m]; E[m] = [a?.dev || null, Number.isFinite(a?.audit?.devMints) ? a.audit.devMints : null, Date.parse(a?.firstPool?.createdAt || a?.createdAt) || null, agora]; }
    } catch (e) { log(`dev das moedas: ${e.message}`); break; }
  }
  if (n) { mkdirSync(DIR(), { recursive: true }); const t = `${ARQ()}.${process.pid}.tmp`; writeFileSync(t, JSON.stringify(E)); renameSync(t, ARQ()); }
  return E;
}
// copias: { moeda: [hora, %] }. barrada(dev, moeda) = está na lista negra. As moedas sem dev conhecido não entram na conta (de = as conhecidas)
export function medirCompra(copias, devs, barrada = () => false, max = K.maxAnt) {
  const por = {}, g = [], L = Object.entries(copias || {}).filter(([m]) => devs[m]?.[0]); let logo = 0;
  for (const [m, [at, r]] of L) {
    const [dev, criou, nasc] = devs[m]; por[dev] = (por[dev] || 0) + 1; if (nasc && at >= nasc && at - nasc <= K.segundos * 1000) logo++;
    if (!barrada(dev, m) && !(criou > max + 1)) g.push(r); // criou conta também esta moeda
  }
  const [dev, n] = Object.entries(por).sort((a, b) => b[1] - a[1])[0] || [null, 0], s = [...g].sort((a, b) => b - a);
  return { de: L.length, total: Object.keys(copias || {}).length, n: g.length, media: md(g), sem3: g.length > 3 ? md(s.slice(3)) : null, acerto: g.length ? Math.round(g.filter((x) => x > 0).length / g.length * 100) : null, logo,
    mesmoDev: n >= K.devN && n / L.length * 100 >= K.devPct ? { dev, n, de: L.length } : null };
}
