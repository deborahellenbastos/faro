// 29/12 (Kerah: "parece que 90% não comprou nada hoje"): os filtros da aba Carteiras só contavam as moedas que AINDA estão no painel. Moeda de dev
// da lista negra, morta ou antiga sai de lá, e a carteira ficava com 0 mesmo tendo comprado. Aqui conta TODAS as moedas que cada carteira comprou
// no dia (horário de Brasília): as lidas ao vivo e, de hora em hora, as da Jupiter (pega também o que o laço perdeu). Só contagem: não vira sinal
import { writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const HORA = 3600000, SAIDA = () => process.env.FARO_HOJE || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'docs', 'hoje.json');
const FORA = new Set(['So11111111111111111111111111111111111111112', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB']);
export const diaDe = (t) => new Date(t - 3 * HORA).toISOString().slice(0, 10);
const doDia = (H, agora) => { const dia = diaDe(agora); return H?.dia === dia ? H : { dia, de: agora, w: {}, m: {}, lido: {} }; };
const por = (H, w, mint, at) => { const x = (H.w[w] ||= { m: {}, at: 0 }); x.m[mint] = Math.min(x.m[mint] || Infinity, at || 0); x.at = Math.max(x.at, at || 0); }; // guarda a hora da 1ª compra
export function contar(H, compras, agora) { H = doDia(H, agora); for (const c of compras) if (c?.mint && c.carteira && !FORA.has(c.mint) && diaDe(c.at) === H.dia) por(H, c.carteira, c.mint, c.at); return H; }
// Moedas compradas hoje na resposta da Jupiter. Moeda comprada e vendida na mesma transação é só o caminho da troca, não conta
export function comprasDe(j, dia) {
  const L = (j?.userTrades || []).filter((t) => t?.assetId && !FORA.has(t.assetId)), vend = new Set(L.filter((t) => t.type === 'sell').map((t) => t.txHash + t.assetId));
  return L.filter((t) => t.type === 'buy' && !vend.has(t.txHash + t.assetId) && diaDe(Date.parse(t.blockTime)) === dia).map((t) => ({ mint: t.assetId, at: Date.parse(t.blockTime) }));
}
let pausa = 0;
export async function conferir(H, carteiras, agora, { buscar = fetch, porVolta = 3, log = () => {} } = {}) {
  H = doDia(H, agora); if (agora < pausa) return H; let n = 0;
  for (const w of [...carteiras].sort((a, b) => (H.lido[a] || 0) - (H.lido[b] || 0))) {
    if (n >= porVolta || agora - (H.lido[w] || 0) < HORA) break; n++;
    try {
      const r = await buscar(`https://datapi.jup.ag/v1/txs/users?addresses=${w}&limit=100`, { signal: AbortSignal.timeout(8000) });
      if (!r.ok) { pausa = agora + 5 * 60000; log(`compras de hoje: a Jupiter respondeu ${r.status}, tento de novo em 5 min`); break; }
      const L = comprasDe(await r.json(), H.dia), perdeu = L.filter((c) => c.at > (H.de || agora) && agora - c.at > 5 * 60000 && !H.w[w]?.m[c.mint]);
      if (perdeu.length) log(`compras de hoje: o laço não viu ${new Set(perdeu.map((c) => c.mint)).size} moeda(s) da ${w.slice(0, 4)}: ${[...new Set(perdeu.map((c) => c.mint.slice(0, 6)))].join(', ')}`); // para achar falha de leitura
      for (const c of L) por(H, w, c.mint, c.at); H.lido[w] = agora;
    } catch (e) { pausa = agora + 5 * 60000; log(`compras de hoje: ${e.message}`); break; }
  }
  return H;
}
// Por que a moeda saiu da lista do painel: 'dev' (lista negra), 'morta' ou 'par' (só troca por outra moeda). O primeiro motivo fica
export function anotar(H, mint, { sym = null, motivo = null } = {}) { if (!H?.m) return; const x = (H.m[mint] ||= {}); if (sym) x.s = sym; if (motivo && !x.q) x.q = motivo; }
// Nome das moedas que só a Jupiter viu (até 30 por volta; tenta de novo a cada 10 min)
export async function nomear(H, infos, agora) {
  const faltam = [...new Set(Object.values(H.w).flatMap((x) => Object.keys(x.m)))].filter((m) => !H.m[m]?.s && agora - (H.m[m]?.t || 0) > 10 * 60000).slice(0, 30); if (!faltam.length) return H;
  const inf = await infos(faltam); for (const m of faltam) { const i = inf[m]; anotar(H, m, { sym: i?.symbol, motivo: i?.quote && !['SOL', 'WSOL', 'USDC', 'USDT'].includes(i.quote) ? 'par' : null }); H.m[m].t = agora; }
  return H;
}
export function publicar(H, agora) {
  const j = { at: agora, dia: H.dia, lidas: Object.keys(H.lido).length, w: Object.fromEntries(Object.entries(H.w).map(([w, x]) => [w, [Object.keys(x.m).length, x.at, Object.entries(x.m).sort((a, b) => b[1] - a[1]).slice(0, 40)]])), m: Object.fromEntries(Object.entries(H.m).filter(([, x]) => x.s || x.q).map(([m, x]) => [m, [x.s || null, x.q || null]])) }, a = SAIDA(), t = `${a}.${process.pid}.tmp`;
  mkdirSync(path.dirname(a), { recursive: true }); writeFileSync(t, JSON.stringify(j)); renameSync(t, a); return j;
}
