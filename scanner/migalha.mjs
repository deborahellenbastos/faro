// 01/01 10:16 (Kerah, faucat: "recebi outra moeda de 0,01 e não gosto que pareça que comprei, me dando notificação"): tiquinho que alguém mandou para a carteira.
// Vai direto para Mortas, sem aviso e sem vigia. Só volta a aparecer se passar de US$ 1 (caso raro da que subiu 1.000%). Compra de verdade nunca entra aqui.
export const TETO = 1, SEM_HISTORICO = 0.25;
export const semCompra = (t) => !(t?.history || []).some((o) => o.tokens > 0 && !o.est && Math.abs(o.sol || 0) > 0.003) && (t?.position?.spentUsd || 0) < 0.25;
export const recebida = (t) => semCompra(t) && (t?.history || []).some((o) => o.tokens > 0 && o.est);
export const ehMigalha = (t, v = t?.position?.valueUsd > 0 ? t.position.valueUsd : (t?.heldAmount || 0) * (t?.priceUsd || 0)) => !!t?.held && (recebida(t) ? v < TETO : semCompra(t) && v > 0 && v < SEM_HISTORICO);
// Na vigia: separa o que acabou de aparecer na carteira sem ser compra do robô. Sem preço ainda, espera até 20 s antes de tratar como compra
export function separar(novas, px, visto, now = Date.now()) {
  const migalhas = [], espera = []; for (const h of novas) { const p = Number(px?.[h.mint]) || 0; if (p > 0) { if (p * h.amount < SEM_HISTORICO) migalhas.push(h.mint); delete visto[h.mint]; } else { visto[h.mint] ||= now; if (now - visto[h.mint] < 20000) espera.push(h.mint); } } return { migalhas, espera };
}
// 01/01/2027 16:55 (Kerah, GOD): chegou de graça às 16:49 e ela comprou US$ 1 às 16:54. A vigia seguiu tratando como tiquinho até a rodada ler a compra, sem stop, e caiu 43%.
// Q = { mint: quanto tinha como tiquinho }. Aumentou e o que entrou vale US$ 0,25 ou mais = ela comprou: volta para a vigia na hora. Outro tiquinho que chega não conta
export function compradas(lista, pouco, Q, px) {
  const out = []; for (const m of Object.keys(Q)) if (!lista.some((h) => h.mint === m)) delete Q[m];
  for (const h of lista) { if (!pouco.has(h.mint)) continue; if (Q[h.mint] == null) { Q[h.mint] = h.amount; continue; } const mais = h.amount - Q[h.mint]; if (mais <= Q[h.mint] * 0.02) { Q[h.mint] = Math.min(Q[h.mint], h.amount); continue; } const p = Number(px?.[h.mint]) || 0; if (p > 0 && p * mais >= SEM_HISTORICO) { out.push(h.mint); delete Q[h.mint]; } else if (p > 0) Q[h.mint] = h.amount; }
  return out;
}
// 01/01/2027 15:30 (Kerah: "cria o aviso sim", caso LM): moeda recebida de graça que está com muita compra e venda. SÓ AVISA, não compra.
// Quem manda a moeda distribui para milhares de carteiras, então o número de negociações sozinho engana: pede dinheiro de verdade entrando e gente diferente.
// LM às 14:53: uns US$ 25 mil por minuto. Sem aviso se os 10 maiores donos têm 35% ou mais (a outra LM tinha 82% e caiu 98% em 1 min), se vale menos de US$ 5 mil ou se sai bem mais dinheiro do que entra
export const AVISO = { volume5: 10000, compras5: 100, gente5: 100, mcap: 5000, top10Max: 35, horas: 6 };
const curto = (v) => (v >= 1e6 ? `${(v / 1e6).toFixed(1).replace('.', ',')} mi` : v >= 1000 ? `${Math.round(v / 1000)} mil` : `${Math.round(v)}`);
export function comMovimento(x, c = AVISO) {
  const s = x?.stats5m || {}, e = Number(s.buyVolume) || 0, v = Number(s.sellVolume) || 0, top = x?.audit?.topHoldersPercentage;
  if (!x || e + v < c.volume5 || !(s.numBuys >= c.compras5) || !(s.numTraders >= c.gente5) || !(x.mcap >= c.mcap) || e < v * 0.9 || !(top < c.top10Max)) return null;
  const dev = x.audit?.devBalancePercentage;
  return { titulo: `🎁 ${x.symbol || 'Moeda'}: recebida e com movimento`, texto: `Em 5 min: ${s.numBuys} compras, ${s.numSells || 0} vendas, US$ ${curto(e)} entrando e US$ ${curto(v)} saindo. Vale US$ ${curto(x.mcap)}. 10 maiores donos: ${Math.round(top)}%${dev > 0 ? `, dev: ${dev.toFixed(1).replace('.', ',')}%` : ''}. O robô não comprou.` };
}
// G = { mint: quando chegou }, A = { mint: quando avisou }. Uma vez por moeda, até 6 h depois de chegar e enquanto ela não comprou
export async function olharRecebidas({ G = {}, A = {}, naCarteira, minhas = new Set(), buscar, avisar, log = () => {}, now = Date.now() }) {
  for (const m of Object.keys(A)) if (now - A[m] > 2 * 86400000) delete A[m];
  const L = Object.keys(G).filter((m) => now - G[m] < AVISO.horas * 3600000 && !A[m] && naCarteira.has(m) && !minhas.has(m)).slice(0, 50); if (!L.length) return 0;
  let n = 0; for (const x of (await buscar(L)) || []) { if (!L.includes(x?.id)) continue; const a = comMovimento(x); if (!a) continue; A[x.id] = now; n++; log(`${a.titulo}. ${a.texto}`); await avisar({ ...a, mint: x.id, chave: `recebida-${x.id}` }); }
  return n;
}
