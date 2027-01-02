// 30/12 (Kerah): perfil "Kerah" (nome interno: jeito). COMPRA DE VERDADE do jeito dela, só com esse perfil escolhido e a "Compra auto" ligada.
// Moedas: compras das carteiras seguidas + Recém-lançadas. Filtros: market cap de US$ 5 mil+, 25+ compras em 5 min (eram 50; 30/12 14:12, para pegar as mais novinhas), mais compras que vendas, dev ok.
// Entrada (30/12 14:26): vinha caindo, fechou a 1ª verde, e DURANTE a 2ª o preço passa do topo da 1ª, com volume, mais dinheiro entrando que saindo no
// último minuto e nunca abaixo da abertura do 1º candle. Já caiu mais de 60% do topo: fora de vez.
// Saída: a vigia (watch.mjs), preço a cada 3 s: stop de -15%, stop móvel desde +20%, metade em +100%. Pode comprar de novo a mesma moeda (até 3x).
// Freio dela: para quando o total (SOL + moedas abertas) cai 30% dos US$ 50. Regra dela de 07/12: regra nova começa com compra pequena, uma por vez, e
// só passa para US$ 5 depois que uma compra E a venda dela pelo robô derem certo.
import { ler as lerAnalise } from './analise-fonte.mjs'; import { ler as lerBoas } from './boas.mjs';
import { readFile } from 'node:fs/promises'; import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url'; import path from 'node:path'; import { sequencias, pavioVolume, armar, D2, J as REGRA } from './meu-jeito.mjs'; import * as FT from './fontes-teste.mjs'; import { procurar, mesmoNome } from './copia.mjs';
// 01/01/2027 23:56 (Kerah: "em uma boa pode ter mais, se tiver com mais lucro que perdendo naquela moeda"): até c.vezes compras como antes; da 4ª em diante, só enquanto a soma das já fechadas nesta moeda estiver no lucro.
// Venda feita por ela não tem resultado anotado e não conta nem a favor nem contra
export const lucroNaMoeda = (E, m) => E.compras.filter((a) => a.ok && a.mint === m && Number.isFinite(a.r)).reduce((s, a) => s + (a.usd || 0) * a.r / 100, 0);
export const podeDeNovo = (E, m, c) => E.compras.filter((a) => a.ok && a.mint === m).length < c.vezes || lucroNaMoeda(E, m) > 0;
// 02/01/2027 00:20 (Kerah, Bloodchain: "caiu acima de 60% mas continua com movimentação e compra e subindo, no segundo candle verde põe 1 dol e deixa segurando até +50% e depois livre"): antes a queda de 60% descartava a moeda para sempre.
// Agora ela vai para E.caiu e pode voltar: mesmas conferências de sempre (dev, donos, cópia, nome, compras x vendas), subindo nos últimos 5 min, US$ 1, uma vez por moeda, no máximo caiuVolta.max compras. Fica em Segurar até +50% (stop do Segurar, -30%)
// e em +50% a vigia solta para as regras normais (watch.mjs, origem 'volta'). Só na compra de verdade: a simulação não tem d.segurar e segue descartando
// 00:25 (Kerah: "falei pra liberar com dono na lista negra"): nestas de US$ 1, dono que já participou de golpe antigo (envolvido) não barra. Carteira de despejo (Miao, SHEEP...) segue barrando, porque a vigia vende tudo quando ela aparece.
// 02/01/2027 06:50 (Kerah: "para de mostrar moedas cujo um dos donos participou de golpes, elas estão bem ruins"): comEnvolvido false, não compra mais nenhuma delas
// Com comEnvolvido true, a moeda barrada só por isso fica em E.env: segue com as velas lidas, não entra pela regra normal e só pode entrar se cair mais de 60% e reagir
export const soEnvolvido = (m) => /(^|: )Envolvido em moeda/i.test(m || ''); export const MOTIVO_ENV = 'um dos donos já participou de golpe antigo';
export const voltaLigada = (d, c) => (c.caiuVolta?.ligado && d.segurar ? c.caiuVolta : null);
export const comprasVolta = (E) => E.compras.filter((a) => a.ok && a.volta);
// 02/01/2027 00:44 e 00:46 (Kerah: "barrar por ter corrido 30% não é muito? esse movimento é normal e rápido em moeda nova"; "pode por assim"): de 25% a 40% acima da 1ª verde entra, com US$ 1. Até correu.max compras. Dono de golpe antigo segue barrando aqui
export const podeCorrer = (E, d, c) => !!(c.correu?.ligado && voltaLigada(d, c)) && E.compras.filter((a) => a.ok && a.correu).length < c.correu.max;
// 02/01/2027 01:11 e 01:13 (Kerah, SYMBIOSIS: "já tinha dado 2 picos"; "das que caíram 60% pode deixar mais tempo como tava; agora caiu 60%, é de dono de golpe e já teve picos, aí é demais"): só a SOMA barra.
// Pico = topo (pelo corpo da vela) seguido de queda de 50%; o próximo só conta se a moeda voltou a 70% do maior topo e 10 min ou mais depois (a Bloodchain fez dois topos em 4 min: é um pico só). M = velas de 1 min fechadas
export function contarPicos(M) {
  let maior = 0, topo = 0, topoAt = 0, fundo = Infinity, caiu = false, n = 0, ult = -Infinity;
  for (const k of M) { const a = Math.max(k[1], k[4]), b = Math.min(k[1], k[4]);
    if (caiu) { fundo = Math.min(fundo, b); if (a >= maior * 0.7 && a > fundo) { caiu = false; topo = a; topoAt = k[0]; } } else if (a > topo) { topo = a; topoAt = k[0]; }
    maior = Math.max(maior, a); if (!caiu && topo > 0 && k[4] <= topo * 0.5) { caiu = true; fundo = b; if (topoAt - ult >= 10 * MIN) { n++; ult = topoAt; } } }
  return n;
}
// Histórico de golpe: dono envolvido em golpe antigo, dev que só lançou moeda morta ou em série, ou o RugCheck com histórico de golpe do criador
export const golpeNaVolta = (E, m) => (E.env?.[m] || E.nota?.[m]?.env ? MOTIVO_ENV : E.dev?.[m]?.golpe || null);
export const podeVoltar = (E, m, v) => !!v && comprasVolta(E).length < v.max && !E.compras.some((a) => a.ok && a.volta && a.mint === m);
export const P = { ligado: true, usd: 5, bancaAlta: 100, usdAlto: 10, usdTeste: 1, bancaUsd: 50, paraPct: 100, mcapMin: 5000, mcapVigia: 2500, minCompras1: 5, compras5: 25, vezes: 3, pavioPct: 30, pavioMax: 60, vermelhasEntra: 5, vermelhasVende: 5, recuoPct: 5, caiuVolta: { ligado: true, comEnvolvido: false, usd: 1, alvo: 50, stop: 40, max: 10, picosMax: 1 }, correu: { ligado: true, ate: 1.4, max: 10 }, idadeMaxH: 6, devMaxPct: 5, lpMin: 90, reservaSol: 0.02, seg: 10 };
// 31/12 05:41 (Kerah): a pausa das compras subiu de US$ 35 para US$ 50 (paraPct 30 -> 0), para revisar o que deu errado sem perder a banca inicial
// 31/12 13:54 (Kerah: "aumenta de 5 para 10 dólares"): US$ 10 por compra
// 31/12 14:16 (Kerah: "Ok, pode fazer entao"): volta para US$ 5; rever depois de umas 20 operações
// 31/12 14:18 (Kerah: "Quando minha banca chegar a 100 dolares pode aumentar para 10 dol por operação"): US$ 10 com a banca em US$ 100 ou mais, US$ 5 abaixo disso. A banca é o SOL livre mais as moedas que o robô comprou: moeda ganha de graça ou comprada à mão não conta
// 01/01 09:14 (Kerah): não entrar em vela que recuou (pavio em cima = a compra não está se mantendo). Pavio embaixo com fechamento verde é bom e nunca impede.
// Nas compras de verdade de 31/12: com recuo de 5% ou mais, 1 de 7 deu lucro. pavios(vela) = quanto da altura da vela é pavio de cima e de baixo, em %
export const pavios = (k) => { const h = k[2] - k[3]; return h > 0 ? { cima: Math.round((k[2] - Math.max(k[1], k[4])) / h * 100), baixo: Math.round((Math.min(k[1], k[4]) - k[3]) / h * 100) } : { cima: 0, baixo: 0 }; };
// 01/01/2027 20:12 (Kerah: "quero poder escolher a banca que o robô vai usar, seja 1, 2, 3, 5 ou 10 dol"): valor por compra escolhido no painel (valor-kerah.json). Escolhido, vale sempre ele, sem subir sozinho com a banca em US$ 100. O teste das 4 carteiras segue com o valor dele
export const VALORES = [1, 2, 3, 5, 10]; export const ARQ_VALOR = () => path.join(DIR(), 'valor-kerah.json');
export const valorEscolhido = (b = ler(ARQ_VALOR(), null)) => (VALORES.includes(b?.usd) ? b.usd : null);
export function salvarValor(usd, now = Date.now()) { const u = Number(usd); if (!VALORES.includes(u)) throw new Error('valor fora da lista'); const j = { usd: u, at: now }; gravar(ARQ_VALOR(), j); return j; }
export const comValor = (c, v = valorEscolhido()) => (v && !c.teste ? { ...c, usd: v, usdAlto: 0, escolhido: v } : c);
export const valorCompra = (E, c) => (c.usdAlto > c.usd && E?.banca >= c.bancaAlta ? c.usdAlto : c.usd);
// 31/12 13:50 (Kerah: "use ele TODO pra trade, não precisa deixar um piso"): sem piso (paraPct 100). A pausa que estava valendo cai sozinha. Só para quando o SOL livre não paga uma compra mais a reserva das taxas
const EU = fileURLToPath(import.meta.url), MIN = 60000, SOL = 'So11111111111111111111111111111111111111112', DIR = () => process.env.FARO_PUSH_DIR || '/var/lib/faro';
export const ARQ = () => path.join(DIR(), 'jeito.json'); const SAIDA = () => process.env.FARO_JEITO || path.join(path.dirname(EU), '..', 'docs', 'jeito.json');
const ler = (a, v) => { try { return JSON.parse(readFileSync(a, 'utf8')); } catch { return v; } };
const gravar = (a, j) => { mkdirSync(path.dirname(a), { recursive: true }); const t = `${a}.${process.pid}.tmp`; writeFileSync(t, JSON.stringify(j)); renameSync(t, a); };
// 01/01/2027 18:50 (Kerah: "vamos fazer uma pausa nas compras, estamos levando muitos stops seguidos; pode continuar só com as de 1 dol"): pausa só das compras do perfil (US$ 5 ou 10). A Onda e a cópia da 7eJ9
// (US$ 1) seguem, as moedas abertas seguem vigiadas e a simulação de faz de conta roda junto. config perfilKerah.pausa = hora da pausa; o botão do painel (pausa-kerah.json) vale se for mais novo. Devolve a hora ou null
export const ARQ_PAUSA = () => path.join(DIR(), 'pausa-kerah.json');
export function pausada(b = ler(ARQ_PAUSA(), null), p = ler(path.join(path.dirname(EU), '..', 'config.json'), {}).perfilKerah?.pausa) { const c = Date.parse(p || '') || 0; if (b?.at > c) return b.on ? b.at : null; return c || null; }
export function pausar(on, now = Date.now()) { const j = { on: !!on, at: now }; gravar(ARQ_PAUSA(), j); return j; }
// Para a vigia: moedas abertas deste perfil e quanto SOL foi pago (scanner/seguir-auto.mjs junta com as outras compras automáticas)
export const abertasJeito = () => (ler(ARQ(), {}).compras || []).filter((c) => c.ok && !c.fim);

// Vigia desde US$ 2,5 mil de market cap, mas só compra de US$ 5 mil para cima: na 1ª verde ela ainda está embaixo
export function motivoFora(i, c = P, now = Date.now()) {
  if (!i) return 'sem dados do DexScreener'; if (i.quote && !['SOL', 'WSOL', 'USDC', 'USDT'].includes(i.quote)) return 'par sem SOL';
  if (!(i.mcap >= c.mcapVigia)) return 'market cap baixo'; if (i.criada && now - i.criada > c.idadeMaxH * 3600000) return 'moeda velha';
  if (i.buys5 < c.compras5) return 'poucas compras'; return null; // compras x vendas é conferido no último minuto, na hora da compra: os 5 min pegam a queda de antes
}
// 31/12 00:40 (Kerah: sim): moeda que QUALQUER carteira de um grupo marcado com "bloqueia" (config vigias, hoje o BANTHROPIC) comprou não entra neste perfil: as 41
// medidas acabaram 97% a 99,7% abaixo do aviso. Junta o que a vigia do grupo leu (7 dias) com as compras ao vivo, para a 6AqM, que também é seguida. { moeda: grupo }
export function moedasDoGrupo(grupos, vig, av) {
  const M = new Map(); for (const g of grupos || []) { if (!g.bloqueia) continue; const W = new Set((g.carteiras || []).map((w) => w.endereco || w)); for (const m of Object.keys(vig?.grupos?.[g.id]?.moedas || {})) M.set(m, g.nome); for (const x of [...(av?.compras || []), ...(av?.brutas || [])]) if (W.has(x.carteira)) M.set(x.mint, g.nome); } return M;
}
// 02/01/2027 00:45: a leitura das compras do BANTHROPIC vem falhando (429 nos 3 servidores). Segunda trava, que não depende dela: se uma carteira do grupo está entre os donos lidos na hora da compra, não compra
export function donoDoGrupo(donos, grupos) { for (const g of grupos || []) { if (!g.bloqueia) continue; const W = new Set((g.carteiras || []).map((w) => w.endereco || w)); if ((donos || []).some((x) => W.has(x?.owner || x?.address))) return g.nome; } return null; }
// Venda pela mesma sequência: velas de 1 min que ABRIRAM depois da compra e já fecharam. Devolve quantas vermelhas seguidas há agora, se passou de N
export function vermelhasVende(velas, compraAt, N, now = Date.now()) { const L = (velas || []).filter((k) => k[0] >= compraAt && k[0] + MIN <= now), n = L.length ? sequencias(L).at(-1) : 0; return N && n >= N ? n : 0; }
// 31/12 01:18 (Kerah: "tira isso das minhas compras"): carteira seguida com 75% ou mais de lixo não traz moeda para este perfil. A moeda só entra se outra carteira ou
// as Recém-lançadas trouxerem. Usa a medida das farejadoras (10+ moedas); sem medida, vale a lista de config.json (perfilKerah.lixo.carteiras)
export function carteirasLixo(far, cfg = {}) {
  const pct = cfg.pct ?? 75, min = cfg.minimo ?? 10, S = new Set(cfg.carteiras || []); for (const l of far?.linhas || []) if (l.lixo?.n >= min) { if (l.lixo.pct >= pct) S.add(l.carteira); else S.delete(l.carteira); } for (const w of cfg.manter || []) S.delete(w); for (const w of cfg.soTeste || []) S.add(w); return S; // soTeste (31/12, Kerah): só na simulação, não traz moeda para a compra de verdade. // manter: rede larga que dá lucro (Bkaz), quem separa são as regras de entrada
}
// moeda que só carteira em soTeste comprou também não entra pela Análise
export const soDoTeste = (quem, m, cfg = {}) => { const q = quem[m], T = new Set(cfg.soTeste || []); return !!q?.size && [...q].every((w) => T.has(w)); };
export function moedasDasSeguidas(av, now, solUsd = 0, lixo = new Set()) {
  const M = new Map(), quem = {}; for (const x of [...(av?.compras || []), ...(av?.brutas || [])]) { if (now - x.at > 2 * 3600000) continue; (quem[x.mint] ||= new Set()).add(x.carteira); if (lixo.has(x.carteira)) continue;
    if (x.fonte) { if (x.nova === true) { const f = M.get(x.mint) || { de: 'fonte' }; f.fonte = x.fonte; M.set(x.mint, f); } continue; } // fonte (nnnL): só moeda bem no início, e sem afrouxar a regra do dev (sem pxDela)
    const a = M.get(x.mint) || {}, p = x.tokens > 0 && x.sol > 0 && solUsd > 0 ? (x.sol / x.tokens) * solUsd : 0; if (p > 0) a.pxDela = Math.min(a.pxDela || Infinity, p); a.de = 'seguida'; M.set(x.mint, a); } return { M, quem };
}
// Dev ok = o mesmo selo do painel e do "Do seu jeito": dev lido, até 5% do supply, sem alerta. { ok } | { nunca: motivo } | { espera: motivo }
// 13:04 (Kerah): dev na lista negra ou com moedas mortas não trava se uma seguida comprou e está no lucro nela (livre). O dev NESTA moeda tem de estar ok.
export const historicoDoDev = (m) => /^Dev na lista negra|^dev em série|^dev já lançou|^Dev já fez golpe/i.test(m || '');
export function julgarDev(bloq, d, i, c = P, livre = false) {
  if (bloq?.estado === 'bloqueada' && !(livre && historicoDoDev(bloq.motivo))) return historicoDoDev(bloq.motivo) ? { espera: 'dev na lista negra e nenhuma seguida no lucro' } : { nunca: `lista negra: ${bloq.motivo || 'dev'}` };
  if (!['ok', 'bloqueada'].includes(bloq?.estado)) return { espera: 'dev desconhecido' };
  const alto = (d?.alto || []).filter((m) => !/entre os donos/.test(m) && !(livre && !/desconhecido/.test(m))); const desp = (d?.alto || []).find((m) => /entre os donos/.test(m) && despejoVende(m)) || null; if (alto.length) return alto.every(historicoDoDev) ? { espera: alto.join('; ') } : /desconhecido/.test(alto[0]) ? { espera: alto[0] } : { nunca: alto.join('; ') }; const risco = (d?.risco || []).filter((m) => !(/^dev transferiu moedas para outra carteira/.test(m) && d.rede?.escondidoPct != null && d.rede.escondidoPct < 2)); if (desp) return { nunca: desp }; if (risco.length) return { espera: risco.join('; ') }; // 01/01/2027 17:49 (Kerah, PUMP e LORD): Miao e outras de despejo barram a compra; conferida de novo a cada 5 min e volta se a carteira sair. transferência que não sobrou nada (menos de 2%) não trava
  if (i?.liq > 0 && !(d?.lpTravadaPct >= c.lpMin)) return { espera: 'liquidez destravada ou sem trava confirmada' };
  const s = d?.rede?.agoraPct; if (s == null) return { espera: `sem leitura do quanto o dev segura${((x) => (x ? `: ${/\((.*)\)/.exec(x)?.[1] || x}` : ''))((d?.motivos || []).find((x) => /falhou/.test(x)))}` }; const gp = (d?.alto || []).find(historicoDoDev) || d?.rugGolpe || (historicoDoDev(bloq.motivo) ? bloq.motivo : null); return s <= c.devMaxPct ? { ok: true, dev: s, ...(gp ? { golpe: gp } : {}) } : { espera: `dev segura ${s}%` };
}
// Leitura completa do dev (umas 60 consultas) uma vez por moeda a cada 30 min; no meio, só quanto ele segura agora e os donos. Se falhar, tenta de novo em 3 min
export async function lerDev(lidos, m, f, now = Date.now()) {
  const c = lidos.get(m), tinha = (c?.d?.alto || []).some((x) => /entre os donos/.test(x)); if (c?.erro && now - c.at < 3 * MIN) return c.d; // tinha despejo: só libera com a lista de donos lida de verdade
  if (!c || c.erro || now - c.at > 30 * MIN) { const d = await f.olhar(); if (!(d?.alto || []).some((x) => /entre os donos/.test(x))) { if (!tinha) lidos.set(m, { at: now, d, erro: d?.rede?.agoraPct == null }); const n = await f.donos(true); if (n && d) d.alto = [...(d.alto || []), `lista negra entre os donos: ${n}`]; } lidos.set(m, { at: now, d, erro: d?.rede?.agoraPct == null }); if (lidos.size > 400) lidos.delete(lidos.keys().next().value); return d; } // 30/12 23:10: sem ler os donos de verdade não compra (antes, com o RugCheck fora, passava como "nenhuma carteira de despejo")
  const [p, n] = await Promise.all([f.agora(c.d.rede), f.donos(true)]); return { ...c.d, rede: { ...c.d.rede, agoraPct: p }, alto: [...(c.d.alto || []).filter((x) => !/entre os donos/.test(x)), ...(n ? [`lista negra entre os donos: ${n}`] : [])] };
}
// 31/12 (Hibidi): a leitura boa do dev fica em disco. Antes ela sumia a cada atualização do robô, e na volta a blockchain recusava ler tudo de novo
export const lidosParaDisco = (lidos, now = Date.now()) => [...lidos].filter(([, x]) => x.d && !x.erro && now - x.at < 30 * MIN).slice(-200);
export function lidosDoDisco(L, now = Date.now()) { return new Map((Array.isArray(L) ? L : []).filter((y) => y?.[1]?.d && !y[1].erro && now - y[1].at < 30 * MIN)); }
// Quanto o dev e as carteiras dele seguram agora, pela lista de donos da Jupiter. null = não deu para ler
export async function seguraPelaJupiter(r, donos) {
  const j = await donos().catch(() => null); if (!j?.topHolders?.length || !r?.dev) return null; const W = new Set([r.dev, ...(r.destinosLista || []), ...(r.abastecidasLista || [])]); return +j.topHolders.filter((x) => W.has(x.owner)).reduce((s, x) => s + x.pct, 0).toFixed(2);
}
// Carteira de despejo entre os donos. 15:21 (Kerah): a da ECHO segue normal (não despeja assim que entra). As outras (MiaoMiao, SHEEP...) não barram mais a
// compra: entram com stop curto e a vigia vende se elas começarem a vender (watch.mjs). true = é das outras. Dev
// com golpe antigo também não vende sozinho. Texto do golpeCheck: "2 carteiras de despejo de golpes anteriores (ECHO; MiaoMiao, X) com 3,1% desta moeda"
export function despejoVende(msg) {
  if (!msg || historicoDoDev(msg)) return false; const g = /\(([^)]*)\)/.exec(msg)?.[1]; if (!g) return true;
  return !g.split(';').every((x) => x.split(',').some((y) => y.trim().toUpperCase() === 'ECHO'));
}
// Freio. E.freio: { desde, vista, baixo, parou }. Religar o perfil (desde novo) recomeça. Precisa ter passado do limite uma vez (senão é só falta de depósito)
export function freio(E, total, desde, now, c = P) {
  const lim = c.bancaUsd * (1 - c.paraPct / 100); if (!E.freio || E.freio.desde !== desde) E.freio = { desde }; const F = E.freio; if (lim <= 0) { delete F.parou; delete F.baixo; return 'ok'; }
  if (F.parou) return 'parou'; if (total >= lim) { F.vista = true; delete F.baixo; return 'ok'; } if (!F.vista) return 'deposito';
  F.baixo ||= now; if (now - F.baixo < MIN) return 'espera'; F.parou = now; return 'parou'; // 1 min seguido abaixo: uma leitura ruim não para tudo
}
// Fecha as compras que saíram da carteira e lê o resultado das vendas feitas pela vigia
// 02/01 08:15 (SliTaz): metade das moedas saiu antes, fora da conta do robô, e a venda da outra metade foi comparada com a compra inteira: +3,7% em vez de uns +107%. q0 = moedas lidas logo depois da compra, q1 = a última leitura
export const fracaoRobo = (c) => (c.q0 > 0 && c.q1 > 0 && c.q1 < c.q0 * 0.95 ? c.q1 / c.q0 : 1);
export const SLITAZ = { mint: '2JgM3ZW2S5RBWHviek5HmUjWJXepE7BgPdaEVPxdpump', at: 1798883840443, r: 3.7, fracao: 0.5 };
export function corrigirSlitaz(E) { const c = (E.compras || []).find((x) => x.mint === SLITAZ.mint && x.at === SLITAZ.at && x.r === SLITAZ.r && !x.fracao); if (!c) return false; c.fracao = SLITAZ.fracao; c.r = +((c.solSaida / (c.sol * SLITAZ.fracao) - 1) * 100).toFixed(1); return true; }
// 02/01 08:09 (Kerah: "Quero sim"): ao fechar 20 compras normais de US$ 3, avisa se dá para pensar em US$ 5. Só avisa, uma vez: quem muda o valor é ela, no painel. Ficam fora as de US$ 1 e as que ela mesma vendeu (sem resultado anotado)
export const AVAL = { usd: 3, n: 20, sobe: 5, desce: 2 };
export function avaliarValor(E, a = AVAL) {
  const T = (E.compras || []).filter((x) => x.ok && x.usd === a.usd && !x.volta && !x.correu && !x.teste && x.fim), L = T.filter((x) => x.r != null).slice(0, a.n), md = (A) => (A.length ? +(A.reduce((s, x) => s + x.r, 0) / A.length).toFixed(1) : null), moedas = {}; for (const x of L) moedas[x.mint] = (moedas[x.mint] || 0) + x.r;
  const melhor = Object.keys(moedas).sort((p, q) => moedas[q] - moedas[p])[0], media = md(L), sem = md(L.filter((x) => x.mint !== melhor)), pronto = L.length >= a.n;
  return { n: L.length, de: a.n, lucro: L.filter((x) => x.r > 0).length, media, sem, melhor: L.find((x) => x.mint === melhor)?.symbol || null, usd: +L.reduce((s, x) => s + x.usd * x.r / 100, 0).toFixed(2), dela: T.length - T.filter((x) => x.r != null).length, pronto, ideia: !pronto ? null : media > 0 && sem > 0 ? 'sobe' : media > 0 ? 'fica' : 'desce' };
}
export function textoAval(v, a = AVAL) {
  const pc = (x) => `${x >= 0 ? '+' : ''}${String(x).replace('.', ',')}%`;
  return { titulo: `${v.de} compras de US$ ${a.usd}: ${v.ideia === 'sobe' ? `dá para pensar em US$ ${a.sobe}` : v.ideia === 'fica' ? `melhor ficar em US$ ${a.usd}` : 'média no vermelho'}`, texto: `${v.lucro} de ${v.n} no lucro, média de ${pc(v.media)} (sem a ${v.melhor}: ${v.sem == null ? '-' : pc(v.sem)}), resultado de US$ ${v.usd.toFixed(2).replace('.', ',')}. ${v.ideia === 'sobe' ? 'Ficou positiva mesmo sem a melhor moeda.' : v.ideia === 'fica' ? 'O lucro veio de uma moeda só.' : `Melhor ficar em US$ ${a.usd} ou voltar para US$ ${a.desce}.`}${v.dela ? ` ${v.dela} vendida${v.dela > 1 ? 's' : ''} por você ${v.dela > 1 ? 'ficaram' : 'ficou'} fora da conta.` : ''} São só ${v.n} compras, então é um sinal e não uma garantia. Quem muda o valor é você, no painel.`, chave: `jeito-aval-${a.usd}` };
}
export function conferirAbertas(E, naCarteira, vig, now) {
  const F = [];
  for (const x of E.compras || []) if (x.fim && x.r == null && naCarteira.has(x.mint) && now - x.fim < 10 * MIN && !E.compras.some((y) => y.mint === x.mint && y.at > x.at)) { delete x.fim; delete x.por; delete x.erro; x.ok = true; x.sumiu = 0; } // leitura falha: ela voltou a aparecer
  for (const c of (E.compras || []).filter((x) => x.ok && !x.fim)) {
    if (naCarteira.has(c.mint)) { c.sumiu = 0; c.vista = true; delete c.saiuAt; continue; } const s = vig.sold?.[c.mint], doRobo = s?.ok && s.at >= c.at; if (!doRobo && now - c.at < 90000) continue; if ((c.sumiu = (c.sumiu || 0) + 1) < 2) continue;
    const partes = (vig.partial || []).filter((x) => x.mint === c.mint && x.at >= c.at).reduce((a, x) => a + (x.outSol || 0), 0);
    c.saiuAt ||= now; if (!doRobo && !c.duvida && now - c.saiuAt < 2 * MIN) continue; // a vigia pode estar gravando a venda
    c.fim = now; if (c.duvida && !c.vista) { c.ok = false; c.erro = 'a compra não apareceu na carteira'; F.push(c); continue; }
    if (doRobo) { c.por = s.why; c.solSaida = +(partes + (s.outSol || 0)).toFixed(5); const fr = partes ? 1 : fracaoRobo(c); if (fr < 1) c.fracao = +fr.toFixed(3); c.r = +((c.solSaida / (c.sol * fr) - 1) * 100).toFixed(1); if (!E.provado) { E.provado = now; c.prova = true; } if (c.de === 'analise' && !E.provadoAnalise) { if (c.r > -50) { E.provadoAnalise = now; c.provaAnalise = true; } else c.golpe = true; } if (c.de === 'boa' && !E.provadoBoa) { if (c.r > -50) { E.provadoBoa = now; c.provaBoa = true; } else c.golpe = true; } } else c.por = 'vendida por você';
    F.push(c);
  }
  return F;
}

export async function volta(E, d, c = P, now = Date.now()) {
  E.compras ||= []; E.fora ||= {}; E.dev ||= {}; E.vela ||= {}; E.motivos ||= {}; if (!E.corpoDe) { E.corpoDe = now; for (const [m, x] of Object.entries(E.fora)) if (/60%/.test(x.por)) delete E.fora[m]; } /* 01/01 21:00: as descartadas pelo pavio são conferidas de novo */ const log = d.log, CV = voltaLigada(d, c); E.caiu ||= {}; if (CV) for (const [m, x] of Object.entries(E.fora)) if (/60%/.test(x.por)) { E.caiu[m] = { at: x.at }; delete E.fora[m]; } else if (CV.comEnvolvido && soEnvolvido(x.por)) { (E.env ||= {})[m] = { at: x.at }; delete E.fora[m]; } E.env ||= {}; if (!CV?.comEnvolvido) for (const [m, x] of Object.entries(E.env)) { E.fora[m] ||= { at: x.at, por: 'lista negra: Envolvido em moeda que nasceu e morreu entre os donos' }; delete E.env[m]; } const abertas = () => E.compras.filter((x) => x.ok && !x.fim), diz = (k, ms, m) => { if (now - ((E.disse ||= {})[k] || 0) > ms) { E.disse[k] = now; log(m); } };
  const pf = await d.perfil(), on = pf.name === 'jeito' && pf.compra !== false && now - (pf.at || 0) < 15 * MIN; E.on = on;
  if (!on && !abertas().length) return E;
  // 1. Dinheiro: carteira, preço das abertas, vendas da vigia
  let H = null, solUsd = 0, saldo = null; try { const g = d.lido; if (g && !abertas().length && now - g.at < MIN) ({ H, solUsd, saldo } = g); else { [H, solUsd, saldo] = await Promise.all([d.carteira(), d.solUsd(), d.saldo()]); d.lido = { at: now, H, solUsd, saldo }; } } catch (e) { diz('ler', 5 * MIN, `não li a carteira: ${e.message}`); return E; }
  for (const x of abertas()) { const q = H.find((h) => h.mint === x.mint)?.amount; if (q > 0) { x.q0 ??= q; x.q1 = q; } } if (corrigirSlitaz(E)) log('SliTaz: resultado corrigido, metade das moedas tinha saído antes');
  for (const x of conferirAbertas(E, new Set(H.map((h) => h.mint)), await d.vigia(), now)) {
    if ((x.volta || x.correu) && d.segurar) await d.segurar(x.mint, null).catch(() => {});
    log(x.ok ? `${x.symbol}: fechou ${x.r == null ? '' : `${x.r >= 0 ? '+' : ''}${x.r}% `}(${x.por})` : `${x.symbol}: ${x.erro}`);
    if (x.golpe) { log(`teste da Análise não valeu (${x.symbol} ${x.r}%): a próxima compra de lá segue em US$ ${c.usdTeste}`); await d.avisar({ titulo: 'Teste da Análise não valeu', texto: `${x.symbol} desabou (${x.r}%). A próxima compra vinda da Análise continua sendo de US$ ${c.usdTeste}.`, mint: x.mint, chave: `jeito-golpe-analise-${x.at}` }); }
    if (x.provaAnalise && !x.prova) { log(`teste da Análise funcionou: agora US$ ${valorCompra(E, c)} por compra vinda de lá`); await d.avisar({ titulo: '✅ Teste da Análise completo', texto: `O robô comprou e vendeu ${x.symbol} sozinho (${x.r >= 0 ? '+' : ''}${x.r}%). A partir de agora as moedas da Análise também entram com US$ ${valorCompra(E, c)}.`, mint: x.mint, chave: `jeito-provado-analise-${x.at}` }); }
    if (x.prova) { log(`compra e venda de teste funcionaram: agora US$ ${valorCompra(E, c)} por compra`); await d.avisar({ titulo: '✅ Perfil Kerah: teste completo', texto: `O robô comprou e vendeu ${x.symbol} sozinho (${x.r >= 0 ? '+' : ''}${x.r}%). A partir de agora entra com US$ ${valorCompra(E, c)} por compra.`, mint: x.mint, chave: `jeito-provado-${x.at}` }); }
  }
  if (!E.avalAvisada) { const v = avaliarValor(E); if (v.pronto) { E.avalAvisada = now; const t = textoAval(v); log(t.titulo); await d.avisar(t); } }
  if (CV && !E.voltaAvisada) { const L = comprasVolta(E); if (L.length >= CV.max && L.every((x) => x.fim)) { E.voltaAvisada = now; const R = L.filter((x) => x.r != null), usd = R.reduce((s, x) => s + x.usd * x.r / 100, 0); await d.avisar({ titulo: `Teste das que caíram 60% e voltaram: ${L.length} compras`, texto: `${R.filter((x) => x.r > 0).length} de ${R.length} no lucro, resultado de US$ ${usd.toFixed(2)}. Parei de comprar essas até você decidir se continua.`, chave: 'jeito-volta-fim' }); } }
  if (c.correu?.ligado && !E.correuAvisada) { const L = E.compras.filter((x) => x.ok && x.correu); if (L.length >= c.correu.max && L.every((x) => x.fim)) { E.correuAvisada = now; const R = L.filter((x) => x.r != null); await d.avisar({ titulo: `Teste das que já tinham corrido: ${L.length} compras`, texto: `${R.filter((x) => x.r > 0).length} de ${R.length} no lucro, resultado de US$ ${R.reduce((s, x) => s + x.usd * x.r / 100, 0).toFixed(2)}. O limite voltou para 25% até você decidir se continua.`, chave: 'jeito-correu-fim' }); } }
  { const t = E.provadoAnalise && E.compras.find((x) => x.provaAnalise); if (t && t.r <= -50) { delete E.provadoAnalise; t.provaAnalise = false; t.golpe = true; log(`teste da Análise com ${t.symbol} (${t.r}%) não vale: volta para US$ ${c.usdTeste}`); } const b = E.provadoBoa && E.compras.find((x) => x.provaBoa); if (b && b.r <= -50) { delete E.provadoBoa; b.provaBoa = false; b.golpe = true; log(`teste das boas do dia com ${b.symbol} (${b.r}%) não vale: volta para US$ ${c.usdTeste}`); } }
  if (!on) return E;
  if (!(solUsd > 0) || saldo == null) return E;
  const outras = H.filter((h) => !abertas().some((a) => a.mint === h.mint)).map((h) => h.mint).slice(0, 60), px = abertas().length ? await d.precos(abertas().map((a) => a.mint)).catch(() => ({})) : {}, IO = outras.length && now - (E.outrasAt || 0) > MIN ? await d.infos(outras).catch(() => null) : null;
  if (IO) { E.outrasAt = now; E.outrasUsd = +outras.reduce((s, m) => s + (IO[m]?.liq >= 1000 ? (IO[m].px || 0) * H.find((h) => h.mint === m).amount : 0), 0).toFixed(2); } if (!outras.length) E.outrasUsd = 0;
  let total = saldo * solUsd + (E.outrasUsd || 0); for (const a of abertas()) { if (px[a.mint] > 0) a.pxAgora = px[a.mint]; const q = H.find((h) => h.mint === a.mint)?.amount; total += q > 0 && a.pxAgora > 0 ? q * a.pxAgora : a.usd; }
  E.total = +total.toFixed(2); E.banca = +(total - (E.outrasUsd || 0)).toFixed(2); const era = !!E.freio?.parou && E.freio.desde === pf.desde, fr = freio(E, total, pf.desde, now, c); E.estado = fr;
  if (c.escolhido) E.valor = c.escolhido; else if (fr === 'ok' && E.provado && !c.teste) { const v = valorCompra(E, c), antes = E.valor || c.usd; E.valor = v; if (v !== antes) { log(`banca em US$ ${E.banca}: agora US$ ${v} por compra`); await d.avisar({ titulo: `Perfil Kerah: US$ ${v} por compra`, texto: v > antes ? `A banca chegou a US$ ${E.banca}. A partir de agora cada compra é de US$ ${v}. Se ela ficar abaixo de US$ ${c.bancaAlta}, volta para US$ ${c.usd}.` : `A banca está em US$ ${E.banca}, abaixo de US$ ${c.bancaAlta}. Cada compra volta para US$ ${v}.`, chave: `jeito-valor-${v}-${new Date(now).toISOString().slice(0, 10)}` }); } }
  if (fr !== 'ok') {
    if (fr === 'deposito') diz('dep', 30 * MIN, `total de US$ ${E.total}: esperando o depósito (o freio é US$ ${c.bancaUsd * (1 - c.paraPct / 100)})`);
    if (fr === 'parou' && !era) { log(`FREIO: total em US$ ${E.total}; sem compras novas`); await d.avisar({ titulo: '🛑 Perfil Kerah parou de comprar', texto: `O total chegou a US$ ${E.total}. A pausa é em US$ ${c.bancaUsd * (1 - c.paraPct / 100)}, para revisar antes de continuar. As moedas abertas seguem com o stop. Para voltar a comprar, o total precisa estar nesse valor ou acima: depois escolha outro perfil e o Kerah de novo.`, chave: `jeito-freio-${pf.desde}`, urgente: true }); } return E;
  }
  // 31/12 23:57 (Kerah): teste com poucas carteiras. Chegou no número de compras, não compra mais até ela escolher "Todas"
  if (FT.acabou(E, c)) { E.arm = {}; E.porque = { 'teste terminado': 1 }; if (!FT.feitas(E, c).some((x) => !x.fim) && E.testeAvisado !== c.teste.desde) { E.testeAvisado = c.teste.desde; const r = FT.resultado(E, c); log(`teste das carteiras terminou: ${r}`); await d.avisar({ titulo: `🧪 Teste das carteiras: ${c.teste.compras} compras feitas`, texto: r, chave: `jeito-teste-${c.teste.desde}`, urgente: true }); } return E; }
  // 2. Moedas com movimento agora
  // 30/12 (HANDS): carteira de despejo entre os donos não descarta para sempre. Confere de novo a cada 5 min e libera se ela saiu
  E.desp ||= {}; for (const [m, x] of Object.entries(E.fora)) if (/entre os donos/.test(x.por) && now - x.at >= 5 * MIN) { E.desp[m] = x.at; delete E.fora[m]; delete E.dev[m]; }
  const C0 = d.ultC = await d.candidatas(now), C = c.teste ? new Map([...C0].filter(([, x]) => FT.daTeste(c, x))) : C0, info = await d.infos([...C.keys()].filter((m) => !E.fora[m])).catch(() => null); if (!info) return E;
  const doGrupo = d.doGrupo ? await d.doGrupo() : new Map();
  const q = [], K = {}, conta = (k) => { K[k] = (K[k] || 0) + 1; }; for (const [m, x] of C) { if (doGrupo.has(m)) { conta(`compra do ${doGrupo.get(m)}`); if (E.arm) delete E.arm[m]; continue; } if (E.fora[m]) conta(/60%/.test(E.fora[m].por) ? 'caíram mais de 60%' : /^cópia/.test(E.fora[m].por) ? 'cópia de outra' : /^moeda velha/.test(E.fora[m].por) ? 'moeda velha' : 'dev ou despejo'); if (E.fora[m] || abertas().some((a) => a.mint === m) || H.some((h) => h.mint === m)) continue; const vez = E.compras.filter((a) => a.ok && a.mint === m).length; if (!podeDeNovo(E, m, c)) { conta(`já teve ${c.vezes} compras ou mais e não está no lucro nela`); continue; } const mot = E.compras.some((a) => a.mint === m && /perigo nos donos/.test(a.por || '')) ? 'vendida por perigo nos donos' : motivoFora(info[m], c, now); const cv = !!E.caiu[m]; if (cv && (mot || E.caiu[m].fim || !podeVoltar(E, m, CV))) conta('caíram mais de 60%'); else if (mot) conta(mot); else { const envo = !cv && !!E.env[m]; if (envo) { conta('dono de golpe antigo'); if (!podeVoltar(E, m, CV)) continue; } q.push({ m, vez, ...x, ...(cv ? { volta: true } : {}), ...(envo ? { envo: true } : {}), i: info[m] }); } }
  E.porque = K; diz('resumo', 5 * MIN, `olhei ${C.size}: ${Object.entries(K).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${n} ${k}`).join(', ')}; ${q.length} na vigia, esperando a virada${q.length ? ` (${q.slice(0, 6).map((x) => `${x.i.symbol}${E.dev[x.m]?.ok ? '' : ` [${E.dev[x.m]?.espera || 'lendo o dev'}]`}`).join(', ')})` : ''}`);
  q.sort((a, b) => (!!a.volta || !!a.envo) - (!!b.volta || !!b.envo) || (b.i.buys5 - b.i.sells5) - (a.i.buys5 - a.i.sells5)); E.quentes = q.filter((x) => !x.envo).length; E.olhadas = C.size; E.daAnalise = [...C.values()].filter((x) => x.de === 'analise').length; E.boas = [...C.values()].filter((x) => x.de === 'boa').length; if (E.boas) diz('boas', 10 * MIN, `${E.boas} boas do dia acompanhadas, ${q.filter((x) => x.de === 'boa').length} delas na vigia${E.provadoBoa ? '' : ` (1ª compra de teste, US$ ${c.usdTeste})`}`); if (E.daAnalise) diz('analise', 10 * MIN, `${E.daAnalise} moedas vieram só da Análise, ${q.filter((x) => x.de === 'analise').length} delas na vigia${E.provadoAnalise ? '' : ` (1ª compra de teste, US$ ${c.usdTeste})`}`); // 31/12 00:34 (Kerah: sim): pés-quentes não passam mais na frente (com a entrada dela deram cerca de -8% em 36 entradas). Primeiro quem tem mais compras que vendas; o 🔥 continua anotado para comparar
  // 3. Dev lido antes da hora, para não atrasar a compra (2 leituras novas por volta, sem travar o laço)
  let n = 0; for (const x of q) { if (x.envo) continue; const D = E.dev[x.m]; if (D?.lendo && now - D.lendo < 60000) continue; if (D?.ok && now - D.at < 5 * MIN) continue; if (D?.espera && now - D.at < MIN) continue; if (n++ >= 2) break;
    E.dev[x.m] = { ...(D || {}), lendo: now }; const p = d.dev(x.m, x.i, x.de === 'seguida' && x.pxDela > 0 && x.i.px > x.pxDela, !!(x.volta && CV?.comEnvolvido)).then((r) => { E.dev[x.m] = { ...r, at: Date.now() }; if (r.nunca && CV?.comEnvolvido && soEnvolvido(r.nunca)) { if (!E.env[x.m]) log(`${x.i.symbol}: não compro (${r.nunca}); só com US$ ${CV.usd}, se cair mais de 60% e reagir`); E.env[x.m] = { at: now }; } else if (r.nunca) { E.fora[x.m] = { at: now, por: r.nunca }; if (!E.desp[x.m] || !/entre os donos/.test(r.nunca)) log(`${x.i.symbol}: fora (${r.nunca})`); } else if (r.ok && E.desp[x.m]) { delete E.desp[x.m]; log(`${x.i.symbol}: a carteira de despejo saiu, voltou para a vigia`); } }, (e) => { E.dev[x.m] = { espera: e.message, at: Date.now() }; }); if (d.esperaDev) await p; }
  // 4. Velas de 1 min, uma vez por minuto fechado: quem acabou de fechar a 1ª verde depois da queda fica armada para o minuto seguinte
  E.arm ||= {}; for (const [m, a] of Object.entries(E.arm)) if (a.min < Math.floor(now / MIN)) delete E.arm[m];
  E.caixa = { solUsd, saldo }; const min = Math.floor(now / MIN); if (now % MIN < 2500) return E;
  for (const x of q) {
    if (E.fora[x.m] || E.vela[x.m] === min) continue; E.vela[x.m] = min; const v = await d.velas(x.m, x.i.criada).catch((e) => { delete E.vela[x.m]; diz('vela', 5 * MIN, `velas: ${e.message}`); return null; }); if (!v) { if (E.vela[x.m] == null) break; continue; }
    const F0 = v.filter((k) => k[0] + MIN <= min * MIN).map((k) => [...k.slice(0, 6), k[0] + MIN]); let a = armar(F0, { ...REGRA, porCorpo: true }); // 01/01 21:00 (Kerah, WAR): a queda de 60% conta pelo corpo da vela formada, não pelo pavio
    if (a === 'fora' && CV) { if (!E.caiu[x.m]) { E.caiu[x.m] = { at: now }; log(`${x.i.symbol}: caiu mais de 60% do topo; agora só entra com US$ ${CV.usd}, se reagir`); } if (!podeVoltar(E, x.m, CV)) continue; x.volta = true; x.picos = contarPicos(F0); a = armar(F0, { ...REGRA, porCorpo: true, quedaMax: 100 }); }
    if (x.envo && !x.volta) continue;
    if (a === 'fora') { E.fora[x.m] = { at: now, por: 'caiu mais de 60% do topo' }; log(`${x.i.symbol}: fora (caiu mais de 60% do topo)`); continue; } if (!a || a.min !== min) continue;
    const F1 = v.filter((k) => k[0] + MIN <= min * MIN), pv = pavios(F1.at(-1));
    // 01/01/2027 22:43 (Kerah: "o pavio é pra ver junto com o volume"; "Pode sim"): pavio em cima só barra se a 1ª verde teve volume igual ou acima da média das 3 velas antes (muita gente vendendo ali).
    // meuJeito16, 1.500 moedas: +US$ 105 contra +66 com US$ 5, melhor nas duas metades dos dias. Com volume fraco, segue
    // 02/01/2027 01:03 (Kerah: "Pode sim"; caso SPR, 91% de pavio com volume fraco): acima de 60% da vela é quase só recuo e barra com qualquer volume
    // 02/01/2027 06:53 (Kerah, Sirraz: sequência de velas de venda "nunca é um bom sinal"): não entra se a queda até a 1ª verde veio com N vermelhas seguidas (sequencias em meu-jeito.mjs; meuJeito19)
    { const S = sequencias(F0), nv = S.at(-2) || 0; if (c.vermelhasEntra && nv >= c.vermelhasEntra) { const por = `caiu com ${nv} velas vermelhas seguidas`; log(`${x.i.symbol}: não armei (${por})`); E.barradas = [...(E.barradas || []), { mint: x.m, symbol: x.i.symbol, at: now, px: x.i.px, por, din: [0, 0] }].slice(-100); continue; } }
    const pvAlto = pavioVolume(F1, F1.length - 1).alto; if (pv.cima >= c.pavioPct && !pvAlto && pv.cima <= (c.pavioMax ?? 100)) log(`${x.i.symbol}: pavio de ${pv.cima}% em cima com volume fraco, sigo`);
    else if (pv.cima >= c.pavioPct) { const por = `a 1ª verde recuou: ${pv.cima}% dela é pavio em cima${pvAlto ? ', com volume alto' : ''}`; log(`${x.i.symbol}: não armei (${por})`); E.barradas = [...(E.barradas || []), { mint: x.m, symbol: x.i.symbol, at: now, px: x.i.px, por, din: [0, 0] }].slice(-100); continue; }
    if (d.copia) conferirCopia(E, d, x.m, x.i.symbol, now); if (d.nota) conferirNota(E, d, x.m, x.i, now); E.arm[x.m] = { ...a, x, pv }; log(`${x.i.symbol}: 1ª verde depois de cair ${Math.round(a.queda)}%; compro se passar de US$ ${(Math.max(a.topo1 * D2.passa, a.nasc) * 1e9 / 1000).toFixed(1)} mil neste minuto`);
  }
  return E;
}
// 30/12 23:20: só compra se tem quem venda. Motivo para não comprar: vigia parada, sem ver o preço de uma moeda aberta ou com uma venda que não sai
export function vigiaRuim(V, now = Date.now()) {
  if (!V || !(now - (V.vivo || 0) < 3 * MIN)) return 'a vigia (quem vende) não dá sinal'; if (Object.values(V.cego || {}).some((x) => now - x < 5 * MIN)) return 'a vigia está sem ver o preço de uma moeda aberta';
  return Object.entries(V.retry || {}).some(([m, n]) => n >= 3 && now - (V.retryAt?.[m] || 0) < 2 * MIN) ? 'uma venda não está conseguindo sair' : null;
}
// 01/01 (Kerah): cópia de moeda em movimento não entra. Confere quando arma, para não atrasar a compra. "Não é cópia" vale 3 min; cópia fica fora até o fim do dia dela
export function conferirCopia(E, d, m, symbol, now = Date.now()) {
  E.copia ||= {}; const k = E.copia[m]; if (k && ((k.ok && now - k.at < 3 * MIN) || (k.lendo && now - k.lendo < 10000))) return k.p;
  const z = E.copia[m] = { lendo: now }; const p = d.copia(m).then((r) => { if (r) { E.fora[m] = { at: now, por: r.por }; delete E.copia[m]; if (E.arm) delete E.arm[m]; E.barradas = [...(E.barradas || []), { mint: m, symbol, at: now, px: null, por: r.por, din: [0, 0] }].slice(-100); d.log(`${symbol}: fora (${r.por}: ${r.mint})`); } else E.copia[m] = { ok: true, at: now }; }, (e) => { E.copia[m] = { erro: e.message, at: now }; });
  Object.defineProperty(z, 'p', { value: p, enumerable: false }); return p;
}
// 01/01/2027 18:35 (Kerah, Hemmy: comprou e vendeu 1 min e 41 s depois pela nota 20 do raio-x): a nota dos donos é lida quando arma. Se ela já mandaria vender (nota ou 10 maiores donos no limite da venda), não compra.
// Vale 5 min. Se a leitura falhar ou passar de 25 s, segue como antes e quem olha é a vigia
export const notaRuim = (r, P2 = {}) => { const w = []; if (r?.nota != null && r.nota <= (P2.raioxNotaMax ?? 30)) w.push(`nota do raio-x ${r.nota}`); if (r?.top != null && r.top >= (P2.topDonosMaxPct ?? 35)) w.push(`10 maiores donos com ${r.top.toFixed(0)}%`); return w.length ? w.join('; ') : null; };
export function conferirNota(E, d, m, i, now = Date.now()) {
  E.nota ||= {}; for (const [k, x] of Object.entries(E.nota)) if (now - (x.at || x.lendo || 0) > 3600000) delete E.nota[k]; const k = E.nota[m]; if (k && ((k.at && now - k.at < (k.erro ? MIN : 5 * MIN)) || (k.lendo && now - k.lendo < MIN))) return k.p;
  const z = E.nota[m] = { lendo: now }; const p = d.nota(m, i).then((r) => { E.nota[m] = { at: Date.now(), nota: r.nota, ...(r.ruim ? { ruim: r.ruim } : {}), ...(r.env ? { env: true } : {}) }; d.log(`${i.symbol}: nota dos donos ${r.nota} em ${((Date.now() - now) / 1000).toFixed(0)} s${r.ruim ? ` (não compro: ${r.ruim})` : ''}`); }, (e) => { E.nota[m] = { at: Date.now(), erro: e.message }; d.log(`${i.symbol}: não li a nota dos donos (${e.message})`); });
  Object.defineProperty(z, 'p', { value: p, enumerable: false }); return p;
}
// 5. A cada 3 s, só nas armadas: passou do topo da 1ª verde, em duas leituras seguidas? Confere tudo de novo e compra
export async function gatilho(E, d, c = P, now = Date.now()) {
  const min = Math.floor(now / MIN), L = Object.entries(E.arm || {}).filter(([, a]) => a.min === min && !a.feito); if (!E.on || E.estado !== 'ok' || !L.length || !E.caixa) return 0; const { log } = d, abertas = () => E.compras.filter((x) => x.ok && !x.fim); let n = 0;
  const V = d.vigia ? await d.vigia() : null, ruim = vigiaRuim(V, now); if (ruim) { if (now - (E.vigiaAviso || 0) > 30 * MIN) { E.vigiaAviso = now; log(`não compro agora: ${ruim}`); await d.avisar({ titulo: '⏸️ Compras pausadas', texto: `O perfil Kerah não compra enquanto ${ruim}. Volta sozinho quando normalizar.`, chave: `jeito-vigia-${Math.floor(now / (30 * MIN))}`, urgente: true }); } return 0; } if (E.vigiaAviso) { delete E.vigiaAviso; log('vigia normal de novo: volto a comprar'); }
  const T = await Promise.all(L.map(([m]) => d.agora(m).catch(() => null)));
  for (let k = 0; k < L.length; k++) {
    const [m, a] = L[k], t = T[k], x = a.x; if (!FT.daTeste(c, x) || FT.acabou(E, c)) { a.feito = true; continue; } if (!t || !(t.px > 0)) continue; a.max = Math.max(a.max || 0, t.px); if (t.px < a.topo1 * D2.passa) { a.ok = 0; continue; } if ((a.ok = (a.ok || 0) + 1) < 2) continue;
    const nao = (por, fim = false) => { if (fim) a.feito = true; if (a.por === por.replace(/[\d.,-]+/g, '')) return; a.por = por.replace(/[\d.,-]+/g, ''); E.barradas = [...(E.barradas || []), { mint: m, symbol: x.i.symbol, at: now, px: t.px, por, din: [Math.round(t.entrou) || 0, Math.round(t.saiu) || 0] }].slice(-100); log(`${x.i.symbol}: passou do topo da 1ª verde, mas não comprei (${por})`); };
    // 01/01 (caso Pip, Kerah): quando a moeda sai da pump.fun, o DexScreener só mostra o par novo e a idade recomeça do zero. Vale o nascimento de verdade (Jupiter)
    if (t.nasc && now - t.nasc > c.idadeMaxH * 3600000) { const por = `moeda velha: nasceu há ${Math.round((now - t.nasc) / 3600000)} h`; (E.fora ||= {})[m] = { at: now, por }; nao(por, true); continue; }
    if (t.px < a.nasc) { nao('abaixo do nascimento'); continue; } if (!(t.mcap >= c.mcapMin)) { nao('market cap abaixo de US$ 5 mil'); continue; } const correu = t.px > a.topo1 * D2.corrida, teto = podeCorrer(E, d, c) ? c.correu.ate : D2.corrida; if (t.px > a.topo1 * teto) { nao(`já correu ${Math.round((t.px / a.topo1 - 1) * 100)}% acima da 1ª verde`); continue; }
    if (E.fora?.[m]) { a.feito = true; continue; } const D = E.dev[m]; if (!D?.ok) { nao(D?.espera || 'dev ainda não lido'); continue; }
    if (d.copia && !(E.copia?.[m]?.ok && now - E.copia[m].at < 4 * MIN)) { const er = E.copia?.[m]?.erro; conferirCopia(E, d, m, x.i.symbol, now); nao(er ? `não consegui conferir se é cópia (${er})` : 'conferindo se é cópia de outra'); continue; }
    if (d.nota) { const N = E.nota?.[m]; if (!N || (N.at && now - N.at > 6 * MIN)) { conferirNota(E, d, m, x.i, now); nao('lendo a nota dos donos'); continue; } if (N.lendo && now - N.lendo < 25000) { nao('lendo a nota dos donos'); continue; } const rn = N.ruim || (N.env && !(x.volta && c.caiuVolta?.comEnvolvido) ? MOTIVO_ENV : null); if (rn) { nao(`perigo nos donos: ${rn}`, true); continue; } }
    if (!(t.nC >= c.minCompras1)) { nao('poucas compras no último minuto'); continue; } if (!(t.nC > t.nV)) { nao(`${t.nC} compras x ${t.nV} vendas no último minuto`); continue; } if (!(t.entrou > t.saiu)) { nao(`saindo mais dinheiro (US$ ${Math.round(t.saiu)}) do que entrando (US$ ${Math.round(t.entrou)})`); continue; }
    const v = await d.velas(m).catch(() => null), f = v?.find((y) => y[0] === min * MIN), seg = Math.max(5, (Date.now() - min * MIN) / 1000); if (!f || f[5] * 60 / seg < a.med) { nao('volume ainda fraco'); continue; }
    const pico = Math.max(f[2] || 0, a.max), recuo = (1 - t.px / pico) * 100; if (recuo >= c.recuoPct) { nao(`recuou ${Math.round(recuo)}% do pico desta vela, a compra não está se mantendo`); continue; }
    if (d.doGrupo) { const g = (await d.doGrupo()).get(m); if (g) { nao(`comprada pelo ${g}`, true); continue; } }
    if (d.mesmoNome) { let g; try { g = await d.mesmoNome(m); } catch (e) { nao(`não consegui conferir os nomes da carteira (${e.message})`); continue; } if (g) { nao(`você já tem outra ${g} na carteira`, true); continue; } }
    const um = x.volta || correu, CV = um ? voltaLigada(d, c) : null; if (x.volta && !podeVoltar(E, m, CV)) { a.feito = true; continue; } if (x.volta && x.picos > (CV.picosMax ?? 99)) { const g = golpeNaVolta(E, m); if (g) { (E.caiu ||= {})[m] = { ...(E.caiu?.[m] || { at: now }), fim: g }; nao(`caiu mais de 60%, já deu ${x.picos} picos e tem histórico de golpe: ${g}`, true); continue; } }
    if (x.volta && !(t.m5 > 0)) { nao('caiu mais de 60% e ainda não está subindo nos 5 minutos'); continue; }
    if (abertas().some((y) => y.mint === m)) { a.feito = true; continue; } const testeAn = !um && ((x.de === 'analise' && !E.provadoAnalise) || (x.de === 'boa' && !E.provadoBoa)), usd = um ? CV.usd : E.provado && !testeAn ? valorCompra(E, c) : c.usdTeste; if (!E.provado && abertas().length) { nao('esperando a venda da compra de teste', true); continue; } if (testeAn && abertas().some((y) => y.de === x.de)) { nao(`esperando a venda da compra de teste ${x.de === 'boa' ? 'das boas do dia' : 'da Análise'}`, true); continue; }
    const { solUsd } = E.caixa, sol = +(usd / solUsd).toFixed(4); if (E.caixa.saldo - sol - 0.0045 < c.reservaSol) { nao(`SOL livre de US$ ${(E.caixa.saldo * solUsd).toFixed(2)} não chega`, true); continue; }
    a.feito = true; n++; const reg = { mint: m, symbol: x.i.symbol, at: Date.now(), usd, sol, px: t.px, vez: x.vez + 1, de: x.de, ...(x.volta ? { volta: true } : {}), ...(correu ? { correu: true } : {}), ...(c.teste ? { teste: FT.nomes(c.teste, x.quem) } : {}), ...(x.fonte ? { fonte: x.fonte, soFonte: x.de === 'fonte' && !x.tb } : {}), pes: x.pes || 0, buys1: t.nC, sells1: t.nV, entrou: Math.round(t.entrou), saiu: Math.round(t.saiu), mcap: Math.round(t.mcap), queda: Math.round(a.queda), ...(D.despejo ? { despejo: D.despejo } : {}), acima: Math.round((t.px / a.topo1 - 1) * 100), segundo: Math.round(seg), ...((t.nasc || x.i.criada) ? { idade: Math.round((now - (t.nasc || x.i.criada)) / MIN) } : {}), recuo: +recuo.toFixed(1), ...(t.m5 != null ? { m5: t.m5 } : {}), ...(a.pv ? { pavio: [a.pv.cima, a.pv.baixo] } : {}) };
    if (um) try { await d.segurar(m, CV.alvo, CV.stop); } catch (e) { nao(`não consegui marcar o Segurar (${e.message})`, true); n--; continue; } // marcado ANTES de comprar, para o stop de -15% não pegar
    try { const r = await d.comprar(m, sol, { sol: a.topo1 * (um ? teto : D2.corrida) / solUsd, dec: t.dec ?? 6 }); Object.assign(reg, { ok: true, sig: r.sig }); } catch (e) { if (e.caro) { if (um) await d.segurar(m, null).catch(() => {}); a.por = null; nao(e.message, true); n--; continue; } if (/sem confirmação|expirou|timeout|network|fetch/i.test(e.message)) Object.assign(reg, { ok: true, duvida: e.message }); else Object.assign(reg, { ok: false, erro: e.message }); }
    if (reg.ok) { E.compras.push(reg); d.salvar(E); d.lido = null; E.caixa.saldo -= sol + 0.0045; log(`COMPROU ${reg.symbol} por US$ ${usd} (${reg.vez}ª vez, aos ${reg.segundo} s da 2ª verde, ${reg.acima}% acima da 1ª, ${reg.buys1} compras x ${reg.sells1} vendas e US$ ${reg.entrou} x ${reg.saiu} no último minuto, ${reg.pes} pés-quentes${reg.despejo ? `, com ${reg.despejo}` : ''})${reg.duvida ? ` SEM CONFIRMAÇÃO: ${reg.duvida}` : ''}`);
      await d.avisar({ titulo: `🕯️ Perfil Kerah comprou ${reg.symbol}`, texto: `US$ ${usd} durante a 2ª vela verde. No último minuto: ${reg.buys1} compras x ${reg.sells1} vendas, entrou US$ ${reg.entrou} e saiu US$ ${reg.saiu}. Market cap US$ ${(reg.mcap / 1000).toFixed(1)} mil${reg.pes ? `, 🔥 ${reg.pes} pés-quentes` : ''}. ${reg.despejo ? `⚠️ Tem carteira de despejo entre os donos: stop móvel já a partir de +10%, e vende se ela começar a vender. ` : ''}${um ? `${x.volta ? `Tinha caído mais de 60% e reagiu (compra ${comprasVolta(E).length} de ${CV.max} desse teste)` : `Já tinha corrido ${reg.acima}% (compra ${E.compras.filter((y) => y.ok && y.correu).length} de ${c.correu.max} desse teste)`}. Segura até +${CV.alvo}% (vende se cair ${CV.stop}%) e depois fica livre.` : 'Stop de -15%.'}${um || E.provado && !testeAn ? '' : ' Compra de teste.'}${x.de === 'analise' ? ' Veio da Análise.' : x.de === 'boa' ? ' Veio das boas do dia.' : ''}${reg.teste ? ` 🧪 Teste das carteiras, ${FT.feitas(E, c).length} de ${c.teste.compras}: quem trouxe foi ${reg.teste.join(' e ')}.` : ''}`, mint: m, chave: `jeito-compra-${m}-${reg.at}` });
    } else { if (um) await d.segurar(m, null).catch(() => {}); E.falhas = [...(E.falhas || []), reg].slice(-30); log(`${reg.symbol}: compra falhou: ${reg.erro}`); }
  }
  return n;
}
export function limpar(E, now) { for (const [m, at] of Object.entries(E.desp || {})) if (now - at > 7 * 3600000) delete E.desp[m]; for (const k of ['fora', 'caiu', 'env', 'dev', 'copia']) for (const [m, x] of Object.entries(E[k] || {})) if (now - (x.at || x.lendo || 0) > 7 * 3600000) delete E[k][m]; E.vela = Object.fromEntries(Object.entries(E.vela || {}).filter(([, v]) => v >= Math.floor(now / MIN) - 1)); return E; }
// 01/01 09:55 (Kerah: "Pode sim"): só anota se a compra entrou com os 5 min no vermelho, para decidir depois. Não muda a compra. Vendida por ela fica fora da conta (r vazio)
export function conta5min(L) { const g = (T) => { const R = T.map((x) => x.r); return { n: R.length, lucro: R.filter((y) => y > 0).length, media: R.length ? +(R.reduce((a, y) => a + y, 0) / R.length).toFixed(1) : null }; }, M = (L || []).filter((x) => x.r != null && x.m5 != null); return { vermelho: g(M.filter((x) => x.m5 < 0)), verde: g(M.filter((x) => x.m5 >= 0)) }; }
export function paraPainel(E, now, c = P) {
  const f = (E.compras || []).filter((x) => x.r != null), R = f.map((x) => x.r), md = (a) => (a.length ? +(a.reduce((s, x) => s + x, 0) / a.length).toFixed(1) : null);
  return { at: now, pausa: pausada(), fontes: FT.paraPainel(E, c), on: !!E.on, estado: E.estado || null, total: E.total ?? null, limite: c.bancaUsd * (1 - c.paraPct / 100), provado: !!E.provado, analise: { olhadas: E.daAnalise || 0, provada: !!E.provadoAnalise }, boas: { olhadas: E.boas || 0, provada: !!E.provadoBoa }, usd: E.provado ? valorCompra(E, c) : c.usdTeste, usdCheio: valorCompra(E, c), valores: VALORES, olhadas: E.olhadas || 0, quentes: E.quentes || 0, porque: E.porque || {}, barradas: (E.barradas || []).slice(-10).reverse(), n: f.length, lucro: R.filter((r) => r > 0).length, media: md(R), somaUsd: +f.reduce((s, x) => s + x.usd * x.r / 100, 0).toFixed(2), comPes: md(f.filter((x) => x.pes).map((x) => x.r)), semPes: md(f.filter((x) => !x.pes).map((x) => x.r)), cinco: conta5min(E.compras), aval: avaliarValor(E), abertas: (E.compras || []).filter((x) => x.ok && !x.fim).length, ultimas: (E.compras || []).slice(-30).reverse().map(({ sig, q0, q1, ...x }) => x) };
}
// ---------- de verdade, no servidor ----------
export async function ligacoes(log) {
  const raiz = path.resolve(path.dirname(EU), '..'), cfg = JSON.parse(await readFile(path.join(raiz, 'config.json'), 'utf8')), A = await import('./api.mjs'), { createTrader } = await import('./trader.mjs'), { checarMoeda, envolvidoEntre, registrarEnvolvido } = await import('./bloqueio.mjs'), { olharDev, donosNaListaNegra } = await import('./forca.mjs'), { seguramAgora } = await import('./dev-rede.mjs'), { listaBoa } = await import('./bons.mjs'), { avisar } = await import('./push.mjs'); A.gtPrioridade('alta'); A.rugGuardar(2 * MIN); A.rugReserva(true, true);
  const w = (process.env.FARO_WALLET || '').trim(); cfg.carteira = { ...(cfg.carteira || {}), enderecoPublico: w }; const T = await createTrader(cfg, log); if (!T?.comprar) throw new Error('compra automática desligada no servidor ou sem a chave do robô');
  const json = async (u, ms = 8000) => { const r = await fetch(u, { signal: AbortSignal.timeout(ms) }); if (!r.ok) throw new Error(`${new URL(u).host} ${r.status}`); return r.json(); }; let id = 0;
  const rpc = async (method, params) => { for (let k = 0; ; k++) { const r = await A.fetchRpc(null, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) }); // 31/12: servidor cheio (429): espera e tenta mais 2 vezes, em vez de dar o dev como desconhecido
      if (r.status === 429) { if (k < 2) { await new Promise((ok) => setTimeout(ok, 800 * (k + 1))); continue; } throw new Error('RPC pediu pausa (429)'); } const j = await r.json(); if (j.error) throw new Error(`RPC ${method}: ${j.error.message || j.error.code}`); return j.result; } };
  const rxCache = {}, { notaRaioX } = await import('./analyze.mjs'), d0 = {}, arqLidos = path.join(DIR(), 'devs-lidos.json'), lidos = lidosDoDisco(ler(arqLidos, []));
  return { log, avisar: (x) => avisar(x).catch(() => 0), salvar: (E) => gravar(ARQ(), E),
    perfil: async () => { const p = ler(path.join(DIR(), 'perfil.json'), {}), s = ler(path.join(DIR(), 'compra-auto.json'), {}); const z = pausada(); return { ...p, compra: s.on === true && !z, ...(z ? { pausa: z } : {}) }; },
    carteira: () => A.getWalletHoldings(w), solUsd: async () => (d0.solUsd = await A.getSolUsd()), saldo: () => T.saldoSol(), vigia: async () => ler('/tmp/faro-vigia.json', {}),
    doGrupo: async () => moedasDoGrupo(ler(path.join(raiz, 'config.json'), {}).vigias?.grupos, ler(path.join(process.env.FARO_ESTADO || DIR(), 'vigias.json'), {}), ler(path.join(DIR(), 'ao-vivo.json'), {})),
    candidatas: async (now) => { const pes = listaBoa().pes, cl = ler(path.join(raiz, 'config.json'), {}).perfilKerah?.lixo, lixo = carteirasLixo(ler(path.join(raiz, 'docs', 'farejadora.json'), {}), cl); // brutas: todas as compras delas, até as de dev na lista negra
      const { M, quem } = moedasDasSeguidas(ler(path.join(DIR(), 'ao-vivo.json'), {}), now, d0.solUsd || 0, lixo); if (lixo.size !== d0.lixo) { d0.lixo = lixo.size; log(`${lixo.size} carteiras com muito lixo não trazem moeda para as compras`); }
      for (const x of ler(path.join(DIR(), 'nascimentos.json'), {}).moedas || []) if (!M.has(x.mint) && (x.mcap || 0) >= 2000 && (x.buys5 == null || x.buys5 >= 8)) M.set(x.mint, { de: 'nova' }); else if (M.get(x.mint)?.de === 'fonte') M.get(x.mint).tb = 'nova';
      for (const x of lerAnalise(now)) if (!M.has(x.mint) && !soDoTeste(quem, x.mint, cl)) M.set(x.mint, { de: 'analise' });
      for (const m of lerBoas(now)) if (!M.has(m) && !soDoTeste(quem, m, cl)) M.set(m, { de: 'boa' });
      for (const [m, s] of Object.entries(quem)) if (M.has(m)) { M.get(m).pes = [...s].filter((y) => pes.has(y)).length; M.get(m).quem = [...s]; }
      const t = new Set((ler(path.join(raiz, 'config.json'), {}).meuJeito?.teste?.carteiras || []).map((y) => y.endereco)), ehT = (x) => ((x.quem || []).some((y) => t.has(y)) ? 0 : 1); return new Map([...M].sort((a, b) => ehT(a[1]) - ehT(b[1])).slice(0, 300)); }, // as do teste nunca ficam de fora do corte
    infos: async (L) => { const o = {}; for (let i = 0; i < L.length; i += 30) for (const p of (await json(`https://api.dexscreener.com/tokens/v1/solana/${L.slice(i, i + 30).join(',')}`)) || []) { const m = p.baseToken?.address; if (!m || (o[m] && o[m].buys5 + o[m].sells5 >= (Number(p.txns?.m5?.buys) || 0) + (Number(p.txns?.m5?.sells) || 0))) continue; // par com mais negociação
      o[m] = { symbol: p.baseToken.symbol, px: Number(p.priceUsd) || 0, mcap: p.marketCap || p.fdv || 0, liq: p.liquidity?.usd || 0, buys5: Number(p.txns?.m5?.buys) || 0, sells5: Number(p.txns?.m5?.sells) || 0, criada: p.pairCreatedAt || null, quote: p.quoteToken?.symbol || null, pair: p.pairAddress || null }; } return o; },
    // preço, market cap, compras x vendas e dinheiro do último minuto, numa consulta só (Jupiter)
    agora: async (m) => { const x = (await json(`https://datapi.jup.ag/v1/assets/search?query=${m}`, 4000))?.find?.((y) => y.id === m), g = x?.stats1m || {}; return x ? { nasc: Date.parse(x.firstPool?.createdAt || x.createdAt || '') || null, m5: Number.isFinite(x.stats5m?.priceChange) ? +x.stats5m.priceChange.toFixed(1) : null, px: Number(x.usdPrice) || 0, dec: Number.isFinite(x.decimals) ? x.decimals : 6, mcap: Number(x.mcap || x.fdv) || 0, nC: g.numBuys || 0, nV: g.numSells || 0, entrou: g.buyVolume || 0, saiu: g.sellVolume || 0 } : null; },
    copia: (m) => procurar(m, (u) => json(u, 5000)),
    segurar: async (m, a, stopPct) => { const { definirSegurar, lerSegurar } = await import('./manual.mjs'); if (a == null) { if ((await lerSegurar())[m]?.origem === 'volta') await definirSegurar(m, 0, { origem: 'volta' }); } else await definirSegurar(m, a, { origem: 'volta', ...(stopPct ? { stopPct } : {}) }); }, // se ela mudou o modo no painel, vale o dela
    mesmoNome: async (m) => { const q = {}; for (const h of (await A.getWalletHoldings(w)) || []) if (h.mint !== m && h.mint !== 'So11111111111111111111111111111111111111112') q[h.mint] = h.amount || 0; const L = Object.keys(q); if (!L.length) return null; const P = []; for (let k = 0; k < Math.min(L.length, 196); k += 49) P.push(json(`https://datapi.jup.ag/v1/assets/search?query=${[m, ...L.slice(k, k + 49)].join(',')}`, 4000)); return mesmoNome(m, (await Promise.all(P)).flat(), q); },
    nota: async (m, i) => { const dd = await A.raioXDados(m, { cache: rxCache, lote: 4 }), env = envolvidoEntre(dd?.donos); if (env) await registrarEnvolvido({ mint: m, symbol: i.symbol, motivo: env }, log); /* 02/01 00:05: a FINE foi comprada com um dono de golpe antigo (2%) que só apareceu na rodada seguinte */ const r = notaRaioX(dd, { mcapUsd: i.mcap, liquidityUsd: i.liq }, cfg.raiox?.rede), P2 = cfg.seguir?.compraAuto?.perigoDonos || {}; if (Object.keys(rxCache).length > 4000) for (const k of Object.keys(rxCache)) delete rxCache[k]; if (r?.nota == null) throw new Error('sem os donos'); const dg = donoDoGrupo(dd?.donos, ler(path.join(raiz, 'config.json'), {}).vigias?.grupos); return { nota: r.nota, env: !!env, ruim: dg ? `carteira do ${dg} entre os donos` : P2.ligado === false ? null : notaRuim(r, P2) }; },
    precos: async (L) => { const j = await json(`https://datapi.jup.ag/v1/assets/search?query=${L.slice(0, 50).join(',')}`, 5000), o = {}; for (const x of Array.isArray(j) ? j : []) if (L.includes(x.id) && Number(x.usdPrice) > 0) o[x.id] = Number(x.usdPrice); return o; }, // 17:13: saiu da entrada gratuita (lite), que é a dos stops e estourava o limite
    velas: async (m) => ((await json(`https://datapi.jup.ag/v2/charts/${m}?interval=1_MINUTE&to=${Date.now()}&candles=360&type=price&quote=usd`))?.candles || []).map((k) => [k.time * 1000, +k.open, +k.high, +k.low, +k.close, +k.volume || 0]).filter((k) => k.every(Number.isFinite)).sort((a, b) => a[0] - b[0]),
    dev: async (m, i, livre, volta = false, sim = false) => { // sim: só a simulação das barradas por dono de golpe (barradas.mjs)
      const b = await checarMoeda({ mint: m, symbol: i.symbol, funil: 'Meu jeito', log: () => {}, compra: !volta }); if (sim && b.estado === 'bloqueada' && soEnvolvido(b.motivo)) b.estado = 'ok'; if (!(b.estado === 'ok' || (livre && historicoDoDev(b.motivo)))) return julgarDev(b, null, i, P, livre);
      const D = await lerDev(lidos, m, { olhar: () => olharDev(m, { ...(cfg.forca || {}), rpcDireto: true }, rpc), agora: async (r) => (await seguraPelaJupiter({ dev: r.dev }, () => A.donosPelaJupiter(m))) ?? seguramAgora(m, rpc, { dev: r.dev, supply: r.supply }), donos: async (certo) => { if (!certo) return donosNaListaNegra(m); const rep = await A.getRugReport(m); if (!rep?.topHolders?.length) throw new Error('sem leitura dos donos'); return donosNaListaNegra(m, rep); } }); try { gravar(arqLidos, lidosParaDisco(lidos)); } catch { /* sem disco: fica na memória */ } return julgarDev(b, D, i, P, livre);
    },
    comprar: async (m, sol, teto) => { cfg.compra.solPorCompra = sol; return T.comprar(m, teto, { taxaMax: Math.min(2_000_000, Math.max(200_000, Math.round(sol * 1e9 * 0.024))) }); } };
}
if (process.argv[2] === 'rodar' && process.argv[1] && EU === path.resolve(process.argv[1])) {
  const log = (s) => console.log(`${new Date().toISOString().slice(11, 19)} [jeito] ${s}`); let sair = false; process.on('SIGTERM', () => { sair = true; }); // termina a volta antes de sair: nunca larga uma compra no meio
  const cfg = () => comValor(FT.aplicar({ ...P, ...(ler(path.join(path.dirname(EU), '..', 'config.json'), {}).meuJeito || {}) })), ate = Date.now() + 4 * 3600000; let E = ler(ARQ(), {}), d = null;
  // 31/12 22:10 (Kerah): compra desligada = o mesmo robô de faz de conta, para avisar quando as compras voltarem a dar certo (scanner/ensaio.mjs)
  const N = await import('./ensaio.mjs'), ARQ_S = path.join(DIR(), 'ensaio.json'), S = ler(ARQ_S, {}); let dS = null; S.arm = {}; for (const x of Object.values(S.dev || {})) delete x.lendo;
  const cS = (c) => ({ ...c, usd: N.R.usd, usdAlto: 0, teste: null }), ensaiar = async (c, t) => { const pf = await d.perfil(); if (c.ensaio === false || !N.desligado(pf)) { if (N.parar(S, t)) { dS = null; gravar(ARQ_S, S); log('simulação: parou, a compra de verdade está ligada'); } return; }
    if (N.comecar(S, E, t)) log('simulação: compra desligada, sigo escolhendo moeda de faz de conta (US$ 5)'); dS ||= N.ligacoes(S, d, log); await volta(S, dS, cS(c), t); limpar(S, t); S.compras = (S.compras || []).slice(-60); gravar(ARQ_S, S); };
  // 02/01 08:27 (Kerah): simulação em silêncio das barradas por dono de golpe antigo (scanner/barradas.mjs). Corre por fora: nunca segura a compra de verdade
  const BR = await import('./barradas.mjs'), ARQ_B = path.join(DIR(), 'barradas-sim.json'), B = ler(ARQ_B, {}); let dB = null, ocupado = false; B.arm = {}; for (const k of ['dev', 'nota', 'copia']) for (const x of Object.values(B[k] || {})) delete x.lendo;
  const barradas = (passoB) => { if (ocupado || !d || cfg().barradasSim === false) return; ocupado = true; const t = Date.now(); (async () => { dB ||= BR.ligacoes(B, d, log); BR.juntar(B, E, soEnvolvido, t); const c = { ...cfg(), usd: BR.SB.usd, usdAlto: 0, escolhido: null, teste: null }; if (passoB) { await volta(B, dB, c, t); limpar(B, t); } else await gatilho(B, dB, c); await BR.seguir(B, d, log); const a = BR.aviso(B); if (a) await d.avisar(a); if (passoB) gravar(ARQ_B, B); })().catch((e) => log(`barradas (simulação): ${e.message}`)).finally(() => { ocupado = false; }); };
  for (const x of Object.values(E.dev || {})) delete x.lendo;
  E.arm = {};
  while (!sair && Date.now() < ate) { const t = Date.now();
    try { const c = cfg(); if (c.ligado === false) break; d ||= await ligacoes(log); await volta(E, d, c, t); limpar(E, t); d.salvar(E); await ensaiar(c, t).catch((e) => log(`simulação: ${e.message}`)); gravar(SAIDA(), { ...paraPainel(E, Date.now(), c), ensaio: N.paraPainel(S), barradasSim: BR.placar(B) }); barradas(true); } catch (e) { log(`erro: ${e.message}`); if (!d) { await new Promise((r) => setTimeout(r, 60000)); } }
    do { await new Promise((r) => setTimeout(r, 3000)); if (!sair && d) try { await gatilho(E, d, cfg()); } catch (e) { log(`gatilho: ${e.message}`); } if (!sair) barradas(false);
      if (!sair && dS && S.ativo) try { await gatilho(S, dS, cS(cfg())); if (await N.olhar(S, dS, d.avisar, log)) gravar(ARQ_S, S); } catch (e) { log(`simulação: ${e.message}`); } } while (!sair && Date.now() - t < P.seg * 1000); }
  process.exit(0);
}
