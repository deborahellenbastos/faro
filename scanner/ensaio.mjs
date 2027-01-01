// 31/12 22:10 (Kerah): com a compra do perfil Kerah desligada, o robô segue escolhendo moeda com as MESMAS regras e faz de conta que comprou US$ 5.
// Quando 3 seguidas, ou 3 das últimas 5, fecham no lucro, avisa no celular. Nunca compra: 'comprar' aqui é de mentira e nada desta parte recebe a carteira nem a chave.
// Saída igual à da vigia, simplificada: stop de -15%, stop móvel desde +30% (25% abaixo do topo, nunca abaixo de +5%), metade em +100%. Desconta 3,5% de taxas e deslize,
// que é a diferença medida nas compras de verdade. As funções do perfil chegam por parâmetro (jeito.mjs é quem chama).
const MIN = 60000;
export const R = { usd: 5, stop: 15, liga: 30, dist: 25, piso: 5, custo: 3.5, horas: 2, semPreco: 10 };
export const desligado = (pf) => !!pf?.name && (pf.name !== 'jeito' || pf.compra === false);
export const abertas = (S) => (S.compras || []).filter((x) => x.ok && !x.fim);
export function comecar(S, E, now) { if (S.ativo) return false; Object.assign(S, { ativo: true, desde: now, provado: 1, provadoAnalise: 1, provadoBoa: 1, avisou: false, arm: {}, fora: { ...(E?.fora || {}) }, dev: Object.fromEntries(Object.entries(E?.dev || {}).filter(([, x]) => !x.lendo)), compras: (S.compras || []).slice(-60) }); return true; }
export function parar(S, now) { if (!S.ativo) return false; S.ativo = false; S.arm = {}; for (const x of abertas(S)) { x.fim = now; x.por = 'você ligou a compra'; } return true; }
// Ligações de faz de conta: só leitura do mercado passa para cá
export function ligacoes(S, d, log) {
  return { log: (s) => log(`simulação: ${s}`), avisar: async () => 0, salvar: () => {}, comprar: async () => ({ sig: null }), carteira: async () => abertas(S).map((x) => ({ mint: x.mint, amount: 0 })), saldo: async () => 100, vigia: async () => ({ vivo: Date.now() }),
    perfil: async () => ({ name: 'jeito', compra: true, at: Date.now(), desde: S.desde }), solUsd: d.solUsd, doGrupo: d.doGrupo, candidatas: d.candidatas, infos: d.infos, agora: d.agora, precos: d.precos, velas: d.velas, dev: d.dev, esperaDev: d.esperaDev, ...(d.nota ? { nota: d.nota } : {}), ...(d.copia ? { copia: d.copia } : {}) }; // 01/01 19:45: a nota dos donos e a conferência de cópia também, como na compra de verdade
}
export function passo(x, px, now, r = R) { // devolve o motivo se fechou
  const fecha = (g, por) => { x.r = +Math.max(-100, (x.meia == null ? g : (x.meia + g) / 2) - r.custo).toFixed(1); x.fim = now; x.por = por; return por; };
  if (!(px > 0)) { x.cego ||= now; return now - x.cego > r.semPreco * MIN ? fecha(-100, 'parou de negociar') : null; } delete x.cego;
  const g = (px / x.px - 1) * 100; x.pxAgora = px; x.topo = Math.max(x.topo || x.px, px); if (x.meia == null && g >= 100) x.meia = 100;
  if ((x.topo / x.px - 1) * 100 >= r.liga) x.linha = Math.max(x.linha || 0, x.px * (1 + r.piso / 100), x.topo * (1 - r.dist / 100));
  if (px <= Math.max(x.px * (1 - r.stop / 100), x.linha || 0)) return fecha(g, x.linha ? 'stop móvel' : 'stop de -15%'); return now - x.at > r.horas * 60 * MIN ? fecha(g, `${r.horas} h aberta`) : null;
}
export function placar(S) {
  const f = (S.compras || []).filter((x) => x.r != null && x.fim >= (S.desde || 0)).sort((a, b) => a.fim - b.fim), u = f.slice(-5), dez = f.slice(-10), g = (L) => L.filter((x) => x.r > 0).length, usd = (L) => +L.reduce((s, x) => s + (x.usd || R.usd) * x.r / 100, 0).toFixed(2), seg = f.length >= 3 && f.slice(-3).every((x) => x.r > 0);
  return { n: f.length, lucro: g(f), usd: usd(f), u5: u.map((x) => x.r), g5: g(u), n10: dez.length, g10: g(dez), usd10: usd(dez), bate: seg || g(u) >= 3, seg };
}
// 01/01/2027 19:45 (revisão dos stops): a simulação segue com a regra de hoje e separa as que passariam nos dois cortes propostos: romper o topo depois dos primeiros 20 s da 2ª verde e moeda de até 1 h de vida.
// Nas 1.500 guardadas: com os cortes +12,8% em 259 compras; as cortadas -0,9% em 353
export const CORTE = { seg: 20, idade: 60 }; export const passaCorte = (x, k = CORTE) => x.segundo >= k.seg && x.idade != null && x.idade <= k.idade;
export function placarCorte(S) { const f = (S.compras || []).filter((x) => x.r != null && x.fim >= (S.desde || 0) && x.idade != null), g = (L) => ({ n: L.length, lucro: L.filter((x) => x.r > 0).length, usd: +L.reduce((s, x) => s + (x.usd || R.usd) * x.r / 100, 0).toFixed(2) }); return { com: g(f.filter((x) => passaCorte(x))), fora: g(f.filter((x) => !passaCorte(x))) }; }
// 01/01/2027 20:10 (Kerah: ok): regras congeladas até fechar 20 compras simuladas que passam nos dois cortes. A lista fica à parte (S.prova), para não se perder se ela ligar e desligar a compra. Com 20, avisa uma vez
export const META = 20;
export function anotarProva(S, x) { if (x.r == null || !passaCorte(x) || (S.prova ||= []).length >= META || S.prova.some((y) => y.m === x.mint && y.at === x.at)) return false; S.prova.push({ m: x.mint, s: x.symbol, at: x.at, r: x.r, usd: x.usd || R.usd }); return true; }
export const placarProva = (S) => { const L = S.prova || []; return { n: L.length, meta: META, lucro: L.filter((x) => x.r > 0).length, usd: +L.reduce((s, x) => s + x.usd * x.r / 100, 0).toFixed(2) }; };
const din = (v) => `${v < 0 ? '-' : '+'}US$ ${Math.abs(v).toFixed(2).replace('.', ',')}`;
export async function olhar(S, d, avisar, log, now = Date.now()) {
  const L = abertas(S); if (!L.length) return 0; const px = await d.precos([...new Set(L.map((x) => x.mint))]).catch(() => null); if (!px) return 0; let n = 0;
  for (const x of L) if (passo(x, px[x.mint], now)) { n++; anotarProva(S, x); log(`simulação: ${x.symbol} fechou ${x.r >= 0 ? '+' : ''}${x.r}% (${x.por})`); }
  if (!n) return 0;
  { const q = placarProva(S); if (q.n >= META && !S.provaAviso) { S.provaAviso = now; const t = { titulo: `🧪 ${META} compras simuladas: ${din(q.usd)}`, texto: `Com os dois cortes, ${q.lucro} de ${q.n} no lucro, US$ ${R.usd} por compra. ${q.usd > 0 ? 'Próximo passo combinado: 20 compras de verdade com US$ 1.' : 'Não deu lucro: a compra de verdade segue em pausa.'} Quem liga é você.`, chave: 'ensaio-prova20' }; log(`simulação: avisei (${t.titulo}; ${t.texto})`); await avisar(t); } }
  const p = placar(S); if (!p.bate) { S.avisou = false; return n; } if (S.avisou) return n; S.avisou = true; S.avisos = [...(S.avisos || []), { at: now, n: p.n }].slice(-20);
  const t = { titulo: p.seg ? '🟢 Simulação: 3 ganhos seguidos' : `🟢 Simulação: ${p.g5} ganhos em ${p.u5.length}`, texto: `Últimas ${p.u5.length}: ${p.u5.map((r) => `${r > 0 ? '+' : ''}${Math.round(r)}%`).join(', ')}. Desde que você desligou: ${p.lucro} de ${p.n} no lucro, ${din(p.usd)} com US$ ${R.usd} por compra. A compra de verdade segue desligada, quem liga é você.`, chave: `ensaio-${S.desde}-${now}` };
  log(`simulação: avisei (${t.titulo}; ${t.texto})`); await avisar(t); return n;
}
export const paraPainel = (S) => (S.desde ? { on: !!S.ativo, desde: S.desde, ...placar(S), corte: placarCorte(S), prova: placarProva(S), abertas: abertas(S).map((x) => ({ symbol: x.symbol, mint: x.mint, at: x.at, r: x.pxAgora > 0 ? +((x.pxAgora / x.px - 1) * 100).toFixed(1) : null })), ultimas: (S.compras || []).filter((x) => x.r != null && x.fim >= S.desde).slice(-10).reverse().map((x) => ({ symbol: x.symbol, mint: x.mint, at: x.at, fim: x.fim, r: x.r, por: x.por })) } : null);
