// 10/12 (pedido da Kerah): área "Recém-lançadas" do painel — TODAS as moedas que acabam de nascer na
// pump.fun, ao vivo, para ela olhar com os filtros dela (market cap etc.). Nenhuma integração do robô
// assinava as criações (a descoberta é GeckoTerminal/Jupiter/carteiras), então este laço assina o
// WebSocket público da PumpPortal (subscribeNewToken, grátis, sem chave — o mesmo que a coleta da
// simulação usa), guarda a última hora e grava nascimentos.json, que o painel lê (GET /radar/nascimentos).
// Só leitura: não compra, não vende, não muda o estado do robô. O market cap começa estimado pelo
// marketCapSol do evento de criação × preço do SOL e é corrigido pelo DexScreener a cada volta.
import { writeFile, rename, mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { getSolUsd, getRugReport } from './api.mjs';
import { summarizeRug, runChecks, notaRaioX, golpeCheck } from './analyze.mjs';
import { lerGolpistas, lerSeguidas } from './manual.mjs';
import { avisar } from './push.mjs';
import { listaBoa } from './bons.mjs';
import { ESCONDE_ENV, envolvidoEntre, registrarEnvolvido, lerBloqueio, motivoBloqueio, mintsDosDonos, registrarBloqueio, lembrarCreator, girarCriadores, vigiarMorte, banirMorta, MORTA, devHistoricoRuim, fiboMorta } from './bloqueio.mjs';

const DIR = process.env.FARO_PUSH_DIR || '/var/lib/faro';
const ARQ = path.join(DIR, 'nascimentos.json');
const GUARDA = 60 * 60000;   // 10/12: 60 min (eram 30) — o filtro de nascimento da Kerah é "X min de vida ou mais", então a moeda precisa continuar na lista depois dos 30 min pra pílula de 30 min mostrar algo
const MAX = 400;             // teto de moedas guardadas (as mais novas)
const ENRIQUECE_A_CADA = 20000;
const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let CFG = {};
try { CFG = JSON.parse(await readFile(path.join(RAIZ, 'config.json'), 'utf8')); } catch { /* sem config: valores padrão */ }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (s) => console.log(`${new Date().toISOString().slice(11, 19)} [nascimentos] ${s}`);

const moedas = new Map(); // mint -> entrada
let sujo = false;
let ultimaGrav = 0;

async function gravar() {
  const now = Date.now();
  // Pulso: mesmo sem moeda nova, regrava ao menos 1x/min — o mtime do arquivo é o sinal de vida
  // do laço (o painel mostra "lista parada" e o index.mjs reinicia o laço se o arquivo envelhecer)
  if (!sujo && now - ultimaGrav < 60000) return;
  sujo = false;
  const lista = [...moedas.values()].filter((m) => now - m.criada <= GUARDA).sort((a, b) => b.criada - a.criada).slice(0, MAX);
  try { await mkdir(DIR, { recursive: true }); const tmp = ARQ + '.tmp'; await writeFile(tmp, JSON.stringify({ at: now, moedas: lista })); await rename(tmp, ARQ); ultimaGrav = now; }
  catch (e) { log(`gravar: ${e.message}`); }
}

// Nome, foto, market cap e compras/vendas de 5 min (DexScreener, uma consulta para até 30 moedas) — igual ao ao-vivo
async function infos(mints) {
  const out = {};
  for (let i = 0; i < mints.length; i += 30) {
    try {
      const r = await fetch(`https://api.dexscreener.com/tokens/v1/solana/${mints.slice(i, i + 30).join(',')}`, { signal: AbortSignal.timeout(10000) });
      for (const p of (await r.json()) || []) {
        const m = p.baseToken?.address; if (!m) continue;
        if (out[m] && (out[m].liq || 0) >= (p.liquidity?.usd || 0)) continue;
        out[m] = { symbol: p.baseToken.symbol, name: p.baseToken.name, img: p.info?.imageUrl || null, mcap: p.marketCap || p.fdv || null, liq: p.liquidity?.usd || 0, criadaReal: p.pairCreatedAt || null, buys5: Number(p.txns?.m5?.buys) || 0, sells5: Number(p.txns?.m5?.sells) || 0, quote: String(p.quoteToken?.symbol || '').toUpperCase() || null };
      }
    } catch { /* sem enriquecimento nesta volta */ }
  }
  return out;
}

async function enriquecer(solUsd) {
  if (solUsd) solUsdQ = solUsd;
  const now = Date.now();
  const alvo = [...moedas.values()].filter((m) => now - m.criada <= GUARDA && (!m.enrEm || now - m.enrEm > 45000)).sort((a, b) => b.criada - a.criada).slice(0, 300);
  // 10/12 (Kerah: "compra e venda não muda no card"): antes só as 90 mais novas eram atualizadas. Com a
  // pump.fun criando várias por minuto, as 90 mais novas tinham só uns 3 a 15 min de vida, e as moedas
  // mais velhas que isso ficavam com compras/vendas e market cap congelados. Agora são até 300 por volta
  // (10 consultas de 30 ao DexScreener a cada 20 s, bem abaixo do limite de 300/min).
  if (alvo.length) {
    const inf = await infos(alvo.map((m) => m.mint));
    for (const m of alvo) {
      m.enrEm = now;
      const i = inf[m.mint]; if (!i) continue;
      // Moeda VELHA que entrou como recém-nascida (caso Popcat em 10/12: o evento de criação
      // chegou com o mint de um token antigo, e o card mostrava '11 min de vida' com o gráfico
      // de meses do token de verdade): se o par mais líquido já existia MUITO antes de a gente
      // testemunhar o nascimento (>20 min), não é nascimento coisa nenhuma — expulsa da lista.
      if (i.criadaReal && m.chegou - i.criadaReal > 20 * 60000) { moedas.delete(m.mint); sujo = true; log(`expulsei ${m.symbol || m.mint.slice(0, 8)}: par criado ${Math.round((m.chegou - i.criadaReal) / 60000)} min antes do 'nascimento' — moeda velha, não recém-lançada`); continue; }
      // 19/12 00:45 (Kerah, pumpmas): par só contra outra moeda (PUMP etc.) não dá para comprar com SOL: sai da lista
      if (i.quote && !['SOL', 'WSOL', 'USDC', 'USDT'].includes(i.quote)) { moedas.delete(m.mint); sujo = true; log(`tirei ${i.symbol || m.mint.slice(0, 8)}: par só contra ${i.quote} (não compra com SOL)`); continue; }
      if (i.symbol) m.symbol = i.symbol;
      if (i.name) m.name = i.name;
      if (i.img) m.img = i.img;
      // 19/12 01:09 (Kerah: primeira vela vermelha some na hora): primeiro market cap real (até 3 min de vida) abaixo do da
      // criação = a primeira vela fechou vermelha: sai da lista, sem ban
      if (i.mcap && m.mcapEst && m.mcapSol > 0 && solUsd && now - m.criada <= 3 * 60000 && i.mcap < m.mcapSol * solUsd * 0.97) { moedas.delete(m.mint); sujo = true; log(`tirei ${i.symbol || m.mint.slice(0, 8)}: primeira vela vermelha (market cap ${Math.round(i.mcap)} abaixo dos ${Math.round(m.mcapSol * solUsd)} da criação)`); continue; }
      if (i.mcap) { m.mcap = i.mcap; m.mcapEst = false; }
      if (i.mcap) { m.amostras = [...(m.amostras || []), [now, i.mcap]].filter((x) => now - x[0] <= 6 * 60000).slice(-12); } // 12/12: segurou o preço nos últimos 5 min?
      // O par mais líquido do DexScreener pode ser de OUTRA pool (migrada) com createdAt longe do
      // nascimento que a gente viu no evento: só aceita se estiver perto da chegada (15 min p/ trás)
      if (i.criadaReal && i.criadaReal <= m.chegou + 60000 && m.chegou - i.criadaReal <= 900000) m.criada = i.criadaReal;
      m.buys5 = i.buys5; m.sells5 = i.sells5;
      sujo = true;
    }
  }
  // quem o DexScreener ainda não indexou fica com a estimativa do evento de criação
  if (solUsd) for (const m of moedas.values()) if (m.mcapEst && m.mcapSol) { const v = Math.round(m.mcapSol * solUsd); if (v !== m.mcap) { m.mcap = v; sujo = true; } }
}

// 10/12 (pedido da Kerah): QUALIDADE DE LANÇAMENTO. Moeda boa no começo, ainda na curva da pump.fun, com movimento.
// Etapa leve (todas, sem custo): market cap mínimo, 50+ negociações em 5 min com mais compras que vendas, dev sem compra
// grande. Etapa profunda (só as que passam, poucas por minuto, as que carteiras seguidas compraram primeiro): RugCheck
// (mint/freeze revogadas, holders, insiders, histórico do dev, risco), rede de carteiras ligadas e lista negra.
// Passou: aviso "Moeda boa (recém-lançada)" no celular e selo no card. Liquidez não conta (na curva não existe pool)
const QL = { ligado: true, mcapMinUsd: 3000, negociacoes5mMin: 50, devGrandePct: 8, idadeMinSeg: 60, profundasPorMin: 2, rechecarMin: 10, ...(CFG.nascimentos?.qualidade || {}) };
let golpistas = {}, golpistasAt = 0, profundas = [];
// 19/12 (lista negra de devs): lista atual e moedas que as carteiras bloqueadas seguram (relidas a cada volta)
let BL = { creators: new Set(), donos: new Set(), envolvidos: new Set(), info: {} }, DONOS = new Map(), semCreator = 0, foraBan = new Set(), foraBanAt = 0;
// Varre a lista: moeda de dev bloqueado (lista editada agora ou ban novo) ou com carteira bloqueada entre os donos sai;
// moeda que nasceu e morreu sai, e se morreu antes de 1 h o dev e os envolvidos vão para a lista negra
async function varrerBloqueio(now) {
  await girarCriadores();
  try { BL = await lerBloqueio(); DONOS = await mintsDosDonos().catch(() => DONOS); } catch { /* fica com a anterior */ }
  if (now - foraBanAt > 10 * 60000) {
    foraBanAt = now;
    try { const sg = await lerSeguidas(CFG.seguir?.carteiras || []); foraBan = new Set([...(sg || []).map((w) => w.endereco), (process.env.FARO_WALLET || '').trim()].filter(Boolean)); } catch { /* fica com a anterior */ }
  }
  let bans = 0;
  for (const [mint, m] of moedas) {
    const bl = motivoBloqueio({ mint, creator: m.criador || null, donosMints: DONOS, devLanc: { sol: m.compraSol || 0, pct: m.mcapSol > 0 ? ((m.compraSol || 0) / m.mcapSol) * 100 : null } }, BL) || (ESCONDE_ENV && (m.qual?.motivos || []).find((x) => /^Envolvido em moeda/.test(x))) || null; // 02/01 06:50: as já analisadas com dono de golpe antigo também saem
    if (bl) { moedas.delete(mint); sujo = true; await registrarBloqueio({ mint, symbol: m.symbol || null, creator: m.criador || null, funil: 'Recém-lançadas', motivo: bl }, log).catch(() => {}); continue; }
    if (m.mcapEst) continue; // sem DexScreener ainda: não dá para saber negócios nem topo de verdade
    // 19/12 (Kerah): queda de 60% do topo na primeira hora que não recupera em 30 min (ou até 1 h de vida) = tchau e ban;
    // 80% de uma vez = ban na hora (regras em bloqueio.mjs MORTA)
    const vm = vigiarMorte((m.morte ||= {}), { preco: m.mcap, negocios5m: m.buys5 == null ? null : (m.buys5 || 0) + (m.sells5 || 0), nascida: m.criada, agora: now }, { ...MORTA, vigiaPct: CFG.nascimentos?.quedaTchauPct ?? MORTA.vigiaPct });
    if (!vm.morta && m.buys5 != null && fiboMorta(m.morte, { preco: m.mcap, compras5m: m.buys5 || 0, agora: now })) {
      moedas.delete(mint); sujo = true; log(`MORREU (fibo): ${m.symbol || mint.slice(0, 6)} abaixo da fibo 61,8% sem compras em 5 min: saiu da lista (ban)`);
      if (bans < 3) { bans++; await banirMorta({ mint, symbol: m.symbol || null, creator: m.criador || null, nascida: m.criada, fora: foraBan, funil: 'Recém-lançadas (fibo sem compras)', log }).catch((e) => log(`ban: ${e.message}`)); }
      continue;
    }
    if (!vm.morta) continue;
    moedas.delete(mint); sujo = true;
    log(`MORREU: ${m.symbol || mint.slice(0, 6)} caiu ${vm.quedaPct}% do topo (${m.morte.despencouEm ? 'em até 5 min' : m.morte.quedaRapidaEm ? 'queda de 90%+' : m.morte.vigiaEm ? 'caiu 60%+ e não recuperou' : 'e ficou 15 min sem negócios'}): saiu da lista${vm.banir ? ' (morreu antes de 1 h: ban)' : ''}`);
    if (vm.banir && bans < 3) { bans++; await banirMorta({ mint, symbol: m.symbol || null, creator: m.criador || null, nascida: m.criada, fora: foraBan, funil: 'Recém-lançadas', log }).catch((e) => log(`ban: ${e.message}`)); }
  }
  if (semCreator) { log(`${semCreator} criações sem creator no evento ficaram de fora`); semCreator = 0; }
}
async function seguidasCompraram() {
  try { const j = JSON.parse(await readFile(path.join(DIR, 'ao-vivo.json'), 'utf8')); return new Set((j.compras || []).filter((c) => Date.now() - (c.at || 0) < GUARDA).map((c) => c.mint)); } catch { return new Set(); }
}
function leve(m, now) {
  const neg = (m.buys5 || 0) + (m.sells5 || 0), devPct = m.compraSol && m.mcapSol > 0 ? (m.compraSol / m.mcapSol) * 100 : null;
  return (m.mcap || 0) >= QL.mcapMinUsd && neg >= QL.negociacoes5mMin && (m.buys5 || 0) > (m.sells5 || 0)
    && !(devPct != null && devPct > QL.devGrandePct) && now - m.criada >= QL.idadeMinSeg * 1000 && !motivoEspera(m, now)
    && !(m.morte?.topo > 0 && m.mcap < m.morte.topo * (1 - (QL.quedaTopoMaxPct ?? 40) / 100)); // 19/12 (SEYONG): já caiu 40%+ do topo = não é Moeda boa
}
// 12/12 (Kerah, análise dos 64 avisos: aviso com 1-2 min de vida e depois de a moeda já ter dobrado; 34% despejaram em
// ~10 min): só avisa (1) com idadeMinSeg de vida (agora 10 min), (2) se não subiu mais que subidaMaxPct desde o
// nascimento (market cap do evento de criação) e (3) se segurou o preço: nos últimos 5 min não caiu quedaMax5mPct ou mais
// desde a máxima (precisa de amostras cobrindo pelo menos 4 min)
let solUsdQ = null;
function motivoEspera(m, now) {
  const ini = m.mcapSol > 0 && solUsdQ ? m.mcapSol * solUsdQ : null;
  if (QL.subidaMaxPct != null && ini && m.mcap > ini * (1 + QL.subidaMaxPct / 100)) return `já subiu ${Math.round((m.mcap / ini - 1) * 100)}% desde o nascimento`;
  if (QL.quedaMax5mPct != null) {
    const am = (m.amostras || []).filter((x) => now - x[0] <= 5 * 60000);
    if (am.length < 3 || am[am.length - 1][0] - am[0][0] < 4 * 60000) return 'ainda sem 5 min de preço para conferir';
    const max = Math.max(...am.map((x) => x[1])), atual = am[am.length - 1][1];
    if (atual < max * (1 - QL.quedaMax5mPct / 100)) return `caiu ${Math.round((1 - atual / max) * 100)}% da máxima dos últimos 5 min`;
  }
  return null;
}
async function profunda(m) {
  const rep = await getRugReport(m.mint);
  const sum = summarizeRug(rep);
  if (!sum) throw new Error('RugCheck sem resposta');
  // 18/12: relatório oco (RugCheck ainda sem a moeda) não é "Moeda boa": sem dado não passa, e tenta de novo depois
  if (sum.vazio) return { at: Date.now(), ok: false, motivos: ['RugCheck ainda sem dados desta moeda (relatório vazio)'], risco: null, holders: null, top10: null };
  const ruins = [];
  const checks = runChecks({ mcapUsd: m.mcap || 0, liquidityUsd: 0, naCurva: true, ageMin: (Date.now() - m.criada) / 60000 }, sum, CFG)
    .filter((c) => ['mint', 'freeze', 'holders', 'dev', 'rugcheck'].includes(c.id));
  for (const c of checks) if (c.ok === false) ruins.push(`${c.label.replace(/^\d\.\s*/, '')}: ${c.detail}`);
  // redes de carteiras ligadas do RugCheck (a mesma regra do Radar)
  const dec = Number(rep?.token?.decimals ?? 6), sup = Number(rep?.token?.supply || 0);
  const redes = (rep?.insiderNetworks || []).map((x) => ({ n: Number(x?.size) || 0, pct: sup > 0 ? (Number(x?.tokenAmount || 0) / sup) * 100 : 0 })).filter((x) => x.n > 0);
  const insP = sup > 0 ? (rep?.insiderNetworks || []).reduce((a, x) => a + Number(x?.tokenAmount || 0), 0) / sup * 100 : 0;
  const rx = notaRaioX({ donos: [], comum: [], redes, insidersPct: insP }, {}, CFG.raiox?.rede);
  if (rx?.rede) ruins.push(`rede de carteiras: ${rx.rede}`);
  if (Date.now() - golpistasAt > 10 * 60000) { golpistas = await lerGolpistas().catch(() => golpistas); golpistasAt = Date.now(); }
  const g = golpeCheck(sum, golpistas, m.mint); if (g) ruins.push(g);
  { const dh = devHistoricoRuim(sum, CFG.filtros || {}); if (dh) return { at: Date.now(), ok: false, bloqueada: `dev com histórico: ${dh}`, devHist: dh, creator: sum.creator || null, motivos: [dh], risco: null, holders: null, top10: null }; }
  // 19/12: lista negra de devs (creator do RugCheck e donos). Barrada sai da lista na hora
  { const bl = motivoBloqueio({ mint: m.mint, creator: m.criador || sum.creator || null, holders: sum.holders, donosMints: DONOS }, BL);
    if (bl) return { at: Date.now(), ok: false, bloqueada: bl, motivos: [bl], risco: null, holders: null, top10: null };
    const env = envolvidoEntre(sum.holders, BL); if (env) { ruins.push(env); await registrarEnvolvido({ mint: m.mint, symbol: m.symbol || null, motivo: env }, log); } }
  void dec;
  return { at: Date.now(), ok: ruins.length === 0, motivos: ruins, risco: sum.scoreNormalised ?? null, holders: sum.totalHolders ?? null, top10: sum.top10Pct ?? null };
}
// 19/12 01:39 (Kerah: "nas Recém-lançadas não quero nem sentir o cheiro de moeda de dev golpista, com histórico dessas
// moedas mortas"): TODA moeda da lista (não só as candidatas a Moeda boa) tem o dev conferido no RugCheck: rugada,
// "Creator history of rugged tokens", dev em série ou moedas anteriores mortas = sai da lista e o dev vai para o ban.
// devHistPorMin consultas por minuto (as mais novas primeiro); relatório vazio tenta de novo em 2 min; limite do RugCheck = pausa 1 min
let devHistVez = [], devHistPausa = 0;
async function devHistorico(now) {
  const porMin = CFG.nascimentos?.devHistPorMin ?? 15; if (!porMin || now < devHistPausa) return;
  devHistVez = devHistVez.filter((x) => now - x < 60000);
  let vagas = porMin - devHistVez.length; if (vagas <= 0) return;
  const cand = [...moedas.values()].filter((m) => !m.devHist && now - m.criada >= 45000 && (!m.devHistTent || now - m.devHistTent >= 120000)).sort((a, b) => b.criada - a.criada);
  for (const m of cand) {
    if (vagas-- <= 0) break;
    devHistVez.push(Date.now()); m.devHistTent = Date.now();
    let sum = null;
    try { sum = summarizeRug(await getRugReport(m.mint)); } catch (e) { if (e.rateLimited || /429/.test(e.message)) { devHistPausa = Date.now() + 60000; log('histórico do dev: RugCheck pediu pausa (1 min)'); return; } continue; }
    if (!sum || sum.vazio) continue;
    const dh = devHistoricoRuim(sum, CFG.filtros || {});
    m.devHist = { at: Date.now(), ruim: dh || null }; sujo = true;
    if (!dh) continue;
    moedas.delete(m.mint);
    log(`DEV COM HISTÓRICO [Recém-lançadas]: ${m.symbol || m.mint.slice(0, 6)} - ${dh}: saiu da lista, dev no ban`);
    await registrarBloqueio({ mint: m.mint, symbol: m.symbol || null, creator: m.criador || sum.creator || null, funil: 'Recém-lançadas', motivo: `dev com histórico: ${dh}` }, log).catch(() => {});
    await banirMorta({ mint: m.mint, symbol: m.symbol || null, creator: m.criador || sum.creator || null, nascida: m.criada, fora: foraBan, funil: 'Recém-lançadas (dev com histórico)', log, soDev: true }).catch((e) => log(`ban: ${e.message}`));
  }
}
async function qualidade(now) {
  if (!QL.ligado) return;
  profundas = profundas.filter((x) => now - x < 60000);
  const vagas = QL.profundasPorMin - profundas.length; if (vagas <= 0) return;
  const seg = await seguidasCompraram();
  const cand = [...moedas.values()].filter((m) => now - m.criada <= GUARDA && !m.boa && leve(m, now) && (!m.qual || now - m.qual.at >= QL.rechecarMin * 60000))
    .sort((a, b) => (seg.has(b.mint) - seg.has(a.mint)) || ((b.buys5 || 0) + (b.sells5 || 0)) - ((a.buys5 || 0) + (a.sells5 || 0))).slice(0, vagas);
  for (const m of cand) {
    profundas.push(Date.now());
    try {
      m.qual = await profunda(m); sujo = true;
      if (m.qual.devHist) await banirMorta({ mint: m.mint, symbol: m.symbol || null, creator: m.criador || m.qual.creator || null, nascida: m.criada, fora: foraBan, funil: 'Recém-lançadas (dev com histórico)', log, soDev: true }).catch((e) => log(`ban: ${e.message}`));
      if (m.qual.bloqueada) { moedas.delete(m.mint); registrarBloqueio({ mint: m.mint, symbol: m.symbol, creator: m.criador || null, funil: 'Recém-lançadas (Moeda boa)', motivo: m.qual.bloqueada }, log).catch(() => {}); continue; }
      if (m.qual.ok && (!moedas.has(m.mint) || !leve(m, Date.now()))) { log(`recém-lançada ${m.symbol} passou na análise, mas caiu ou saiu da lista enquanto eu conferia: sem aviso`); continue; }
      if (m.qual.ok) {
        m.boa = { at: Date.now() };
        // 12/12 (Kerah: "quantas Moedas boas, com quanto tempo de vida, quanto subiram antes e depois?"): histórico permanente
        try { const arqB = path.join(DIR, 'moedas-boas.json'); let hb = []; try { hb = JSON.parse(await readFile(arqB, 'utf8')); } catch { /* primeiro aviso */ }
          hb.push({ at: Date.now(), mint: m.mint, symbol: m.symbol || null, mcap: m.mcap || null, idadeSeg: Math.round((Date.now() - m.criada) / 1000), buys5: m.buys5 || 0, sells5: m.sells5 || 0, mcapSolCriacao: m.mcapSol || null });
          await writeFile(arqB, JSON.stringify(hb.filter((x) => Date.now() - x.at < 14 * 86400000))); } catch (e) { log(`histórico de Moeda boa: ${e.message}`); }
        log(`MOEDA BOA (recém-lançada): ${m.symbol} - market cap US$ ${Math.round(m.mcap)}, ${m.buys5} compras x ${m.sells5} vendas em 5 min${seg.has(m.mint) ? ', carteira seguida comprou' : ''}`);
        if (QL.avisar !== false) await avisar({ titulo: `Moeda boa (recém-lançada): ${m.symbol || m.mint.slice(0, 6)}`, texto: `Market cap US$ ${Math.round(m.mcap / 100) / 10}k, ${m.buys5} compras x ${m.sells5} vendas em 5 min${seg.has(m.mint) ? ', carteira seguida comprou' : ''}. RugCheck, insiders e lista negra ok. Ainda na curva: risco alto, entre com pouco.`, mint: m.mint, chave: `nascboa-${m.mint}` });
      } else log(`recém-lançada ${m.symbol} não passou: ${m.qual.motivos[0]}`);
    } catch (e) { m.qual = { at: Date.now(), ok: false, erro: e.message, motivos: [] }; }
  }
}

function conectar() {
  const ws = new WebSocket('wss://pumpportal.fun/api/data');
  let ultimoMsg = Date.now();
  ws.addEventListener('open', () => { ws.send(JSON.stringify({ method: 'subscribeNewToken' })); log('ouvindo as criações da pump.fun'); });
  ws.addEventListener('message', (ev) => {
    ultimoMsg = Date.now();
    try {
      const d = JSON.parse(ev.data);
      if (d?.txType !== 'create' || !d.mint || moedas.has(d.mint)) return;
      // 19/12 (lista negra de devs): o creator chega junto com a criação. Dev bloqueado nem entra na lista; sem creator
      // a moeda fica de fora (a regra é segurar até conhecer o creator, e aqui ele não chega depois)
      const cr = d.traderPublicKey || '';
      if (!cr) { semCreator++; return; }
      lembrarCreator(d.mint, cr);
      const bl = motivoBloqueio({ mint: d.mint, creator: cr, donosMints: DONOS, devLanc: { sol: Number(d.solAmount) || 0, pct: Number(d.marketCapSol) > 0 ? (Number(d.solAmount) / Number(d.marketCapSol)) * 100 : null } }, BL);
      if (bl) { registrarBloqueio({ mint: d.mint, symbol: d.symbol || null, creator: cr, funil: 'Recém-lançadas', motivo: bl }, log).catch(() => {}); return; }
      moedas.set(d.mint, { mint: d.mint, symbol: d.symbol || '', name: d.name || '', img: null, criada: Date.now(), chegou: Date.now(), criador: d.traderPublicKey || '', compraSol: Number(d.solAmount) || 0, mcapSol: Number(d.marketCapSol) || 0, mcap: null, mcapEst: true, buys5: null, sells5: null, enrEm: 0 });
      { const b = listaBoa().devs.get(cr); if (b) { moedas.get(d.mint).devBom = { total: b.total, vivas: b.vivas, nomes: b.nomes }; log(`🌟 dev bom lançou ${d.symbol || d.mint.slice(0, 6)}`); } } // 29/12: lista boa
      sujo = true;
    } catch { /* mensagem estranha: ignora */ }
  });
  ws.addEventListener('close', () => { log('conexão caiu; tentando de novo em 5 s'); setTimeout(conectar, 5000); });
  ws.addEventListener('error', () => { try { ws.close(); } catch { /* o close reconecta */ } });
  // PumpPortal manda criações sem parar; silêncio de 60 s = conexão morta sem close
  const vigia = setInterval(() => { if (Date.now() - ultimoMsg > 60000) { clearInterval(vigia); try { ws.close(); } catch { /* o close reconecta */ } } }, 15000);
  ws.addEventListener('close', () => clearInterval(vigia));
}

if (typeof WebSocket === 'undefined') { log('este Node não tem WebSocket global; o laço de nascimentos não sobe'); process.exit(0); }
// 10/12: o laço reinicia a cada 1 h (e a cada código novo) e a lista vivia só na memória — a cada
// reinício a aba voltava quase vazia e enchia de novo aos poucos (a Kerah viu 15 moedas com o fluxo
// entregando ~6/min). Agora ele recarrega o arquivo que ele mesmo gravou e continua de onde parou.
try {
  const atual = JSON.parse(await readFile(ARQ, 'utf8'));
  const agora = Date.now();
  for (const m of atual.moedas || []) if (m?.mint && agora - m.criada <= GUARDA) moedas.set(m.mint, m);
  if (moedas.size) log(`recarregou ${moedas.size} moedas do arquivo — reinício sem zerar a lista`);
} catch { /* sem arquivo ainda: começa do zero */ }
try { await varrerBloqueio(Date.now()); } catch (e) { log(`lista negra de devs: ${e.message}`); } // 19/12: lista carregada antes da 1ª criação
conectar();

const ATE = Date.now() + Number(process.argv[2] || 0) * 1000; // index.mjs reinicia de tempos em tempos (pega código novo)
let proxEnr = 0, fundo = null;
while (!process.argv[2] || Date.now() < ATE) {
  const now = Date.now();
  for (const [mint, m] of moedas) if (now - m.criada > GUARDA) moedas.delete(mint);
  if (moedas.size > MAX * 2) { const novas = [...moedas.values()].sort((a, b) => b.criada - a.criada).slice(0, MAX); moedas.clear(); for (const m of novas) moedas.set(m.mint, m); }
  if (now >= proxEnr) { proxEnr = now + ENRIQUECE_A_CADA; try { await enriquecer(await Promise.race([getSolUsd(), sleep(8000).then(() => null)]).catch(() => null)); } catch (e) { log(`enriquecer: ${e.message}`); } }
  try { await varrerBloqueio(Date.now()); } catch (e) { log(`lista negra de devs: ${e.message}`); }
  // 30/12 (Kerah: "Lista parada há 6 min"): estas duas dependem do RugCheck (até 15 consultas, 20 s cada) e seguravam a lista inteira. Agora andam por trás
  fundo ||= (async () => { try { await devHistorico(Date.now()); } catch (e) { log(`histórico do dev: ${e.message}`); } try { await qualidade(Date.now()); } catch (e) { log(`qualidade: ${e.message}`); } })().finally(() => { fundo = null; });
  await gravar();
  await sleep(3000);
}
await gravar();
