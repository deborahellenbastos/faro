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
import { gtPrioridade, getRugReport, getWalletHoldings, getRecentOps, getTrades } from './api.mjs';
gtPrioridade('alta'); // 06/12: compra e venda passam na frente da rodada na fila do GeckoTerminal
import { summarizeRug, scamSignals, isLpSignal, fluxoDinheiro } from './analyze.mjs';
import { weakSignals, realizeCheck } from './signals.mjs';
import { avisar } from './push.mjs';
import { mintsAuto, seguradasAuto, sairAuto, seguradasPct, seguradasTotal, pagoAuto } from './seguir-auto.mjs';
import { lerSegurar, segurarDe, INFINITO, MANUAL, recuperarPct, nomeSegurar } from './manual.mjs';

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
const save = () => writeFile(MEM, JSON.stringify(mem)).catch(() => {});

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
const PROTECT = new Set(['stop-perda', 'stop-movel', 'golpe', 'vigia', 'recuperar', 'parada']); // 06/12: 'parada' também (posições de US$ 1)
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
const pouco = new Set(held.filter((t) => { const v = valorVigia(t); return v != null && v < VIGIA_MIN_USD && !recente(t); }).map((t) => t.mint));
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
async function refreshEntries() {
  // Só compras recentes (até 30 min) e no máximo 1 consulta a cada 3 min: antes, um resto antigo sem compra recente
  // fazia 15 consultas ao RPC a cada 30 s e o robô levava "pausa (429)" ao ler a carteira (17/11)
  const nowE = Date.now();
  const need = held.filter((t) => ((!(t.position?.known && t.position.costOpenUsd > 0) && nowE - Math.max(t.heldSince || 0, t.reboughtAt || 0) < 30 * 60000) || t.staleCost)
    && !liveEntry[t.mint] && nowE - (refreshEntries.tried?.[t.mint] || 0) > (t.staleCost ? 20000 : 180000));
  if (!need.length || !wallet) return;
  refreshEntries.tried = refreshEntries.tried || {}; for (const t of need) refreshEntries.tried[t.mint] = nowE;
  try {
    const ops = await getRecentOps(wallet, 15);
    for (const t of need) {
      // Só a operação aberta: compras depois da última vez que a moeda zerou na carteira
      let tok = 0, sol = 0, net = 0;
      for (const o of ops.filter((x) => x.mint === t.mint && x.tokens).sort((a, b) => a.at - b.at)) {
        if (net <= (t.heldAmount || 0) * 0.01) { tok = 0; sol = 0; net = 0; }
        net += o.tokens; if (o.tokens > 0 && o.sol < 0) { tok += o.tokens; sol -= o.sol; }
      }
      if (t.staleCost && tok < (t.heldAmount || 0) * 0.8) { log(`${t.symbol}: não achei todas as compras recentes; segurando só pelas proteções de golpe e queda até a próxima rodada`); continue; }
      if (tok > 0 && sol > 0) { liveEntry[t.mint] = sol / tok; (mem.entradaSol ||= {})[t.mint] = sol / tok; (mem.entradaSolAt ||= {})[t.mint] = Date.now(); log(`${t.symbol}: entrada lida da blockchain (${(sol / tok).toExponential(3)} SOL por moeda); stop de perda já vale`); }
    }
  } catch (e) { log(`não consegui ler as compras recentes: ${e.message}`, true); }
}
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
    for (const h of list) {
      if (held.some((t) => t.mint === h.mint) || pouco.has(h.mint)) continue;
      const old = state.tokens?.[h.mint] || { mint: h.mint, symbol: h.mint.slice(0, 6) };
      // Entrou na carteira (ou voltou) depois da rodada: o custo guardado é de outra operação, então não vale até ler a compra
      const stale = !!old.position?.known && Math.abs(h.amount - (old.heldAmount || 0)) > Math.max(1e-9, (old.heldAmount || 0) * 0.02);
      const t = { ...old, held: true, heldAmount: h.amount, snapAmount: h.amount, staleCost: stale || !old.held, position: old.position, isNew: !old.held, reboughtAt: old.held ? 0 : Date.now() };
      // entrada guardada de uma operação antiga (mais de 30 min, moeda que tinha saído da carteira): não vale para esta
      if (!old.held && mem.entradaSol?.[h.mint] && Date.now() - (mem.entradaSolAt?.[h.mint] || 0) > 30 * 60000) { delete mem.entradaSol[h.mint]; delete liveEntry[h.mint]; }
      if (!old.held && mem.peak) { mem.peak[t.mint] = 0; if (mem.peakKey) mem.peakKey[t.mint] = 'recompra'; } // recompra depois de zerar: pico novo
      if (!done(t)) { held.push(t); log(`nova na carteira: ${t.symbol}`); autoLidoAt = 0; } // 06/12: relê a lista da compra automática na hora
    }
  } catch (e) {
    log(`não consegui ler a carteira: ${e.message}`, true);
    // 429: o RPC pediu pausa. Espera 30 s antes de tentar de novo, para não piorar o limite
    if (/429/.test(e.message)) carteiraPausaAte = Date.now() + 30000;
  }
}

// Sinais de golpe no contrato: mint/freeze direto da blockchain (rápido) e RugCheck completo a cada minuto
async function contractCheck(now) {
  const out = {};
  if (!golpeOn || !held.length) return out;
  if (now - lastAuth >= 10000) {
    lastAuth = now;
    try {
      const r = await fetch(process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getMultipleAccounts', params: [held.map((t) => t.mint), { encoding: 'jsonParsed' }] }), signal: AbortSignal.timeout(8000) }).then((x) => x.json());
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
  if (now - lastRug >= 60000) {
    lastRug = now;
    const lpSeen = [], rugSig = {};
    for (const t of held) {
      try {
        const sum = summarizeRug(await getRugReport(t.mint));
        if (!sum) continue;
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
      } catch (e) { if (e.rateLimited) break; }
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
  // Posição que vale menos de US$ 1 agora: não vende sozinho (a taxa não compensa e ela pode ter um bump). Se passar a valer US$ 1+, as proteções voltam
  const worth = (t.heldAmount || 0) * px, cost = t.position?.known ? t.position.costOpenUsd || 0 : 0;
  // Resto sem valor (menos de US$ 0,05, ex.: AI e ANGSTIPAN em 16/11): nem avisa, só volta a olhar daqui a 6h
  if (worth < dustUsd) { mem.sold[t.mint] = { skipped: true, dust: true, at: Date.now(), why, worth, kind }; return; }
  if (worth < (PROTECT.has(kind) ? minProtect : minUsd)) { mem.sold[t.mint] = { skipped: true, at: Date.now(), why, worth, kind }; log(`${t.symbol}: ${why}, mas a operação é pequena (investido US$ ${cost.toFixed(2)}, vale US$ ${worth.toFixed(2)}). Não vendi.`); return; }
  // 04/12 (Jeff): nova tentativa a cada 3 s no máximo (antes eram 3 tentativas em 4 s e desistia)
  if (Date.now() < ((mem.retryAt || {})[t.mint] || 0)) return;
  const urgente = PROTECT.has(kind);
  log(`${t.symbol}: ${why}. Vendendo 100%${urgente ? ' (urgente)' : ''}...`);
  try {
    const s = await trader.sellAll(t.mint, 1, { urgente });
    // Nada na carteira: alguém vendeu antes (16/11: SENT saiu 7 s antes). Não é "Robô vendeu"
    if (s.nada) { mem.sold[t.mint] = { nada: true, at: Date.now(), why, kind }; log(`${t.symbol}: ia vender (${why}), mas a moeda já tinha saído da carteira.`); return; }
    mem.sold[t.mint] = { ok: true, at: Date.now(), sig: s.sig, outSol: s.outSol, why, kind };
    if (mem.radar) delete mem.radar[t.mint]; if (mem.entradaSol) delete mem.entradaSol[t.mint]; delete liveEntry[t.mint]; // operação encerrada: a próxima compra começa com topo novo
    if (mem.retry) delete mem.retry[t.mint]; if (mem.retryAt) delete mem.retryAt[t.mint];
    log(`VENDEU 100% de ${t.symbol} por ${s.outSol.toFixed(4)} SOL (tx ${s.sig.slice(0, 8)}...)`);
    await avisar({ titulo: `Robô vendeu: ${t.symbol}`, texto: `Vendeu 100% por ${s.outSol.toFixed(4)} SOL. Motivo: ${why}`, mint: t.mint, chave: `venda-${s.sig}`, urgente: kind === 'golpe' });
  } catch (e) {
    const tries = ((mem.retry || {})[t.mint] || 0) + 1, maxT = urgente ? 15 : 3;
    log(`Venda de ${t.symbol} falhou (${tries}/${maxT}): ${e.message}`, true);
    mem.retry = { ...(mem.retry || {}), [t.mint]: tries };
    mem.retryAt = { ...(mem.retryAt || {}), [t.mint]: Date.now() + (/429/.test(e.message) ? 5000 : 3000) };
    if (urgente && tries === 3) await avisar({ titulo: `Venda difícil: ${t.symbol}`, texto: `O robô está tentando vender (${why}) e a Jupiter recusou 3 vezes. Segue tentando a cada poucos segundos.`, mint: t.mint, chave: `dificil-${t.mint}-${Math.floor(Date.now() / 3600000)}`, urgente: true });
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
const PERFIL = state.perfil?.name, PERFIL_AT = state.perfil?.at || 0;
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
// teste 9: na segurada até +X% com seguraTotal, nem moeda parada nem sair junto vendem (só golpe e alerta de despejo)
const presoTotal = (t) => AUTO_TOTAL.has(t.mint) && !!presoPct(t);
const presoPct = (t) => { const pct = AUTO_PCT.get(t.mint); return pct && !mem.radar?.[t.mint]?.liberado ? pct : 0; };
async function relerAuto() { if (Date.now() - autoLidoAt < 5000) return; autoLidoAt = Date.now(); AUTO_SEG = await mintsAuto().catch(() => AUTO_SEG); AUTO_HOLD = await seguradasAuto().catch(() => AUTO_HOLD); AUTO_SAIR = await sairAuto().catch(() => AUTO_SAIR); AUTO_PCT = await seguradasPct().catch(() => AUTO_PCT); AUTO_TOTAL = await seguradasTotal().catch(() => AUTO_TOTAL); }
// 06/12 13:58 (Quantus): compra da automação com alerta de carteiras de despejo de golpes anteriores (lista negra) depois
// da compra = golpe grave: vende na hora, até na segurada. Antes era só um aviso e a Quantus foi a zero
function despejoDe(t) {
  if (!AUTO_SEG.has(t.mint)) return null;
  const desde = Math.max(t.position?.lastBuyAt || 0, t.heldSince || 0, t.reboughtAt || 0) - 60000;
  const a = (t.safety?.alerts || []).find((x) => x.id === 'lista-negra' && (x.at || 0) >= desde);
  return a ? a.msg : null;
}
// 06/12 14:51 (pedido da Kerah, Pepe com nota 22): nas compras da automação, perigo nos DONOS também vende, até na
// segurada: nota do raio-x baixa (até raioxNotaMax) ou 10 maiores donos com topDonosMaxPct% ou mais (ou um dono só com
// isso). Queda de preço e insiders sozinhos NÃO vendem (a moeda oscila muito; insider que comprou na baixa é normal)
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
async function conferirJup(t, px, gain) {
  try {
    const j = (await precosJup([t.mint]))[t.mint];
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
  if (PERFIL !== 'radar' || t.segurar) return null;
  const compra = Math.max(t.position?.lastBuyAt || 0, t.heldSince || 0, t.reboughtAt || 0);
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
async function radarSaida(t, px, gain, fonte) {
  if (done(t) || gain == null || !(px > 0)) return;
  if (fonte === 'DexScreener') { const c = await conferirJup(t, px, gain); if (c) { px = c.px; gain = c.gain; fonte = 'Jupiter, conferido'; } }
  // 06/12 15:31 (WG6900: o DexScreener mostrou +80%, a segurada liberou e o degrau vendeu com -20%): preço do DexScreener
  // SEM confirmação da Jupiter não mexe no topo, não libera segurada nem aciona stop móvel, degrau ou metade. Só o stop de
  // perda pode usar ele (fora da segurada). O laço rápido da Jupiter (a cada 2 s) cuida do resto
  if (fonte === 'DexScreener') {
    if (segurando(t) || presoPct(t)) return;
    const stopD = t.radarPos?.robo ? (RA.stopPct ?? 25) : (RA.stopManualPct ?? 15);
    if (gain <= -stopD) return sell(t, `perfil Radar: stop de -${stopD}% (estava ${gain.toFixed(0)}%, preço DexScreener; Jupiter sem preço)`, 'stop-perda', px);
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
  if (AUTO_SEG.has(t.mint)) await sombraSaia(t, px, gain, s, fonte);
  const avg = px / (1 + gain / 100), doPico = (1 - px / s.pk) * 100, picoGanho = (s.pk / avg - 1) * 100;
  const stopP = t.radarPos?.robo ? (RA.stopPct ?? 25) : (RA.stopManualPct ?? 15);
  if (gain <= -stopP) return sell(t, `perfil Radar: stop de -${stopP}%${t.radarPos?.robo ? '' : ' (compra à mão)'} (estava ${gain.toFixed(0)}%, preço ${fonte})`, 'stop-perda', px);
  // 10/12 (pedido da Kerah: "o robô sinalizou Saia, ficou abaixo do stop móvel e não vendeu"): o STOP MÓVEL que o painel
  // desenha (calculado pela rodada: liga em +20%, vende ao cair 12% do topo, garante no mínimo +5%) passa a valer também no
  // perfil Radar, ANTES de +100%. Substitui a regra de 06/12 (Blip) de só ter stop móvel depois de +100%. Confere 10 s
  // abaixo da linha (ou vende na hora se estiver 5%+ abaixo), com o preço rápido da Jupiter
  { const SMc = cfg.venda?.stopMovel || {}, TR = t.trail;
    const entTr = TR?.stop > 0 && TR.travadoPct != null ? TR.stop / (1 + TR.travadoPct / 100) : 0;
    const mesmaOp = entTr > 0 && Math.abs(entTr / avg - 1) < 0.05; // a linha é desta compra (não de uma operação anterior)
    if (SMc.ligado && TR?.ativo && mesmaOp) {
      mem.smAbaixo = mem.smAbaixo || {};
      if (px < TR.stop) {
        const longe = (1 - px / TR.stop) * 100 >= (SMc.vendaDiretaAbaixoPct ?? 5);
        mem.smAbaixo[t.mint] = mem.smAbaixo[t.mint] || Date.now();
        if (longe || Date.now() - mem.smAbaixo[t.mint] >= (SMc.confirmarSegundos ?? 10) * 1000) {
          delete mem.smAbaixo[t.mint];
          return sell(t, `perfil Radar: bateu o stop móvel (garantia de +${TR.travadoPct.toFixed(0)}%; estava ${gain >= 0 ? '+' : ''}${gain.toFixed(0)}%, preço ${fonte})`, 'stop-movel', px);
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
  if (DG.ligado && AUTO_SEG.has(t.mint) && picoGanho >= (DG.ativarPct ?? 50) && gain <= picoGanho - (DG.pontos ?? 25))
    return sell(t, `degrau: chegou a +${picoGanho.toFixed(0)}% e voltou para ${gain >= 0 ? '+' : ''}${gain.toFixed(0)}% (stop em +${(picoGanho - (DG.pontos ?? 25)).toFixed(0)}%, preço ${fonte})`, 'stop-movel', px);
  const SG = RA.seguida || {};
  const daSeguida = !!(AUTO_SEG.has(t.mint) || t.seguida || t.veioSeguida || (t.seguidaEv || []).some((x) => x.tipo === 'compra'));
  if (SG.ligado !== false && daSeguida && picoGanho >= (SG.ativarPct ?? 50) && picoGanho < (RA.metadeEmPct ?? 100) && doPico >= (SG.quedaDoPicoPct ?? 25))
    return sell(t, `perfil Radar (carteira seguida): chegou a +${picoGanho.toFixed(0)}% e caiu ${doPico.toFixed(0)}% do maior preço (estava ${gain >= 0 ? '+' : ''}${gain.toFixed(0)}%, preço ${fonte})`, 'stop-movel', px);
  // 06/12 (Blip, pedido da Kerah): a queda do pico (stop móvel) só vale DEPOIS que a operação chegou a +metadeEmPct%.
  // Antes valia com qualquer lucro: a Blip chegou a ~+49%, caiu 27% do topo e foi vendida com +9%.
  // Abaixo da meta, só o stop de perda sobre a entrada (-stopManualPct% / -stopPct%)
  if (picoGanho >= (RA.metadeEmPct ?? 100) && doPico >= (RA.quedaDoPicoPct ?? 35)) return sell(t, `perfil Radar: caiu ${doPico.toFixed(0)}% do maior preço (estava ${gain >= 0 ? '+' : ''}${gain.toFixed(0)}%, preço ${fonte})`, 'stop-movel', px);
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
  if (now < jupPausaAte) throw new Error('Jupiter 429 (em pausa)');
  const espera = jupUlt + 1500 - Date.now(); if (espera > 0) await sleep(espera);
  jupUlt = Date.now();
  const r = await fetch(`https://lite-api.jup.ag/price/v3?ids=${falta.join(',')}`, { signal: AbortSignal.timeout(4000) });
  if (r.status === 429) { jupPausaAte = Date.now() + 20000; throw new Error('Jupiter 429'); }
  if (!r.ok) throw new Error(`Jupiter ${r.status}`);
  const j = await r.json();
  for (const m of falta) { const v = Number(j?.[m]?.usdPrice ?? j?.data?.[m]?.price); if (v > 0) { out[m] = v; jupCache.set(m, { v, at: Date.now() }); } }
  return out;
}
const SOL_MINT = 'So11111111111111111111111111111111111111112';
async function radarRapido(ms) {
  const fim = Date.now() + ms, passo = Math.max(1, RA.precoSeg ?? 2) * 1000;
  while (Date.now() < fim && Date.now() < until) {
    await relerAuto();
    // 06/12 (GRINCH, pedido da Kerah): compra à mão que a rodada ainda não confirmou (staleCost) também entra no preço
    // rápido, usando a entrada lida da blockchain (SOL por moeda) x preço do SOL. Antes ela ficava só no DexScreener
    // (~10 s e atrasado na pump.fun): a GRINCH passou do stop de -15% e só vendeu com -38%
    const rs = held.filter((t) => t.radarPos && !done(t) && ((!t.staleCost && t.position?.avgPriceUsd > 0) || liveEntry[t.mint] > 0));
    if (!rs.length) { await sleep(Math.max(0, Math.min(fim, until) - Date.now())); return; }
    try {
      const px = await precosJup([...new Set([...rs.map((t) => t.mint), SOL_MINT])]);
      for (const t of rs) {
        const ent = !t.staleCost && t.position?.avgPriceUsd > 0 ? t.position.avgPriceUsd : liveEntry[t.mint] > 0 && px[SOL_MINT] > 0 ? liveEntry[t.mint] * px[SOL_MINT] : 0;
        if (px[t.mint] && ent > 0) await radarSaida(t, px[t.mint], (px[t.mint] / ent - 1) * 100, 'Jupiter');
      }
    } catch (e) { if (!radarRapido.erroAt || Date.now() - radarRapido.erroAt > 300000) { radarRapido.erroAt = Date.now(); log(`preço rápido da Jupiter indisponível (${e.message}); seguindo com o DexScreener`, true); } }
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
await refreshHoldings(); await refreshEntries(); lastHoldings = Date.now();
if (!held.length && !wallet) { await idle(); process.exit(0); }
log(`vigiando ${held.map((t) => t.symbol).join(', ') || '(carteira vazia)'}${pouco.size ? ` (+${pouco.size} abaixo de US$ ${VIGIA_MIN_USD} fora da vigia)` : ''}: golpe ${golpeOn ? 'sim' : 'não'}, queda -${dropPct}% do pico com confirmação (ou -${hardDrop}% sem), liquidez -${liqPct}% em ${liqWin / 60000} min, lucro ${lucroOn ? `+${L.alvoPct}%` : 'não'}, stop móvel ${trailOn ? `a partir de +${SM.ativarPct ?? 30}%` : 'não'}, realizar ${realizeOn ? 'com +50%/+80% se perder força' : 'não'}`);

// 06/12 15:31 (MoneyMon): compra da automação sem entrada conhecida (custo não confirmado e a blockchain não achou a
// compra): usa o SOL pago na compra automática dividido pela quantidade na carteira (antes de vender metade)
const PAGO = await pagoAuto().catch(() => new Map());
function entradaReserva() {
  for (const t of held) {
    if (liveEntry[t.mint] || !PAGO.has(t.mint) || !(t.heldAmount > 0) || mem.radar?.[t.mint]?.metade) continue;
    if (!t.staleCost && t.position?.known && t.position.avgPriceUsd > 0) continue;
    liveEntry[t.mint] = PAGO.get(t.mint) / t.heldAmount; (mem.entradaSol ||= {})[t.mint] = liveEntry[t.mint]; (mem.entradaSolAt ||= {})[t.mint] = Date.now();
    log(`${t.symbol}: entrada pela compra automática (${PAGO.get(t.mint)} SOL / ${t.heldAmount.toFixed(0)} moedas); stops voltam a valer`);
  }
}
while (Date.now() < until) {
  await relerAuto();
  entradaReserva();
  if (Date.now() - lastHoldings >= CARTEIRA_MS && Date.now() >= carteiraPausaAte) { lastHoldings = Date.now(); await refreshHoldings(); await refreshEntries(); }
  const live = held.filter((t) => !done(t));
  if (!live.length) { await sleep(Math.min(CARTEIRA_MS, Math.max(0, until - Date.now()))); continue; }
  try {
    const scam = await contractCheck(Date.now());
    const r = await fetch(`https://api.dexscreener.com/tokens/v1/solana/${live.map((t) => t.mint).join(',')}`, { signal: AbortSignal.timeout(8000) });
    const pairs = r.ok ? await r.json() : [];
    const now = Date.now();
    const escSeg = await lerSegurar().catch(() => ({})); // 21/11: alvo do Segurar escolhido no painel vale na hora
    for (const t of live) {
      // Mesmo par que o robô usa; se não houver, o mais líquido
      const ps = (pairs || []).filter((p) => p?.baseToken?.address === t.mint);
      const p = ps.find((x) => x.pairAddress === t.pairAddress) || ps.sort((a, b) => (b?.liquidity?.usd || 0) - (a?.liquidity?.usd || 0))[0];
      const px = Number(p?.priceUsd), liq = Number(p?.liquidity?.usd);
      if (!(px > 0)) continue;
      if (done(t)) continue;
      resetPeak(t, px);
      mem.peak[t.mint] = Math.max(mem.peak[t.mint] || 0, t.position?.avgPriceUsd || 0, px);
      const w = (mem.liq[t.mint] = (mem.liq[t.mint] || []).filter((x) => now - x[0] <= liqWin));
      if (liq > 0) w.push([now, liq]);
      const liqTop = Math.max(0, ...w.map((x) => x[1]));
      const fromPeak = (1 - px / mem.peak[t.mint]) * 100;
      const liqDrop = liqTop > 0 && liq > 0 ? (1 - liq / liqTop) * 100 : 0;
      // 21/11: posição comprada no perfil Segurar: nada de stop, stop móvel, escada, golpe ou queda. Só vende em +alvoPct
      let SEGt = segurarDe(t, escSeg);
      // 29/11 (Spud): perfil Segurar ligado vale também para a compra feita à mão, já na vigia (antes da rodada marcar).
      // Comprada antes de ligar o perfil, ou com "Normal" escolhido na moeda, segue as regras normais
      if (!SEGt && state.perfil?.name === 'segurar' && escSeg?.[t.mint]?.alvoPct !== 0) {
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
        if (nTx === 0 && idade >= 5 * 60000 && SEGt?.alvoPct !== MANUAL && !segurando(t) && !presoTotal(t) && !positivaLimpa) {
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
        if (SEGt.alvoPct === MANUAL) continue;
        // 02/12 (pedido da Kerah): problema GRAVE no contrato vende mesmo no Segurar: rugada, mint ou freeze authority
        // reativada, liquidez destravada (só se a liquidez estiver saindo de verdade). "Dev vendeu" não conta aqui
        // 07/12 (Kerah, teste 11): Segurar com prazo (compra automática da GzzN): sem bater o alvo em ateHoras, vende
        if (SEGt.ateHoras && SEGt.desdeAt && now - SEGt.desdeAt >= SEGt.ateHoras * 3600000) { await sell(t, `${SEGt.ateHoras} h no modo Segurar sem bater o alvo de +${SEGt.alvoPct}% (prazo da compra automática)`, 'prazo-segurar', px); continue; }
        const graveS = golpeGrave(scam[t.mint], liqDrop);
        if (graveS) { await sell(t, `golpe no contrato (vende mesmo no Segurar): ${graveS}`, 'golpe', px); continue; }
        // 30/11 (pedido da Kerah): Recuperar. Moeda que caiu e ela não vendeu: vende quando o preço voltar a 75% ou 100%
        // do preço de compra, para sair com menos prejuízo. Sem preço de compra conhecido, não dá para saber: não vende
        const recP = recuperarPct(SEGt.alvoPct);
        if (recP) {
          if (avgS && px >= avgS * recP / 100) { await sell(t, `recuperou ${recP}% do preço de compra (${(gS ?? 0) >= 0 ? '+' : ''}${(gS ?? 0).toFixed(0)}%, modo Recuperar)`, 'recuperar', px); continue; }
          if (liqDrop >= (cfg.perfis?.segurar?.segurar?.liquidezRetiradaPct ?? 70)) await sell(t, `liquidez retirada do pool: caiu ${liqDrop.toFixed(0)}% em ${liqWin / 60000} min (proteção contra golpe)`, 'golpe', px);
          continue;
        }
        // 27/11 (pedido da Kerah): alvo fixo (100/150/200/300/500) vende assim que bater, sem stop depois do alvo.
        // Só o Infinito (alvoPct 999) segue a alta: a partir de +aPartirPct (500) liga um stop móvel distanciaPct abaixo
        // do maior preço e vende quando cair essa distância e ficar confirmarSegundos abaixo
        const AA = cfg.perfis?.segurar?.segurar?.aposAlvo || {}, alvoS = SEGt.alvoPct ?? 150, distS = AA.distanciaPct ?? 15;
        const infS = alvoS === INFINITO, ativaS = infS ? (AA.aPartirPct ?? 500) : alvoS;
        mem.segTopo = mem.segTopo || {}; mem.segBelow = mem.segBelow || {};
        let ST = mem.segTopo[t.mint];
        if (ST && ((ativaS > ST.alvo && gS != null && gS < ativaS) || (t.heldSince && t.heldSince > ST.at))) { delete mem.segTopo[t.mint]; ST = null; } // subiu o alvo, ou é uma compra nova da mesma moeda
        if (!ST && gS != null && gS >= ativaS) {
          if (!infS || AA.ligado === false) { await sell(t, `bateu o alvo do modo Segurar: +${gS.toFixed(0)}% (alvo +${ativaS}%)`, 'alvo-segurar', px); continue; }
          ST = mem.segTopo[t.mint] = { at: now, pico: px, alvo: ativaS };
          log(`${t.symbol}: INFINITO passou de +${ativaS}% (+${gS.toFixed(0)}%). Stop móvel ligado ${distS}% abaixo do topo, seguindo a alta`);
          await avisar({ titulo: `Passou de +${ativaS}%: ${t.symbol}`, texto: `+${gS.toFixed(0)}%. Modo Infinito: o robô ligou um stop móvel ${distS}% abaixo do maior preço e segue a alta. Vende se ela virar.`, mint: t.mint, chave: `segtopo-${t.mint}-${ativaS}` });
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
        const liveOn = !t.trail?.ativo && (pkT / entry - 1) * 100 >= (SM.ativarPct ?? 30);
        if (t.trail?.ativo || liveOn) {
          if (liveOn && PR.logged !== true) { PR.logged = true; log(`${t.symbol}: STOP MÓVEL ligado pela vigia (fechou a +${((pkT / entry - 1) * 100).toFixed(0)}%)`); }
          const pk = peloFech ? Math.max(pkT, t.trail?.peak || 0) : liveOn ? PR.pk : mem.peak[t.mint];
          const follow = (pk / entry - 1) * 100 >= (SM.seguirAPartirPct ?? 60) ? Math.min(pk * (1 - (SM.distanciaPct ?? 25) / 100), pk * 0.88) : 0;
          trailPx = Math.max(t.trail?.ativo ? t.trail.stop : 0, follow, entry * (1 + (SM.minimoTravadoPct ?? 5) / 100));
        }
      }
      const cost0 = t.position?.known ? t.position.costOpenUsd : 0;
      const gain0 = gain;
      if (mem.below?.[t.mint] && !(trailPx && px < trailPx) && !(lossOn && gain0 != null && gain0 <= -lossPct)) delete mem.below[t.mint]; // voltou acima: zera a confirmação
      // LP destravada só vende se a liquidez estiver saindo de verdade (15%+ na janela); os outros sinais de golpe vendem direto
      let golpe = scam[t.mint];
      if (golpe && /^liquidez destravada/.test(golpe) && !golpe.includes(';') && liqDrop < confLiq) {
        if (!mem.lpIgn?.[t.mint]) { (mem.lpIgn = mem.lpIgn || {})[t.mint] = now; log(`${t.symbol}: RugCheck diz liquidez destravada, mas a liquidez no mercado não caiu (${liqDrop.toFixed(0)}%). Segurando.`); }
        golpe = null;
      }
      const desp = despejoDe(t), sairJ = AUTO_SAIR.get(t.mint);
      let gS = gain; if (sairJ && gain != null) { const c = await conferirJup(t, px, gain); if (c) gS = c.gain; } // ganho em tempo real (Jupiter) para decidir se sai junto
      const donos = desp ? null : perigoDonos(t);
      if (desp) await sell(t, `golpe: ${desp} (apareceu depois da compra)`, 'golpe', px);
      else if (donos) await sell(t, `perigo nos donos: ${donos}`, 'golpe', px);
      // 06/12 14:01 (Kerah): a H9ku saiu. Se estamos ACIMA da entrada e com as compras dominando (5 min), seguimos com as
      // regras normais; se ficou negativo (mesmo antes do stop) ou as vendas dominam, sai junto. Conferido a cada volta
      else if (sairJ && !presoTotal(t) && sairJ.at >= Math.max(t.position?.lastBuyAt || 0, t.heldSince || 0, t.reboughtAt || 0) - 60000 && (() => {
        const b5 = Number(p?.txns?.m5?.buys) || 0, s5 = Number(p?.txns?.m5?.sells) || 0, fica = gS != null && gS >= 0 && b5 > s5;
        const k = `${fica}`; if ((mem.sairLog ||= {})[t.mint] !== k) { mem.sairLog[t.mint] = k; log(`${t.symbol}: ${sairJ.motivo.replace(': saindo junto', '')}; ${fica ? `estamos +${gS.toFixed(0)}% com compras dominando (${b5} x ${s5}): seguimos` : `estamos ${gS == null ? '?' : (gS >= 0 ? '+' : '') + gS.toFixed(0)}% e ${b5} compras x ${s5} vendas: saindo junto`}`); }
        return !fica;
      })()) await sell(t, `${sairJ.motivo} (estava ${gS == null ? '?' : (gS >= 0 ? '+' : '') + gS.toFixed(0)}%)`, 'vigia', px);
      else if (golpe) await sell(t, `golpe no contrato: ${golpe}`, 'golpe', px);
      // 04/12 (pedido da Kerah): perfil Radar tem as próprias saídas (stop -25%, metade em +100%, queda do pico)
      else if (radarDe(t)) { if (p?.pairAddress) t._pair = p.pairAddress; if (liqDrop >= liqPct && !segurando(t) && !presoPct(t)) await sell(t, `liquidez caiu ${liqDrop.toFixed(0)}% em poucos minutos`, 'vigia', px); else await radarSaida(t, px, gain, 'DexScreener'); }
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
      else if (liqDrop >= liqPct) await sell(t, `liquidez caiu ${liqDrop.toFixed(0)}% em poucos minutos`, 'vigia', px);
      else if (lucroOn && cost > 0 && cost < (L.ateUsd ?? 10) && gain >= (L.alvoPct ?? 100)) await sell(t, `lucro de +${gain.toFixed(0)}% (investido US$ ${cost.toFixed(2)})`, 'lucro', px);
    }
    await save();
  } catch (e) { log(`consulta falhou: ${e.message}`, true); }
  // 04/12: com posição do perfil Radar, a espera vira o laço rápido de preço da Jupiter
  if (held.some((t) => t.radarPos && !done(t))) await radarRapido(Math.min(10000, CARTEIRA_MS, Math.max(0, until - Date.now())));
  else await sleep(Math.min(10000, CARTEIRA_MS, Math.max(0, until - Date.now())));
}
await save();
