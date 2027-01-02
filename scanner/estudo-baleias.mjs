// 02/01/2027 00:12 (Kerah: "em mais de 15 dias juntando moedas tops só conseguimos 13 baleias, não faz sentido um número tão pequeno"). Ela tinha razão: as 13 saíram de 58 moedas de 4 dias.
// Aqui: até 300 tops dos últimos 15 dias e 150 comuns (para separar quem escolhe bem de quem compra tudo). 1 chamada do Dexploit por moeda, só leitura, não compra nada. Continua de onde parou
import { readFileSync, writeFileSync, renameSync, readdirSync } from 'node:fs'; import { gunzipSync } from 'node:zlib'; import { createHash } from 'node:crypto'; import { fileURLToPath } from 'node:url'; import path from 'node:path';
const EU = fileURLToPath(import.meta.url), DIR = () => process.env.FARO_ESTADO || process.env.FARO_PUSH_DIR || '/var/lib/faro'; export const ARQ = () => path.join(DIR(), 'estudo-baleias.json');
export const PISO_USD = 1000, TOPS = 300, COMUNS = 150, DIAS = 15;
const hash = (x) => parseInt(createHash('md5').update(x).digest('hex').slice(0, 8), 16);
// Tops = as que mais subiram (market cap máximo de US$ 50 mil para cima); comuns = sorteadas entre as que chegaram só a US$ 10 a 40 mil
export function escolher(dir, agora) {
  const M = new Map();
  for (const f of readdirSync(dir).filter((x) => /^\d{4}-\d\d-\d\d\.jsonl\.gz$/.test(x) && Date.parse(`${x.slice(0, 10)}T00:00:00Z`) > agora - (DIAS + 1) * 86400000)) for (const l of gunzipSync(readFileSync(path.join(dir, f))).toString().split('\n')) {
    if (!l) continue; let r; try { r = JSON.parse(l); } catch { continue; } const w = r.vida || {}, alto = w.nascPx * (1 + (w.topoPctNasc || 0) / 100) * 1e9;
    if (r.mint && r.criada > 0 && alto >= 10000 && alto < 1e9) M.set(r.mint, { m: r.mint, s: r.symbol || null, criada: r.criada, alto: Math.round(alto) });
  }
  const L = [...M.values()], tops = L.filter((x) => x.alto >= 50000).sort((a, b) => b.alto - a.alto).slice(0, TOPS).map((x) => ({ ...x, top: 1 })), comuns = L.filter((x) => x.alto < 40000).sort((a, b) => hash(a.m) - hash(b.m)).slice(0, COMUNS).map((x) => ({ ...x, top: 0 }));
  return [...tops, ...comuns];
}
// Quem pôs o piso ou mais na moeda: [carteira, US$ posto, lucro em SOL, compras, vendas, marcações]
export function baleiasDe(traders, solUsd) {
  return (traders || []).map((t) => [t.wallet, Math.round((+t.cost_basis_sol || 0) * solUsd), Math.round(((+t.realized_sol || 0) + (+t.unrealized_sol || 0)) * 10) / 10, t.total_buy_count ?? null, t.total_sell_count ?? null, (t.tags || []).join(',')]).filter((x) => x[0] && x[1] >= PISO_USD);
}
// Junta por carteira: em quantas tops e em quantas comuns ela entrou com valor de baleia
export function juntar(R) {
  const C = {}; R.forEach((r, i) => { for (const [w, usd, luc, nc, nv, tags] of r.b || []) { const c = C[w] ||= { top: 0, comum: 0, usd: 0, lucro: 0, ganhou: 0, maxNeg: 0, tags: '', moedas: [] }; c[r.top ? 'top' : 'comum']++; c.usd += usd; c.lucro += luc; if (luc > 0) c.ganhou++; c.maxNeg = Math.max(c.maxNeg, (nc || 0) + (nv || 0)); if (tags.length > c.tags.length) c.tags = tags; c.moedas.push([i, usd, luc]); } }); return C;
}
export function resumo(E) {
  const R = E.R || [], C = juntar(R), W = Object.entries(C);
  return { at: E.at, pronto: !!E.pronto, parou: E.parou || null, lidas: R.length, total: E.moedas?.length || 0, tops: R.filter((r) => r.top).length, carteiras: W.length, emTops: W.filter(([, c]) => c.top).length, moedas: R.map((r) => [r.m, r.s, r.criada, r.alto, r.top, r.n, (r.b || []).length]), repetem: W.filter(([, c]) => c.top + c.comum >= 2).sort((a, b) => b[1].top - a[1].top).slice(0, 1500).map(([w, c]) => [w, c.top, c.comum, c.usd, Math.round(c.lucro * 10) / 10, c.ganhou, c.maxNeg, c.tags, c.moedas]) };
}
export async function rodar({ E, buscar, salvar, log, solUsd, pausa = 900 }) {
  E.R ||= []; const ja = new Set(E.R.map((r) => r.m)); let ruins = 0, n = 0; delete E.parou;
  for (const m of E.moedas) {
    if (ja.has(m.m)) continue;
    try { const t = await buscar(m.m); E.R.push({ ...m, n: t.length, b: baleiasDe(t, solUsd) }); ruins = 0; if (++n % 20 === 0) { E.at = Date.now(); salvar(E); } } catch (e) {
      if (/HTTP (401|402|403|429)/.test(e.message) || ++ruins > 8) { E.parou = e.message; log(`parei: ${e.message}`); break; } if (/HTTP 4/.test(e.message)) E.R.push({ ...m, n: 0, b: [] }); }
    if (pausa) await new Promise((r) => setTimeout(r, pausa));
  }
  E.at = Date.now(); E.pronto = E.R.length >= E.moedas.length || (!E.parou && E.R.length >= E.moedas.length * 0.9); salvar(E); return E;
}
if (process.argv[1] && EU === path.resolve(process.argv[1])) {
  const log = (x) => console.log(`${new Date().toISOString().slice(11, 19)} [baleias] ${x}`), salvar = (E) => { const t = `${ARQ()}.tmp`; writeFileSync(t, JSON.stringify(E)); renameSync(t, ARQ()); };
  let E = {}; try { E = JSON.parse(readFileSync(ARQ(), 'utf8')); } catch { /* primeira vez */ }
  try {
    const { chave } = await import('./dexploit-diario.mjs'), { getSolUsd } = await import('./api.mjs'), K = chave(); if (!K) throw new Error('sem a chave do Dexploit');
    const solUsd = E.solUsd || await getSolUsd(); if (!(solUsd > 0)) throw new Error('sem o preço do SOL'); E.solUsd = solUsd;
    E.moedas ||= escolher(process.env.FARO_SIM_ARQUIVO || path.join(DIR(), 'sim-arquivo'), Date.now()); log(`${E.moedas.length} moedas para ler (${(E.R || []).length} já lidas)`);
    await rodar({ E, salvar, log, solUsd, buscar: async (m) => { const r = await fetch(`https://api.dexploit.dev/v2/pnl/tokens/${m}/traders?limit=100`, { headers: { 'X-API-Key': K }, signal: AbortSignal.timeout(20000) }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return (await r.json()).traders || []; } });
    const s = resumo(E); log(`${E.pronto ? 'PRONTO' : 'parcial'}: ${s.lidas} de ${s.total} moedas, ${s.carteiras} carteiras de US$ ${PISO_USD} ou mais, ${s.repetem.length} em 2 ou mais moedas`);
  } catch (e) { log(`erro: ${e.message}`); }
  process.exit(0);
}
