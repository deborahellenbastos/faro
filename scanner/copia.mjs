// 01/01 09:30 (Kerah): não comprar CÓPIA de moeda que está em movimento. O caso: a SSP de verdade nasceu às 08:27 e em 1 h apareceram 10 com o mesmo nome e a mesma imagem;
// o robô comprou uma delas (-27,6% em 2 min). Cópia = existe outra com o mesmo nome (ou o mesmo símbolo, nascida há até 1 dia) que nasceu ANTES e está negociando agora,
// ou uma bem mais popular (3 vezes os donos). A original continua liberada. Os dados vêm da busca da Jupiter
export const C = { vol1h: 5000, mcap: 5000, vezesDonos: 3 };
const limpo = (s) => String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''), ms = (x) => Date.parse(x?.firstPool?.createdAt || x?.createdAt || '') || null;
export const mexendo = (x, o = C) => (x.mcap || x.fdv || 0) >= o.mcap && ((x.stats1h?.buyVolume || 0) + (x.stats1h?.sellVolume || 0)) >= o.vol1h;
export function ehCopia(eu, lista, now = Date.now(), o = C) { // devolve null ou { mint, nome, por }
  const s = limpo(eu.symbol), n = limpo(eu.name), meu = ms(eu), donos = eu.holderCount || 0, L = new Map(); let achou = null;
  for (const x of lista || []) if (x?.id && x.id !== eu.id) L.set(x.id, x);
  for (const x of L.values()) {
    const nome = n.length >= 3 && limpo(x.name) === n, simb = s.length >= 2 && limpo(x.symbol) === s, at = ms(x); if (!nome && !(simb && at && now - at < 86400000)) continue; if (!mexendo(x, o)) continue;
    const antes = at && meu && at < meu, maior = (x.holderCount || 0) >= 50 && (x.holderCount || 0) >= donos * o.vezesDonos; if (!antes && !maior) continue;
    if (!achou || (x.holderCount || 0) > achou.donos) achou = { mint: x.id, donos: x.holderCount || 0, antes, min: antes ? Math.round((meu - at) / 60000) : null, nome: x.symbol || x.name };
  }
  return achou && { mint: achou.mint, por: `cópia: já existe outra ${achou.nome} ${achou.antes ? `mais antiga (${achou.min >= 120 ? `${Math.round(achou.min / 60)} h` : `${achou.min} min`} antes)` : 'bem mais popular'} negociando agora, com ${achou.donos} donos` };
}
// 02/01/2027 00:01 (Kerah, This is fine: "eu já tava comprada com uma moeda com o mesmo nome"; o robô comprou outra, a mais antiga, que passa na regra da cópia): não compra moeda com nome ou símbolo igual ao de uma que ela tem.
// L = fichas da Jupiter (a da compra e as da carteira); qtd = { mint: quantidade }. Resto de menos de US$ 0,25 não conta
export function mesmoNome(mint, L, qtd = {}) { const eu = (L || []).find((x) => x?.id === mint); if (!eu) return null; const s = limpo(eu.symbol), n = limpo(eu.name); const x = L.find((y) => y?.id && y.id !== mint && y.id in qtd && qtd[y.id] * (Number(y.usdPrice) || 0) >= 0.25 && ((n.length >= 3 && limpo(y.name) === n) || (s.length >= 2 && limpo(y.symbol) === s))); return x ? x.symbol || x.name : null; }
export async function procurar(mint, json) { // json(url) -> dados. Erro sobe: sem conferir, não compra
  const q = async (t) => { const j = await json(`https://datapi.jup.ag/v1/assets/search?query=${encodeURIComponent(t)}`); if (!Array.isArray(j)) throw new Error('busca da Jupiter sem resposta'); return j; }, eu = (await q(mint)).find((x) => x.id === mint); if (!eu) throw new Error('a Jupiter ainda não conhece a moeda');
  const termos = [...new Set([eu.symbol, eu.name].map((x) => String(x || '').trim()).filter((x) => x.length >= 2))]; if (!termos.length) throw new Error('moeda sem nome'); return ehCopia(eu, (await Promise.all(termos.map(q))).flat());
}
