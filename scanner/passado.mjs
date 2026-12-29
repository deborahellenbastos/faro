// 24/12 (Kerah: "quero solução para aumentar bastante esse número de 💎"): copia a carteira no PASSADO. Pega as moedas que ela já
// comprou nos últimos 14 dias e refaz a cópia no gráfico: entra 15 s depois da 1ª compra dela, stop -15%, degrau e sai junto na
// 1ª venda dela, com 3,5% de custo (igual à prova do 💎). Derruba as ruins no mesmo dia. 
// 29/12 (Kerah: "pode sim"): agora conta para as 30 cópias do 💎, mas a carteira foi escolhida porque já tinha ganhado, então o passado
// dela parece melhor do que é. Por isso o 💎 pede também moedas fora da escolha com lucro e cópias ao vivo (diamante.mjs, provaCopia)
import { getJson } from './api.mjs';
import { C, CUSTO } from './criterio.mjs';
import { classificar } from './seletividade.mjs';
import { SAIDAS, precoEm, simular } from './sim-vida.mjs';
import { velasJup } from './velas.mjs';
const HORA = 3600000, media = (a) => (a.length ? +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(1) : null), t1 = (v) => `${v > 0 ? '+' : ''}${String(v).replace('.', ',')}`;
export const P = { minN: 10, reprovaN: 15, media: 5, horas: 15 };

// Velas da compra até 15 h depois: Jupiter e, se faltar, o par no GeckoTerminal (pela fila)
export const velasDaCompra = (precos = {}, agora = Date.now()) => async (mint, at) => {
  const ate = Math.min(agora, at + P.horas * HORA), serve = (v) => v?.some((c) => c[0] * 1000 + 60000 > at && c[0] * 1000 < at + 10 * 60000);
  let lim = null; try { const v = await velasJup(mint, { ate }); if (serve(v)) return v; } catch (e) { lim = e; /* em pausa: tenta o outro; se também faltar, avisa quem chamou (achar.mjs espera e repete) */ }
  const pool = precos?.[mint]?.pool; if (!pool) { if (lim) throw lim; return null; }
  const j = await getJson(`https://api.geckoterminal.com/api/v2/networks/solana/pools/${pool}/ohlcv/minute?aggregate=1&limit=1000&before_timestamp=${Math.floor(ate / 1000)}&currency=usd&token=base`, { headers: { accept: 'application/json;version=20230302' }, timeoutMs: 12000, retries: 0 }).catch(() => null);
  const v = (j?.data?.attributes?.ohlcv_list || []).map((c) => c.map(Number)).filter((c) => c.every(Number.isFinite) && c[4] > 0).sort((a, b) => a[0] - b[0]); if (serve(v)) return v; if (lim) throw lim; return null;
};
// 29/12: liquidez sumiu? Só dá para afirmar com a leitura de agora: pool com menos de US$ 300, ou moeda sem par nenhum (fora da pump.fun)
export const semLiquidez = (mint, precos) => { if (!precos || !Object.keys(precos).length) return false; const p = precos[mint]; return p ? p.liqSol != null && p.liq < 300 : !/pump$/.test(mint); };
// Ainda dentro no fim do gráfico, parada há 1 h ou mais e sem liquidez = não vende mais: perda total
const presa = (x, velas, at, agora, seca) => !!(seca && x?.aberta && velas.length && Math.min(agora, at + P.horas * HORA) - velas[velas.length - 1][0] * 1000 >= HORA);
export function copiar(velas, at, vendas = [], seca = false, agora = Date.now()) {
  const t = at + 15000, p = precoEm(t, velas, null); if (!(p?.px > 0)) return null;
  const x = simular(velas, p.px, t, { ...SAIDAS.junto, sairAt: vendas.find((v) => v > t) || null });
  if (presa(x, velas, at, agora, seca)) return -100;
  return x && Math.abs(x.r) <= 1e5 ? +(x.r - CUSTO).toFixed(1) : null;
}
// 28/12 (Kerah: "colocar 5 dólares e ganhar 100%"): entra 15 s depois dela, sem stop, e vende quando dobra. Quem não dobrou vale o último
// preço do gráfico. O ganho para em +100% mesmo que o preço tenha pulado mais, para não inflar
export const dobrou = (r) => (Number.isFinite(r) && r >= -100 ? +(Math.min(r, 100) - CUSTO).toFixed(1) : null);
export function dobrar(velas, at, seca = false, agora = Date.now()) { const t = at + 15000, p = precoEm(t, velas, null); if (!(p?.px > 0)) return null; const x = simular(velas, p.px, t, SAIDAS.m100); return presa(x, velas, at, agora, seca) ? -100 : dobrou(x?.r); }
export function resumirDobra(g) { const n = g.length, s = g.filter((x) => x >= 100 - CUSTO - 0.05).length; return { n, sim: s, pct: n ? Math.round(s / n * 100) : null, media: media(g) }; }
// entradas: [[moeda, hora da 1ª compra, [horas das vendas]], ...]. Um gráfico por moeda serve para as duas medidas
export async function medirEntradas(entradas, velasDe, agora = Date.now(), precos = null) {
  let n = 0, ruim = 0, erros = 0; const L = [], X = [];
  for (const [mint, at, vendas] of entradas) {
    const v = await velasDe(mint, at).catch(() => null); if (!v?.length) { if (++erros >= 6 && !n) break; continue; }
    const r = classificar(v.filter((c) => c[0] * 1000 <= at + 130 * 60000), at, agora, true); if (r) { n++; if (r !== 'ok') ruim++; }
    const seca = semLiquidez(mint, precos), g = copiar(v, at, vendas, seca, agora); if (g != null) L.push([at, g, mint]); const d = dobrar(v, at, seca, agora); if (d != null) X.push(d);
  }
  return { lixo: { n, de: entradas.length, pct: n ? Math.round(ruim / n * 100) : null }, passado: resumir(L), dobra: resumirDobra(X), copias: L };
}
export function resumir(L) {
  const g = [...L].sort((a, b) => a[0] - b[0]).map((x) => x[1]), n = g.length, h = Math.floor(n / 2);
  return { n, dias: new Set(L.map((x) => new Date(x[0] - 3 * HORA).toISOString().slice(0, 10))).size, media: media(g), sem3: n > 3 ? media([...g].sort((a, b) => b - a).slice(3)) : null, m1: media(g.slice(0, h)), m2: media(g.slice(h)), acerto: n ? Math.round(g.filter((x) => x > 0).length / n * 100) : null };
}
export function avaliarPassado(p) {
  if (!p || p.n < P.minN) return { nao: [], obs: [p?.n ? `só ${p.n} moedas com gráfico para simular a cópia` : 'falta simular a cópia nas moedas que ela já comprou'] };
  const txt = `copiar as últimas ${p.n} moedas dela daria ${t1(p.media)}% por moeda`;
  if (p.media <= 0) return p.n >= P.reprovaN ? { nao: [txt], obs: [] } : { nao: [], obs: [txt] };
  if (p.media < P.media) return { nao: [], obs: [`${txt} (mínimo +${P.media}%)`] };
  if (!(p.sem3 > 0)) return { nao: [], obs: [`${txt}, mas sem as 3 melhores dá prejuízo`] };
  return p.m1 > 0 && p.m2 > 0 ? { nao: [], obs: [] } : { nao: [], obs: [`${txt}, mas só em metade do período`] };
}
