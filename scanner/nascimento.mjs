// 23/12 (pedido da Kerah: "quanto ela subiu desde o nascimento, para eu não ficar puxando a régua"): preço de nascimento
// de cada moeda. Do gráfico (1ª vela) quando o robô já leu; moeda da pump.fun sem gráfico usa o preço de lançamento, que é
// sempre o mesmo em SOL (30 SOL virtuais sobre 1,073 bilhão de moedas = 27,96 SOL de market cap). Sem consulta nenhuma
export const LANCAMENTO_SOL = 27.96;
export const lancamentoPump = (mint, solUsd) => (/pump$/.test(mint || '') && solUsd > 0 ? (LANCAMENTO_SOL * solUsd) / 1e9 : null);
// px0: abertura da 1ª vela. Em moeda da pump.fun que migrou, a 1ª vela pode ser a da migração (bem acima do lançamento)
export function marcarNascimento(t, { px0 = null, at = null, solUsd = null } = {}) {
  const lanc = lancamentoPump(t.mint, solUsd);
  if (px0 > 0 && !(lanc && px0 > lanc * 4)) { if (t.nascFonte !== 'grafico') { t.nascPx = +px0.toPrecision(6); t.nascFonte = 'grafico'; } if (at) t.nascAt = at; }
  else if (lanc && !(t.nascPx > 0)) { t.nascPx = +lanc.toPrecision(6); t.nascFonte = 'lancamento'; }
  return t.nascPx || null;
}
export const altaDoNascimento = (t) => (t?.nascPx > 0 && t.priceUsd > 0 ? (t.priceUsd / t.nascPx - 1) * 100 : null);
