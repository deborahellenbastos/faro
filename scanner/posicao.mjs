// 01/01 10:25 (Kerah, SSP): comprou de novo e a vigia usou o preço da operação ANTIGA (o histórico gravado não tinha a última venda dela nem a
// compra nova). Achou -35% quando estava em -2% e vendeu. O preço de entrada só vale se as compras e vendas lidas fecham com o que há na carteira.
export function posicaoAberta(ops, segura) {
  let tok = 0, sol = 0, net = 0; const zero = (segura || 0) * 0.01;
  for (const o of (ops || []).filter((x) => x.tokens).sort((a, b) => a.at - b.at)) {
    if (net <= zero) { tok = 0; sol = 0; net = 0; }
    net += o.tokens; if (o.tokens > 0 && o.sol < 0) { tok += o.tokens; sol -= o.sol; }
  }
  const aberta = net > zero;
  return { tok: aberta ? tok : 0, sol: aberta ? sol : 0, net, fecha: aberta && segura > 0 && Math.abs(net - segura) <= segura * 0.03 };
}
