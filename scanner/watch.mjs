// Vigia rápida: roda entre uma rodada e outra do robô (no lugar da espera de ~5 min).
// A cada ~10s olha preço e liquidez das moedas da sua carteira e vende 100% sozinho se:
//   - o preço cair X% a partir do pico desde a compra, ou
//   - a liquidez cair Y% em até 5 minutos.
// Usa a chave do robô (sem Phantom, sem confirmações). Só age se a posição valer o mínimo configurado.
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { decrypt } from './vault.mjs';
import { createTrader } from './trader.mjs';
import { donosPelaJupiter, fetchRpc, gtPrioridade, precoNaRede, rugReserva, getRugReport, getWalletHoldings, getRecentOps, getTrades, getSolUsd } from './api.mjs';
gtPrioridade('alta'); // 06/12: compra e venda passam na frente da rodada na fila do GeckoTerminal
import { summarizeRug, scamSignals, isLpSignal, fluxoDinheiro, golpeCheck, daEcho } from './analyze.mjs';
import { weakSignals, realizeCheck } from './signals.mjs';
import { trailVivo, smDaCompra, estaFraca, saiaVale, saindoMais, saiaAgora, fluxoTxs, subindo, alertasDe, liquidezTirada } from './trail-vivo.mjs';
import { abertasJeito, despejoVende } from './jeito.mjs';
import { saldoDe } from './dev-rede.mjs';
import { avisar } from './push.mjs';
import * as AV from './aviso-vivo.mjs'; import * as GP from './golpista.mjs';
import { ehMigalha, semCompra, separar, compradas, olharRecebidas } from './migalha.mjs';
import { posicaoAberta } from './posicao.mjs';
import { lerGolpistas } from './manual.mjs';
import { mintsAuto, seguradasAuto, sairAuto, seguradasPct, seguradasTotal, pagoAuto, posicoesValidado, sairValidado } from './seguir-auto.mjs';
// 13/12 (unificação): a cópia validada (perfilValidado) agora também existe aqui; sem o bloco no config ela fica desligada
import { umDolar, UM, lerSegurar, definirSegurar, segurarDe, INFINITO, MANUAL, recuperarPct, nomeSegurar, quedaNova, textoQueda, limiteSegurar, STOP_SEGURAR } from './manual.mjs';

const seconds = Math.max(0, Number(process.argv[2]) || 0);
const until = Date.now() + seconds * 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MEM = '/tmp/faro-vigia.json'; // memória entre as esperas (picos, liquidez recente e vendas feitas)
const log = (m, e) => (e ? console.error : console.log)(`[vigia ${new Date().toISOString().slice(11, 19)}] ${m}`);

async function idle() { const left = until - Date.now(); if (left > 0) await sleep(left); }

const cfg = JSON.parse(await readFile(path.join(root, 'config.json'), 'utf8'));
// 20/11: vigia de ENTRADA (só simulação) em outro processo, ao lado desta. Se ela falhar, esta segue normal.
if (cfg.entradaRapida?.ligado && seconds > 0 && process.env.GITHUB_ACTIONS !== 'true') {
  try {
    const { spawn } = await import('node:child_process');
    const ch = spawn(process.execPath, [path.join(root, 'scanner', 'entrada.mjs'), String(seconds)], { stdio: 'inherit', env: process.env });
    ch.on('error', (e) => log(`vigia de entrada não iniciou: ${e.message}`, true));
    ch.unref();
  } catch (e) { log(`vigia de entrada não iniciou: ${e.message}`, true); }
}
const V = cfg.venda?.vigia || {};
const password = process.env.FARO_SENHA || '';
const wallet = (process.env.FARO_WALLET || '').trim();
if (!V.ligado || process.env.VIGIA === 'false' || !password || !wallet) { await idle(); process.exit(0); }

let state;
// No servidor a vigia roda junto com a rodada, que pode estar gravando o arquivo agora: tenta de novo algumas vezes
for (let i = 0; i < 4 && !state; i++) {
  try { state = decrypt(JSON.parse(await readFile(path.join(root, 'docs', 'data.enc.json'), 'utf8')), password); }
  catch { await new Promise((r) => setTimeout(r, 1500)); }
}
if (!state) { log('Não consegui abrir os dados; só esperando.', true); await idle(); process.exit(0); }

// 20/11: venda automática desligada pelo painel (memo faro:venda=off, lido pela rodada): a vigia não vende nada
if (state.autoVenda?.on === false) { log('venda automática desligada pelo painel: vigia parada'); await idle(); process.exit(0); }
cfg.carteira = { enderecoPublico: wallet };
const trader = await createTrader(cfg, log);
if (!trader?.canWatch) { await idle(); process.exit(0); }

let mem = {};
try { mem = JSON.parse(await readFile(MEM, 'utf8')); } catch {}
mem.peak = mem.peak || {}; mem.liq = mem.liq || {}; mem.sold = mem.sold || {}; mem.ladder = mem.ladder || {}; mem.partial = mem.partial || [];
const save = () => { mem.vivo = Date.now(); return writeFile(MEM, JSON.stringify(mem)).catch(() => {}); }; // vivo: sinal de vida, o perfil Kerah só compra com ele (jeito.mjs)
rugReserva(true); // 30/12: RugCheck fora = donos lidos da blockchain
await save();
// 30/12 23:20 (Kerah: "a vigia ficar sem conseguir ver a moeda"): 90 s sem preço de nenhuma fonte = avisa no celular (e pausa as compras); avisa quando voltar
const viPreco = (m) => { (mem.pxOk ||= {})[m] = Date.now(); };
async function checarCego(L) {
  const now = Date.now(); for (const m of Object.keys(mem.pxOk || {})) if (now - mem.pxOk[m] > 6 * 3600000) delete mem.pxOk[m];
  for (const t of L) { const m = t.mint, desde = Math.max(mem.pxOk?.[m] || 0, t.heldSince || 0, ((mem.cegoDesde ||= {})[m] ||= now));
    if (now - desde > 90000) { (mem.cego ||= {})[m] = now; log(`${t.symbol}: sem preço de nenhuma fonte há ${Math.round((now - desde) / 1000)} s`, true); await avisar({ titulo: `🙈 Sem ver o preço: ${t.symbol}`, texto: `Jupiter, DexScreener e blockchain não responderam há mais de 1 min e meio. O stop não funciona sem preço; o robô segue tentando a cada poucos segundos. Se puder, olhe na Phantom.`, mint: m, chave: `cego-${m}-${Math.floor(now / 900000)}`, urgente: true }); }
    else if (mem.cego?.[m]) { delete mem.cego[m]; log(`${t.symbol}: voltei a ver o preço`); await avisar({ titulo: `👀 Voltou a ver: ${t.symbol}`, texto: 'O preço voltou e o stop está valendo de novo.', mint: m, chave: `cego-fim-${m}-${Math.floor(now / 60000)}` }); } }
}
// 10/12: escolha do Segurar no painel, lida a cada volta (usada também pelas saídas do perfil Radar)
let ESC_PAINEL = {};
// 30/12 e 31/12: moeda em Só manual ou Segurar caiu 15%, 30% ou 50% da entrada: avisa uma vez cada. Só avisa, não vende
async function avisarQueda(t, px, g0, mem, alvo) {
  if (ESC_PAINEL[t.mint]?.origem === 'volta') return; // compras de US$ 1: têm stop de -40%, não precisa avisar cada queda
  if (ESC_PAINEL[t.mint]?.origem === 'onda') return; // teste da onda (onda.mjs): sem stop de propósito, não avisa cada queda
  const op = Math.max(t.position?.lastBuyAt || 0, t.heldSince || 0), M = (mem.manualQueda ||= {});
  if (!quedaNova(M, t.mint, op, g0)) return; const c = await conferirJup(t, px, g0).catch(() => null), g = c ? c.gain : g0, n = quedaNova(M, t.mint, op, g); if (!n) return;
  M[t.mint].n = n; const x = textoQueda(t.symbol, g, alvo); log(`${t.symbol}: ${x.log}`);
  await avisar({ titulo: x.titulo, texto: x.texto, mint: t.mint, chave: `manual-queda-${t.mint}-${op}-${n}` }).catch(() => {});
}
const seguraPainel = (t) => { const s = segurarDe(t, ESC_PAINEL); return !!(s && s.alvoPct); };

const dropPct = V.quedaDoPicoPct ?? 40;
const hardDrop = V.quedaSemConfirmacaoPct ?? 60;
const confLiq = V.confirmaLiquidezPct ?? 15;
const confSells = V.confirmaVendasPct ?? 60;
const liqPct = V.quedaLiquidezPct ?? 30;
const liqWin = (V.janelaLiquidezMin ?? 5) * 60000;
const minUsd = cfg.venda?.valorMinimoUsd ?? 1;
// Proteções (stop de perda, stop móvel, golpe, queda forte): vendem a partir de US$ 0,25. A taxa da venda é ~US$ 0,01,
// então vale sair. O mínimo de US$ 1 fica só para realizar lucro (17/11: JVOLT caiu -30% valendo US$ 0,84 e o robô não vendeu)
const minProtect = cfg.venda?.valorMinimoProtecaoUsd ?? 0.25;
const PROTECT = new Set(['stop-perda', 'stop-movel', 'golpe', 'vigia', 'recuperar', 'parada', 'validado', 'stop-segurar']); // 06/12: 'parada' também (posições de US$ 1); 08/12: 'validado' (saídas do perfil validado são proteção, vendem a partir de US$ 0,25)
 // 30/11: Recuperar vende a partir de US$ 0,25 (posições de US$ 1 voltando a 75% valem US$ 0,75)
const dustUsd = cfg.venda?.restoSemValorUsd ?? 0.05;
const SM = cfg.venda?.stopMovel || {};
const trailOn = SM.ligado === true;
const SP = cfg.venda?.stopPerda || {};
const lossOn = SP.ligado === true;
const lossPct = SP.pct ?? 25;
// Confirmação: guarda quando o preço furou e só libera a venda depois de N segundos seguidos abaixo
function confirmBelow(t, now, secs, label) {
  mem.below = mem.below || {};
  if (!mem.below[t.mint]) { mem.below[t.mint] = now; log(`${t.symbol}: abaixo do ${label}, confirmando por ${secs}s antes de vender...`); }
  return now - mem.below[t.mint] >= secs * 1000;
}
const RZ = cfg.venda?.realizar || {};
const realizeOn = RZ.ligado === true && process.env.LUCRO_AUTO !== 'false';

// Moedas que você tem agora, com o pico desde a compra (velas do robô + o que a vigia já viu)
// Uma venda feita antes de uma nova compra da mesma moeda não conta mais
// (também vale o que ficou registrado nas rodadas anteriores, para não repetir o mesmo aviso)
// "Não vendida por valer pouco" não tira a moeda da vigia para sempre: depois de 10 min ela volta a ser vigiada (pode ter subido)
// Venda antiga não conta se a moeda foi comprada de novo depois (inclusive à mão, antes do robô ler a compra nova)
const done = (t) => [mem.sold[t.mint], t.watchSell].some((x) => x && x.at > Math.max(t.position?.lastBuyAt || 0, t.heldSince || 0, t.reboughtAt || 0) && (!x.skipped || Date.now() - x.at < (x.dust ? 6 * 3600000 : 600000)));
let held = Object.values(state.tokens || {}).filter((t) => t.held && t.heldAmount > 0 && !done(t));
// 29/11 (pedido da Kerah, robô mais rápido): moeda que vale menos de US$ 0,25 sai da vigia (venda automática já não roda
// abaixo de US$ 1). Volta sozinha quando passar a valer mais (a vigia reinicia a cada minuto com os dados da rodada).
// Compra dos últimos 30 min sempre fica (o valor pode ainda não estar lido)
const VIGIA_MIN_USD = cfg.venda?.vigiaMinUsd ?? 0.25;
const valorVigia = (t) => t.position?.valueUsd ?? (t.priceUsd > 0 && t.heldAmount > 0 ? t.priceUsd * t.heldAmount : null);
const recente = (t) => Date.now() - Math.max(t.heldSince || 0, t.reboughtAt || 0, t.position?.lastBuyAt || 0) < 30 * 60000;
// 01/01 16:55 (GOD): era tiquinho e ela comprou, mas a rodada ainda não leu a compra: entra como compra nova na primeira leitura da carteira
const COMPROU = (mem.migalhaComprou ||= {}); for (const m of Object.keys(COMPROU)) if (Date.now() - COMPROU[m] > 30 * 60000 || (state.tokens?.[m]?.held && !semCompra(state.tokens[m]))) delete COMPROU[m];
held = held.filter((t) => !COMPROU[t.mint]);
const pouco = new Set(held.filter((t) => { const v = valorVigia(t); return v != null && ((v < VIGIA_MIN_USD && !recente(t)) || ehMigalha(t, v)); }).map((t) => t.mint));
if (pouco.size) held = held.filter((t) => !pouco.has(t.mint));
const L = cfg.venda?.lucro || {};
const lucroOn = L.ligado === true && process.env.LUCRO_AUTO !== 'false';
const golpeOn = cfg.venda?.automatica === true && process.env.AUTO_SELL === 'true';
let lastHoldings = 0, lastRug = 0, lastAuth = 0;
// 06/12 (jjudong, pedido da Kerah): a carteira é lida a cada carteiraSeg segundos (era 30) para a compra feita à mão
// entrar na vigia (e no stop) quase na hora. Se o RPC pedir pausa (429), espera 30 s
const CARTEIRA_MS = Math.max(3, cfg.venda?.vigia?.carteiraSeg ?? 5) * 1000;
let carteiraPausaAte = 0;
mem.base = mem.base || {};

// Carteira ao vivo: moedas compradas depois da última rodada também entram na vigia
// Compra recente que o robô ainda não leu (a posição só aparece na rodada seguinte): preço médio de entrada em SOL,
// lido direto da blockchain, para o stop de perda já valer desde o primeiro minuto (17/11: Privium)
// 06/12 15:31 (MoneyMon): a entrada lida da blockchain fica guardada (mem.entradaSol), para não se perder quando a vigia
// reinicia (a cada minuto) depois dos 30 min em que ela é lida. Sem ela, posição sem custo confirmado ficava sem stop nenhum
const liveEntry = { ...(mem.entradaSol || {}) };
// 30/12 (ONEFOLD, 3ª compra): o histórico gravado ainda era o da 2ª operação (a rodada não tinha registrado a venda nem a
// recompra) e a vigia usou o preço ANTIGO como entrada: achou +2% quando estava -10% e ligou o stop móvel à toa.
// Compra só vale como entrada se for depois da última venda da vigia e, no perfil Kerah, da compra que está aberta.
const operacaoDesde = (mint) => Math.max(mem.sold?.[mint] && !mem.sold[mint].skipped && mem.sold[mint].ok !== false ? mem.sold[mint].at || 0 : 0, (abertasJeito().find((c) => c.mint === mint)?.at || 0) - 60000);
// 30/12 21:20 (Kerah, Paidper 3ª compra, saiu em -2,5% e a moeda foi a +29%): a linha do stop móvel gravada pela rodada era da operação
// anterior e os dois preços de entrada eram parecidos. Só vale a linha que começou nesta compra
const trailDaOp = (t) => (t.trail && (t.trail.entryAt || 0) >= operacaoDesde(t.mint) ? t.trail : null);
const daOperacao = (mint, ops) => ops.some((o) => o.tokens > 0 && o.at >= operacaoDesde(mint));
async function refreshEntries() {
  // Só compras recentes (até 30 min) e no máximo 1 consulta a cada 3 min: antes, um resto antigo sem compra recente
  // fazia 15 consultas ao RPC a cada 30 s e o robô levava "pausa (429)" ao ler a carteira (17/11)
  const nowE = Date.now();
  const need = held.filter((t) => ((!(t.position?.known && t.position.costOpenUsd > 0) && nowE - Math.max(t.heldSince || 0, t.reboughtAt || 0) < 30 * 60000) || t.staleCost)
    && !liveEntry[t.mint] && nowE - (refreshEntries.tried?.[t.mint] || 0) > (t.staleCost ? 20000 : t.radarPos ? 30000 : 180000));
  if (!need.length || !wallet) return;
  refreshEntries.tried = refreshEntries.tried || {}; for (const t of need) refreshEntries.tried[t.mint] = nowE;
  // 10/12 (caso LOOP, pedido da Kerah): antes de ir ao RPC, tenta o histórico que a rodada já gravou na moeda.
  // A LOOP ficou ~5 min abaixo do stop de -15% sem vender: a entrada dela nunca foi confirmada porque a leitura
  // das compras recentes depende do RPC, que estava pedindo pausa (429). O histórico já está no disco, sem RPC.
  const falta = [];
  for (const t of need) {
    let { tok, sol, fecha } = posicaoAberta(t.history, t.heldAmount);
    // 11/12 (MOSH, Kerah): recomprou 12 min depois de vender tudo e a rodada ainda não tinha gravado a compra nova. O
    // histórico terminava ZERADO (compra antiga + venda) e a vigia usou o preço da compra ANTIGA como entrada: achou
    // +103% e vendeu metade na hora. Histórico que termina zerado não é a posição de agora: vai para a blockchain
    if (!fecha || !daOperacao(t.mint, t.history || [])) { tok = 0; sol = 0; } // 01/01 (SSP): tem que bater com a quantidade da carteira
    if (tok > 0 && sol > 0 && tok >= (t.heldAmount || 0) * 0.8) { liveEntry[t.mint] = sol / tok; (mem.entradaSol ||= {})[t.mint] = sol / tok; (mem.entradaSolAt ||= {})[t.mint] = Date.now(); log(`${t.symbol}: entrada lida do histórico da rodada (${(sol / tok).toExponential(3)} SOL por moeda); stop de perda já vale`); }
    else falta.push(t);
  }
  if (!falta.length) return;
  try {
    const ops = await getRecentOps(wallet, 15);
    for (const t of falta) {
      // Só a operação aberta: compras depois da última vez que a moeda zerou na carteira
      const { tok, sol, fecha } = posicaoAberta(ops.filter((x) => x.mint === t.mint), t.heldAmount);
      // 01/01 (SSP): a compra nova ainda não apareceu. Tenta de novo em 6 s; depois de 90 s aceita o que houver, para não ficar sem stop
      if (!fecha && !(COMPROU[t.mint] && tok >= (t.heldAmount || 0) * 0.8) && Date.now() - (mem.vistoNaCarteira?.[t.mint]?.desde || 0) < 90000) { refreshEntries.tried[t.mint] = Date.now() - (t.staleCost ? 20000 : t.radarPos ? 30000 : 180000) + 6000; continue; }
      if (!daOperacao(t.mint, ops.filter((x) => x.mint === t.mint))) continue; // a blockchain ainda não mostrou a compra nova
      if (t.staleCost && tok < (t.heldAmount || 0) * 0.8) { log(`${t.symbol}: não achei todas as compras recentes; segurando só pelas proteções de golpe e queda até a próxima rodada`); continue; }
      if (tok > 0 && sol > 0) { liveEntry[t.mint] = sol / tok; (mem.entradaSol ||= {})[t.mint] = sol / tok; (mem.entradaSolAt ||= {})[t.mint] = Date.now(); log(`${t.symbol}: entrada lida da blockchain (${(sol / tok).toExponential(3)} SOL por moeda); stop de perda já vale`); }
    }
  } catch (e) { log(`não consegui ler as compras recentes: ${e.message}`, true); }
}
let naCarteira = new Set(); // moedas lidas na carteira na última leitura
async function refreshHoldings() {
  try {
    const list = await getWalletHoldings(wallet);
    const map = new Map(list.map((h) => [h.mint, h]));
    // Comprou mais depois da última rodada do robô: o custo guardado não inclui a compra nova. Usar ele dava lucro falso
    // (17/11: JALU, US$ 5 + US$ 10 comprados, o robô viu "+208% sobre US$ 5" e vendeu tudo 30 s depois, três vezes)
    held = held.filter((t) => map.has(t.mint)).map((t) => {
      const amt = map.get(t.mint).amount, base = t.snapAmount ?? t.heldAmount ?? 0;
      const stale = t.staleCost || amt > base * 1.02 + 1e-9;
      if (stale && !t.staleCost) { delete liveEntry[t.mint]; if (mem.entradaSol) delete mem.entradaSol[t.mint]; if (refreshEntries.tried) delete refreshEntries.tried[t.mint]; log(`${t.symbol}: compra nova depois da rodada; recalculando a entrada pela blockchain`); }
      return { ...t, snapAmount: base, heldAmount: amt, staleCost: stale };
    });
    // 10/12 (caso FOMOCAT): a vigia recomeça a cada 60 s. Se a rodada ainda não gravou a moeda como "na carteira"
    // (rodada atrasada ou derrubada), toda volta a tratava como compra nova e ZERAVA o pico: o stop móvel
    // (ex.: +24%) sumia e voltava o stop de -15%. Agora a vigia lembra desde quando viu a moeda na carteira
    // e só zera o pico se ela tiver saído da carteira de verdade.
    const VISTO = (mem.vistoNaCarteira = mem.vistoNaCarteira || {}), agoraV = Date.now(); naCarteira = new Set(list.map((h) => h.mint));
    for (const m of Object.keys(VISTO)) if (!list.some((h) => h.mint === m)) delete VISTO[m];
    // 30/12: ela vendeu por fora do robô (duas leituras seguidas sem a moeda): o topo e o stop móvel daquela operação não valem para uma recompra
    { const F = (mem.sumiu ||= {}); for (const m of new Set([...Object.keys(mem.trailVivo || {}), ...Object.keys(mem.radar || {})])) { if (list.some((h) => h.mint === m)) delete F[m]; else if ((F[m] = (F[m] || 0) + 1) >= 2) { delete F[m]; if (mem.trailVivo) delete mem.trailVivo[m]; if (mem.radar) delete mem.radar[m]; } } }
    // 01/01 (Kerah, faucat): apareceu na carteira sem ser compra do robô e vale centavos: alguém mandou. Não vigia, não avisa
    { const Q = (mem.migalhaQtd ||= {}), cresceu = list.filter((h) => pouco.has(h.mint) && Q[h.mint] != null && h.amount > Q[h.mint] * 1.02); const px = cresceu.length ? await precosJup(cresceu.map((h) => h.mint)).catch(() => ({})) : {};
      for (const t of Object.values(state.tokens || {})) if (pouco.has(t.mint) && Q[t.mint] == null && t.heldAmount > 0) Q[t.mint] = t.heldAmount;
      for (const m of compradas(list, pouco, Q, px)) { pouco.delete(m); COMPROU[m] = Date.now(); if (mem.migalha) delete mem.migalha[m]; log(`${state.tokens?.[m]?.symbol || m.slice(0, 6)}: era recebida de graça e você comprou; entra na vigia e o stop já vale`); } }
    const meus = new Set([...Object.keys(COMPROU), ...abertasJeito().map((c) => c.mint), ...AUTO_SEG]), cai = list.filter((h) => !held.some((t) => t.mint === h.mint) && !pouco.has(h.mint) && !meus.has(h.mint)).slice(0, 20); let espera = [];
    if (cai.length) { const r = separar(cai, await precosJup(cai.map((h) => h.mint)).catch(() => ({})), (mem.semPrecoNova ||= {})); espera = r.espera; for (const m of r.migalhas) { pouco.add(m); (mem.migalhaQtd ||= {})[m] ??= cai.find((h) => h.mint === m).amount; if (!(mem.migalha ||= {})[m]) { mem.migalha[m] = Date.now(); log(`${m.slice(0, 6)}: recebida sem compra e vale centavos: direto para Mortas, sem aviso`); } } }
    for (const h of list) {
      if (held.some((t) => t.mint === h.mint) || pouco.has(h.mint) || espera.includes(h.mint)) continue;
      // 10/12 (CALLIT, Kerah): recomprou 1 min depois da venda do stop e a vigia achou que era a operação VENDIDA (o "visto
      // desde" era da 1ª compra) e não vigiou a recompra. Venda depois do "visto desde" = operação nova, sempre
      const vendidaDepois = (mem.sold?.[h.mint]?.at || 0) > (VISTO[h.mint]?.desde || 0) && !mem.sold[h.mint]?.skipped;
      const jaVista = !vendidaDepois && VISTO[h.mint]?.desde && agoraV - (VISTO[h.mint].ultima || 0) < 5 * 60000;
      VISTO[h.mint] = { desde: jaVista ? VISTO[h.mint].desde : agoraV, ultima: agoraV };
      const old = (COMPROU[h.mint] && state.tokens?.[h.mint] ? { ...state.tokens[h.mint], held: false } : state.tokens?.[h.mint]) || { mint: h.mint, symbol: abertasJeito().find((c) => c.mint === h.mint)?.symbol || h.mint.slice(0, 6) };
      // Entrou na carteira (ou voltou) depois da rodada: o custo guardado é de outra operação, então não vale até ler a compra
      const stale = !!old.position?.known && Math.abs(h.amount - (old.heldAmount || 0)) > Math.max(1e-9, (old.heldAmount || 0) * 0.02);
      const t = { ...old, held: true, heldAmount: h.amount, snapAmount: h.amount, staleCost: stale || !old.held, position: old.position, isNew: !old.held, reboughtAt: old.held ? 0 : VISTO[h.mint].desde };
      // entrada guardada de uma operação antiga (mais de 30 min, moeda que tinha saído da carteira): não vale para esta
      if (!old.held && mem.entradaSol?.[h.mint] && Date.now() - (mem.entradaSolAt?.[h.mint] || 0) > 30 * 60000) { delete mem.entradaSol[h.mint]; delete liveEntry[h.mint]; }
      if (!old.held && !jaVista && mem.peak) { mem.peak[t.mint] = 0; if (mem.peakKey) mem.peakKey[t.mint] = 'recompra'; } // recompra depois de zerar: pico novo
      if (!done(t)) { held.push(t); if (!jaVista) log(`nova na carteira: ${t.symbol}`); autoLidoAt = 0; } // 06/12: relê a lista da compra automática na hora
    }
    // 10/12 (caso Bibicoin): carimbo de "primeira vez que a vigia viu esta moeda na carteira".
    // É a última reserva do radarDe quando o cadastro da moeda não tem nenhum carimbo de compra
    // (lastBuyAt/heldSince/reboughtAt todos vazios — moeda que nasceu na Recém-lançadas e foi
    // comprada pelo botão rápido): sem nenhum carimbo, a compra à mão nunca virava posição do
    // Radar e ficava sem stop, sem metade e sem queda do pico, em silêncio.
    (mem.vistoEm ||= {});
    const atuais = new Set(held.map((t) => t.mint));
    for (const t of held) mem.vistoEm[t.mint] ||= Date.now();
    for (const m of Object.keys(mem.vistoEm)) if (!atuais.has(m)) delete mem.vistoEm[m];
  } catch (e) {
    log(`não consegui ler a carteira: ${e.message}`, true);
    // 429: o RPC pediu pausa. Espera 30 s antes de tentar de novo, para não piorar o limite
    if (/429/.test(e.message)) carteiraPausaAte = Date.now() + 30000;
  }
}

// 10/12 (caso Bibicoin, pedido da Kerah): a vigia nasce com a foto dos dados do início da volta e só
// relê na volta seguinte (60 s). Se a rodada grava o custo da posição NO MEIO da volta — é a rodada
// quem lê a compra e monta o custo —, a vigia passava a volta inteira com a posição na mão e
// NENHUMA entrada conhecida: ganho null em todas as contas e o stop não valia, sem erro no log.
// Agora, junto com cada leitura da carteira, ela relê os dados que a rodada gravou e atualiza a
// posição, o heldSince e a marcação das moedas que já está vigiando (no máximo 1 releitura a
// cada 15 s; o arquivo é o mesmo que ela já abre ao nascer).
let estadoRelidoAt = 0;
async function relerEstado() {
  if (Date.now() - estadoRelidoAt < 15000) return;
  estadoRelidoAt = Date.now();
  try {
    const fresh = decrypt(JSON.parse(await readFile(path.join(root, 'docs', 'data.enc.json'), 'utf8')), password);
    if (!fresh?.tokens) return;
    for (const t of held) {
      const f = fresh.tokens[t.mint];
      if (!f) continue;
      if (f.heldSince && f.heldSince !== t.heldSince) t.heldSince = f.heldSince;
      if (f.segurar && !t.segurar) t.segurar = f.segurar;
      if (f.sinal) t.sinal = f.sinal; // 01/01/2027: o Saia da rodada vale sem esperar a vigia religar
      if (f.trail) t.trail = f.trail; else if (t.trail && !f.trail) delete t.trail; // 10/12: stop móvel da rodada (vale no perfil Radar)
      const fp = f.position;
      if (fp?.known && fp.costOpenUsd > 0 && fp.avgPriceUsd > 0 && (!t.position?.known || t.staleCost) && (fp.lastBuyAt || 0) >= operacaoDesde(t.mint)) {
        const amtOk = !(fp.amount > 0) || !(t.heldAmount > 0) || Math.abs(fp.amount - t.heldAmount) <= Math.max(1e-9, t.heldAmount * 0.02);
        if (amtOk) {
          const eraStale = t.staleCost;
          t.position = fp;
          if (eraStale) { t.staleCost = false; log(`${t.symbol}: a rodada confirmou a entrada no meio da volta (US$ ${Number(fp.avgPriceUsd).toExponential(3)}); o stop de perda já vale`); }
        }
      }
    }
  } catch {}
}

// Sinais de golpe no contrato: mint/freeze direto da blockchain (rápido) e RugCheck completo a cada minuto
// 30/12 23:30: roda por trás. Antes a volta inteira esperava o RugCheck, e se ele travasse o stop pelo preço ficava parado junto (até 40 s por moeda)
let contratoRodando = false, contratoPronto = {}; const rugVisto = new Set(), rugCada = () => (held.some((t) => !rugVisto.has(t.mint)) ? 5000 : 60000); // moeda que acabou de entrar: donos conferidos já, sem esperar o minuto
async function contractCheck(now) {
  const p = contratoPronto; contratoPronto = {};
  if (!contratoRodando && golpeOn && held.length && (now - lastAuth >= 10000 || now - lastRug >= rugCada())) { contratoRodando = true; contratoLer(now).then((o) => { for (const [m, w] of Object.entries(o)) contratoPronto[m] = [contratoPronto[m], w].filter(Boolean).join('; '); }).catch((e) => log(`checagem do contrato falhou: ${e.message}`, true)).finally(() => { contratoRodando = false; }); }
  return p;
}
async function contratoLer(now) {
  const out = {};
  if (!golpeOn || !held.length) return out;
  if (now - lastAuth >= 10000) {
    lastAuth = now;
    try {
      const r = await fetchRpc(null, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getMultipleAccounts', params: [held.map((t) => t.mint), { encoding: 'jsonParsed' }] }) }).then((x) => x.json());
      (r?.result?.value || []).forEach((acc, i) => {
        const t = held[i]; const info = acc?.data?.parsed?.info; if (!t || !info) return;
        const b = (mem.base[t.mint] = mem.base[t.mint] || { mint: info.mintAuthority != null, freeze: info.freezeAuthority != null });
        const why = [];
        if (!b.mint && info.mintAuthority != null) why.push('mint authority reativada (podem criar tokens novos)');
        if (!b.freeze && info.freezeAuthority != null) why.push('freeze authority reativada (podem congelar sua carteira)');
        if (why.length) out[t.mint] = why.join('; ');
      });
    } catch (e) { log(`checagem do contrato falhou: ${e.message}`, true); }
  }
  if (now - lastRug >= rugCada()) {
    lastRug = now;
    const lpSeen = [], rugSig = {};
    for (const t of held) {
      try {
        const repD = await getRugReport(t.mint), sum = summarizeRug(repD); if (mem.donosMal) delete mem.donosMal[t.mint];
        if (!sum || sum.vazio) continue; // 18/12: relatório oco do RugCheck não vira a referência da posição (ficava cega)
        // 30/12 (Kerah, 15:21): carteira de despejo entre os donos conferida aqui, a cada 1 min. A da ECHO segue normal; as outras ligam o stop curto
        // 01/01/2027 17:49 (Kerah, PUMP e LORD): Miao ou outra que não é da ECHO = vende tudo na hora, mesmo que já estivesse lá antes da compra. Vale para compra automática e à mão no modo Normal
        { const L = await lerGolpistas().catch(() => ({})), g = golpeCheck(sum, L, t.mint); rugVisto.add(t.mint); if (g && despejoVende(g)) { const M = (mem.miao ||= {}); if (!M[t.mint] || Date.now() - M[t.mint].at > 10 * 60000) log(`${t.symbol}: ${g}`); M[t.mint] = { at: Date.now(), msg: g }; } else if (mem.miao) delete mem.miao[t.mint]; }
        if (repD._proprio) continue; // leitura da blockchain (RugCheck fora): serve para achar carteira de despejo, mas não se compara com a referência do RugCheck
        // Moeda nova na carteira: a primeira leitura vira a referência (o que já era assim na compra não conta)
        const mb = (mem.base[t.mint] = mem.base[t.mint] || {});
        // 26/11: posição nova (recompra depois de vender tudo) recomeça a referência
        // 27/11 (Zhaki): vale para qualquer compra. A referência era a da aprovação (dev com 5,1%); ela comprou depois
        // que o dev já tinha zerado e o robô vendeu por "dev vendeu", algo que aconteceu ANTES da compra
        if (mb.rug && t.heldSince && (mb.rug.at || 0) < t.heldSince - 60000) mb.rug = null;
        if (!mb.rug) mb.rug = { lpLockedPct: sum.lpLockedPct, devPct: sum.devPct, mint: sum.mintAuthority != null, freeze: sum.freezeAuthority != null, at: now };
        const base = t.baseline && t.heldSince && t.baselineFor === t.heldSince ? t.baseline : mb.rug;
        const sig = scamSignals(base, sum, cfg);
        if (sig.some(isLpSignal)) lpSeen.push(t.mint);
        if (sig.length) (rugSig[t.mint] = sig);
        await sleep(400);
      } catch (e) { const DM = (mem.donosMal ||= {}); DM[t.mint] ||= now; if (now - DM[t.mint] > 5 * 60000) { DM[t.mint] = now; log(`${t.symbol}: 5 min sem conseguir ler os donos (${e.message})`, true); await avisar({ titulo: `Sem ler os donos: ${t.symbol}`, texto: 'RugCheck e blockchain não mostraram os donos nos últimos 5 min. O stop pelo preço continua valendo.', mint: t.mint, chave: `donos-${t.mint}-${Math.floor(now / 1800000)}` }); } }
    }
    // Várias moedas com "liquidez destravada" na mesma leitura = falha do RugCheck, não golpe
    const glitch = lpSeen.length > 1;
    if (glitch) log(`RugCheck disse liquidez destravada em ${lpSeen.length} moedas ao mesmo tempo: parece falha dele, ignorado.`);
    for (const [mint, sig] of Object.entries(rugSig)) {
      const keep = sig.filter((x) => !isLpSignal(x) || !glitch);
      if (keep.length) out[mint] = [out[mint], ...keep].filter(Boolean).join('; ');
    }
  }
  return out;
}

// Realização em escada (17/11, pedido da Kerah): +30% vende 1/3, +50% chega a 2/3, +80% vende o resto.
// Em cada faixa, se a alta estiver FORTE (sem nenhum sinal de fraqueza e perto do topo), segura e deixa para a próxima,
// até o +100%. Posição pequena (menos de US$ 1,50) não divide: vende tudo na primeira faixa sem força.
const ESCADA = cfg.venda?.escada || { ligado: true, faixas: [{ lucroPct: 30, vendido: 1 / 3 }, { lucroPct: 50, vendido: 2 / 3 }, { lucroPct: 80, vendido: 1 }], minimoDividirUsd: 1.5 };
async function sellPart(t, frac, why, px, target) {
  const L0 = mem.ladder[t.mint];
  if ((t.heldAmount || 0) * px * frac < 0.3) return sell(t, why, 'realizar', px); // pedaço pequeno demais: vende tudo
  log(`${t.symbol}: ${why}. Vendendo ${Math.round(frac * 100)}% do que sobrou...`);
  try {
    const s = await trader.sellAll(t.mint, frac);
    if (s.nada) return;
    L0.at = Date.now(); L0.sold = target;
    mem.partial.push({ mint: t.mint, at: Date.now(), sig: s.sig, outSol: s.outSol, why, frac: Math.round(frac * 100) });
    mem.partial = mem.partial.slice(-60);
    t.heldAmount = (t.heldAmount || 0) * (1 - frac);
    log(`VENDEU ${Math.round(frac * 100)}% de ${t.symbol} por ${s.outSol.toFixed(4)} SOL (tx ${s.sig.slice(0, 8)}...)`);
    await avisar({ titulo: `Robô realizou lucro: ${t.symbol}`, texto: `Vendeu ${Math.round(frac * 100)}% do que sobrou por ${s.outSol.toFixed(4)} SOL. Motivo: ${why}`, mint: t.mint, chave: `parcial-${s.sig}` });
  } catch (e) { log(`Venda parcial de ${t.symbol} falhou: ${e.message}`, true); }
}
function ladderStep(t, px, gainPx, weak, fromPeak) {
  if (!ESCADA.ligado || gainPx == null) return null;
  const buyAt = (t.position?.lastBuyAt || t.heldSince || 0) + (t.staleCost ? 1 : 0); // compra nova depois da rodada: escada recomeça
  let L0 = mem.ladder[t.mint];
  if (!L0 || L0.buyAt !== buyAt) L0 = mem.ladder[t.mint] = { buyAt, sold: 0 };
  const faixa = [...ESCADA.faixas].reverse().find((f) => gainPx >= f.lucroPct);
  if (!faixa || L0.sold >= faixa.vendido - 1e-6) return null;
  const forte = weak.length === 0 && fromPeak < 8;
  if (forte) { if (L0.holdLog !== faixa.lucroPct) { L0.holdLog = faixa.lucroPct; log(`${t.symbol}: +${gainPx.toFixed(0)}% e a alta segue forte. Segurando a faixa de +${faixa.lucroPct}% para a próxima.`); } return null; }
  const worth = (t.heldAmount || 0) * px;
  if (L0.sold === 0 && worth < (ESCADA.minimoDividirUsd ?? 1.5)) return { frac: 1, faixa, all: true };
  const frac = faixa.vendido >= 1 ? 1 : (faixa.vendido - L0.sold) / (1 - L0.sold);
  return { frac, faixa, target: faixa.vendido };
}
// 02/12: sinais de golpe graves (os que vendem mesmo no perfil Segurar). Fica de fora "dev vendeu mais da metade"
function golpeGrave(txt, liqDrop) {
  const sinais = String(txt || '').split('; ').filter(Boolean)
    .filter((x) => !/^dev vendeu/.test(x))
    .filter((x) => !/^liquidez destravada/.test(x) || liqDrop >= confLiq);
  return sinais.length ? sinais.join('; ') : null;
}
async function sell(t, why, kind, px) {
  // Mínimos por valor (config venda): realizar lucro só a partir de valorMinimoUsd (US$ 1);
  // PROTEÇÕES (stop de perda, stop móvel, golpe, parada, validado) vendem a partir de
  // valorMinimoProtecaoUsd — que no laboratório é o resto sem valor (US$ 0,05, ajuste de
  // 10/12 a pedido da Kerah): posição de ~US$ 1 que despenca NÃO fica sem vender por valer pouco
  const worth = (t.heldAmount || 0) * px, cost = t.position?.known ? t.position.costOpenUsd || 0 : 0;
  // Resto sem valor (menos de US$ 0,05, ex.: AI e ANGSTIPAN em 16/11): nem avisa, só volta a olhar daqui a 6h
  if (worth < dustUsd) { mem.sold[t.mint] = { skipped: true, dust: true, at: Date.now(), why, worth, kind }; return; }
  if (worth < (PROTECT.has(kind) || JEITO.has(t.mint) ? minProtect : minUsd)) { mem.sold[t.mint] = { skipped: true, at: Date.now(), why, worth, kind }; log(`${t.symbol}: ${why}, mas a operação é pequena (investido US$ ${cost.toFixed(2)}, vale US$ ${worth.toFixed(2)}). Não vendi.`); return; }
  // 04/12 (Jeff): nova tentativa a cada 3 s no máximo (antes eram 3 tentativas em 4 s e desistia)
  if (Date.now() < ((mem.retryAt || {})[t.mint] || 0)) return;
  const urgente = PROTECT.has(kind);
  log(`${t.symbol}: ${why}. Vendendo 100%${urgente ? ' (urgente)' : ''}...`);
  // 09/12 (laboratório): decisão x execução — grava o preço do instante da DECISÃO (pxDec) e o preço
  // médio EXECUTADO (pxExec, do SOL que voltou), para o buraco decisão→execução ficar visível no
  // registro em vez de só aparecer na cadeia depois (lição da noite de 08/12: mediana de -28,8 pp)
  const tDec = Date.now(), amtDec = t.heldAmount || 0;
  try {
    const s = await trader.sellAll(t.mint, 1, { urgente, ...(AUTO_VAL.get(t.mint)?.kerah ? { taxaMax: 1_000_000 } : {}) }); // cópia de US$ 1: a taxa não pode comer a venda
    // Nada na carteira: alguém vendeu antes (16/11: SENT saiu 7 s antes). Não é "Robô vendeu"
    if (s.nada) { mem.sold[t.mint] = { nada: true, at: Date.now(), why, kind }; log(`${t.symbol}: ia vender (${why}), mas a moeda já tinha saído da carteira.`); return; }
    const recV = { ok: true, at: Date.now(), sig: s.sig, outSol: s.outSol, why, kind, pxDec: px, execSeg: Math.round((Date.now() - tDec) / 100) / 10 };
    try { const su = await getSolUsd(); if (su > 0 && amtDec > 0) recV.pxExec = (s.outSol * su) / amtDec; } catch {}
    mem.sold[t.mint] = recV; await save(); // 30/12: grava já, o perfil Meu jeito lê daqui o resultado da venda
    if (mem.trailVivo) delete mem.trailVivo[t.mint]; if (mem.despJ) delete mem.despJ[t.mint]; if (mem.radar) delete mem.radar[t.mint]; if (mem.entradaSol) delete mem.entradaSol[t.mint]; delete liveEntry[t.mint]; // operação encerrada: a próxima compra começa com topo novo
    if (mem.retry) delete mem.retry[t.mint]; if (mem.retryAt) delete mem.retryAt[t.mint];
    log(`VENDEU 100% de ${t.symbol} por ${s.outSol.toFixed(4)} SOL (tx ${s.sig.slice(0, 8)}...)${recV.pxExec && px > 0 ? ` — decisão a US$ ${px.toExponential(2)}, executou a US$ ${recV.pxExec.toExponential(2)} (${((recV.pxExec / px - 1) * 100).toFixed(0)}% entre decisão e execução, ${recV.execSeg}s)` : ''}`);
    await avisar({ titulo: `Robô vendeu: ${t.symbol}`, texto: `Vendeu 100% por ${s.outSol.toFixed(4)} SOL. Motivo: ${why}`, mint: t.mint, chave: `venda-${s.sig}`, urgente: kind === 'golpe' });
  } catch (e) {
    const tries = ((mem.retry || {})[t.mint] || 0) + 1, maxT = urgente ? 15 : 3;
    log(`Venda de ${t.symbol} falhou (${tries}/${maxT}): ${e.message}`, true);
    mem.retry = { ...(mem.retry || {}), [t.mint]: tries };
    mem.retryAt = { ...(mem.retryAt || {}), [t.mint]: Date.now() + (/429/.test(e.message) ? 5000 : 3000) };
    if (urgente && tries === 3) await avisar({ titulo: `Venda difícil: ${t.symbol}`, texto: `O robô está tentando vender (${why}) e a Jupiter recusou 3 vezes. Segue tentando a cada poucos segundos.`, mint: t.mint, chave: `dificil-${t.mint}-${Math.floor(Date.now() / 3600000)}`, urgente: true });
    // 30/12 23:20: venda de proteção NUNCA desiste (antes parava em 15 tentativas, cerca de 1 min, e a moeda ficava sem stop). Depois da 15ª tenta a cada 10 s
    if (urgente && tries >= maxT) { mem.retryAt[t.mint] = Date.now() + 10000; if (tries % 15 === 0) await avisar({ titulo: `Venda não sai: ${t.symbol}`, texto: `Já são ${tries} tentativas (${why}): ${e.message}. O robô continua tentando a cada 10 s. Se puder, venda pela Phantom.`, mint: t.mint, chave: `falha-${t.mint}-${Math.floor(Date.now() / 900000)}`, urgente: true }); await save(); return; }
    if (tries >= maxT) {
      mem.sold[t.mint] = { ok: false, at: Date.now(), why, erro: e.message, kind };
      await avisar({ titulo: `Venda falhou: ${t.symbol}`, texto: `O robô tentou vender (${why}) e não conseguiu: ${e.message}. Venda manualmente!`, mint: t.mint, chave: `falha-${t.mint}-${Math.floor(Date.now() / 3600000)}`, urgente: true });
    }
  }
}
// 04/12 (pedido da Kerah): saídas do perfil Radar. Sem espera de confirmação: passou do stop, vende na hora.
// Usada com o preço do DexScreener (a cada ~10 s) e com o preço da Jupiter (a cada precoSeg segundos, ver radarRapido)
const RA = cfg.perfis?.radar?.radar || {};
// 05/12 (Fluffball): com o perfil Radar ligado, a compra feita à mão entra nas regras do Radar NA HORA (antes esperava a
// rodada marcar, ~40 min, e nesse meio valia o stop de -15% com espera de 20 s). Compra do robô: stop de -stopPct%;
// compra à mão: stop de -stopManualPct%, sem espera, com o preço da Jupiter
const PERFIL = state.perfil?.name === 'jeito' ? 'radar' : state.perfil?.name, PERFIL_AT = state.perfil?.at || 0;
// 06/12: moedas compradas pela compra automática das carteiras seguidas (scanner/seguir-auto.mjs) seguem as saídas do
// perfil Radar de carteira seguida mesmo com outro perfil ligado (stop -15%, stop móvel a partir de +50%, metade em +100%)
let AUTO_SEG = await mintsAuto().catch(() => new Set());
// 06/12 12:55 (teste 3): compras automáticas com "segurada": nos primeiros segurarSeg segundos NENHUM stop vende
// (nem stop de perda, nem queda de liquidez, nem queda do topo). Só golpe grave no contrato vende (checado antes).
// O arquivo é relido a cada ~5 s, para a compra feita no meio do minuto já entrar na segurada
let AUTO_HOLD = await seguradasAuto().catch(() => new Map()), autoLidoAt = Date.now();
// 06/12 13:58: moedas para sair junto com a carteira prioritária (H9ku vendeu tudo), marcadas pelo laço ao vivo
let AUTO_SAIR = await sairAuto().catch(() => new Map());
// 06/12 14:12 (teste 8, Kerah): segura sem NENHUM stop até ficar segurarAtePct% acima da entrada; aí liga o modo normal.
// Golpe grave e alerta de despejo continuam vendendo. A liberação fica gravada (mem.radar[mint].liberado)
let AUTO_PCT = await seguradasPct().catch(() => new Map());
let AUTO_TOTAL = await seguradasTotal().catch(() => new Set());
// 08/12 (laboratório, perfilValidado): posições da cópia do perfil validado (mint -> { at, carteiraEnd, symbol, sol })
// e as marcações de "ela vendeu" feitas pelo laço ao vivo (seguir-auto). As saídas deste perfil são só: ela vendeu,
// fecharMin min depois da nossa entrada, ou -stopEmergenciaPct% (além das proteções de golpe de sempre)
let AUTO_VAL = await posicoesValidado().catch(() => new Map());
let AUTO_SAIR_V = await sairValidado().catch(() => new Map());
const VAL_CFG = cfg.seguir?.compraAuto?.perfilValidado || {};
// 08/12 22:02 (laboratório, aprovado pela Kerah): desenho "recuperar o investido" — a +alvoPct% vende
// fracao da posição (2/3 a +50% devolve os US$ 3 da entrada) e o resto fica até o Saia, a venda dela ou
// as proteções de golpe. Enquanto RECUP.ligado, metaPct/stopPct/fecharMin do perfil NÃO valem e a
// janela da posição é longa (o resto pode surfar o hold dela inteiro). Simulação de 08/12 (369 trades
// da E2X1): papel +US$ 192; realista otimista +160 / base +138 / pessimista +86 a US$ 3
const RECUP = VAL_CFG.recuperar || {};
// 08/12 22:55 (laboratório, pedido da Kerah): MODO SÓ SUBIDA — criado DESLIGADO, ela decide quando
// ligar. Enquanto ligado, substitui o recuperar: sem meta, sem parcial e sem fechamento forçado.
// Refinamento dela às 23:02: a meta é pelo menos +100% e na alta SÓ sai se aparecer o Saia — neste
// modo a cópia NÃO segue a venda dela (o ramo sairV é pulado com SUBIDA ligado). CORREÇÃO dela às
// 23:30: o stop de -stopPct% virou gatilho de RECUPERAÇÃO — caiu, não vende: segura até voltar
// (vende a +voltaPct% ou no empate se voltar à entrada e cair de novo). As proteções de golpe
// continuam valendo
const SUBIDA = VAL_CFG.modoSoSubida || {};
// 13/12 (modo Cópia, pedido da Kerah): sem saída fixa aos fecharMin min. Análise de 13/12: as carteiras seguidas
// saem quase sempre em poucos minutos (e a cópia sai junto), mas as poucas moedas que elas seguram por mais tempo
// são as que mais dão lucro (E2X1: 44% do lucro veio de moedas seguradas mais de 15 min; no laboratório, as duas
// maiores vitórias da cópia ficaram 60 e 17 min abertas). Com aposTempo.ligado: aos fecharMin min, no prejuízo
// sai; no lucro fica, com stop móvel de stopMovelPct% abaixo do maior preço desde a compra; e no limite de maxMin min sai
const APOS = VAL_CFG.aposTempo || {};
// A posição atual só é do perfil se ela começou perto da compra da cópia e ainda está perto da janela dela.
// Sem isso, uma recompra à mão da mesma moeda horas depois herdaria as saídas do perfil (e venderia na hora)
function validadoDe(t) {
  const v = AUTO_VAL.get(t.mint); if (!v) return null;
  const fechar = v.kerah || RECUP.ligado || SUBIDA.ligado ? 24 * 3600000 : APOS.ligado ? Math.max(APOS.maxMin ?? 120, VAL_CFG.fecharMin ?? 15) * 60000 : (VAL_CFG.fecharMin ?? 15) * 60000;
  if (Date.now() - v.at > fechar + 60 * 60000) return null;
  const inicio = Math.max(t.position?.lastBuyAt || 0, t.heldSince || 0);
  if (inicio > 0 && (inicio < v.at - 5 * 60000 || inicio > v.at + fechar + 30 * 60000)) return null;
  return v;
}
// teste 9: na segurada até +X% com seguraTotal, nem moeda parada nem sair junto vendem (só golpe e alerta de despejo)
const presoTotal = (t) => AUTO_TOTAL.has(t.mint) && !!presoPct(t);
const presoPct = (t) => { const pct = AUTO_PCT.get(t.mint); return pct && !mem.radar?.[t.mint]?.liberado ? pct : 0; };
let JEITO = new Set(abertasJeito().map((c) => c.mint)); // 30/12: moedas do perfil Meu jeito
// 30/12 15:21 (Kerah): carteira de despejo que não é da ECHO, no perfil dela: a moeda não sai na hora, mas fica com stop curto (stop móvel desde +10%, "Saia"
// já na 1ª vez) e vende tudo quando uma delas começa a vender (5% ou mais do que tinha), lido direto da blockchain a cada 15 s
const compraJ = (m) => abertasJeito().find((c) => c.mint === m) || null;
function marcarDespejo(t, sum, L, msg) {
  const op = compraJ(t.mint)?.at; if (!op) return; const D = (mem.despJ ||= {}); let M = D[t.mint]; if (!M || M.op !== op) { M = D[t.mint] = { op, quem: {} }; log(`${t.symbol}: ${msg}. Stop curto ligado: stop móvel desde +10%, e vendo se ela começar a vender`); }
  for (const h of sum.holders || []) { const x = L[h.owner], n = (x?.moedas || []).map((m) => m.sym).filter(Boolean); if (!x || h.pct < 0.5 || (x.moedas || []).some((m) => m.mint === t.mint) || n.some((y) => String(y).toUpperCase() === 'ECHO')) continue; M.quem[h.owner] ||= { nome: n[0] || 'outra moeda', max: 0 }; }
}
const despejoCurto = (t) => { if (!JEITO.has(t.mint)) return false; const c = compraJ(t.mint); return !!c && (!!c.despejo || mem.despJ?.[t.mint]?.op === c.at); };
async function despejoVendendo(t) {
  if (!JEITO.has(t.mint)) return null; const M = mem.despJ?.[t.mint]; if (!M || M.op !== compraJ(t.mint)?.at || Date.now() - (M.lido || 0) < 15000) return null; M.lido = Date.now();
  const rpc = async (method, params) => { const j = await (await fetchRpc(null, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json(); if (j.error || !j.result) throw new Error('RPC'); return j.result; };
  const R = await Promise.all(Object.entries(M.quem).slice(0, 6).map(async ([w, q]) => { try {
    const x = await saldoDe(rpc, w, t.mint); if (x > q.max) q.max = x; if (!(q.max > 0) || x > q.max * 0.95) return null;
    const y = await saldoDe(rpc, w, t.mint); return y > q.max * 0.95 ? null : `${q.nome} já vendeu ${Math.round((1 - y / q.max) * 100)}% do que tinha`; // confere de novo antes de vender
  } catch { return null; } })); return R.find(Boolean) || null;
}
let PAGO = new Map(); // 30/12: relido junto, para a compra feita no meio do minuto já ter o preço de entrada
async function relerAuto() { if (Date.now() - autoLidoAt < 5000) return; autoLidoAt = Date.now(); PAGO = await pagoAuto().catch(() => PAGO); JEITO = new Set(abertasJeito().map((c) => c.mint)); AUTO_SEG = await mintsAuto().catch(() => AUTO_SEG); AUTO_HOLD = await seguradasAuto().catch(() => AUTO_HOLD); AUTO_SAIR = await sairAuto().catch(() => AUTO_SAIR); AUTO_PCT = await seguradasPct().catch(() => AUTO_PCT); AUTO_TOTAL = await seguradasTotal().catch(() => AUTO_TOTAL); AUTO_VAL = await posicoesValidado().catch(() => AUTO_VAL); AUTO_SAIR_V = await sairValidado().catch(() => AUTO_SAIR_V); }
// 06/12 13:58 (Quantus): compra da automação com alerta de carteiras de despejo de golpes anteriores (lista negra) depois
// da compra = golpe grave: vende na hora, até na segurada. Antes era só um aviso e a Quantus foi a zero
const compradaEm = (t) => Math.max(compraJ(t.mint)?.at || 0, t.position?.lastBuyAt || 0, t.heldSince || 0, t.reboughtAt || 0);
const miaoDe = (t) => (seguraPainel(t) ? null : AV.miao(t, mem.miao?.[t.mint], compradaEm(t), despejoVende));
function despejoDe(t) {
  { const m = miaoDe(t); if (m) return m; }
  if (!AUTO_SEG.has(t.mint)) return null;
  const desde = Math.max(t.position?.lastBuyAt || 0, t.heldSince || 0, t.reboughtAt || 0) - 60000;
  // 30/12 (Kerah, 15:21): no perfil dela, carteira de despejo entre os donos não vende sozinha (stop curto, acima); vende quando uma que não é da ECHO começa a vender
  if (JEITO.has(t.mint)) { const A = (t.safety?.alerts || []).filter((x) => (x.at || 0) >= desde), f = A.find((x) => x.id === 'primeira-fatia' && !(x.quem || []).some((y) => String(y).toUpperCase() === 'ECHO')); return f?.msg || null; }
  const a = (t.safety?.alerts || []).find((x) => x.id === 'lista-negra' && !daEcho(x) && (x.at || 0) >= desde);
  return a ? a.msg : null;
}
// 06/12 14:51 (pedido da Kerah, Pepe com nota 22): nas compras da automação, perigo nos DONOS também vende, até na
// segurada: nota do raio-x baixa (até raioxNotaMax) ou 10 maiores donos com topDonosMaxPct% ou mais (ou um dono só com
// isso). Queda de preço e insiders sozinhos NÃO vendem (a moeda oscila muito; insider que comprou na baixa é normal)
// 30/12 15:27 (memecat): a Kerah gostou desta venda no perfil dela: fica valendo lá também
function perigoDonos(t) {
  if (!AUTO_SEG.has(t.mint)) return null;
  const P = cfg.seguir?.compraAuto?.perigoDonos || {}; if (P.ligado === false) return null;
  const notaMax = P.raioxNotaMax ?? 30, topMax = P.topDonosMaxPct ?? 35;
  const rx = t.raiox, why = [];
  if (rx?.nota != null && rx.nota <= notaMax) why.push(`nota do raio-x ${rx.nota}`);
  if (rx?.top != null && rx.top >= topMax) why.push(`10 maiores donos com ${rx.top.toFixed(0)}%`);
  // (o maior dono do RugCheck fica de fora: na curva da pump.fun ele costuma ser a própria curva, e venderia toda moeda nova)
  return why.length ? why.join('; ') : null;
}
// 06/12 13:58 (pedido da Kerah): preço do DexScreener chega atrasado logo depois da compra (ELEVENPAY: "-28%" estava
// +11%; Pois "-30%" saiu com -1,5%). Toda decisão de saída do perfil Radar com o preço do DexScreener é conferida
// com o preço da Jupiter (tempo real) antes; se a Jupiter não responder, segue com o DexScreener
// 30/12 17:13: terceira fonte de preço, quando as duas leituras da Jupiter falham: a cotação real de venda (com a chave). No máximo 1 a cada 4 s por moeda
const cotUlt = new Map(); let solGuard = { v: 0, at: 0 };
async function cotarJup(t) {
  if (!trader?.cotarVenda) return 0; const u = cotUlt.get(t.mint); if (u && Date.now() - u.at < 4000) return u.px;
  let px = 0; try { const sj = jupCache.get(SOL_MINT); if (sj && Date.now() - sj.at < 600000) solGuard = sj; else if (Date.now() - solGuard.at > 600000) { const v = await getSolUsd().catch(() => 0); if (v > 0) solGuard = { v, at: Date.now() }; else if (!(solGuard.v > 0) && mem.solUsd?.v > 0 && Date.now() - mem.solUsd.at < 12 * 3600000) solGuard = mem.solUsd; } const q = await trader.cotarVenda(t.mint); px = q && solGuard.v > 0 ? q.solPorMoeda * solGuard.v : 0; } catch { /* sem cotação */ }
  if (!(px > 0) && solGuard.v > 0) { const k = mem.rede?.[t.mint]; if (!k || Math.abs(k.r - 1) < 0.25) { const p = await precoNaRede(t.mint).catch(() => null); if (p > 0) { px = p * solGuard.v / (k?.r || 1); if (!t._redeLog) { t._redeLog = 1; log(`${t.symbol}: Jupiter fora, usando o preço direto da blockchain`); } } } }
  cotUlt.set(t.mint, { at: Date.now(), px }); return px;
}
async function conferirJup(t, px, gain) {
  try {
    const j = (await precosJup([t.mint]).catch(() => ({})))[t.mint] || await cotarJup(t);
    if (!(j > 0)) return null;
    const ent = px / (1 + gain / 100);
    return { px: j, gain: (j / ent - 1) * 100 };
  } catch { return null; }
}
const segurando = (t) => { const ate = AUTO_HOLD.get(t.mint); return ate && Date.now() < ate ? ate : 0; };
function radarDe(t) {
  if (t.radarPos) return t.radarPos;
  if (AUTO_SEG.has(t.mint) && !t.segurar) {
    t.radarPos = { desde: Date.now(), robo: false, vigia: true, autoSeguida: true };
    log(`${t.symbol}: comprada pela compra automática das carteiras. Stop de -${RA.stopManualPct ?? 15}%, stop móvel a partir de +${RA.seguida?.ativarPct ?? 50}%, metade em +${RA.metadeEmPct ?? 100}%.`);
    return t.radarPos;
  }
  if (PERFIL !== 'radar' || t.segurar || seguraPainel(t)) return null;
  // 10/12 (caso Bibicoin): o carimbo vistoEm (primeira vez que a vigia viu a moeda na carteira)
  // é a última reserva — sem nenhum carimbo de compra no cadastro, a compra à mão nunca virava
  // posição do Radar e ficava fora de todas as saídas do perfil, em silêncio
  const compra = Math.max(t.position?.lastBuyAt || 0, t.heldSince || 0, t.reboughtAt || 0, (mem.vistoEm || {})[t.mint] || 0);
  if (!compra || compra < PERFIL_AT) return null;
  t.radarPos = { desde: Date.now(), robo: false, vigia: true };
  log(`${t.symbol}: compra à mão com o perfil Radar ligado. Stop de -${RA.stopManualPct ?? 15}% sem espera, metade em +${RA.metadeEmPct ?? 100}%, queda de ${RA.quedaDoPicoPct ?? 35}% do pico.`);
  return t.radarPos;
}
// 06/12 (pedido da Kerah): só ANOTA, não vende. Nas compras automáticas das carteiras, grava no log quando o "Saia"
// do painel apareceria, para comparar no resumo do teste com os stops de hoje:
//  - Devolvendo o lucro: chegou a +30% ou mais e devolveu metade
//  - Exaustão pelo DINHEIRO (não pela contagem): com +40% ou mais, saiu mais dinheiro do que entrou no último minuto.
//    Também manda um aviso no celular. As negociações vêm do GeckoTerminal, no máximo 1 consulta a cada 30 s por moeda
async function sombraSaia(t, px, gain, s, fonte) {
  try {
    const avg = px / (1 + gain / 100), picoG = (s.pk / avg - 1) * 100;
    if (!s.sombraDev && picoG >= 30 && gain <= picoG * 0.5) {
      s.sombraDev = { at: Date.now(), gain, picoG };
      log(`SOMBRA ${t.symbol}: o Saia "Devolvendo o lucro" apareceria aqui (chegou a +${picoG.toFixed(0)}%, está ${gain >= 0 ? '+' : ''}${gain.toFixed(0)}%, preço ${fonte}). Só anotado, não vendeu.`);
    }
    if (s.sombraExa || gain < 40 || !t._pair || Date.now() - (s.fluxoAt || 0) < 30000) return;
    s.fluxoAt = Date.now();
    const f = fluxoDinheiro(await getTrades(t._pair), Date.now(), 1);
    if (!f || f.saldoUsd >= 0 || !(f.nC + f.nV >= 5)) return;
    s.sombraExa = { at: Date.now(), gain, f };
    log(`SOMBRA ${t.symbol}: EXAUSTÃO pelo dinheiro com ${gain >= 0 ? '+' : ''}${gain.toFixed(0)}% (1 min: entrou US$ ${f.compraUsd} em ${f.nC} compras x saiu US$ ${f.vendaUsd} em ${f.nV} vendas, saldo ${f.saldoUsd}). Só anotado, não vendeu.`);
    await avisar({ titulo: `⚠️ ${t.symbol}: exaustão (saindo mais dinheiro)`, texto: `Está ${gain >= 0 ? '+' : ''}${gain.toFixed(0)}%. No último minuto saíram US$ ${f.vendaUsd} e entraram US$ ${f.compraUsd}. Pode ser hora de garantir (o robô não vendeu).`, mint: t.mint, chave: `exaustao-${t.mint}-${Math.floor(Date.now() / 1800000)}` }).catch(() => {});
  } catch (e) { if (!/429/.test(e.message)) log(`${t.symbol}: sombra do Saia falhou (${e.message})`); }
}
// 30/12 (Kerah, 13:04: "avisos insistentes de Saia normalmente vêm antes de uma queda forte"): no Meu jeito, o Saia repetido vende. Um aviso só, não.
//  - Saia da rodada (perigo, perdeu o fundo, devolvendo o lucro, exaustão) em 2 rodadas seguidas. Perigo só por histórico do dev ou pela ECHO não conta
//  - com +40% ou mais, mais dinheiro saindo do que entrando no último minuto, em 2 leituras seguidas (30 s)
const RODADA = state.lastRun?.at || 0;
async function saiaInsistente(t, px, gain, s) {
  const K = smDaCompra(cfg.venda, JEITO.has(t.mint) ? { despejo: despejoCurto(t) } : null), pico = (s.pk / (px / (1 + gain / 100)) - 1) * 100;
  const g = t.sinal, op = Math.max(t.position?.lastBuyAt || 0, t.heldSince || 0), graves = (t.safety?.alerts || []).filter((a) => a.level === 'danger' && a.id !== 'lista-negra' && !(a.id === 'primeira-fatia' && (a.quem || []).some((y) => String(y).toUpperCase() === 'ECHO')));
  const sai = g?.tipo === 'saida' && ['sair', 'proteger', 'exaustao'].includes(g.fase) && (g.titulo !== 'Sair' || graves.length > 0);
  if (RODADA) { const M = (mem.saia ||= {}); let v = M[t.mint]; if (!v || v.op !== op) v = M[t.mint] = { op, n: 0, rod: 0 }; if (v.rod !== RODADA) { v.rod = RODADA; v.n = sai ? v.n + 1 : 0; } if (v.n >= (despejoCurto(t) ? 1 : 2) && K.kerah && g?.fase === 'proteger' && pico < (K.devolveAtePct ?? K.ativarPct)) { const F = await forcaAgora(t.mint); if (!F || F.entrou > F.saiu) { if (!s.devolLog) { s.devolLog = 1; log(`${t.symbol}: devolveu parte do lucro, mas ${F ? 'ainda entra mais dinheiro do que sai' : 'sem leitura do dinheiro'}: sigo com ela`); } v.n = 1; } }
    if (v.n >= (despejoCurto(t) ? 1 : 2)) { const n = v.n; delete M[t.mint]; return n > 1 ? `${g.titulo} em 2 rodadas seguidas` : `${g.titulo}, com carteira de despejo entre os donos`; } }
  const sobe = subindo(mem.trailVivo?.[t.mint]?.jan, px, Date.now()); // 13:37 (LOVEYDOVEY): subindo agora não é fraqueza
  { const ag = Date.now(), v = mem.trailVivo?.[t.mint], vivo = v && v.op === s.desde ? saiaAgora(v.topo, px / (1 + gain / 100), gain) : null; // 13:15 e 13:32: Saia (calculado na hora ou vindo da rodada) + dinheiro saindo agora = metade
    if (saiaVale({ sai: !!vivo || sai, at: vivo ? ag : g?.at || 0, op, gain, feita: s.saiaMeia || s.solta, agora: ag }, K) && ag - (s.saiaAt || 0) >= 8000) { s.saiaAt = ag;
      const f = await fluxo1m(t).catch(() => null), nome = vivo || g.titulo; if (!s.saiaLog) { s.saiaLog = 1; log(`${t.symbol}: Saia (${nome}; agora +${gain.toFixed(0)}%). Dinheiro do último minuto: ${f ? `entrou US$ ${f.compraUsd}, saiu US$ ${f.vendaUsd}` : 'sem leitura'}`); }
      if (!sobe && saindoMais(f, K.saiaMetade.vezes)) return { saia: true, txt: `aviso Saia (${nome}) e dinheiro saindo: saiu US$ ${f.vendaUsd} e entrou US$ ${f.compraUsd} no último minuto` }; } }
  if (gain < (despejoCurto(t) ? 10 : K.kerah ? K.fracaDePct ?? 20 : 40) || !t._pair) { s.exaN = 0; return null; } if (Date.now() - (s.fluxoAt || 0) < 30000) return null; s.fluxoAt = Date.now();
  try { const f = await fluxo1m(t); if (!f || !(f.nC + f.nV >= 5)) return null; s.exaN = !sobe && f.vendaUsd >= f.compraUsd * 1.25 ? (s.exaN || 0) + 1 : 0;
    if (K.kerah && gain < (K.fracaAtePct ?? 40)) { const al = alertasDe(t); if (!estaFraca(gain, s.exaN, al, K)) return null; s.exaN = 0; return { fraca: true, txt: `fraca antes do stop móvel: saiu US$ ${f.vendaUsd} e entrou US$ ${f.compraUsd} no último minuto${al >= (K.alertasMin ?? 3) ? `, com ${al} alertas juntos` : ''}` }; }
    if (s.exaN < 2) return null; s.exaN = 0; return { metade: true, txt: `mais dinheiro saindo do que entrando (US$ ${f.vendaUsd} x US$ ${f.compraUsd} no último minuto)` }; } catch { return null; }
}
// 10/12 (Kerah: "o robô deve respeitar o meu clique no Segurar"): a escolha do painel vale também para as
// saídas do perfil Radar. Antes, se a moeda já tinha virado posição do Radar e ela clicava Segurar, o laço
// rápido do Radar seguia com o stop de -15% e o stop móvel até a próxima rodada gravar a escolha (1 a 2 min).
async function venderMetade(t, s, px, motivo, marca = 'metade') {
  s[marca] = true; await save(); if ((t.heldAmount || 0) * px * 0.5 < 0.3) return sell(t, `perfil Kerah: ${motivo} (posição pequena, vende tudo)`, 'realizar', px);
  log(`${t.symbol}: ${motivo}. Vendendo metade...`);
  try {
    const r = await trader.sellAll(t.mint, 0.5); if (r.nada) { s[marca] = false; return; } t.heldAmount = (t.heldAmount || 0) * 0.5;
    mem.partial.push({ mint: t.mint, at: Date.now(), sig: r.sig, outSol: r.outSol, why: `metade: ${motivo}`, frac: 50 }); mem.partial = mem.partial.slice(-60); await save();
    log(`VENDEU 50% de ${t.symbol} por ${r.outSol.toFixed(4)} SOL (tx ${r.sig.slice(0, 8)}...)`);
    await avisar({ titulo: `Robô vendeu metade: ${t.symbol}`, texto: `Vendeu metade por ${r.outSol.toFixed(4)} SOL. Motivo: ${motivo}. ${marca === 'solta' ? `O resto segue: vende se cair ${smDaCompra(cfg.venda, { despejo: despejoCurto(t) }).restoPct ?? 25}% do topo ou voltar ao preço de compra.` : 'O resto segue com o stop móvel.'}`, mint: t.mint, chave: `jeito-metade-${r.sig}` });
  } catch (e) { s[marca] = false; log(`Venda de metade de ${t.symbol} falhou: ${e.message}`, true); }
}
async function radarSaida(t, px, gain, fonte) {
  if (px > 0) viPreco(t.mint);
  if (done(t) || gain == null || !(px > 0)) return;
  if (seguraPainel(t)) return;
  // 01/01/2027 17:49 (Kerah, LORD): o aviso é analisado aqui, a cada leitura de preço (2 a 3 s), e não só na volta principal. Miao = tudo; nota até 30 ou 10 maiores com 35% ou mais = tudo (só compra automática)
  AV.juntar([t], AV.ler(), compradaEm); { const m = despejoDe(t), p = m ? null : perigoDonos(t); if (m || p) return sell(t, `${m ? 'carteira de despejo' : 'perigo nos donos'}: ${m || p} (estava ${gain >= 0 ? '+' : ''}${gain.toFixed(0)}%)`, 'golpe', px); }
  // 01/01/2027 17:07: cópia da 💎 dentro do perfil Kerah. Só sai com a venda dela ou no stop, sem stop móvel nem metade (golpe e liquidez são vistos no laço principal)
  { const V = validadoDe(t); if (V?.kerah) { const sV = AUTO_SAIR_V.get(t.mint); if (sV && sV.at >= V.at - 60000) return sell(t, sV.motivo, 'validado', px); const st = VAL_CFG.stopPct ?? 15; if (gain > -st) return; if (fonte === 'DexScreener') { const c = await conferirJup(t, px, gain); if (c) { px = c.px; gain = c.gain; } } return gain <= -st ? sell(t, `cópia: stop de -${st}% (estava ${gain.toFixed(0)}%)`, 'validado', px) : undefined; } }
  if (fonte === 'DexScreener') { const c = await conferirJup(t, px, gain); if (c) { px = c.px; gain = c.gain; fonte = 'Jupiter, conferido'; } }
  // 06/12 15:31 (WG6900: o DexScreener mostrou +80%, a segurada liberou e o degrau vendeu com -20%): preço do DexScreener
  // SEM confirmação da Jupiter não mexe no topo, não libera segurada nem aciona stop móvel, degrau ou metade. Só o stop de
  // perda pode usar ele (fora da segurada). O laço rápido da Jupiter (a cada 2 s) cuida do resto
  if (fonte !== 'DexScreener' && mem.dexAbaixo) delete mem.dexAbaixo[t.mint];
  if (fonte === 'DexScreener') {
    if (segurando(t) || presoPct(t)) return;
    const stopD = t.radarPos?.robo ? (RA.stopPct ?? 25) : (RA.stopManualPct ?? 15);
    // 30/12 (ONEFOLD): o DexScreener chega a atrasar 1 min. Sozinho (as três consultas da Jupiter falharam), vende se seguir abaixo do stop por 20 s
    const DA = (mem.dexAbaixo ||= {}); if (gain > -stopD) { delete DA[t.mint]; return; } if (!(DA[t.mint] >= (t.heldSince || 0)) || Date.now() - DA[t.mint] > 300000) { DA[t.mint] = Date.now(); await save(); log(`${t.symbol}: DexScreener diz ${gain.toFixed(0)}%, mas a Jupiter está sem preço. Confirmo por 20 s antes de vender`); }
    if (Date.now() - DA[t.mint] >= 20000) return sell(t, `perfil Radar: stop de -${stopD}% (estava ${gain.toFixed(0)}% por 20 s, preço DexScreener; Jupiter sem preço)`, 'stop-perda', px);
    return;
  }
  const ateS = segurando(t);
  if (ateS) { if (!t._segLog) { t._segLog = 1; log(`${t.symbol}: segurada do teste 3, sem stop até ${new Date(ateS).toISOString().slice(11, 19)} (agora ${gain >= 0 ? '+' : ''}${gain.toFixed(0)}%). Só golpe vende.`); } return; }
  const R = (mem.radar = mem.radar || {});
  // 06/12 (pedido da Kerah): o topo do stop móvel é FIXO no maior preço da operação e nunca desce.
  // Antes a chave da operação incluía reboughtAt, que muda a cada reinício da vigia enquanto o robô ainda não leu a compra:
  // o topo era zerado para o preço do momento e o stop ia descendo junto com a moeda (e a "metade em +100%" podia repetir).
  // Agora a operação só recomeça com uma compra NOVA (lastBuyAt depois do início) ou depois da venda total (apaga o registro)
  let s = R[t.mint];
  const ultCompra = t.position?.lastBuyAt || 0, inicio = s ? s.desde ?? s.buyAt ?? 0 : 0;
  if (!s || ultCompra > inicio) s = R[t.mint] = { desde: Date.now(), pk: 0, metade: false };
  s.pk = Math.max(s.pk, px);
  { const pct = AUTO_PCT.get(t.mint);
    if (pct && !s.liberado) {
      if (gain >= pct) { s.liberado = Date.now(); await save(); log(`${t.symbol}: chegou a +${gain.toFixed(0)}% (${fonte}). Fim da segurada (até +${pct}%): modo normal ligado (stop -15%, stop móvel, metade em +100%)`); }
      // 06/12 16:03 (Kerah): stop de EMERGÊNCIA na segurada. As vencedoras do teste 9 não passaram de -17% antes de subir;
      // as perdedoras despencaram 56% a 77% e não voltaram. Abaixo de -stopEmergenciaPct% (preço da Jupiter), vende
      else if (gain <= -(cfg.seguir?.compraAuto?.stopEmergenciaPct ?? 40)) return sell(t, `stop de emergência da segurada: ${gain.toFixed(0)}% (limite -${cfg.seguir?.compraAuto?.stopEmergenciaPct ?? 40}%, preço ${fonte})`, 'stop-perda', px);
      else { if (!t._pctLog || Date.now() - t._pctLog > 300000) { t._pctLog = Date.now(); log(`${t.symbol}: segurada sem stop até +${pct}% (agora ${gain >= 0 ? '+' : ''}${gain.toFixed(0)}%, ${fonte}). Só golpe vende.`); } return; }
    } }
  { const q = await despejoVendendo(t); if (q) return sell(t, `carteira de despejo começou a vender: ${q} (estava ${gain >= 0 ? '+' : ''}${gain.toFixed(0)}%, preço ${fonte})`, 'golpe', px); }
  // 30/12 16:57 (ISLANDERS, Kerah: "não concordo com essa saída total"): vendeu 100% com +71% porque saíram US$ 2.501 e entraram US$ 2.410. Agora o dinheiro
  // saindo só conta com 25% ou mais de diferença, em 2 leituras, e vende METADE, uma vez. O resto fica com o stop móvel. O "Saia" da rodada segue vendendo tudo
  if (JEITO.has(t.mint)) { const q = await saiaInsistente(t, px, gain, s); if (q?.saia) return venderMetade(t, s, px, `${q.txt} (estava +${gain.toFixed(0)}%)`, 'saiaMeia'); if (q?.metade) { if (!s.metade) return venderMetade(t, s, px, `${q.txt} (estava +${gain.toFixed(0)}%)`); } else if (q?.fraca) return sell(t, `perfil Kerah: ${q.txt} (estava +${gain.toFixed(0)}%)`, 'realizar', px); else if (q) return sell(t, `Saia insistente: ${q} (estava ${gain >= 0 ? '+' : ''}${gain.toFixed(0)}%, preço ${fonte})`, 'stop-movel', px); }
  else if (AUTO_SEG.has(t.mint)) await sombraSaia(t, px, gain, s, fonte);
  const avg = px / (1 + gain / 100), doPico = (1 - px / s.pk) * 100, picoGanho = (s.pk / avg - 1) * 100;
  const stopP = t.radarPos?.robo ? (RA.stopPct ?? 25) : (RA.stopManualPct ?? 15);
  if (gain <= -stopP) return sell(t, `perfil Radar: stop de -${stopP}%${t.radarPos?.robo ? '' : JEITO.has(t.mint) ? ' (compra automática)' : ' (compra à mão)'} (estava ${gain.toFixed(0)}%, preço ${fonte})`, 'stop-perda', px);
  // 10/12 (pedido da Kerah: "o robô sinalizou Saia, ficou abaixo do stop móvel e não vendeu"): o STOP MÓVEL que o painel
  // desenha (calculado pela rodada: liga em +20%, vende ao cair 12% do topo, garante no mínimo +5%) passa a valer também no
  // perfil Radar, ANTES de +100%. Substitui a regra de 06/12 (Blip) de só ter stop móvel depois de +100%. Confere 10 s
  // abaixo da linha (ou vende na hora se estiver 5%+ abaixo), com o preço rápido da Jupiter
  { const SMk = smDaCompra(cfg.venda, JEITO.has(t.mint) ? { despejo: despejoCurto(t) } : null), SMc = { ...SMk, ...(despejoCurto(t) ? { ativarPct: 10 } : {}) }, TR = trailDaOp(t);
    const entTr = TR?.stop > 0 && TR.travadoPct != null ? TR.stop / (1 + TR.travadoPct / 100) : 0;
    const mesmaOp = entTr > 0 && Math.abs(entTr / avg - 1) < 0.05; // a linha é desta compra (não de uma operação anterior)
    // 30/12 (Kerah): o stop sobe aqui mesmo, a cada leitura da Jupiter (3 s). Vale o maior entre este e o da rodada; operação ou entrada nova recomeça
    let TV = null;
    if (SMc.ligado && fonte !== 'DexScreener') {
      const M = (mem.trailVivo ||= {}); let v = M[t.mint];
      if (!v || v.op !== s.desde || Math.abs(v.ent / avg - 1) > 0.05) v = M[t.mint] = { op: s.desde, ent: avg };
      if (SMc.kerah && v.stop && (v.topo / v.ent - 1) * 100 < SMc.ativarPct) delete v.stop; // linha da regra antiga (+20%)
      const antes = v.stop; TV = trailVivo(v, px, v.ent, Date.now(), SMc);
      if (TV && !antes) log(`${t.symbol}: STOP MÓVEL ligado pela vigia, garante +${TV.travadoPct.toFixed(0)}%`);
    }
    // 30/12 17:17 (Kerah, ONEFOLD: "não vejo muito sentido em vender tudo se tô ganhando ainda"): no perfil dela, o stop móvel no lucro (+3% ou mais) vende METADE se ainda entra mais dinheiro do que sai.
    // O resto só sai se cair 25% do maior preço ou voltar ao preço de compra. Com carteira de despejo que não é da ECHO, continua vendendo tudo
    const solta = JEITO.has(t.mint) && s.solta, daRodada = TR?.ativo && mesmaOp && !solta && !SMc.kerah, linha = solta ? Math.max(avg, (mem.trailVivo?.[t.mint]?.topo || s.pk) * (1 - (SMc.restoPct ?? 25) / 100)) : Math.max(daRodada ? TR.stop : 0, TV?.stop || 0), travado = solta ? (linha / avg - 1) * 100 : TV && TV.stop >= linha ? TV.travadoPct : TR?.travadoPct ?? 0;
    if (SMc.ligado && linha > 0) {
      mem.smAbaixo = mem.smAbaixo || {};
      if (px < linha) {
        const longe = (1 - px / linha) * 100 >= (SMc.vendaDiretaAbaixoPct ?? 5);
        mem.smAbaixo[t.mint] = mem.smAbaixo[t.mint] || Date.now();
        if (longe || Date.now() - mem.smAbaixo[t.mint] >= (SMc.confirmarSegundos ?? 10) * 1000) {
          delete mem.smAbaixo[t.mint];
          let semForca = '';
          if (JEITO.has(t.mint) && !s.solta && gain >= 3 && !despejoCurto(t)) {
            const F = await forcaAgora(t.mint); // 17:20 (Kerah): com força (entrando mais dinheiro) vende metade; sem força, ou sem leitura, vende tudo e garante o lucro
            if (F && F.entrou > F.saiu) return venderMetade(t, s, px, `bateu o stop móvel (garantia de +${travado.toFixed(0)}%; estava +${gain.toFixed(0)}%), mas ainda tem força: entrou US$ ${Math.round(F.entrou)} e saiu US$ ${Math.round(F.saiu)} no último minuto`, 'solta');
            semForca = F ? `, sem força: saiu US$ ${Math.round(F.saiu)} e entrou US$ ${Math.round(F.entrou)} no último minuto` : ', sem leitura do dinheiro';
          }
          return sell(t, `perfil Radar: bateu o stop móvel (garantia de +${travado.toFixed(0)}%; estava ${gain >= 0 ? '+' : ''}${gain.toFixed(0)}%, preço ${fonte}${semForca})`, 'stop-movel', px);
        }
      } else delete mem.smAbaixo[t.mint];
    }
  }
  if (!s.metade && gain >= (RA.metadeEmPct ?? 100)) {
    s.metade = true; await save();
    if ((t.heldAmount || 0) * px * 0.5 < 0.3) return sell(t, `perfil Radar: +${gain.toFixed(0)}% (posição pequena, vende tudo)`, 'realizar', px);
    log(`${t.symbol}: perfil Radar, +${gain.toFixed(0)}%. Vendendo metade...`);
    try {
      const r = await trader.sellAll(t.mint, 0.5);
      if (r.nada) return;
      t.heldAmount = (t.heldAmount || 0) * 0.5;
      mem.partial.push({ mint: t.mint, at: Date.now(), sig: r.sig, outSol: r.outSol, why: `perfil Radar: metade em +${gain.toFixed(0)}%`, frac: 50 }); mem.partial = mem.partial.slice(-60);
      log(`VENDEU 50% de ${t.symbol} por ${r.outSol.toFixed(4)} SOL (tx ${r.sig.slice(0, 8)}...)`);
      await avisar({ titulo: `Robô realizou: ${t.symbol}`, texto: `+${gain.toFixed(0)}%: vendeu metade por ${r.outSol.toFixed(4)} SOL. O resto fica até sair do Radar ou cair ${RA.quedaDoPicoPct ?? 35}% do pico.`, mint: t.mint, chave: `radar-metade-${r.sig}` });
    } catch (e) { s.metade = false; log(`Venda de metade de ${t.symbol} falhou: ${e.message}`, true); }
    return;
  }
  // 06/12 (pedido da Kerah): moeda que veio das carteiras seguidas ganha um stop móvel no meio do caminho: depois de
  // chegar a +seguida.ativarPct% (50), vende se cair seguida.quedaDoPicoPct% (25) do maior preço (garante ~+12%).
  // Depois de +metadeEmPct% vale a regra de baixo (queda de quedaDoPicoPct% do topo)
  // 06/12 15:11 (pedido da Kerah, AMC foi de +75% a +41% sem vender): DEGRAU nas compras da automação. Depois de chegar
  // a +ativarPct%, o stop fica degrau.pontos PONTOS abaixo do maior lucro (topo +75% -> vende em +50%; +100% -> +75%;
  // +150% -> +125%). É mais apertado que as regras de % do preço abaixo, então decide antes delas
  const DG = cfg.seguir?.compraAuto?.degrau || {};
  if (DG.ligado && AUTO_SEG.has(t.mint) && !JEITO.has(t.mint) && picoGanho >= (DG.ativarPct ?? 50) && gain <= picoGanho - (DG.pontos ?? 25))
    return sell(t, `degrau: chegou a +${picoGanho.toFixed(0)}% e voltou para ${gain >= 0 ? '+' : ''}${gain.toFixed(0)}% (stop em +${(picoGanho - (DG.pontos ?? 25)).toFixed(0)}%, preço ${fonte})`, 'stop-movel', px);
  const SG = RA.seguida || {};
  const daSeguida = !!(AUTO_SEG.has(t.mint) || t.seguida || t.veioSeguida || (t.seguidaEv || []).some((x) => x.tipo === 'compra'));
  const restoSolto = JEITO.has(t.mint) && s.solta; // 17:17: o resto do perfil Kerah só obedece a linha dele (25% do topo ou o preço de compra)
  if (SG.ligado !== false && !restoSolto && !(fonte !== 'DexScreener' && smDaCompra(cfg.venda, JEITO.has(t.mint) ? { despejo: despejoCurto(t) } : null).kerah) && daSeguida && picoGanho >= (SG.ativarPct ?? 50) && picoGanho < (RA.metadeEmPct ?? 100) && doPico >= (SG.quedaDoPicoPct ?? 25))
    return sell(t, `perfil Radar (carteira seguida): chegou a +${picoGanho.toFixed(0)}% e caiu ${doPico.toFixed(0)}% do maior preço (estava ${gain >= 0 ? '+' : ''}${gain.toFixed(0)}%, preço ${fonte})`, 'stop-movel', px);
  // 06/12 (Blip, pedido da Kerah): a queda do pico (stop móvel) só vale DEPOIS que a operação chegou a +metadeEmPct%.
  // Antes valia com qualquer lucro: a Blip chegou a ~+49%, caiu 27% do topo e foi vendida com +9%.
  // Abaixo da meta, só o stop de perda sobre a entrada (-stopManualPct% / -stopPct%)
  if (!restoSolto && picoGanho >= (RA.metadeEmPct ?? 100) && doPico >= (RA.quedaDoPicoPct ?? 35)) return sell(t, `perfil Radar: caiu ${doPico.toFixed(0)}% do maior preço (estava ${gain >= 0 ? '+' : ''}${gain.toFixed(0)}%, preço ${fonte})`, 'stop-movel', px);
}
// Preço da Jupiter (quase em tempo real) para as posições do perfil Radar, entre uma consulta e outra do DexScreener
// 04/12 (Jeff): o preço vem da API pública (lite), SEM a chave. Com a chave, as consultas a cada 2 s gastavam o limite
// e a venda levou "429 Too many requests" na hora do stop
// 06/12 15:40: a Jupiter grátis dava 429 (laço rápido a cada 2 s + uma conferência por moeda a cada leitura do
// DexScreener). Agora: os preços ficam guardados 3 s (a conferência reaproveita o laço rápido), no máximo 1 consulta
// a cada 1,5 s, e depois de um 429 espera 20 s antes de tentar de novo
const jupCache = new Map(); let jupUlt = 0, jupPausaAte = 0;
async function precosJup(mints) {
  const now = Date.now(), out = {}, falta = [];
  for (const m of mints) { const c = jupCache.get(m); if (c && now - c.at < 3000) out[m] = c.v; else falta.push(m); }
  if (!falta.length) return out;
  // 30/12 16:54 (ONEFOLD e 10M): sem o preço da Jupiter, o stop usava o DexScreener, que vinha de 1 min antes, e vendeu moeda no zero achando que era -18%.
  // Agora, quando esta fonte falha ou não tem a moeda, pergunta à outra da Jupiter (datapi) antes de desistir
  const outra = async (L, erro) => { try { Object.assign(out, await precosJup2(L)); } catch { if (erro) throw erro; } for (const m of L) if (out[m] > 0) jupCache.set(m, { v: out[m], at: Date.now() }); if (erro && L.every((m) => !(out[m] > 0))) throw erro; return out; };
  if (now < jupPausaAte) return outra(falta, new Error('Jupiter 429 (em pausa)'));
  const espera = jupUlt + 1500 - Date.now(); if (espera > 0) await sleep(espera);
  jupUlt = Date.now(); let j; try {
  const r = await fetch(`https://lite-api.jup.ag/price/v3?ids=${falta.join(',')}`, { signal: AbortSignal.timeout(4000) });
  if (r.status === 429) { jupPausaAte = Date.now() + 20000; throw new Error('Jupiter 429'); }
  if (!r.ok) throw new Error(`Jupiter ${r.status}`);
  j = await r.json(); } catch (e) { return outra(falta, e); }
  for (const m of falta) { const v = Number(j?.[m]?.usdPrice ?? j?.data?.[m]?.price); if (v > 0) { out[m] = v; jupCache.set(m, { v, at: Date.now() }); } }
  const sem = falta.filter((m) => !(out[m] > 0)); return sem.length ? outra(sem) : out;
}
// 01/01/2027 13:14 (MITOSIS): a leitura de "fraca" vinha só do GeckoTerminal, que recusa consultas (429) e deixava a regra cega em silêncio. Agora é a Jupiter, e o GeckoTerminal fica de reserva
async function fluxo1m(t) {
  const g = await forcaAgora(t.mint); if (g) return { nC: g.nC, nV: g.nV, compraUsd: Math.round(g.entrou), vendaUsd: Math.round(g.saiu) };
  return fluxoDinheiro(await getTrades(t._pair), Date.now(), 1);
}
async function forcaAgora(mint) { // dinheiro que entrou e saiu no último minuto
  try { const r = await fetch(`https://datapi.jup.ag/v1/txs/${mint}?limit=100&dir=desc`, { signal: AbortSignal.timeout(2500) }); const f = r.ok ? fluxoTxs((await r.json())?.txs, Date.now()) : null; if (f) return f; } catch { /* vai para o resumo */ }
  try { const r = await fetch(`https://datapi.jup.ag/v1/assets/search?query=${mint}`, { signal: AbortSignal.timeout(2500) }); if (!r.ok) return null; const g = (await r.json())?.find?.((x) => x.id === mint)?.stats1m; return g && (g.buyVolume > 0 || g.sellVolume > 0) ? { entrou: g.buyVolume || 0, saiu: g.sellVolume || 0, nC: g.numBuys || 0, nV: g.numSells || 0 } : null; } catch { return null; }
}
async function precosJup2(mints) {
  const r = await fetch(`https://datapi.jup.ag/v1/assets/search?query=${mints.join(',')}`, { signal: AbortSignal.timeout(4000) }); if (!r.ok) throw new Error(`Jupiter datapi ${r.status}`);
  const o = {}; for (const x of await r.json()) if (mints.includes(x.id) && Number(x.usdPrice) > 0) o[x.id] = Number(x.usdPrice); return o;
}
const SOL_MINT = 'So11111111111111111111111111111111111111112';
// Ensaio das reservas com a moeda na mão e tudo funcionando, para saber que elas servem ANTES de precisar: compara o preço da blockchain com o da Jupiter
// (a cada 2 min) e monta e simula, sem assinar nem enviar, a venda de reserva (uma vez por moeda)
function ensaiar(t, px, sol) {
  const k = (mem.rede ||= {})[t.mint];
  if (sol > 0 && !(Date.now() - (k?.at || 0) < 120000)) { mem.rede[t.mint] = { r: 1, ...k, at: Date.now() }; precoNaRede(t.mint).then((p) => { if (!(p > 0)) { if (!k) log(`${t.symbol}: ensaio do preço na blockchain: sem leitura`); return; } const r = p * sol / px; mem.rede[t.mint] = { r, at: Date.now() }; if (!k) log(`${t.symbol}: ensaio do preço na blockchain: ${r >= 1 ? '+' : ''}${((r - 1) * 100).toFixed(1)}% em relação à Jupiter`); }).catch((e) => { if (!k) log(`${t.symbol}: ensaio do preço na blockchain falhou (${e.message})`); }); }
  if (trader.ensaiarReserva && !(mem.ensaio ||= {})[t.mint]) { mem.ensaio[t.mint] = Date.now(); trader.ensaiarReserva(t.mint).then((g) => log(`${t.symbol}: ensaio da venda de reserva: OK, traria ${g.toFixed(4)} SOL (não vendi)`)).catch((e) => log(`${t.symbol}: ensaio da venda de reserva: ${e.message}`)); }
}
// 01/01/2027 11:42 e 11:55 (Kerah, HIVE): o -40% do Segurar. Estava só na volta lenta da vigia (15 a 20 s, preço do DexScreener, que chega atrasado): a HIVE foi de -29% a -52% em 15 s
// e ela vendeu na mão antes do robô. Agora é conferido também no laço rápido, com o preço da Jupiter. A cotação de venda confirma, para um preço errado de um instante não vender
const noSegurar = (t) => { const S = segurarDe(t, ESC_PAINEL); return S && S.alvoPct > 0 && S.alvoPct !== MANUAL && !recuperarPct(S.alvoPct) ? S : null; };
async function stopSegurar(t, px, g0, S, fonte) {
  const now = Date.now(), pct = S.stopPct ?? cfg.perfis?.segurar?.segurar?.stopPct ?? STOP_SEGURAR, opB = t.position?.lastBuyAt || t.heldSince || 0, op = `${opB}:${S.desdeAt || t.segurar?.desde || 0}`, M = (mem.segLimite ||= {}), o = { pct, compraHaMs: opB ? now - opB : Infinity };
  if (!limiteSegurar(M, t.mint, op, g0, o)) { if (M[t.mint]) delete M[t.mint].semJ; return false; }
  let g = g0, p = px; if (fonte === 'Jupiter') { const q = await cotarJup(t).catch(() => 0); if (q > 0) { g = (q / (px / (1 + g0 / 100)) - 1) * 100; if (g > -pct + 5) return false; p = q; } }
  else { const c = await conferirJup(t, px, g0).catch(() => null); if (c) { g = c.gain; p = c.px; if (g > -pct) return false; } else { M[t.mint].semJ ||= now; if (now - M[t.mint].semJ < 15000) return false; } }
  await sell(t, `caiu ${Math.abs(g).toFixed(0)}% da sua entrada (limite de -${pct}% do modo Segurar)`, 'stop-segurar', p); return true;
}
// 02/01/2027 00:46 (Kerah): toda compra de US$ 1, do robô ou à mão: stop de -40%, segura até +50% e depois fica solta (manual.mjs, umDolar). Uma vez por compra: depois de solta não volta para o Segurar
async function marcarUm(t) {
  if (done(t)) return; const at = Math.max(t.position?.lastBuyAt || 0, t.heldSince || 0, t.reboughtAt || 0), sol = solGuard.v || mem.solUsd?.v || 0, M = (mem.um ||= {}); if (!at || M[t.mint] === at) return;
  const ent = !t.staleCost && t.position?.avgPriceUsd > 0 ? t.position.avgPriceUsd : liveEntry[t.mint] > 0 && sol > 0 ? liveEntry[t.mint] * sol : 0; if (!(ent > 0) || !(t.heldAmount > 0)) return;
  const q = umDolar(ESC_PAINEL[t.mint], { compraAt: at, custo: ent * t.heldAmount, parcial: mem.partial.some((x) => x.mint === t.mint && x.at >= at) }); M[t.mint] = at; for (const k of Object.keys(M)) if (Date.now() - M[k] > 3 * 86400000) delete M[k];
  if (q === 'marcar') { await definirSegurar(t.mint, UM.alvo, { origem: 'volta', stopPct: UM.stop }); log(`${t.symbol}: compra de US$ ${(ent * t.heldAmount).toFixed(2)}: stop de -${UM.stop}%, segura até +${UM.alvo}% e depois fica livre`); }
  else if (q === 'tirar') await definirSegurar(t.mint, 0, { origem: 'volta' }); // 0 e não apagar: a cópia da rodada (t.segurar) seguia valendo (FAUCAT de US$ 2 ficou com stop de -30%)
  if (q) ESC_PAINEL = await lerSegurar().catch(() => ESC_PAINEL);
}
// 02/01/2027 06:53 (Kerah): vende antes do stop quando a moeda escorre em velas vermelhas seguidas. Só nas compras do robô (perfil Kerah), inclusive as de US$ 1 em Segurar; se ela escolheu um modo na moeda, não mexe
const vermAt = {}; let vermN = null;
async function verVermelhas() {
  for (const t of held) { if (done(t)) continue; const c = compraJ(t.mint), e = ESC_PAINEL[t.mint]; if (!c || (e && e.alvoPct > 0 && !e.origem) || Date.now() - (vermAt[t.mint] || 0) < 20000) continue; vermAt[t.mint] = Date.now();
    try { const J = await import('./jeito.mjs'); vermN ??= { ...J.P, ...(cfg.meuJeito || {}) }.vermelhasVende || 0; if (!vermN || Date.now() - c.at < vermN * 60000) continue;
      const r = await fetch(`https://datapi.jup.ag/v2/charts/${t.mint}?interval=1_MINUTE&to=${Date.now()}&candles=60&type=price&quote=usd`, { signal: AbortSignal.timeout(6000) }); if (!r.ok) continue;
      const V = ((await r.json())?.candles || []).map((k) => [k.time * 1000, +k.open, +k.high, +k.low, +k.close]).sort((a, b) => a[0] - b[0]), n = J.vermelhasVende(V, c.at, vermN); if (!n) continue;
      const px = V.at(-1)[4]; await sell(t, `${n} velas vermelhas seguidas depois da compra`, 'vermelhas', px);
    } catch (er) { log(`${t.symbol}: velas vermelhas: ${er.message}`, true); } }
}
// 02/01/2027 08:11 (Kerah, IPO Pad): dono que já participou de golpe, conferido em segundos (golpista.mjs). A leitura corre por fora, sem segurar os stops; a venda é decidida no laço
const gpLendo = new Set(), gpC = () => ({ ...GP.G, ...(cfg.golpista || {}) }), gpVende = (t) => { const e = ESC_PAINEL[t.mint]; return !(e && e.alvoPct >= MANUAL) && ((!t.staleCost && t.position?.avgPriceUsd > 0) || liveEntry[t.mint] > 0); }; // Só manual, recuperar e moeda recebida sem pagar: só avisa
function lerDonosGolpe() {
  const c = gpC(); if (!c.ligado) return; const E = (mem.golpista ||= {}), now = Date.now(); for (const k of Object.keys(E)) if (!held.some((t) => t.mint === k) && now - (E[k].lido || 0) > 30 * 60000) delete E[k];
  for (const t of held) { if (done(t) || gpLendo.has(t.mint)) continue; const op = compradaEm(t); let M = E[t.mint]; if (!M || Math.abs(M.op - op) > 90000) M = E[t.mint] = { op, lido: 0 }; if (now - M.lido < GP.espera(M, op, now, c)) continue; M.lido = now; gpLendo.add(t.mint);
    (async () => { const B = await import('./bloqueio.mjs'), L = await B.lerBloqueio(), r = await donosPelaJupiter(t.mint, async (u) => { if (/search/.test(u) && M.sup) return M.sup; const x = await fetch(u, { signal: AbortSignal.timeout(6000) }); if (!x.ok) throw new Error(`Jupiter ${x.status}`); const j = await x.json(); if (/search/.test(u)) M.sup = (Array.isArray(j) ? j : []).filter((y) => y?.id === t.mint).map((y) => ({ id: y.id, totalSupply: y.totalSupply, dev: y.dev || null })); return j; });
      M.falhas = 0; if (!GP.lerDonos(M, r.topHolders.filter((x) => !r.knownAccounts[x.address]), L.envolvidos, Date.now(), c)) return; const [w, q] = GP.maior(M); log(`${t.symbol}: dono que já participou de golpe (${w.slice(0, 6)}..., ${q.max.toFixed(1)}%), visto pela vigia`); await B.registrarEnvolvido({ mint: t.mint, symbol: t.symbol || null, motivo: B.envolvidoEntre(r.topHolders, L) || `Envolvido em moeda que nasceu e morreu entre os donos (${w.slice(0, 6)}..., ${q.max.toFixed(1)}%)` }, log); await avisar(GP.aviso(t, M, gpVende(t), c)); })()
      .catch((e) => { M.falhas = (M.falhas || 0) + 1; if (M.falhas === 5) log(`${t.symbol}: 5 leituras dos donos falharam na Jupiter (${e.message}); sigo tentando`, true); }).finally(() => gpLendo.delete(t.mint)); }
}
async function venderGolpistas() {
  lerDonosGolpe(); const E = mem.golpista || {}, L = held.filter((t) => E[t.mint]?.at && !done(t) && gpVende(t) && Math.abs(E[t.mint].op - compradaEm(t)) <= 90000); if (!L.length) return; const px = await precosJup(L.map((t) => t.mint)).catch(() => ({}));
  for (const t of L) { const p = px[t.mint], m = GP.motivo(E[t.mint], p, gpC(), Date.now()); const q = p > 0 ? p : E[t.mint].px0 || t.position?.avgPriceUsd || 0; if (m && q > 0) await sell(t, m, 'golpe', q); }
}
const marcarTodas = async () => { for (const t of held) await marcarUm(t).catch((e) => log(`${t.symbol}: não marquei a compra de US$ 1 (${e.message})`, true)); };
async function radarRapido(ms) {
  ESC_PAINEL = await lerSegurar().catch(() => ESC_PAINEL);
  const fim = Date.now() + ms, passo = Math.max(1, RA.precoSeg ?? 2) * 1000;
  // 10/12 (caso Mogmas): a classificação (radarDe) só acontecia dentro do laço principal, na vez
  // daquela moeda na cadeia de regras. Se o laço principal não chegava nela (erro numa moeda
  // anterior, volta interrompida), a posição nunca virava "posição do Radar" e este laço rápido —
  // que só olha quem já tem radarPos — também a ignorava: sem stop, sem alerta, em silêncio.
  // Agora o laço rápido classifica por conta própria antes de tudo: não depende do laço principal.
  await marcarTodas();
  for (const t of held) { if (!t.radarPos && !done(t)) { try { radarDe(t); } catch {} } }
  if (JEITO.size) { autoLidoAt = 0; await relerAuto(); } entradaReserva(); // 30/12: a compra que acabou de sair já tem preço de entrada
  // 10/12 (caso LOOP): posição do Radar sem preço de entrada confirmado = stop NÃO está valendo.
  // Antes a vigia ficava muda nessa situação e a Kerah só descobria olhando a tela. Agora loga e
  // avisa no celular (no máximo 1x por moeda por hora) enquanto tenta confirmar a entrada.
  for (const t of held) {
    if (!t.radarPos || done(t)) continue;
    const temEntrada = (!t.staleCost && t.position?.avgPriceUsd > 0) || liveEntry[t.mint] > 0;
    if (!temEntrada && Date.now() - ((mem.stopSemEntrada || {})[t.mint] || 0) > 3600000) {
      (mem.stopSemEntrada ||= {})[t.mint] = Date.now();
      log(`${t.symbol}: posição do Radar SEM preço de entrada confirmado; o stop de -${t.radarPos?.robo ? (RA.stopPct ?? 25) : (RA.stopManualPct ?? 15)}% NÃO está valendo ainda`, true);
      avisar({ titulo: `Stop sem valer: ${t.symbol}`, texto: `A vigia ainda não confirmou o preço de entrada desta posição do Radar, então o stop não está valendo. Se ela cair, o robô pode demorar a vender.`, mint: t.mint, chave: `stop-sem-entrada-${t.mint}` }).catch(() => {});
    }
  }
  while (Date.now() < fim && Date.now() < until) {
    await relerAuto(); entradaReserva();
    // 10/12 (caso LOOP): a entrada de compra recém-feita também é buscada dentro do laço rápido
    // (histórico da rodada primeiro, RPC depois), não só na volta principal da vigia
    // 10/12 (caso Bibicoin): e os dados que a rodada acabou de gravar são relidos aqui também
    await relerEstado().catch(() => {});
    await refreshEntries().catch(() => {}); await marcarTodas(); await verVermelhas(); await venderGolpistas().catch((e) => log(`golpistas: ${e.message}`, true));
    // 06/12 (GRINCH, pedido da Kerah): compra à mão que a rodada ainda não confirmou (staleCost) também entra no preço
    // rápido, usando a entrada lida da blockchain (SOL por moeda) x preço do SOL. Antes ela ficava só no DexScreener
    // (~10 s e atrasado na pump.fun): a GRINCH passou do stop de -15% e só vendeu com -38%
    const rs = held.filter((t) => t.radarPos && !done(t) && ((!t.staleCost && t.position?.avgPriceUsd > 0) || liveEntry[t.mint] > 0));
    const sg = held.filter((t) => !done(t) && !rs.includes(t) && ((!t.staleCost && t.position?.avgPriceUsd > 0) || liveEntry[t.mint] > 0) && noSegurar(t)); for (const t of rs) if (noSegurar(t)) sg.push(t); if (sg.length) ESC_PAINEL = await lerSegurar().catch(() => ESC_PAINEL);
    if (!rs.length && !sg.length) { await sleep(Math.max(0, Math.min(fim, until) - Date.now())); return; }
    try {
      const px = await precosJup([...new Set([...rs, ...sg].map((t) => t.mint).concat(SOL_MINT))]);
      if (px[SOL_MINT] > 0) mem.solUsd = { v: px[SOL_MINT], at: Date.now() };
      for (const t of rs) if (px[t.mint] > 0) { viPreco(t.mint); ensaiar(t, px[t.mint], px[SOL_MINT]); }
      for (const t of sg) if (px[t.mint] > 0) viPreco(t.mint); // 01/01 23:58 (TAR): em Segurar o preço era lido e não anotado; dava "Sem ver o preço" falso e parava as compras do perfil
      for (const t of sg) { const S = noSegurar(t), ent = !t.staleCost && t.position?.avgPriceUsd > 0 ? t.position.avgPriceUsd : liveEntry[t.mint] > 0 && px[SOL_MINT] > 0 ? liveEntry[t.mint] * px[SOL_MINT] : 0; if (S && px[t.mint] > 0 && ent > 0 && !done(t)) await stopSegurar(t, px[t.mint], (px[t.mint] / ent - 1) * 100, S, 'Jupiter'); }
      for (const t of rs) {
        const ent = !t.staleCost && t.position?.avgPriceUsd > 0 ? t.position.avgPriceUsd : liveEntry[t.mint] > 0 && px[SOL_MINT] > 0 ? liveEntry[t.mint] * px[SOL_MINT] : 0;
        if (px[t.mint] && ent > 0) await radarSaida(t, px[t.mint], (px[t.mint] / ent - 1) * 100, 'Jupiter');
      }
    } catch (e) { for (const t of rs) { const q = await cotarJup(t), ent = !t.staleCost && t.position?.avgPriceUsd > 0 ? t.position.avgPriceUsd : liveEntry[t.mint] > 0 && solGuard.v > 0 ? liveEntry[t.mint] * solGuard.v : 0; if (q > 0 && ent > 0 && !done(t)) await radarSaida(t, q, (q / ent - 1) * 100, 'cotação de venda da Jupiter').catch(() => {}); }
      if (!radarRapido.erroAt || Date.now() - radarRapido.erroAt > 300000) { radarRapido.erroAt = Date.now(); log(`preço rápido da Jupiter indisponível (${e.message}); usando a cotação de venda e o DexScreener`, true); } }
    await sleep(Math.max(0, Math.min(passo, fim - Date.now(), until - Date.now())));
  }
}
// O pico é de cada operação: comprou de novo depois de zerar, o pico antigo some
// (18/11, Pussy: recomprou às 11:14 e a vigia vendeu por "caiu 70% do pico", que era o pico da operação das 10:37)
const peakKey = (t) => Math.max(t.position?.lastBuyAt || 0, t.heldSince || 0);
mem.peakKey = mem.peakKey || {};
const resetPeak = (t, base) => { const k = peakKey(t); if (mem.peakKey[t.mint] !== k) { mem.peakKey[t.mint] = k; mem.peak[t.mint] = base || 0; } };
for (const t of held) {
  const since = Math.max(t.position?.lastBuyAt || 0, t.heldSince || 0, t.reboughtAt || 0);
  resetPeak(t, 0);
  const candleTop = Math.max(0, ...(t.candles || []).filter((c) => c[0] >= since - 300000).map((c) => c[2]));
  mem.peak[t.mint] = Math.max(mem.peak[t.mint] || 0, t.position?.avgPriceUsd || 0, candleTop, t.priceUsd || 0);
}
await refreshHoldings(); await relerEstado(); const entradas0 = refreshEntries().catch(() => {}); await Promise.race([entradas0, sleep(700)]); lastHoldings = Date.now(); // 30/12: quem já tem entrada conhecida não espera a leitura das outras
if (!held.length && !wallet) { await idle(); process.exit(0); }
log(`vigiando ${held.map((t) => t.symbol).join(', ') || '(carteira vazia)'}${pouco.size ? ` (+${pouco.size} abaixo de US$ ${VIGIA_MIN_USD} fora da vigia)` : ''}: golpe ${golpeOn ? 'sim' : 'não'}, queda -${dropPct}% do pico com confirmação (ou -${hardDrop}% sem), liquidez -${liqPct}% em ${liqWin / 60000} min, lucro ${lucroOn ? `+${L.alvoPct}%` : 'não'}, stop móvel ${trailOn ? `a partir de +${SM.ativarPct ?? 30}%` : 'não'}, realizar ${realizeOn ? 'com +50%/+80% se perder força' : 'não'}`);

// 06/12 15:31 (MoneyMon): compra da automação sem entrada conhecida (custo não confirmado e a blockchain não achou a
// compra): usa o SOL pago na compra automática dividido pela quantidade na carteira (antes de vender metade)
PAGO = await pagoAuto().catch(() => new Map());
function entradaReserva() {
  for (const t of held) {
    if (done(t)) continue; // 30/12: acabou de vender; guardar a entrada aqui valeria para uma recompra
    // Recompra do Meu jeito: a entrada guardada de antes desta compra não vale mais
    { const c = JEITO.has(t.mint) && abertasJeito().find((x) => x.mint === t.mint); if (c && t.position?.known && (t.position.lastBuyAt || 0) < c.at - 60000) t.staleCost = true; if (c && liveEntry[t.mint] && (mem.entradaSolAt?.[t.mint] || 0) < c.at - 5000) { delete liveEntry[t.mint]; if (mem.entradaSol) delete mem.entradaSol[t.mint]; } }
    if (liveEntry[t.mint] || !PAGO.has(t.mint) || !(t.heldAmount > 0) || mem.radar?.[t.mint]?.metade) continue;
    if (!t.staleCost && t.position?.known && t.position.avgPriceUsd > 0) continue;
    liveEntry[t.mint] = PAGO.get(t.mint) / t.heldAmount; (mem.entradaSol ||= {})[t.mint] = liveEntry[t.mint]; (mem.entradaSolAt ||= {})[t.mint] = Date.now();
    log(`${t.symbol}: entrada pela compra automática (${PAGO.get(t.mint)} SOL / ${t.heldAmount.toFixed(0)} moedas); stops voltam a valer`);
  }
}
// 01/01/2027 15:30 (Kerah, LM): avisa quando uma moeda recebida de graça está com bastante movimento. Corre por fora, sem segurar os stops
let recebidasAt = 0; function verRecebidas() {
  if (Date.now() - recebidasAt < 20000 || !Object.keys(mem.migalha || {}).length) return; recebidasAt = Date.now();
  olharRecebidas({ G: mem.migalha, A: (mem.migalhaAviso ||= {}), naCarteira, minhas: new Set(held.map((t) => t.mint)), avisar, log, buscar: async (L) => { const r = await fetch(`https://datapi.jup.ag/v1/assets/search?query=${L.join(',')}`, { signal: AbortSignal.timeout(5000) }); if (!r.ok) throw new Error(`Jupiter ${r.status}`); return r.json(); } }).catch(() => { /* tenta de novo em 20 s */ });
}
while (Date.now() < until) {
  if (Date.now() - (mem.vivo || 0) > 15000) await save();
  verRecebidas();
  await relerAuto();
  entradaReserva();
  if (Date.now() - lastHoldings >= CARTEIRA_MS && Date.now() >= carteiraPausaAte) { lastHoldings = Date.now(); await refreshHoldings(); if (JEITO.size || autoLidoAt === 0) { autoLidoAt = 0; await relerAuto(); } entradaReserva(); await relerEstado(); await refreshEntries(); }
  const live = held.filter((t) => !done(t));
  if (!live.length) { await sleep(Math.min(CARTEIRA_MS, Math.max(0, until - Date.now()))); continue; }
  try {
    const scam = await contractCheck(Date.now());
    const r = await fetch(`https://api.dexscreener.com/tokens/v1/solana/${live.map((t) => t.mint).join(',')}`, { signal: AbortSignal.timeout(4000) });
    const pairs = r.ok ? await r.json() : [];
    const now = Date.now();
    ESC_PAINEL = await lerSegurar().catch(() => ESC_PAINEL); await marcarTodas(); await verVermelhas(); await venderGolpistas().catch((e) => log(`golpistas: ${e.message}`, true)); const escSeg = await lerSegurar().catch(() => ({})); // 21/11: alvo do Segurar escolhido no painel vale na hora
    ESC_PAINEL = escSeg;
    for (const t of live) {
      // 10/12 (caso Mogmas): cada moeda é avaliada na sua própria caixa de erro. Antes, um erro
      // qualquer numa moeda (dado torto, função auxiliar) derrubava a volta INTEIRA no catch de
      // fora e as moedas depois dela na fila ficavam sem avaliação — sem stop e sem alerta —
      // volta após volta, se o erro se repetisse. Agora o erro fica registrado com o nome da
      // moeda e as outras seguem sendo avaliadas normalmente.
      try {
      // Mesmo par que o robô usa; se não houver, o mais líquido
      const ps = (pairs || []).filter((p) => p?.baseToken?.address === t.mint);
      const p = ps.find((x) => x.pairAddress === t.pairAddress) || ps.sort((a, b) => (b?.liquidity?.usd || 0) - (a?.liquidity?.usd || 0))[0];
      const px = Number(p?.priceUsd), liq = Number(p?.liquidity?.usd);
      if (!(px > 0)) continue;
      if (done(t)) continue;
      resetPeak(t, px);
      mem.peak[t.mint] = Math.max(mem.peak[t.mint] || 0, t.position?.avgPriceUsd || 0, px);
      const w = (mem.liq[t.mint] = (mem.liq[t.mint] || []).filter((x) => now - x[0] <= liqWin));
      if (liq > 0) w.push([now, liq, px, p?.pairAddress]);
      const liqTop = Math.max(0, ...w.map((x) => x[1]));
      const fromPeak = (1 - px / mem.peak[t.mint]) * 100;
      const liqDrop = liqTop > 0 && liq > 0 ? (1 - liq / liqTop) * 100 : 0;
      const liqReal = liquidezTirada(w); // 01/01/2027: sem a parte que é só o preço corrigindo
      // 21/11: posição comprada no perfil Segurar: nada de stop, stop móvel, escada, golpe ou queda. Só vende em +alvoPct
      let SEGt = segurarDe(t, escSeg);
      // 29/11 (Spud): perfil Segurar ligado vale também para a compra feita à mão, já na vigia (antes da rodada marcar).
      // Comprada antes de ligar o perfil, ou com "Normal" escolhido na moeda, segue as regras normais
      // 09/12 (laboratório): posição da cópia do perfil validado NÃO ganha o alvo automático do perfil
      // Segurar — foi esse carimbo que bloqueou a pista validada na noite de 08/12 (4 posições sem stop
      // e sem seguir a saída dela). A marcação DELA no painel (escSeg/segurarDe acima) continua valendo
      if (!SEGt && state.perfil?.name === 'segurar' && escSeg?.[t.mint]?.alvoPct !== 0 && !validadoDe(t)) {
        const compra = Math.max(t.position?.lastBuyAt || 0, t.heldSince || 0, t.reboughtAt || 0);
        if (compra && compra >= (state.perfil.at || 0)) SEGt = { alvoPct: cfg.perfis?.segurar?.segurar?.alvoPct ?? 150, perfil: true };
      }
      // 06/12 13:00 (pedido da Kerah, vale para todas as posições): moeda PARADA. Nenhuma compra nem venda nos últimos 5 min
      // (contagem do DexScreener) numa posição com 5 min ou mais: vende, para o dinheiro não ficar preso. Confirma em
      // duas leituras com 30 s ou mais entre elas. Fica de fora: "Só manual" e a segurada dos primeiros minutos do teste 3
      if (cfg.venda?.parada?.ligado !== false && p?.txns?.m5) {
        const nTx = (Number(p.txns.m5.buys) || 0) + (Number(p.txns.m5.sells) || 0);
        const idade = now - Math.max(t.position?.lastBuyAt || 0, t.heldSince || 0, t.reboughtAt || 0);
        const P0 = (mem.parada = mem.parada || {});
        // 06/12 15:26 (Kerah): parada mas POSITIVA e com o contrato limpo (sem golpe, sem despejo, sem perigo nos donos): mantém
        const pxSolP = /^W?SOL$/i.test(p?.quoteToken?.symbol || '') ? Number(p?.priceNative) : 0;
        const gP = t.position?.known && !t.staleCost && t.position.avgPriceUsd > 0 ? (px / t.position.avgPriceUsd - 1) * 100 : liveEntry[t.mint] && pxSolP > 0 ? (pxSolP / liveEntry[t.mint] - 1) * 100 : null;
        const limpa = !scam[t.mint] && !despejoDe(t) && !perigoDonos(t);
        const positivaLimpa = gP != null && gP > 0 && limpa;
        if (nTx === 0 && positivaLimpa && !P0[`k${t.mint}`]) { P0[`k${t.mint}`] = now; log(`${t.symbol}: parada há 5 min, mas está +${gP.toFixed(0)}% e o contrato está limpo; mantendo`); }
        if (nTx === 0 && idade >= 5 * 60000 && SEGt?.alvoPct !== MANUAL && !segurando(t) && !presoTotal(t) && !positivaLimpa && !validadoDe(t)) {
          if (!P0[t.mint]) { P0[t.mint] = now; log(`${t.symbol}: nenhuma compra ou venda nos últimos 5 min; confirmo em 30 s e vendo se continuar parada`); }
          else if (now - P0[t.mint] >= 30000) { delete P0[t.mint]; await sell(t, 'moeda parada: nenhuma compra ou venda nos últimos 5 min (libera o dinheiro para outra moeda)', 'parada', px); continue; }
        } else if (P0[t.mint]) delete P0[t.mint];
      }
      if (SEGt) {
        const avgS = t.position?.avgPriceUsd > 0 && !t.staleCost ? t.position.avgPriceUsd : 0;
        // 07/12 16:01 (Kerah): compra recém-feita pelo robô ainda não tem o preço médio em dólar (só a entrada em SOL lida da
        // blockchain): sem isso o alvo do Segurar nunca disparava (SOB passou de +100% e não vendeu). Usa a entrada em SOL
        const pxSolS = /^W?SOL$/i.test(p?.quoteToken?.symbol || '') ? Number(p?.priceNative) : 0;
        const gS = avgS ? (px / avgS - 1) * 100 : liveEntry[t.mint] > 0 && pxSolS > 0 ? (pxSolS / liveEntry[t.mint] - 1) * 100 : null;
        if (mem.segLog?.[t.mint] !== SEGt.alvoPct) { (mem.segLog = mem.segLog || {})[t.mint] = SEGt.alvoPct; log(`${t.symbol}: modo Segurar, ${(SEGt.alvoPct ?? 150) === INFINITO ? 'Infinito (stop móvel a partir de +500%)' : (SEGt.alvoPct ?? 150) >= MANUAL ? nomeSegurar(SEGt.alvoPct) : `vende em +${SEGt.alvoPct ?? 150}%`}`); }
        // 30/11 (pedido da Kerah): Só manual. O robô não vende esta moeda por nada (nem alvo, nem golpe); só ela, à mão
        // 30/12 (Kerah esqueceu a INVENT em Só manual e ela caiu 82%): avisa em -15%, -30% e -50% da entrada, uma vez cada. Só avisa, não vende
        if (SEGt.alvoPct === MANUAL) { await avisarQueda(t, px, gS, mem, MANUAL); continue; }
        // 02/12 (pedido da Kerah): problema GRAVE no contrato vende mesmo no Segurar: rugada, mint ou freeze authority
        // reativada, liquidez destravada (só se a liquidez estiver saindo de verdade). "Dev vendeu" não conta aqui
        // 07/12 (Kerah, teste 11): Segurar com prazo (compra automática da GzzN): sem bater o alvo em ateHoras, vende
        if (SEGt.ateHoras && SEGt.desdeAt && now - SEGt.desdeAt >= SEGt.ateHoras * 3600000) { await sell(t, `${SEGt.ateHoras} h no modo Segurar sem bater o alvo de +${SEGt.alvoPct}% (prazo da compra automática)`, 'prazo-segurar', px); continue; }
        const graveS = golpeGrave(scam[t.mint], liqReal);
        if (graveS) { await sell(t, `golpe no contrato (vende mesmo no Segurar): ${graveS}`, 'golpe', px); continue; }
        // 30/11 (pedido da Kerah): Recuperar. Moeda que caiu e ela não vendeu: vende quando o preço voltar a 75% ou 100%
        // do preço de compra, para sair com menos prejuízo. Sem preço de compra conhecido, não dá para saber: não vende
        const recP = recuperarPct(SEGt.alvoPct);
        if (recP) {
          if (avgS && px >= avgS * recP / 100) { await sell(t, `recuperou ${recP}% do preço de compra (${(gS ?? 0) >= 0 ? '+' : ''}${(gS ?? 0).toFixed(0)}%, modo Recuperar)`, 'recuperar', px); continue; }
          if (liqDrop >= (cfg.perfis?.segurar?.segurar?.liquidezRetiradaPct ?? 70)) await sell(t, `liquidez retirada do pool: caiu ${liqDrop.toFixed(0)}% em ${liqWin / 60000} min (proteção contra golpe)`, 'golpe', px);
          continue;
        }
        // 01/01/2027 11:42 (Kerah): em Segurar, caiu 40% da entrada dela vende tudo. Confere na Jupiter; sem ela, só depois de 15 s seguidos abaixo
        if (await stopSegurar(t, px, gS, SEGt, 'DexScreener')) continue;
        // 31/12 (Kerah esqueceu a m/m em Segurar e ela caiu 88%): avisa nos degraus de queda
        await avisarQueda(t, px, gS, mem, SEGt.alvoPct);
        // 27/11 (pedido da Kerah): alvo fixo (100/150/200/300/500) vende assim que bater, sem stop depois do alvo.
        // Só o Infinito (alvoPct 999) segue a alta: a partir de +aPartirPct (500) liga um stop móvel distanciaPct abaixo
        // do maior preço e vende quando cair essa distância e ficar confirmarSegundos abaixo
        const AA = cfg.perfis?.segurar?.segurar?.aposAlvo || {}, alvoS = SEGt.alvoPct ?? 150, distS = AA.distanciaPct ?? 15;
        const infS = alvoS === INFINITO, ativaS = infS ? (AA.aPartirPct ?? 500) : alvoS;
        // 08/12 (laboratório, caso RUMOR): o alvo também vale pelo TOPO dos candles desde que ele entrou em vigor.
        // Antes só valia o preço do instante da volta da vigia: um pavio que cruzava o alvo e voltava em segundos
        // passava batido e a moeda não vendia, mesmo tendo batido o alvo de verdade no gráfico
        const desdeAlvo = Math.max(t.position?.lastBuyAt || t.heldSince || 0, SEGt.desdeAt || t.segurar?.desde || 0);
        // 08/12 (laboratório, caso YELLOWCOIN): só contam candles que COMEÇAM depois da compra/marca. A vela do
        // minuto da compra pode ter o topo formado ANTES da entrada (a yellowcoin explodiu às 21h11, ela comprou
        // às 21h13:42 já na queda, e o topo da vela das 21h13 era de antes da compra dela) — contar essa vela
        // faz o alvo "bater" com preço que nunca existiu para a posição dela
        const topoPx = Math.max(0, ...(t.candles || []).filter((c) => c[0] >= desdeAlvo).map((c) => c[2]));
        const gTopo = avgS && topoPx > 0 ? (topoPx / avgS - 1) * 100 : null;
        mem.segTopo = mem.segTopo || {}; mem.segBelow = mem.segBelow || {};
        let ST = mem.segTopo[t.mint];
        if (ST && ((ativaS > ST.alvo && gS != null && gS < ativaS) || (t.heldSince && t.heldSince > ST.at))) { delete mem.segTopo[t.mint]; ST = null; } // subiu o alvo, ou é uma compra nova da mesma moeda
        if (!ST && ((gS != null && gS >= ativaS) || (gTopo != null && gTopo >= ativaS))) {
          // 02/01/2027 00:20 (Kerah): compra da que caiu 60% e voltou segura até +50% e depois fica livre: em vez de vender no alvo, sai do Segurar e passa para as regras normais (stop móvel, metade em +100%)
          if (SEGt.origem === 'volta') { await definirSegurar(t.mint, 0, { origem: 'volta' }); ESC_PAINEL = await lerSegurar().catch(() => ESC_PAINEL); /* 02/01 06:50: grava "Normal" (0). Só apagar a escolha deixava a cópia da rodada (t.segurar) valendo, e a volta seguinte VENDIA em +50% (FAUCAT, GROKBOY, QIXIA e TUNNEL) */ const gL = Math.max(gS ?? 0, gTopo ?? 0); log(`${t.symbol}: chegou a +${gL.toFixed(0)}% no Segurar; fica livre, nas regras normais`); await avisar({ titulo: `${t.symbol} chegou a +${gL.toFixed(0)}%`, texto: 'Saiu do Segurar e agora está livre: o robô segue a alta com o stop móvel e vende se ela virar.', mint: t.mint, chave: `volta-livre-${t.mint}-${SEGt.desdeAt || 0}` }); continue; }
          if (!infS || AA.ligado === false) {
            // 08/12 (laboratório, caso YELLOWCOIN): antes de vender no alvo, confere o ganho no preço EXECUTÁVEL
            // da Jupiter, com a mesma régua da meta do perfil validado (confirma a pelo menos 80% do alvo).
            // A yellowcoin "bateu +88%" no preço de tela do DexScreener e a venda executou a −2%: o pico já
            // tinha passado e ele vendeu sem conferir. Sem confirmação da Jupiter, NÃO vende; sem resposta
            // dela, vale só o preço do instante (o topo sozinho não vende mais)
            let gConf = null;
            if (avgS > 0) { try { const j = (await precosJup([t.mint]))[t.mint]; if (j > 0) gConf = (j / avgS - 1) * 100; } catch {} }
            else if (gS != null) { const cJ2 = await conferirJup(t, px, gS); if (cJ2) gConf = cJ2.gain; }
            const vende = gConf != null ? gConf >= ativaS * 0.8 : gS != null && gS >= ativaS;
            if (vende) { await sell(t, gS != null && gS >= ativaS ? `bateu o alvo do modo Segurar: +${(gConf ?? gS).toFixed(0)}% (alvo +${ativaS}%${gConf != null ? ', confirmado na Jupiter' : ''})` : `o topo bateu o alvo do modo Segurar (+${gTopo.toFixed(0)}% no pavio) e a Jupiter confirmou ${gConf >= 0 ? '+' : ''}${gConf.toFixed(0)}% (alvo +${ativaS}%)`, 'alvo-segurar', px); continue; }
            mem.segSemConf = mem.segSemConf || {};
            if (!mem.segSemConf[t.mint] || now - mem.segSemConf[t.mint] >= 300000) { mem.segSemConf[t.mint] = now; log(`${t.symbol}: o alvo de +${ativaS}% apareceu (${gS != null ? `tela ${gS >= 0 ? '+' : ''}${gS.toFixed(0)}%` : `topo ${gTopo >= 0 ? '+' : ''}${gTopo.toFixed(0)}%`}), mas a Jupiter marcou ${gConf != null ? `${gConf >= 0 ? '+' : ''}${gConf.toFixed(0)}%` : 'sem leitura'}: NÃO vendeu (só vende com a Jupiter confirmando pelo menos +${(ativaS * 0.8).toFixed(0)}%)`); }
          } else {
          ST = mem.segTopo[t.mint] = { at: now, pico: Math.max(px, topoPx || 0), alvo: ativaS };
          log(`${t.symbol}: INFINITO passou de +${ativaS}% (+${gS.toFixed(0)}%). Stop móvel ligado ${distS}% abaixo do topo, seguindo a alta`);
          await avisar({ titulo: `Passou de +${ativaS}%: ${t.symbol}`, texto: `+${gS.toFixed(0)}%. Modo Infinito: o robô ligou um stop móvel ${distS}% abaixo do maior preço e segue a alta. Vende se ela virar.`, mint: t.mint, chave: `segtopo-${t.mint}-${ativaS}` });
          }
        }
        if (ST) {
          ST.pico = Math.max(ST.pico, px);
          const stopS = ST.pico * (1 - distS / 100), gTopo = avgS ? (ST.pico / avgS - 1) * 100 : 0;
          if (px < stopS) {
            mem.segBelow[t.mint] = mem.segBelow[t.mint] || now;
            if (now - mem.segBelow[t.mint] >= (AA.confirmarSegundos ?? 10) * 1000) { await sell(t, `stop do Infinito: caiu ${distS}% do topo (+${gTopo.toFixed(0)}%) e vendeu com +${(gS ?? 0).toFixed(0)}%`, 'alvo-segurar', px); continue; }
          } else delete mem.segBelow[t.mint];
        }
        // 21/11 (pedido da Kerah): única proteção do Segurar: liquidez retirada do pool (golpe de verdade, não correção).
        // 70% em 5 min: uma queda normal de preço tira bem menos (preço -50% tira uns 30% da liquidez)
        if (liqDrop >= (cfg.perfis?.segurar?.segurar?.liquidezRetiradaPct ?? 70)) await sell(t, `liquidez retirada do pool: caiu ${liqDrop.toFixed(0)}% em ${liqWin / 60000} min (proteção contra golpe do perfil Segurar)`, 'golpe', px);
        continue;
      }
      // 1. Golpe no contrato  2. Queda forte  3. Lucro em posição pequena
      const cost = t.position?.known && !t.staleCost ? t.position.costOpenUsd : 0;
      const pxSol = /^W?SOL$/i.test(p?.quoteToken?.symbol || '') ? Number(p?.priceNative) : 0;
      // Ganho pelo preço de entrada (17/11, JALU: a Kerah vendeu 75% e a conta "valor que sobrou / custo de tudo" deu -77%
      // e disparou o stop no resto). Venda parcial muda a quantidade, não o preço de entrada. Sem preço médio, o custo é
      // proporcional à quantidade que ainda está na carteira.
      const avgPx = t.position?.known && !t.staleCost ? Number(t.position.avgPriceUsd) || 0 : 0;
      const posAmt = Number(t.snapAmount || t.position?.amount) || 0;
      const costNow = cost > 0 && posAmt > 0 && t.heldAmount < posAmt ? cost * (t.heldAmount / posAmt) : cost;
      const gain = avgPx > 0 ? (px / avgPx - 1) * 100 : costNow > 0 ? ((t.heldAmount * px) / costNow - 1) * 100 : liveEntry[t.mint] && pxSol > 0 ? (pxSol / liveEntry[t.mint] - 1) * 100 : null;
      // Stop móvel: o da última rodada, subindo junto com o pico que a vigia vê ao vivo (nunca desce)
      // 18/11 (Pussy): a vigia viu +36% às 10:40, mas o stop só ligou na rodada das 10:42. Agora a vigia liga o stop
      // móvel na hora em que vê a moeda passar de +ativarPct (pico medido só desde a compra atual, nunca de uma operação antiga)
      const buyAtT = t.position?.lastBuyAt || t.heldSince || 0;
      let PR = (mem.peakRun = mem.peakRun || {})[t.mint];
      if (!PR || PR.buyAt !== buyAtT) PR = mem.peakRun[t.mint] = { buyAt: buyAtT, pk: 0 };
      PR.pk = Math.max(PR.pk, px);
      // 19/11 (regra A, pedido da Kerah): fechamento de 1 minuto = último preço visto em cada minuto.
      // O stop móvel segue o MAIOR FECHAMENTO, não o pico de um instante (pavio)
      const minuto = Math.floor(now / 60000);
      if (PR.m == null) PR.m = minuto;
      else if (minuto !== PR.m) { PR.cpk = Math.max(PR.cpk || 0, PR.last || 0); PR.m = minuto; }
      PR.last = px;
      const peloFech = SM.pico === 'fechamento';
      const pkT = peloFech ? PR.cpk || 0 : PR.pk;
      let trailPx = 0;
      if (trailOn && !t.staleCost && t.position?.avgPriceUsd > 0) {
        const entry = t.position.avgPriceUsd;
        const TRo = trailDaOp(t), liveOn = !TRo?.ativo && (pkT / entry - 1) * 100 >= (SM.ativarPct ?? 30);
        if (TRo?.ativo || liveOn) {
          if (liveOn && PR.logged !== true) { PR.logged = true; log(`${t.symbol}: STOP MÓVEL ligado pela vigia (fechou a +${((pkT / entry - 1) * 100).toFixed(0)}%)`); }
          const pk = peloFech ? Math.max(pkT, TRo?.peak || 0) : liveOn ? PR.pk : mem.peak[t.mint];
          const follow = (pk / entry - 1) * 100 >= (SM.seguirAPartirPct ?? 60) ? Math.min(pk * (1 - (SM.distanciaPct ?? 25) / 100), pk * 0.88) : 0;
          trailPx = Math.max(TRo?.ativo ? TRo.stop : 0, follow, entry * (1 + (SM.minimoTravadoPct ?? 5) / 100));
        }
      }
      const cost0 = t.position?.known ? t.position.costOpenUsd : 0;
      const gain0 = gain;
      if (mem.below?.[t.mint] && !(trailPx && px < trailPx) && !(lossOn && gain0 != null && gain0 <= -lossPct)) delete mem.below[t.mint]; // voltou acima: zera a confirmação
      // LP destravada só vende se a liquidez estiver saindo de verdade (15%+ na janela); os outros sinais de golpe vendem direto
      let golpe = scam[t.mint];
      if (golpe && /^liquidez destravada/.test(golpe) && !golpe.includes(';') && liqReal < confLiq) {
        if (!mem.lpIgn?.[t.mint]) { (mem.lpIgn = mem.lpIgn || {})[t.mint] = now; log(`${t.symbol}: RugCheck diz liquidez destravada, mas ninguém tirou liquidez do mercado (${liqReal.toFixed(0)}%). Segurando.`); }
        golpe = null;
      }
      AV.juntar([t], AV.ler(), compradaEm); const desp = despejoDe(t), sairJ = AUTO_SAIR.get(t.mint);
      let gS = gain; if (sairJ && gain != null) { const c = await conferirJup(t, px, gain); if (c) gS = c.gain; } // ganho em tempo real (Jupiter) para decidir se sai junto
      const donos = desp ? null : perigoDonos(t);
      const valT = validadoDe(t);
      if (valT) {
        // 08/12 (laboratório, perfilValidado): as saídas deste perfil são SÓ estas: as proteções de golpe de
        // sempre (contrato, despejo pós-compra, perigo nos donos, liquidez retirada), a venda dela, a meta de
        // +metaPct% e o stop de -stopPct% (os dois últimos a pedido da Kerah em 08/12: realizar modesto e
        // perder menos por teste) e o fechamento forçado. Nada de metade em +100%, degrau, escada ou stop
        // móvel: quem manda é o desenho validado na simulação
        if (desp) await sell(t, `golpe: ${desp} (apareceu depois da compra)`, 'golpe', px);
        else if (donos) await sell(t, `perigo nos donos: ${donos}`, 'golpe', px);
        else if (golpe) await sell(t, `golpe no contrato: ${golpe}`, 'golpe', px);
        else if (valT.kerah && liqReal >= liqPct) await sell(t, `tiraram ${liqReal.toFixed(0)}% da liquidez em poucos minutos`, 'golpe', px); // 01/01: no perfil Kerah vale o limite dela
        else if (liqDrop >= (cfg.perfis?.segurar?.segurar?.liquidezRetiradaPct ?? 70)) await sell(t, `liquidez retirada do pool: caiu ${liqDrop.toFixed(0)}% em ${liqWin / 60000} min (proteção contra golpe)`, 'golpe', px);
        else {
          // 08/12 (laboratório, pedido da Kerah): a sombra do "Saia" também roda nas posições do perfil
          // validado — só ANOTA no log (e avisa no celular na exaustão), NUNCA vende. Serve para medir, com
          // dado ao vivo, se respeitar o sinal do painel melhora a cópia, antes de qualquer mudança na regra
          // de saída. O pico vem do peakRun da vigia (maior preço desde a compra atual)
          if (gain != null) {
            const SV = (mem.valSombra = mem.valSombra || {});
            let sV = SV[t.mint];
            if (!sV || sV.at !== valT.at) sV = SV[t.mint] = { at: valT.at, pk: 0 };
            sV.pk = Math.max(sV.pk, PR.pk || 0, px);
            if (p?.pairAddress) t._pair = p.pairAddress;
            const devA = sV.sombraDev?.at || 0, exaA = sV.sombraExa?.at || 0;
            await sombraSaia(t, px, gain, sV, 'DexScreener');
            if ((sV.sombraDev?.at || 0) !== devA || (sV.sombraExa?.at || 0) !== exaA) await save();
          }
          // 08/12 (laboratório, regra da Kerah): moeda que ELA marcou no painel (Segurar/só manual/recuperar)
          // é dela — o perfil validado NÃO vende: nem na venda da carteira, nem na meta, nem no forçado, nem
          // no stop. Só as proteções de golpe acima continuam. A checagem é direta no arquivo de escolhas,
          // sem depender do carimbo, e fica registrada no log quando vale
          // 09/12 00:02 (pedido da Kerah): LIQUIDAR TUDO e encerrar a fase — vende a posição a mercado,
          // qualquer que seja a regra do modo ou a marcação do painel. Vale enquanto
          // perfilValidado.liquidar estiver ligado; as compras estão desligadas no config
          const liquidando = !!VAL_CFG.liquidar;
          if (liquidando) {
            await sell(t, 'perfil validado: liquidação total pedida por você — vende tudo e encerra a fase', 'validado', px);
          }
          const escPainel = escSeg?.[t.mint];
          if (!liquidando && escPainel?.alvoPct > 0) {
            if ((mem.valManual ||= {})[t.mint] !== escPainel.at) { mem.valManual[t.mint] = escPainel.at; log(`${t.symbol}: marcada por você no painel (+${escPainel.alvoPct >= 1000 ? (escPainel.alvoPct === 1000 ? 'só manual' : `recuperar ${escPainel.alvoPct - 1000}%`) : escPainel.alvoPct === 999 ? 'infinito' : `${escPainel.alvoPct}%`}). O perfil validado não vende esta moeda.`); await save(); }
          } else if (!liquidando) {
          const sairV = AUTO_SAIR_V.get(t.mint);
          const fecharMs = (VAL_CFG.fecharMin ?? 15) * 60000;
          const stopE = VAL_CFG.stopPct ?? cfg.seguir?.compraAuto?.stopEmergenciaPct ?? 40;
          const sVal = mem.valSombra?.[t.mint]?.at === valT.at ? mem.valSombra[t.mint] : null;
          const saiaReal = gain != null && (VAL_CFG.saiaRealCarteiras || []).includes(valT.carteiraEnd) && (sVal?.sombraDev || sVal?.sombraExa);
          if (SUBIDA.ligado && gain != null && gain >= (SUBIDA.metaPct ?? 100)) {
            // Modo Só Subida (08/12 23:48, pedido da Kerah): bateu +100%, vende TUDO. Segurar depois de
            // +100% não estava dando certo (moedas rugando depois de dobrar); esta venda vem antes do
            // Saia e da regra da volta. Confirma na Jupiter a 80% do alvo, como as outras metas
            const cJ = await conferirJup(t, px, gain); const gM = cJ ? cJ.gain : gain;
            if (gM >= (SUBIDA.metaPct ?? 100) * 0.8) await sell(t, `perfil validado (modo Só Subida): bateu +${gM.toFixed(0)}% — vende tudo (bateu +${SUBIDA.metaPct ?? 100}%, vende; preço ${cJ ? 'Jupiter' : 'DexScreener'})`, 'validado', px);
          }
          else if (saiaReal) {
            // 08/12 (laboratório, aprovado pela Kerah): Saia REAL nas cópias das carteiras de saiaRealCarteiras
            // (E2X1 e 4BHU; a GzzN fica de fora porque o Saia corta a estratégia dela de segurar até +100%).
            // A sombra marcou o sinal nesta posição: vende de verdade, com o motivo no log
            const qual = sVal.sombraDev ? `"Devolvendo o lucro": pico de +${sVal.sombraDev.picoG.toFixed(0)}% e devolveu para ${gain >= 0 ? '+' : ''}${gain.toFixed(0)}%` : `exaustão pelo dinheiro no último minuto, a ${gain >= 0 ? '+' : ''}${gain.toFixed(0)}%`;
            await sell(t, `perfil validado: Saia do Faro (${qual}) — cópia da ${(valT.carteiraEnd || '').slice(0, 4)}`, 'validado', px);
          }
          else if (!SUBIDA.ligado && sairV && sairV.at >= valT.at - 60000) await sell(t, sairV.motivo, 'validado', px);
          else if (SUBIDA.ligado && gain != null) {
            // Modo Só Subida — CORREÇÃO da Kerah (08/12 23:30): caiu -stopPct% da nossa entrada NÃO vende
            // mais: a posição entra em recuperação e SEGURA. Vende se voltar a +voltaPct% (a +25%), ou se
            // voltar ao preço de entrada e cair de novo (piso da entrada, vende no empate). Sem stop: se
            // nunca voltar, fica segurando — só o Saia (acima) e as proteções de golpe tiram a posição
            const VV = (mem.valVolta ||= {});
            const vV = VV[t.mint]?.at === valT.at ? VV[t.mint] : null;
            if (!vV && gain <= -(SUBIDA.stopPct ?? 5)) {
              VV[t.mint] = { at: valT.at, caiu: true, armado: false, em: now };
              log(`${t.symbol}: modo Só Subida: caiu ${gain.toFixed(0)}% da nossa entrada — NÃO vende; entra em recuperação (vende a +${SUBIDA.voltaPct ?? 25}% ou no empate se voltar à entrada e cair de novo).`);
              await save();
            } else if (vV && gain >= (SUBIDA.voltaPct ?? 25)) {
              const cJ = await conferirJup(t, px, gain); const gM = cJ ? cJ.gain : gain;
              if (gM >= (SUBIDA.voltaPct ?? 25) * 0.8) await sell(t, `perfil validado (modo Só Subida): caiu, segurou e voltou a ${gM >= 0 ? '+' : ''}${gM.toFixed(0)}% — vende na volta (alvo +${SUBIDA.voltaPct ?? 25}%, preço ${cJ ? 'Jupiter' : 'DexScreener'})`, 'validado', px);
            } else if (vV && !vV.armado && gain >= 0) {
              vV.armado = true;
              log(`${t.symbol}: modo Só Subida: voltou ao preço de entrada depois da queda — piso armado (se cair de novo, vende no empate; se subir a +${SUBIDA.voltaPct ?? 25}%, vende lá).`);
              await save();
            } else if (vV && vV.armado && gain <= 0) {
              const cJ = await conferirJup(t, px, gain); const gE = cJ ? cJ.gain : gain;
              if (gE <= 0) await sell(t, `perfil validado (modo Só Subida): voltou à entrada e caiu de novo — vende no empate (${gE.toFixed(0)}%, preço ${cJ ? 'Jupiter' : 'DexScreener'})`, 'validado', px);
            }
          }
          else if (!SUBIDA.ligado && RECUP.ligado && gain != null && gain >= (RECUP.alvoPct ?? 50) && (mem.valRecup?.[t.mint]?.at !== valT.at || !mem.valRecup[t.mint].feito)) {
            // Recuperar o investido: bateu o alvo, confere na Jupiter (mesma régua da meta: executável a
            // pelo menos 80% do alvo) e vende a fração. O resto NÃO sai aqui: fica para o Saia, a venda
            // dela ou as proteções. Marca em mem.valRecup para não vender a fração de novo na volta
            // seguinte; se a venda falhar, não marca e tenta de novo
            const cJ = await conferirJup(t, px, gain); const gM = cJ ? cJ.gain : gain;
            if (gM >= (RECUP.alvoPct ?? 50) * 0.8) {
              const frac = RECUP.fracao ?? (2 / 3);
              if ((t.heldAmount || 0) * px * frac < 0.3) { await sell(t, `perfil validado: recuperar o investido a +${(RECUP.alvoPct ?? 50)}% (estava ${gM.toFixed(0)}%), mas a fatia é pequena demais: vende tudo`, 'validado', px); (mem.valRecup ||= {})[t.mint] = { at: valT.at, feito: true, em: Date.now(), tudo: true }; await save(); }
              else {
                try {
                  const s = await trader.sellAll(t.mint, frac);
                  if (s.nada) log(`${t.symbol}: recuperar o investido: a moeda já tinha saído da carteira.`);
                  else {
                    (mem.valRecup ||= {})[t.mint] = { at: valT.at, feito: true, em: Date.now(), outSol: s.outSol, pxDec: px };
                    t.heldAmount = (t.heldAmount || 0) * (1 - frac);
                    log(`VENDEU ${Math.round(frac * 100)}% de ${t.symbol} (recuperar o investido, +${gM.toFixed(0)}%, preço ${cJ ? 'Jupiter' : 'DexScreener'}) por ${s.outSol.toFixed(4)} SOL (tx ${s.sig.slice(0, 8)}...). O resto fica até o Saia ou ela vender.`);
                    await avisar({ titulo: `Robô recuperou o investido: ${t.symbol}`, texto: `Vendeu ${Math.round(frac * 100)}% a +${gM.toFixed(0)}% por ${s.outSol.toFixed(4)} SOL e recuperou a entrada. O resto da posição continua, até o Saia ou a carteira seguida vender.`, mint: t.mint, chave: `recup-${s.sig}` });
                    await save();
                  }
                } catch (e) { log(`Recuperar o investido de ${t.symbol} falhou: ${e.message}`, true); }
              }
            }
          }
          else if (!SUBIDA.ligado && RECUP.ligado && (RECUP.stopPct ?? 0) > 0 && gain != null && gain <= -(RECUP.stopPct) && !(mem.valRecup?.[t.mint]?.at === valT.at && mem.valRecup[t.mint].feito)) {
            // 09/12 (laboratório, desenho (a2) — o cenário validado entregue à Kerah de manhã): stop
            // PRÓPRIO de -stopPct% enquanto a parcial do recuperar NÃO aconteceu. A medição das 8
            // operações reais de 08/12 mostrou atraso real de saída de 50–225 s e fill mediano de
            // -28,8 pp abaixo da venda dela: seguir só a saída dela morre com esse atraso (-US$ 19,20
            // a 90 s na simulação com fill atrasado); o stop próprio corta a queda vertical antes.
            // Depois da parcial, este stop NÃO vale mais: o resto sai no Saia, na venda dela ou nas
            // proteções. Confere na Jupiter como os outros stops do perfil
            const cJ = await conferirJup(t, px, gain); const gE = cJ ? cJ.gain : gain;
            if (gE <= -(RECUP.stopPct)) await sell(t, `perfil validado (recuperar, desenho a2): stop próprio de -${RECUP.stopPct}% antes da parcial (estava ${gE.toFixed(0)}%, preço ${cJ ? 'Jupiter' : 'DexScreener'})`, 'validado', px);
          }
          else if (!SUBIDA.ligado && !RECUP.ligado && VAL_CFG.metaPct > 0 && gain != null && gain >= VAL_CFG.metaPct) {
            // Meta de lucro do perfil: confere com a Jupiter (tempo real) antes de vender, como no stop;
            // sem preço dela, vale o do DexScreener (a meta é realização, melhor garantir o lucro visto)
            const cJ = await conferirJup(t, px, gain); const gM = cJ ? cJ.gain : gain;
            if (gM >= VAL_CFG.metaPct * 0.8) await sell(t, `perfil validado: meta de +${VAL_CFG.metaPct}% (estava ${gM.toFixed(0)}%, preço ${cJ ? 'Jupiter' : 'DexScreener'})`, 'validado', px);
          }
          else if (!valT.kerah && !SUBIDA.ligado && !RECUP.ligado && APOS.ligado && now - valT.at >= fecharMs) {
            const maxMs = Math.max(APOS.maxMin ?? 120, VAL_CFG.fecharMin ?? 15) * 60000, trailPct = APOS.stopMovelPct ?? 25;
            const sV = mem.valSombra?.[t.mint], pk = sV && sV.at === valT.at ? sV.pk : 0;
            if (now - valT.at >= maxMs) await sell(t, `cópia: limite de ${Math.round(maxMs / 60000)} min aberta sem ela vender (entrou às ${new Date(valT.at).toISOString().slice(11, 19)}; estava ${gain == null ? '?' : (gain >= 0 ? '+' : '') + gain.toFixed(0) + '%'})`, 'validado', px);
            else if (gain == null) { /* sem preço nesta volta: espera a próxima */ }
            else if (gain <= 0) {
              // Passou de fecharMin min no prejuízo (ou voltou para ele): a moeda provavelmente morreu e a carteira
              // esqueceu dela. Confere com a Jupiter antes de vender
              const cJ = await conferirJup(t, px, gain); const gE = cJ ? cJ.gain : gain;
              if (gE <= 0) await sell(t, `cópia: ${VAL_CFG.fecharMin ?? 15} min sem ela vender e no prejuízo (${gE.toFixed(0)}%, preço ${cJ ? 'Jupiter' : 'DexScreener'})`, 'validado', px);
            }
            else if (pk > 0 && px <= pk * (1 - trailPct / 100)) {
              const cJ = await conferirJup(t, px, gain); const pxR = cJ?.px || px;
              if (pxR <= pk * (1 - trailPct / 100)) await sell(t, `cópia: no lucro depois de ${VAL_CFG.fecharMin ?? 15} min, caiu ${trailPct}% do maior preço (stop móvel; estava ${(cJ ? cJ.gain : gain) >= 0 ? '+' : ''}${(cJ ? cJ.gain : gain).toFixed(0)}%)`, 'validado', px);
            }
          }
          else if (!valT.kerah && !SUBIDA.ligado && !RECUP.ligado && now - valT.at >= fecharMs) await sell(t, `perfil validado: fechamento forçado de ${VAL_CFG.fecharMin ?? 15} min sem ela vender (entrou às ${new Date(valT.at).toISOString().slice(11, 19)})`, 'validado', px);
          else if (!SUBIDA.ligado && !RECUP.ligado && gain != null && gain <= -stopE) {
            // Confere com a Jupiter (tempo real) antes de vender no stop, como nas outras saídas rápidas; sem
            // preço dela, vale o do DexScreener (é o stop de emergência: melhor sair do que travar a posição)
            const cJ = await conferirJup(t, px, gain); const gE = cJ ? cJ.gain : gain;
            if (gE <= -stopE) await sell(t, `perfil validado: stop de emergência de -${stopE}% (estava ${gE.toFixed(0)}%, preço ${cJ ? 'Jupiter' : 'DexScreener'})`, 'validado', px);
          }
          }
        }
        continue;
      }
      if (desp) await sell(t, `carteira de despejo: ${desp}`, 'golpe', px);
      else if (donos) await sell(t, `perigo nos donos: ${donos}`, 'golpe', px);
      // 06/12 14:01 (Kerah): a H9ku saiu. Se estamos ACIMA da entrada e com as compras dominando (5 min), seguimos com as
      // regras normais; se ficou negativo (mesmo antes do stop) ou as vendas dominam, sai junto. Conferido a cada volta
      else if (sairJ && !presoTotal(t) && sairJ.at >= Math.max(t.position?.lastBuyAt || 0, t.heldSince || 0, t.reboughtAt || 0) - 60000 && (() => {
        const b5 = Number(p?.txns?.m5?.buys) || 0, s5 = Number(p?.txns?.m5?.sells) || 0, fica = gS != null && gS >= 0 && b5 > s5;
        const k = `${fica}`; if ((mem.sairLog ||= {})[t.mint] !== k) { mem.sairLog[t.mint] = k; log(`${t.symbol}: ${sairJ.motivo.replace(': saindo junto', '')}; ${fica ? `estamos +${gS.toFixed(0)}% com compras dominando (${b5} x ${s5}): seguimos` : `estamos ${gS == null ? '?' : (gS >= 0 ? '+' : '') + gS.toFixed(0)}% e ${b5} compras x ${s5} vendas: saindo junto`}`); }
        return !fica;
      })()) await sell(t, `${sairJ.motivo} (estava ${gS == null ? '?' : (gS >= 0 ? '+' : '') + gS.toFixed(0)}%)`, 'vigia', px);
      else if (golpe) await sell(t, `golpe no contrato: ${golpe}`, 'golpe', px);
      // 10/12 (pedido da Kerah): compra MANUAL dela no perfil Radar também usa o stop móvel (regra A).
      // Antes o radarSaida cuidava de tudo e o stop móvel geral nunca era avaliado nessas posições: o painel
      // desenhava a linha, mas o robô não vendia (caso TOEVID19: cruzou o stop desenhado e nada aconteceu).
      // Compra do robô do Radar e da automação (AUTO_SEG) seguem só com as regras do radarSaida, sem mudança.
      else if (radarDe(t) && !t.radarPos?.robo && !AUTO_SEG.has(t.mint) && !segurando(t) && !presoPct(t) && trailPx && px < trailPx && px >= trailPx * (1 - (SM.vendaDiretaAbaixoPct ?? 5) / 100) && !confirmBelow(t, now, SM.confirmarSegundos ?? 10, 'stop móvel')) { /* aguardando confirmação */ }
      else if (radarDe(t) && !t.radarPos?.robo && !AUTO_SEG.has(t.mint) && !segurando(t) && !presoPct(t) && trailPx && px < trailPx) await sell(t, `stop móvel: caiu abaixo de US$ ${trailPx.toPrecision(4)} (garantindo +${((trailPx / t.position.avgPriceUsd - 1) * 100).toFixed(0)}%)`, 'stop-movel', px);
      // 04/12 (pedido da Kerah): perfil Radar tem as próprias saídas (stop -25%, metade em +100%, queda do pico)
      else if (radarDe(t)) { if (p?.pairAddress) t._pair = p.pairAddress; if (liqReal >= liqPct && !segurando(t) && !presoPct(t)) await sell(t, `tiraram ${liqReal.toFixed(0)}% da liquidez em poucos minutos`, 'vigia', px); else await radarSaida(t, px, gain, 'DexScreener'); }
      // Filtro de pavio: só vende se ficar abaixo do stop por confirmarSegundos seguidos.
      // Se já passou vendaDiretaAbaixoPct (5%) abaixo do stop, não espera (queda de verdade, cada segundo conta)
      else if (trailPx && px < trailPx && px >= trailPx * (1 - (SM.vendaDiretaAbaixoPct ?? 5) / 100) && !confirmBelow(t, now, SM.confirmarSegundos ?? 10, 'stop móvel')) { /* aguardando confirmação */ }
      else if (trailPx && px < trailPx) await sell(t, `stop móvel: caiu abaixo de US$ ${trailPx.toPrecision(4)} (garantindo +${((trailPx / t.position.avgPriceUsd - 1) * 100).toFixed(0)}%)`, 'stop-movel', px);
      // Stop de perda: a posição ainda no prejuízo caiu stopPerda% desde a entrada (antes não existia: só o -40% do topo)
      else if (lossOn && gain != null && gain <= -lossPct && gain > -(lossPct + 5) && !confirmBelow(t, now, SP.confirmarSegundos ?? 20, 'stop de perda')) { /* aguardando confirmação */ }
      else if (lossOn && gain != null && gain <= -lossPct) await sell(t, `stop de perda: caiu ${Math.abs(gain).toFixed(0)}% desde a entrada (limite -${lossPct}%)`, 'stop-perda', px);
      else if ((() => {
        // Escada de realização: ganho pelo preço de entrada (a venda parcial muda a quantidade, não o preço médio)
        const avg = t.position?.avgPriceUsd > 0 && !t.staleCost ? t.position.avgPriceUsd : 0;
        const gainPx = avg ? (px / avg - 1) * 100 : gain;
        if (gainPx == null || gainPx >= (L.alvoPct ?? 100)) return false;
        const weak = weakSignals({ candles: t.candles, entryAt: t.position?.lastBuyAt || t.heldSince || 0, buys5: Number(p?.txns?.m5?.buys) || 0, sells5: Number(p?.txns?.m5?.sells) || 0, vol5: Number(p?.volume?.m5), volH1: Number(p?.volume?.h1), fromPeak });
        const st = ladderStep(t, px, gainPx, weak, fromPeak); if (!st) return false;
        t._ladder = { ...st, gainPx, weak };
        return true;
      })()) {
        const st = t._ladder, w = st.weak.length ? ` e a alta perdendo força (${st.weak.map((x) => x.msg).join(', ')})` : ' e recuando do topo';
        if (st.frac >= 1) await sell(t, `lucro de +${st.gainPx.toFixed(0)}% (faixa de +${st.faixa.lucroPct}%)${w}${st.all ? '; posição pequena, vende tudo' : ''}`, 'realizar', px);
        else await sellPart(t, st.frac, `lucro de +${st.gainPx.toFixed(0)}% na faixa de +${st.faixa.lucroPct}%${w}`, px, st.target);
      }
      else if (realizeOn && gain != null && gain >= 50 && gain < (L.alvoPct ?? 100) && (() => {
        const weak = weakSignals({ candles: t.candles, entryAt: t.position?.lastBuyAt || t.heldSince || 0, buys5: Number(p?.txns?.m5?.buys) || 0, sells5: Number(p?.txns?.m5?.sells) || 0, vol5: Number(p?.volume?.m5), volH1: Number(p?.volume?.h1), fromPeak });
        const r = realizeCheck(gain, weak, RZ); t._rz = r.sell ? `lucro de +${gain.toFixed(0)}% e a alta perdendo força: ${weak.map((w) => w.msg).join(', ')}` : null; return r.sell;
      })()) await sell(t, t._rz, 'realizar', px);
      else if (fromPeak >= dropPct) {
        // Correção saudável x despejo: na queda de 40% só vende com confirmação (liquidez saindo ou vendas dominando);
        // sem confirmação, só a partir da queda maior (60%)
        const b5 = Number(p?.txns?.m5?.buys) || 0, s5 = Number(p?.txns?.m5?.sells) || 0;
        const sellsPct = b5 + s5 >= 10 ? (s5 / (b5 + s5)) * 100 : 0;
        const confirm = liqDrop >= confLiq ? `liquidez saindo (-${liqDrop.toFixed(0)}%)` : sellsPct >= confSells ? `vendas dominando (${sellsPct.toFixed(0)}% nos últimos 5 min)` : null;
        if (confirm) await sell(t, `preço caiu ${fromPeak.toFixed(0)}% do pico e ${confirm}`, 'vigia', px);
        else if (fromPeak >= hardDrop) await sell(t, `preço caiu ${fromPeak.toFixed(0)}% do pico desde a compra`, 'vigia', px);
        else if (!mem.calm?.[t.mint]) { (mem.calm = mem.calm || {})[t.mint] = now; log(`${t.symbol}: caiu ${fromPeak.toFixed(0)}% do pico, mas sem sinal de despejo (liquidez estável, compras ativas). Segurando.`); }
      }
      else if (liqReal >= liqPct) await sell(t, `tiraram ${liqReal.toFixed(0)}% da liquidez em poucos minutos`, 'vigia', px);
      else if (lucroOn && cost > 0 && cost < (L.ateUsd ?? 10) && gain >= (L.alvoPct ?? 100)) await sell(t, `lucro de +${gain.toFixed(0)}% (investido US$ ${cost.toFixed(2)})`, 'lucro', px);
      } catch (e) { log(`${t.symbol}: erro ao avaliar esta moeda (${e.message}); as outras posições seguem sendo avaliadas`, true); }
    }
    // 10/12 (caso Bibicoin, pedido da Kerah): compra à mão com o perfil Radar ligado que NÃO virou
    // posição do Radar fica fora de TODAS as saídas do perfil (sem stop, sem metade, sem queda do
    // pico) — e até hoje ninguém ficava sabendo: a Kerah só descobria olhando a tela, com a moeda
    // já despencada. Agora a vigia tenta classificar de novo e, se mesmo assim não classificar,
    // loga e avisa no celular (no máximo 1x por moeda por hora). Ficam de fora: moeda marcada por
    // ela no painel (Segurar/só manual/recuperar), posição da cópia validada e compra da automação
    // — essas têm dono próprio. Compra de ANTES do perfil Radar ligar não avisa (não é falha).
    for (const t of live) {
      if (done(t) || t.radarPos || PERFIL !== 'radar' || t.segurar) continue;
      if (segurarDe(t, escSeg) || validadoDe(t) || AUTO_SEG.has(t.mint)) continue;
      if (radarDe(t)) continue;
      const compra = Math.max(t.position?.lastBuyAt || 0, t.heldSince || 0, t.reboughtAt || 0, (mem.vistoEm || {})[t.mint] || 0);
      if (compra && compra < PERFIL_AT) continue;
      if (Date.now() - ((mem.stopSemRegra || {})[t.mint] || 0) <= 3600000) continue;
      (mem.stopSemRegra ||= {})[t.mint] = Date.now();
      log(`${t.symbol}: compra à mão com o perfil Radar ligado, mas NÃO classificada como posição do Radar; o stop de -${RA.stopManualPct ?? 15}% NÃO está valendo para ela`, true);
      avisar({ titulo: `Stop sem valer: ${t.symbol}`, texto: `Esta compra à mão não entrou nas regras do perfil Radar, então o stop de -${RA.stopManualPct ?? 15}% não está valendo para ela. O robô está avisando em vez de ficar mudo.`, mint: t.mint, chave: `stop-sem-regra-${t.mint}` }).catch(() => {});
    }
    await save();
  } catch (e) { log(`consulta falhou: ${e.message}`, true); }
  // 30/12 23:35: com o DexScreener fora, a moeda nunca era reconhecida como do perfil e o laço rápido (Jupiter e blockchain) nem começava: sem stop e sem aviso
  for (const t of held) if (!t.radarPos && !done(t)) { try { radarDe(t); } catch { /* tenta na próxima volta */ } }
  await checarCego(held.filter((t) => (t.radarPos || JEITO.has(t.mint)) && !done(t))).catch(() => {});
  // 04/12: com posição do perfil Radar, a espera vira o laço rápido de preço da Jupiter
  // 10/12 (caso LOOP): o laço rápido cobria só até 5 s por volta (o teto era o CARTEIRA_MS); agora cobre até
  // 15 s, então o preço das posições do Radar é conferido mais vezes entre uma volta e outra da vigia
  if (held.some((t) => !done(t) && (t.radarPos || noSegurar(t)))) await radarRapido(Math.min(15000, Math.max(0, until - Date.now())));
  else await sleep(Math.min(10000, CARTEIRA_MS, Math.max(0, until - Date.now())));
}
await save();
