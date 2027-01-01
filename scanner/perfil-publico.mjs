// 01/01/2027 14:08 (autorizado pela Kerah, para o Claude Duet acompanhar): as operações do perfil Kerah num arquivo pequeno, no ramo perfil-kerah do GitHub. O painel tem login e o log só guarda 15 min.
// O repositório é público: só dados de moedas, como no sim-dados.json. Sem saldo, sem carteira, sem assinatura e sem quais carteiras seguidas trouxeram a moeda. Desligar: "perfilPublico": false no config.json
const BR = (t) => (t > 0 ? `${new Date(t - 3 * 3600000).toISOString().slice(0, 19)}-03:00` : null), n = (x, k = 1) => (Number.isFinite(x) ? +x.toFixed(k) : null);
const FONTE = { seguida: 'carteira seguida', fonte: 'carteira seguida', nova: 'recém-lançadas', analise: 'análise', boa: 'boas do dia' };
export function resumoPublico(E, J, now = Date.now(), horas = 72) {
  const L = (E?.compras || []).filter((x) => x.ok && !x.prova), usd = (x) => (Number.isFinite(x.r) ? x.usd * x.r / 100 : null), conta = (a) => { const f = a.filter((x) => Number.isFinite(x.r)); return { fechadas: f.length, noLucro: f.filter((x) => x.r > 0).length, resultadoUsd: n(f.reduce((s, x) => s + usd(x), 0), 2) }; };
  const aberta = (x) => !x.fim && !x.saiuAt && !Number.isFinite(x.r), dia = (x) => BR(x.fim || x.saiuAt || x.at).slice(0, 10), dias = {}; for (const x of L.filter((y) => now - y.at <= 7 * 86400000 && Number.isFinite(y.r))) (dias[dia(x)] ||= []).push(x);
  let perdas = 0; for (const x of [...L].filter((y) => Number.isFinite(y.r)).sort((a, b) => (b.fim || b.at) - (a.fim || a.at))) { if (x.r > 0) break; perdas++; }
  return { sobre: 'Operações automáticas do perfil Kerah no robô Faro. Horas de Brasília. resultadoPct e resultadoUsd pela cotação da venda. Venda feita por ela aparece sem resultado. Compras feitas à mão não entram aqui.',
    gerado: BR(now), roboAtivoEm: BR(J?.at), comprando: E?.on === true, estado: E?.estado || null, desdeOComeco: conta(L), perdasSeguidasAgora: perdas, porDia: Object.fromEntries(Object.entries(dias).sort().map(([d, a]) => [d, conta(a)])),
    abertas: L.filter((x) => aberta(x) && now - x.at <= horas * 3600000).map((x) => ({ moeda: x.symbol, mint: x.mint, compradaEm: BR(x.at), usd: x.usd })),
    operacoes: L.filter((x) => !aberta(x) && now - x.at <= horas * 3600000).sort((a, b) => b.at - a.at).slice(0, 150).map((x) => ({ moeda: x.symbol, mint: x.mint, compradaEm: BR(x.at), vendidaEm: BR(x.fim || x.saiuAt), usd: x.usd, vez: x.vez ?? null, origem: FONTE[x.de] || x.de || null, marketCapNaCompra: n(x.mcap, 0), quedaAntesPct: n(x.queda, 0), resultadoPct: n(x.r), resultadoUsd: n(usd(x), 2), motivo: x.por || null })) };
}
