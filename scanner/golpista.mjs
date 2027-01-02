// 02/01/2027 08:11 (Kerah, IPO Pad: "sendo algo que eu realmente nao quero o painel nao deveria me sinalizar e se começasse a cair dps dessa notificação o robô vender automaticamente?"): a carteira Bvgac6, já na lista
// negra, comprou 2,4% às 07:59:28, ela comprou segundos depois, a carteira vendeu tudo às 08:02:58 e o alerta só saiu às 08:04 (os donos só eram conferidos na rodada).
// Aqui a vigia lê os 100 maiores donos (Jupiter) a cada poucos segundos nas moedas que ela tem. Achou dono que já participou de golpe (1% ou mais): avisa na hora; vende tudo se a carteira começar a vender ou se o preço cair
export const G = { ligado: true, pctMin: 1, queda: 5, vendeu: 5, cadaNova: 6000, cada: 12000, conferir: 1500, confirma: 1800, novaMs: 3 * 60000 };
// M = o que já se sabe da moeda nesta operação (op = hora da compra). Devolve true quando achou uma carteira nova
export function lerDonos(M, donos, envolvidos, now, c = G) {
  if (!(donos || []).length || donos.length < (M.n || 0) * 0.5) return false; M.n = donos.length; const pct = new Map(donos.map((x) => [x.owner || x.address, Number(x.pct) || 0])); M.quem ||= {}; M.conferir = false; let nova = false;
  for (const [w, p] of pct) if (p >= c.pctMin && envolvidos.has(w) && !M.quem[w]) { M.quem[w] = { max: p, pct: p, baixa: 0, at: now }; nova = true; }
  for (const [w, q] of Object.entries(M.quem)) { const p = pct.get(w) || 0; q.pct = p; if (p > q.max) q.max = p; if (p < q.max * (1 - c.vendeu / 100)) { q.baixa++; if (q.baixa === 1) M.conferir = true; } else q.baixa = 0; } // duas leituras seguidas antes de acreditar na venda
  if (nova) M.at ||= now; return nova;
}
export const maior = (M) => Object.entries(M.quem || {}).sort((a, b) => b[1].max - a[1].max)[0] || null;
const br = (x) => Number(x).toFixed(1).replace('.', ',');
// Motivo para vender, ou null. px = preço de agora; M.px0 = preço na hora do aviso. A queda precisa continuar por uns 2 s
export function motivo(M, px, c = G, now = Date.now()) {
  if (!M?.at) return null; const v = Object.entries(M.quem).find(([, q]) => q.baixa >= 2); if (v) return `dono que já participou de golpe (${v[0].slice(0, 6)}...) vendeu ${Math.round((1 - v[1].pct / v[1].max) * 100)}% do que tinha`;
  if (!(px > 0)) return null; if (!(M.px0 > 0)) { M.px0 = px; return null; } if (px > M.px0 * (1 - c.queda / 100)) { M.caiu = 0; return null; } M.caiu ||= now;
  return now - M.caiu >= c.confirma ? `caiu ${Math.round((1 - px / M.px0) * 100)}% depois do aviso de dono que já participou de golpe (${br(maior(M)[1].max)}%)` : null;
}
export const espera = (M, compraAt, now, c = G) => (M.conferir ? c.conferir : now - compraAt < c.novaMs ? c.cadaNova : c.cada);
export function aviso(t, M, vende, c = G) { const [w, q] = maior(M); return { titulo: `🚨 Dono de golpe antigo: ${t.symbol}`, texto: `Uma carteira que já participou de golpe (${w.slice(0, 6)}...) tem ${br(q.max)}% da moeda. ${vende ? `Se ela começar a vender ou se cair ${c.queda}% a partir de agora, o robô vende tudo.` : 'Você escolheu não vender no automático nesta moeda: o robô não vai vender, decida você.'}`, mint: t.mint, chave: `golpista-${t.mint}-${M.op}`, urgente: true }; }
