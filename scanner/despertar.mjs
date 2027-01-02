// 01/01/2027 21:25 (Kerah, FROQ: 28 h parada na Análise, acordou às 19:00, foi de US$ 15 mil a 41 mil em 15 min e o Faro só a viu no Radar às 20:52: "será que o robô não tá deixando partes do Faro sem olhar?").
// Moeda com mais de 12 h na Análise só era relida a cada 12 a 28 min. Aqui TODAS as da Análise, do Radar e das carteiras (até 72 h no Faro) são olhadas a cada minuto no DexScreener, só para saber se uma parada voltou a andar.
// Acordou: a rodada seguinte analisa na hora (despertar.json, pedidas), e a moeda é medida 5, 15, 60 e 360 min depois. NÃO compra e NÃO avisa: o aviso só entra se a medida mostrar que vale
import { readFileSync, writeFileSync, renameSync } from 'node:fs'; import { fileURLToPath } from 'node:url'; import path from 'node:path';
const MIN = 60000, EU = fileURLToPath(import.meta.url), DIR = () => process.env.FARO_ESTADO || process.env.FARO_PUSH_DIR || '/var/lib/faro'; export const ARQ = () => path.join(DIR(), 'despertar.json'), FONTE = () => path.join(DIR(), 'despertar-fonte.json');
export const D = { horas: 72, max: 1500, idadeMin: 120, mcap: 8000, liq: 2500, vol5: 1500, vezes: 4, quieta5: 800, compras5: 25, sobe5: 8, sobe1h: 25, repete: 120 }, DEPOIS = [5, 15, 60, 360];
const grava = (a, o) => { writeFileSync(`${a}.tmp`, JSON.stringify(o)); renameSync(`${a}.tmp`, a); };
export function daLista(tokens, now, o = D) { return Object.values(tokens || {}).filter((t) => t?.mint && !t.bloqueado && !t.listaNegra && !t.reprovadaManual && ['nova', 'aguardando', 'aprovada', 'seguida'].includes(t.status) && now - (t.firstSeen || 0) < o.horas * 60 * MIN).sort((a, b) => (b.firstSeen || 0) - (a.firstSeen || 0)).slice(0, o.max).map((t) => [t.mint, t.symbol || null, t.firstSeen || now, t.status]); }
export const gravarFonte = (tokens, now) => grava(FONTE(), { at: now, L: daLista(tokens, now) });
// p = par mais líquido no DexScreener. Parada = nos 55 min anteriores negociou pouco a cada 5 min. null = não acordou
export function acordou(p, visto, now, o = D) {
  const v5 = Number(p?.volume?.m5) || 0, antes = Math.max(0, (Number(p?.volume?.h1) || 0) - v5) / 11, c = p?.txns?.m5?.buys || 0, s = p?.txns?.m5?.sells || 0, m5 = Number(p?.priceChange?.m5) || 0, h1 = Number(p?.priceChange?.h1) || 0, mc = p?.marketCap || p?.fdv || 0;
  if (now - visto < o.idadeMin * MIN || mc < o.mcap || (p?.dexId !== 'pumpfun' && (p?.liquidity?.usd || 0) < o.liq)) return null; // na curva da pump.fun o DexScreener não manda a liquidez (a FROQ acordou ainda nela)
  if (antes > o.quieta5 || v5 < o.vol5 || v5 < antes * o.vezes || c < o.compras5 || c <= s || (m5 < o.sobe5 && h1 < o.sobe1h)) return null;
  return { px: Number(p.priceUsd) || 0, mc: Math.round(mc), v5: Math.round(v5), antes: Math.round(antes), c, s, m5, h1 };
}
export async function volta(E, L, d, now = Date.now()) {
  E.ev ||= []; const ult = new Map(E.ev.map((x) => [x.m, x.at])), P = new Map(), S = new Set([...L.map((x) => x[0]), ...E.ev.filter((x) => now - x.at < 361 * MIN).map((x) => x.m)]), T = [...S]; let falhas = 0;
  for (let i = 0; i < T.length; i += 30) { try { for (const p of (await d.pares(T.slice(i, i + 30))) || []) { const m = p?.baseToken?.address; if (m && (!P.has(m) || (p.liquidity?.usd || 0) > (P.get(m).liquidity?.usd || 0))) P.set(m, p); } } catch (e) { falhas++; if (/429/.test(e.message)) { d.log(`DexScreener pediu pausa (${i} de ${T.length} lidas)`); break; } } await d.espera(900); }
  let n = 0; for (const [m, s, visto, st] of L) { const p = P.get(m); if (!p || now - (ult.get(m) || 0) < D.repete * MIN) continue; const a = acordou(p, visto, now); if (!a) continue; n++; E.ev.push({ m, s: s || p.baseToken?.symbol || m.slice(0, 6), at: now, visto, st, ...a, R: {}, mx: 0, mn: 0 }); d.log(`ACORDOU: ${s || m.slice(0, 6)} (no Faro há ${Math.round((now - visto) / 3600000)} h, US$ ${a.mc}): US$ ${a.v5} em 5 min, antes uns US$ ${a.antes}; ${a.c} compras x ${a.s} vendas, ${a.m5 >= 0 ? '+' : ''}${a.m5}% em 5 min`); }
  for (const x of E.ev) { if (now - x.at > 365 * MIN || x.at === now) continue; const px = Number(P.get(x.m)?.priceUsd) || 0; if (!(px > 0) || !(x.px > 0)) continue; const r = Math.round((px / x.px - 1) * 100); x.mx = Math.max(x.mx, r); x.mn = Math.min(x.mn, r); for (const t of DEPOIS) if (!x.R[t] && now - x.at >= t * MIN) x.R[t] = [r, x.mx, x.mn]; }
  E.ev = E.ev.filter((x) => now - x.at < 14 * 86400000).slice(-800); E.at = now; E.lidas = P.size; E.total = T.length; E.pedidas = E.ev.filter((x) => now - x.at < 10 * MIN).map((x) => x.m); return { n, falhas, lidas: P.size };
}
export const pedidas = (now = Date.now()) => { try { const j = JSON.parse(readFileSync(ARQ(), 'utf8')); return now - j.at < 5 * MIN ? j.pedidas || [] : []; } catch { return []; } };
if (process.argv[2] === 'rodar' && process.argv[1] && EU === path.resolve(process.argv[1])) {
  const log = (s) => console.log(`${new Date().toISOString().slice(11, 19)} [despertar] ${s}`), espera = (ms) => new Promise((r) => setTimeout(r, ms)), ate = Date.now() + 9 * MIN, ler = (a, v) => { try { return JSON.parse(readFileSync(a, 'utf8')); } catch { return v; } }; const E = ler(ARQ(), {});
  const d = { log, espera, pares: async (L) => { const r = await fetch(`https://api.dexscreener.com/tokens/v1/solana/${L.join(',')}`, { signal: AbortSignal.timeout(10000) }); if (!r.ok) throw new Error(`DexScreener ${r.status}`); return r.json(); } }; let k = 0;
  while (Date.now() < ate) { const t0 = Date.now(); try { const F = ler(FONTE(), {}); if (F.L && t0 - F.at < 30 * MIN) { const r = await volta(E, F.L, d, t0); grava(ARQ(), E); if (k++ === 0) log(`olhando ${F.L.length} moedas a cada minuto (${r.lidas} com preço, ${r.falhas} lotes sem resposta, em ${Math.round((Date.now() - t0) / 1000)} s); ${E.ev.length} acordaram até agora`); } } catch (e) { log(`erro: ${e.message}`); } await espera(Math.max(5000, MIN - (Date.now() - t0))); }
  process.exit(0);
}
