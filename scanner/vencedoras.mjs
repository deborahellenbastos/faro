// 23/12 (pedido da Kerah: "como podemos descobrir boas carteiras?"): quem lucrou em cada moeda, guardado por 30 dias, para
// achar quem se repete. Entra só quem dá para copiar: comprou, vendeu, lucrou, sem ser dev, robô ou girar a mesma moeda.
// Atenção: cost_basis_sol do Dexploit é o custo do que a carteira AINDA segura (0 para quem já vendeu tudo), não o que ela
// pôs na moeda. Por isso "comprou" aqui é ter compras contadas, nunca esse valor
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import path from 'node:path';
// 23/12: eram 30 somando compra e venda. A Kerah aceita recompra espalhada em dias; rajada e robô quem corta é o histórico
export const MAX_NEG = 100, GUARDA_DIAS = 30;
const DEV = new Set(['dev', 'bundler']), ROBO = new Set(['bot', 'mev', 'arbitrage']);
// aceita o formato do Dexploit e o do top100.json
export const normal = (t, i = 0) => ({ carteira: t.carteira || t.wallet, pos: t.pos ?? i + 1, compras: Number(t.compras ?? t.total_buy_count ?? 0), vendas: Number(t.vendas ?? t.total_sell_count ?? 0), lucroSol: +Number(t.realizadoSol ?? t.realized_sol ?? 0).toFixed(2), tags: (t.tags || []).map(String), arb: !!(t.arbitragem ?? t.is_arbitrageur) });
export function classe(t) {
  if (t.tags.some((x) => DEV.has(x))) return 'dev';
  if (t.arb || t.tags.some((x) => ROBO.has(x))) return 'robo';
  if (!(t.compras > 0)) return 'semCompra';
  if (t.compras + t.vendas > MAX_NEG) return 'muitas';
  if (!(t.vendas > 0) || !(t.lucroSol > 0)) return 'semLucro';
  return 'ok';
}
export function funil(traders) {
  const f = { total: 0, dev: 0, robo: 0, semCompra: 0, muitas: 0, semLucro: 0, ok: 0 }, boas = [];
  (traders || []).slice(0, 100).forEach((x, i) => { const t = normal(x, i), c = classe(t); f.total++; f[c]++; if (c === 'ok') boas.push(t); });
  return { f, boas };
}
const arq = (dir) => path.join(dir, 'vencedoras.json');
export function lerVencedoras(dir) { try { return JSON.parse(readFileSync(arq(dir), 'utf8')); } catch { return { moedas: {}, c: {} }; } }
// itens: [[mint, { nome, at, traders }], ...]. c: { carteira: { mint: [posição, lucro em SOL] } }
export function lembrarVencedoras(dir, itens, agora = Date.now()) {
  const B = lerVencedoras(dir); let mudou = false;
  for (const [mint, x] of itens) {
    if (!x?.traders?.length || B.moedas[mint]?.at >= (x.at || agora)) continue;
    mudou = true; B.moedas[mint] = { nome: x.nome || mint.slice(0, 4), at: x.at || agora };
    for (const c of Object.values(B.c)) delete c[mint];
    for (const t of funil(x.traders).boas) (B.c[t.carteira] ||= {})[mint] = [t.pos, t.lucroSol];
  }
  for (const [m, x] of Object.entries(B.moedas)) if (agora - x.at > GUARDA_DIAS * 86400000) { mudou = true; delete B.moedas[m]; for (const c of Object.values(B.c)) delete c[m]; }
  if (!mudou) return B;
  for (const [w, c] of Object.entries(B.c)) if (!Object.keys(c).length) delete B.c[w];
  mkdirSync(dir, { recursive: true }); const tmp = `${arq(dir)}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(B)); renameSync(tmp, arq(dir));
  return B;
}
