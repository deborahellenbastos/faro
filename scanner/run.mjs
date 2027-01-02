// Uma rodada do robô: busca, analisa, vigia as aprovadas e as da sua carteira e (se ligado) compra.
import { avisar as avisarPush } from './push.mjs';
import { ehMigalha } from './migalha.mjs';
import { anotar as avisoVivo } from './aviso-vivo.mjs';
// 15/12 (Kerah: "moeda com liquidez destravada nem me sinaliza"): nenhum aviso de moeda com liquidez destravada que NÃO
// está na carteira dela (Radar, saiu do Radar, reprovada que subiu, análise, redes sociais...). Na carteira dela o Perigo
// continua chegando. Pumpswap conta como travada (a LP do pump.fun é queimada)
let TOKENS_AVISO = null, LP_MIN_AVISO = 90;
const liqDestravada = (t) => t && t.dexId !== 'pumpswap' && Number.isFinite(t.rug?.lpLockedPct) && t.rug.lpLockedPct < LP_MIN_AVISO;
async function avisar(a = {}) {
  const t = a.mint && TOKENS_AVISO ? TOKENS_AVISO[a.mint] : null;
  if (!(t?.held) && (liqDestravada(t) || /liquidez destravada/i.test(`${a.titulo || ''} ${a.texto || ''}`))) return { pulado: 'liquidez destravada' };
  if (ehMigalha(t)) return { pulado: 'recebida sem compra' }; // 01/01 (Kerah, faucat)
  return avisarPush(a);
}
import { LISTAS_NEGRAS } from './listas-negras.mjs';
import { smDaCompra } from './trail-vivo.mjs';
import { abertasJeito } from './jeito.mjs';
import { seguradasAuto, seguradasPct, posicoesValidado, mintsAuto } from './seguir-auto.mjs';
// 13/12 (unificação, vindo do laboratório): posições abertas da cópia validada, relidas a cada 5 s, para o painel mostrar
// as saídas certas dessas moedas (meta/stop do perfil) em vez do sinal genérico. Sem perfilValidado no config, fica vazio
let VAL_MAP = new Map(), valLidoAt = 0;
async function relerValidadas() { if (Date.now() - valLidoAt < 5000) return; valLidoAt = Date.now(); VAL_MAP = await posicoesValidado().catch(() => VAL_MAP); }
// 06/12 12:55 (teste 3): compras automáticas na "segurada" (primeiros minutos): a rodada também não vende por dinheiro saindo nem saída do Radar
const SEGURADAS = await seguradasAuto().catch(() => new Map());
// 06/12 14:12 (teste 8): segurada até +X% não tem hora para acabar; a rodada não vende essas por dinheiro saindo nem saída do Radar
for (const m of (await seguradasPct().catch(() => new Map())).keys()) SEGURADAS.set(m, Number.MAX_SAFE_INTEGER);
import { simStep, simCrazy, marketTide, simGrupo, simRadarVariantes } from './sim.mjs';
import { entryCandidates, readSwitch, readSellSwitch, buyLimits, readProfile, profileCfg, securityOk, splitScore, readFavs, preBuyBlock } from './autobuy.mjs';
import { entrySignal, exitSignal, trailStop, breakoutSignal, shallowEntry, baseBreakout, trendEntry, fakeBuys, peakPassed } from './signals.mjs';
import { summarizeMarket, conferirLiquidez, rugVazio, RUG_VAZIO_MSG, prefilter, volumeRobo, tradesRobo, analyze, scoreToken, scoreParts, chartShape, scamSignals, isLpSignal, saiuDaCurva, golpeCheck, soEcho, daEcho, primeiraFatia, notaRaioX, grupoEntrando, redesDe, fluxoDinheiro, saidaForte, summarizeRug, runChecks, baselineFrom, insiderAlerts, marketAlerts, rugAlerts, mergeSafety, redeSoAtencao, positionFrom } from './analyze.mjs';

const RUG_CACHE_MIN = 30;   // reaproveita o relatório do RugCheck das novas por 30 min
const RECHECK_MIN = 5;      // moedas da carteira: rechecagem de segurança toda rodada (5 min)
const RECHECK_APPROVED_MIN = 30; // aprovadas que você não comprou: a cada 30 min
const MAX_REJECTED_KEPT = 300;
const MAX_PRICE_LOOKUPS = 6;         // preços históricos buscados por rodada (o resto fica para a próxima)
const MAX_CANDLE_CALLS = 20;        // 20/11: a Jupiter responde rápido; o GeckoTerminal (reserva) segue limitado abaixo
const MAX_GECKO_CALLS = 6;          // GeckoTerminal grátis aceita poucas consultas por minuto
const CANDLE_REFRESH_MIN = 5;       // radar e carteira: velas novas a cada rodada, para o sinal de entrada e saída sair na hora

// 25/11: preço de referência do SOL (mediana dos pares contra SOL), para moeda cujo par não é contra SOL
let solRefCache = { at: 0, v: null }, solRefTokens = null;
function solRef() {
  if (Date.now() - solRefCache.at < 60000 && solRefCache.v) return solRefCache.v;
  // 04/12 (Jeff): só moedas com preço atualizado nos últimos 15 min. Antes entravam moedas paradas há dias (com o SOL da
  // época) e o SOL saía a ~US$ 66 com ele a US$ 56: a compra de "US$ 3" virou US$ 2,54
  const fresh = Date.now() - 15 * 60000;
  const v = Object.values(solRefTokens || {}).filter((t) => /^(W?SOL)$/i.test(t.quoteSymbol || '') && t.priceNative > 0 && (t.lastChecked || 0) >= fresh).map((t) => t.priceUsd / t.priceNative).filter((x) => x > 20 && x < 2000).sort((a, b) => a - b);
  solRefCache = { at: Date.now(), v: v.length ? v[Math.floor(v.length / 2)] : null };
  return solRefCache.v;
}
export async function runOnce({ api, cfg, state, now = Date.now(), trader = null }) {
  let traderPedido = trader;
  // 30/11 (verificação geral): tempo de cada parte da rodada, para achar o que deixa o robô lento
  const tempos = [], T = (n) => tempos.push([n, Date.now()]); let tPrev = Date.now(); const t0 = tPrev;
  const started = Date.now();
  const logs = [];
  const log = (msg, isErr = false) => {
    logs.push({ t: new Date().toISOString(), msg, erro: isErr || undefined });
    (isErr ? console.error : console.log)(msg);
  };

  state = state && typeof state === 'object' ? state : {};
  state.tokens = state.tokens || {};
  state.trades = state.trades || [];
  const tokens = state.tokens;
  // 19/12 (lista negra de devs): moedas que ficaram de fora por ainda não ter o creator voltam para a rodada (para as
  // entradas abaixo juntarem nelas o que chegar de novo); o portão depois das entradas decide de novo
  state.esperaCreator = state.esperaCreator || {};
  for (const [m, t] of Object.entries(state.esperaCreator)) if (!tokens[m]) tokens[m] = t;
  state.esperaCreator = {};
  state.bloqueadas = state.bloqueadas || {};
  TOKENS_AVISO = tokens; LP_MIN_AVISO = cfg.filtros?.lpTravadaMinPct ?? 90;
  // 15/12 (Kerah): quando o robô lê o dev (analista ou sinal "Do seu jeito"), essa leitura vai para o selo do painel
  // (t.devLido), para o aviso e a tela mostrarem a mesma coisa em vez de "dev sem leitura"
  try {
    const { readFile: rf } = await import('node:fs/promises'); const dirD = process.env.FARO_PUSH_DIR || '/var/lib/faro';
    const pega = (mint, pct, at) => { const t = tokens[mint]; if (t && pct != null && !isNaN(Number(pct)) && !(t.devLido?.at > at)) t.devLido = { pct: Number(pct), at }; };
    try { const r = JSON.parse(await rf(`${dirD}/analises-forca.json`, 'utf8')); for (const [k, v] of Object.entries(r)) if (k.startsWith('dev:')) pega(k.slice(4), v?.r?.rede?.agoraPct, v?.at || 0); } catch { /* sem arquivo */ }
    try {
      const f = JSON.parse(await rf(`${dirD}/forca.json`, 'utf8'));
      // 15/12 (Kerah: aviso "Do seu jeito" sem o botão para abrir a moeda): moeda sinalizada nas últimas 6 h que ainda não
      // está no painel entra como "aguardando" (igual favorita), para o aviso abrir a moeda com gráfico
      for (const sg of (f.sinais || []).filter((x) => x.tipo === 'seujeito' && now - (x.at || 0) < 6 * 3600000)) {
        if (sg.mint && !tokens[sg.mint]) tokens[sg.mint] = { mint: sg.mint, firstSeen: now, status: 'aguardando', source: 'Do seu jeito', ...(sg.sym ? { symbol: sg.sym } : {}) };
      }
      for (const m of Object.values(f.moedas || {})) pega(m.mint, m.dev?.rede?.agoraPct, m.dsj?.lido || m.dsj?.at || 0);
    } catch { /* sem arquivo */ }
  } catch { /* só informativo */ }
  solRefTokens = tokens; solRefCache = { at: 0, v: null };
  // 04/12 (Jeff): o preço do SOL vem do par SOL/USDC no começo da rodada. A conta pelas moedas guardadas dava ~US$ 66
  // com o SOL a ~US$ 57 (o perfil Radar comprava US$ 2,54 em vez de US$ 3). Ela fica só de reserva
  if (api.getSolUsd) { try { const v = await api.getSolUsd(); if (v > 20 && v < 2000) solRefCache = { at: Date.now(), v }; } catch {} }
  // Devs de golpes que o Faro já viu: moedas novas do mesmo dev são reprovadas
  state.badDevs = state.badDevs || {};
  for (const t of Object.values(tokens)) {
    const c = t.rug?.creator; if (!c || state.badDevs[c] || !t.approvedAt) continue;
    const rugged = (t.safety?.alerts || []).some((a) => a.id === 'liq-sumiu' || a.id === 'rugged') || (t.changePct ?? 0) <= -90;
    if (rugged) state.badDevs[c] = { symbol: t.symbol, mint: t.mint, at: now };
  }
  { const e = Object.entries(state.badDevs); if (e.length > 500) state.badDevs = Object.fromEntries(e.sort((a, b) => b[1].at - a[1].at).slice(0, 500)); }
  cfg.__badDevs = state.badDevs;
  // Interruptor manual da venda automática (painel): lido antes de qualquer venda da rodada
  { const w = (cfg.carteira?.enderecoPublico || '').trim();
    if (w && api.getMemos && api.txSigner) {
      try {
        const sv = await readSellSwitch(await api.getMemos(w), async (sig) => (await api.txSigner(sig)) === w);
        if (sv && (!state.autoVenda || state.autoVenda.sig !== sv.sig)) log(`Venda automática ${sv.on ? 'LIGADA' : 'DESLIGADA'} pelo painel`);
        if (sv) state.autoVenda = sv;
      } catch (e) { log(`Não consegui ler o interruptor da venda automática: ${e.message}`, true); }
    }
    if (state.autoVenda?.on === false && trader) {
      traderPedido = trader; // 19/12: venda pedida por ela (listas/vender-agora.json) vale mesmo com a automática desligada
      trader = { ...trader, canSell: false, canTakeProfit: false, canWatch: false, sellAll: async () => { throw new Error('venda automática desligada pelo painel'); } };
    }
  }
  const maxAgeMin = cfg.busca.idadeMaximaHoras * 60;
  const trackMs = cfg.busca.diasAcompanhando * 86400000;

  // 1. Candidatas novas. 29/11: chave "Buscar moedas novas" do painel desligada = não procura nem analisa moedas novas
  const busca = api.lerBusca ? await api.lerBusca().catch(() => ({ pausada: false })) : { pausada: false };
  // 30/11 (pedido da Kerah): lista negra de carteiras de golpe (dev e despejo). Começa com as da RSI (investigação de 30/11)
  if (api.registrarGolpistas && !state.listaNegraRSI) {
    try {
      const RSI = '9vCWZrS3jZrZPdDro3RFZvJnix8aT8c4M6HMjWSapump';
      await api.registrarGolpistas([{ endereco: '8AfMtDJ2NRfSdzyRzL4ZFZPwosVP5D4LgVJnUhspEuyd', papel: 'dev', mint: RSI, sym: 'RSI', pct: 11.56 },
        ...['DeBabfxQ8mkpt2cgC2radCJVqo6UtvoSoMDgY3jC6gW3','GrL4WHV7HX5TibPUuyo2XAME7SwK52CSd6o4SfrBpUSm','B8CakvM6QvbBQ4YppKaniTbUvRbboxKPvz2qo6Zw9qwF','GhaGtBBpxeyxDz9yLShBjXpnNqb2eiqNWaMMLjvmHVJy','GXZgbLTzMoqETXKs26L8PJETWo5hCsEtGM7GwLMeKpHd','8WLqAhbtzDVv3gSh3cCpxuzuHajr33XB5UtsYwJbiaCn','Gf9gk8sZjubu6wFMVKA5cYCDEpeM6xQH5b9UWYNnBVxc','2XYryP22Lc2BsHhVvULYkNLc2CRTzv7XwoHDAnPbb3Sa','A2mRyQC9znfiEBRnuf2jC4qEojmFYq6EkoQLhoHWM2kY','315kVLfp9ByftWuK6MjFMcGEjtrhWQcfai7vtG1AWLbi','2idebqypU4Jnke9b7svh2XRCHVSrDYMBZ6bp9rL9uS6x','xW2L2WycfhdGYxstndn2Lch5XkTip4eVKLeE8qvNKCn','8ZYtSB2y53qBmumve9tEfmGMj73RAWssB16gTsm4PKXg'].map((e) => ({ endereco: e, papel: 'despejo', mint: RSI, sym: 'RSI' }))]);
      state.listaNegraRSI = now;
    } catch (e) { log(`Lista negra: não consegui gravar as carteiras da RSI: ${e.message}`, true); }
  }
  // 04/12: listas negras de golpes investigados (scanner/listas-negras.mjs), cada uma uma vez
  if (api.registrarGolpistas) {
    state.listasNegras = state.listasNegras || {};
    for (const L of LISTAS_NEGRAS) {
      if (state.listasNegras[L.nome]) continue;
      try {
        await api.registrarGolpistas([...(L.dev ? [{ endereco: L.dev, papel: 'dev', mint: L.mint, sym: L.sym }] : []), ...(L.despejo || []).map((e) => ({ endereco: e, papel: 'despejo', mint: L.mint, sym: L.sym }))]);
        state.listasNegras[L.nome] = now; log(`Lista negra: ${L.sym} entrou (${(L.despejo || []).length + (L.dev ? 1 : 0)} carteiras)`);
      } catch (e) { log(`Lista negra: não consegui gravar ${L.sym}: ${e.message}`, true); }
    }
  }
  const golpistas = api.lerGolpistas ? await api.lerGolpistas().catch(() => ({})) : {};
  // Foto dos maiores donos e do dev enquanto a moeda está saudável: se ela sofrer despejo, é daqui que sai quem vendeu
  const fotoDonos = (t, sum) => {
    if (!sum?.holders || (t.safety?.alerts || []).some((a) => a.level === 'danger' && ['liq-sumiu', 'rugged'].includes(a.id))) return;
    t.donosRef = { at: now, creator: sum.creator || null, donos: sum.holders.filter((h) => h.owner && h.pct >= 1).slice(0, 15) };
  };
  state.buscaPausada = busca.pausada ? (busca.at || now) : null;
  if (busca.pausada) log('BUSCA PAUSADA no painel: sem moedas novas nesta rodada (carteira, Radar e análises pedidas seguem)');
  const candidates = busca.pausada ? Object.assign([], { jupiter: [] }) : await api.getSolanaCandidates(log);
  for (const c of candidates) {
    const t = tokens[c.mint];
    if (!t) tokens[c.mint] = { mint: c.mint, firstSeen: now, status: 'nova', source: c.source, icon: c.icon, description: c.description, links: c.links, ...(c.soJupiter ? { soJupiter: true } : {}) };
    else {
      if (!t.icon && c.icon) t.icon = c.icon;
      // 29/11: moeda de carteira seguida que o Faro também achou pelas fontes normais entra na análise como as outras
      if (t.status === 'seguida') { t.status = 'nova'; t.source = c.source; }
    }
  }
  // 26/11 (pedido da Kerah): carteiras que ela segue. Moeda que elas comprarem entra na análise do Faro na hora
  // e, no fim da rodada (já com nome e nota), vai um aviso para o celular.
  // 29/11 (Radar de carteiras): guarda também as vendas delas nas moedas que compraram, em state.seguirLog (lista do
  // painel) e em t.seguidaEv (marcas no gráfico)
  const seguidasNovas = [];
  state.seguir = state.seguir || {};
  state.seguirLog = state.seguirLog || [];
  if (api.incluirSeguidas && cfg.seguir?.incluir?.length) await api.incluirSeguidas(cfg.seguir.incluir, cfg.seguir?.carteiras || []).catch(() => {});
  const listaSeguir = api.lerSeguidas ? await api.lerSeguidas(cfg.seguir?.carteiras || []).catch(() => cfg.seguir?.carteiras || []) : cfg.seguir?.carteiras || [];
  const evento = (t, w, apelido, o, tipo) => {
    const ev = { tipo, carteira: w.endereco, apelido, mint: o.mint, sol: Math.abs(o.sol), tokens: Math.abs(o.tokens), at: o.at || now, sig: o.sig };
    if (state.seguirLog.some((x) => x.sig === ev.sig && x.mint === ev.mint && x.carteira === ev.carteira)) return null;
    // Resultado da carteira nessa moeda até agora (SOL que voltou nas vendas menos o que ela pôs nas compras)
    const dela = (t.seguidaEv || []).filter((x) => x.carteira === w.endereco);
    if (tipo === 'venda') { const pos = dela.filter((x) => x.tipo === 'compra').reduce((s, x) => s + x.sol, 0), rec = dela.filter((x) => x.tipo === 'venda').reduce((s, x) => s + x.sol, 0) + ev.sol; ev.resultadoSol = +(rec - pos).toFixed(4); ev.resultadoPct = pos > 0 ? +(((rec / pos) - 1) * 100).toFixed(1) : null; }
    ev.aviso = 'pendente'; // 29/11: decidido no fim da rodada (aviso só se a liquidez estiver travada e não zerada)
    t.seguidaEv = [...(t.seguidaEv || []), ev].slice(-30);
    state.seguirLog.unshift({ ...ev, symbol: t.symbol || null });
    return ev;
  };
  for (const w of listaSeguir) {
    if (!w?.endereco || w.ligado === false) continue;
    const apelido = w.apelido || `${w.endereco.slice(0, 4)}...${w.endereco.slice(-4)}`;
    try {
      const st = state.seguir[w.endereco] || {};
      // 30/11 (Rico): carteira com o sino ligado é para copiar: lê primeiro o que ela fez agora, sem fila de atraso
      const r = await api.getFollowedBuys(w.endereco, st.lastSig, w.avisar ? 25 : 15, !!w.avisar);
      state.seguir[w.endereco] = { ...st, apelido, lastSig: r.lastSig || st.lastSig, at: now };
      const ops = [...r.buys.map((o) => [o, 'compra']), ...(r.sells || []).map((o) => [o, 'venda'])].sort((a, b) => (a[0].at || 0) - (b[0].at || 0));
      for (const [b, tipo] of ops) {
        let t = tokens[b.mint];
        if (tipo === 'venda') {
          // Venda só conta numa moeda em que o Faro viu essa carteira comprar (senão é ruído de moedas antigas dela)
          if (!t || !(t.seguidaEv || []).some((x) => x.carteira === w.endereco && x.tipo === 'compra')) continue;
          const ev = evento(t, w, apelido, b, 'venda'); if (!ev) continue;
          seguidasNovas.push({ mint: b.mint, apelido, sol: ev.sol, sig: b.sig, tipo, ev });
          log(`CARTEIRA SEGUIDA: ${apelido} vendeu ${t.symbol || b.mint.slice(0, 6)} (${ev.sol.toFixed(3)} SOL${ev.resultadoPct != null ? `, ${ev.resultadoPct >= 0 ? '+' : ''}${ev.resultadoPct}% para ela` : ''})`);
          continue;
        }
        // 29/11 (pedido da Kerah): moeda nova de carteira seguida fica "seguida" (só no Radar de carteiras, sem gastar a
        // análise do Faro). Ela pede a análise pelo botão Analisar. Moeda que o Faro já conhecia segue como estava
        if (!t) t = tokens[b.mint] = { mint: b.mint, firstSeen: now, status: cfg.seguir?.analisarSozinho ? 'nova' : 'seguida', source: `carteira seguida (${apelido})`, veioSeguida: true };
        t.seguida = { apelido, carteira: w.endereco, at: b.at || now, sol: -b.sol, sig: b.sig };
        const ev = evento(t, w, apelido, b, 'compra'); if (!ev) continue;
        seguidasNovas.push({ mint: b.mint, apelido, sol: -b.sol, sig: b.sig, tipo, ev });
        log(`CARTEIRA SEGUIDA: ${apelido} comprou ${t.symbol || b.mint.slice(0, 6)} (${(-b.sol).toFixed(3)} SOL)`);
      }
    } catch (e) { log(`Carteira seguida ${apelido}: não consegui ler agora (${e.message})`); }
  }
  state.seguirLog = state.seguirLog.slice(0, cfg.seguir?.eventosMax || 300);
  // 29/11: botão Analisar do painel. A moeda sai de "seguida" e passa pela análise de segurança normal nesta rodada
  const pedidosAnalise = api.lerAnalisar ? await api.lerAnalisar().catch(() => ({})) : {};
  for (const [mint, p] of Object.entries(pedidosAnalise)) {
    if (now - (p.at || 0) > 48 * 3600000) continue;
    let t = tokens[mint];
    if (!t) t = tokens[mint] = { mint, firstSeen: now, status: 'seguida', source: 'pedida no painel' };
    if (t.analisePedida >= p.at) continue;
    t.analisePedida = p.at;
    if (t.status === 'seguida') { t.status = 'nova'; log(`ANÁLISE PEDIDA: ${t.symbol || p.simbolo || mint.slice(0, 6)} vai para a análise de segurança`); }
    // 29/11 (Joe): moeda que você já comprou: a análise de segurança roda na vigilância. Força a checagem nesta rodada
    else if (t.held || t.status === 'carteira') { t._rugAt = 0; log(`ANÁLISE PEDIDA: ${t.symbol || p.simbolo || mint.slice(0, 6)} (na sua carteira) - checagem de segurança nesta rodada`); }
  }
  // Rankings da Jupiter: guarda em quais listas a moeda apareceu e a nota orgânica (0 a 100). Só registra, não muda a nota do Faro
  for (const [mint, j] of candidates.jupiter || []) {
    const t = tokens[mint]; if (!t) continue;
    const prev = t.jup || {};
    t.jup = { organic: j.organic, organicLabel: j.organicLabel, holders: j.holders, verificada: j.verificada, at: now,
      listas: [...new Set([...(prev.listas || []), ...j.listas])], primeiraVez: prev.primeiraVez || now,
      organicMax: Math.max(prev.organicMax ?? 0, j.organic ?? 0) };
  }

  T('descoberta');
  // 2. Sua carteira (só o endereço PÚBLICO, ninguém consegue mexer nela com isso)
  const wallet = (cfg.carteira?.enderecoPublico || '').trim();
  if (wallet && api.getWalletHoldings) {
    try {
      const held = await api.getWalletHoldings(wallet);
      const heldSet = new Set(held.map((h) => h.mint));
      // 30/11 (PUMPCAT): eram só as 40 primeiras que o RPC devolvia. Com 59 moedas na carteira, a PUMPCAT comprada às 16:45
      // nunca virou "sua": a vigia via "nova na carteira" todo minuto e o painel a punha nas Encerradas
      for (const h of held) {
        let t = tokens[h.mint];
        if (!t) t = tokens[h.mint] = { mint: h.mint, firstSeen: now, status: 'carteira', source: 'sua carteira' };
        if (!t.held) t.heldSince = now;
        if (t.status === 'nova' || t.status === 'aguardando' || t.status === 'seguida') t.status = 'carteira';
        t.held = true;
        t.heldAmount = h.amount;
        t.decimals = h.decimals;
      }
      for (const t of Object.values(tokens)) if (t.held && !heldSet.has(t.mint)) {
        t.held = false; t.soldAt = now;
        // Vendida à mão (não foi o robô nos últimos 15 min): também fica vigiada para reentrada
        const robo = [t.watchSell, t.autoSell, t.takeProfit].some((x) => x?.ok && now - x.at < 15 * 60000);
        if (!robo && t.position?.buys) t.reentry = { at: now, kind: 'manual', exitPx: t.priceUsd || null };
      }
      log(`Carteira: ${held.length} moedas encontradas`);
      // Compras e vendas (para calcular preço médio e resultado)
      // v3: custo = valor da troca em si, igual à Phantom (sem taxas de rede e de criação de conta) -> relê o histórico uma vez
      // v4: ignora poeira de outra moeda deixada pela rota da Jupiter (17/11: compras da Minnie não eram registradas)
      state.wallet = state.wallet && state.wallet.address === wallet && state.wallet.v === 4 ? state.wallet : { address: wallet, ops: [], lastSig: null, v: 4 };
      if (api.getSolBalance) { try { state.wallet.solBalance = await api.getSolBalance(wallet); } catch {} }
      if (api.getWalletOps) {
        try {
          const r = await api.getWalletOps(wallet, state.wallet.lastSig);
          let solUsdNow = null;
          if (r.ops.length && api.getSolUsd) { try { solUsdNow = await api.getSolUsd(); } catch {} }
          // Provisório: preço do SOL de agora. O valor exato do minuto da transação é buscado logo abaixo.
          for (const o of r.ops) if (solUsdNow && !o.solUsd && now - o.at < 6 * 3600000) o.solUsd = solUsdNow;
          const seenSig = new Set(state.wallet.ops.map((o) => o.sig + o.mint));
          state.wallet.ops = [...state.wallet.ops, ...r.ops.filter((o) => !seenSig.has(o.sig + o.mint))].slice(-1500);
          // Dinheiro de venda que chegou depois, noutra transação (venda pela Phantom por outra rota)
          if (!state.wallet.insScan && api.getWalletIncoming) { try { r.ins = [...(r.ins || []), ...(await api.getWalletIncoming(wallet, 60))]; state.wallet.insScan = true; } catch {} }
          const seenIn = new Set((state.wallet.ins || []).map((x) => x.sig));
          state.wallet.ins = [...(state.wallet.ins || []), ...(r.ins || []).filter((x) => !seenIn.has(x.sig) && (seenIn.add(x.sig), true))].filter((x) => now - x.at < 7 * 86400000).slice(-300);
          if (api.linkDelayedProceeds) { const n = api.linkDelayedProceeds(state.wallet.ops, state.wallet.ins); if (n) log(`Carteira: ${n} venda(s) com o dinheiro chegando depois, ligadas`); }
          state.wallet.lastSig = r.lastSig;
          // 29/11: uma vez só, relê as operações dos últimos 3 dias com a regra nova do valor da troca (a taxa paga em
          // SOL embrulhado na curva da pump.fun virava o valor da compra). Corrige entrada, resultado e meta
          if (!state.wallet.fixTaxa29 && api.reparseOps) {
            try {
              const alvo = [...new Set(state.wallet.ops.filter((o) => !o.est && o.sig && now - (o.at || 0) < 3 * 86400000).map((o) => o.sig))].slice(-80);
              const novas = await api.reparseOps(wallet, alvo);
              let mud = 0;
              for (const n of novas) {
                const o = state.wallet.ops.find((x) => x.sig === n.sig && x.mint === n.mint);
                // Só o caso do erro: o valor guardado era uma fração (a taxa) do valor real. Venda ligada a CASH e em dólar não mexe
                if (o && !o.linkSig && !n.stable && Math.sign(o.sol) === Math.sign(n.sol) && Math.abs(o.sol || 0) < Math.abs(n.sol) * 0.5) { log(`Carteira: valor corrigido em ${n.mint.slice(0, 6)} (${o.sol.toFixed(6)} → ${n.sol.toFixed(6)} SOL)`); o.sol = n.sol; mud++; }
              }
              state.wallet.fixTaxa29 = now;
              log(`Carteira: ${alvo.length} operações relidas, ${mud} corrigidas`);
            } catch (e) { log(`Carteira: não consegui reler as operações agora (${e.message})`); }
          }
          // 22/12 (pedido da Kerah): recupera a venda que não foi lida das moedas que já saíram da carteira (no máximo 3 moedas
          // por rodada, 4 tentativas por moeda com 1 h entre elas). Só completa o histórico: não compra nem vende nada
          if (api.acharOpsPerdidas) {
            try {
              const porMoeda = {}, falta = (state.wallet.semVenda = state.wallet.semVenda || {});
              for (const o of state.wallet.ops) (porMoeda[o.mint] = porMoeda[o.mint] || []).push(o);
              const saldo = (ops) => ops.reduce((a, o) => a + (o.tokens || 0), 0), sobra = (ops) => saldo(ops) > ops.reduce((a, o) => a + Math.max(0, o.tokens || 0), 0) * 0.01;
              for (const m of Object.keys(falta)) if (!porMoeda[m] || !sobra(porMoeda[m])) delete falta[m];
              const fila = Object.entries(porMoeda).filter(([m, ops]) => !heldSet.has(m) && sobra(ops) && ops.some((o) => o.tokens > 0 && o.sig) && now - Math.max(...ops.map((o) => o.at || 0)) > 30 * 60000
                && !((falta[m]?.n || 0) >= 4) && !(now - (falta[m]?.at || 0) < 3600000))
                .sort((a, b) => Math.max(...b[1].map((o) => o.at || 0)) - Math.max(...a[1].map((o) => o.at || 0)));
              for (const [m, ops] of fila.slice(0, 3)) {
                const nome = tokens[m]?.symbol || m.slice(0, 6), compra = [...ops].filter((o) => o.tokens > 0 && o.sig).sort((a, b) => b.at - a.at)[0];
                let r; try { r = await api.acharOpsPerdidas(wallet, m, compra.sig, new Set(ops.map((o) => o.sig))); } catch (e) { r = { ops: [], motivo: e.message }; }
                const novas = (r.ops || []).filter((o) => !ops.some((x) => x.sig === o.sig));
                if (r.ins?.length && api.linkDelayedProceeds) api.linkDelayedProceeds([...state.wallet.ops.filter((o) => o.mint !== m && o.linkSig), ...ops, ...novas], r.ins);
                const muda = novas.find((o) => o.tokens < 0 && !(o.sol > 0.0005) && !o.stable && !o.queimada);
                if (novas.length && !muda && !sobra([...ops, ...novas])) {
                  for (const o of novas) if (!o.solUsd && compra.solUsd) o.solUsd = compra.solUsd; // provisório: o preço do minuto vem logo abaixo
                  state.wallet.ops = [...state.wallet.ops, ...novas].sort((a, b) => a.at - b.at).slice(-1500);
                  delete falta[m];
                  log(`VENDA RECUPERADA: ${nome} (${m.slice(0, 6)}): ${novas.map((o) => (o.queimada ? 'queimada' : `${o.tokens < 0 ? 'venda' : 'compra'} de ${o.stable ? `US$ ${Math.abs(o.stable).toFixed(2)}` : `${Math.abs(o.sol).toFixed(4)} SOL`}`)).join(', ')}`);
                } else {
                  falta[m] = { n: (falta[m]?.n || 0) + 1, at: now, motivo: r.motivo || (muda ? 'venda achada, mas sem o valor recebido' : novas.length ? 'ainda falta parte da venda' : 'nenhuma venda nova na conta') };
                  log(`Venda não lida de ${nome} (${m.slice(0, 6)}): ${falta[m].motivo} (tentativa ${falta[m].n} de 4)`);
                }
              }
            } catch (e) { log(`Carteira: não consegui procurar vendas não lidas agora (${e.message})`); }
          }
          state.wallet.updatedAt = now;
          if (r.ops.length) log(`Carteira: ${r.ops.length} compras/vendas novas lidas${r.pending ? ` (${r.pending} na fila)` : ''}`);
        } catch (e) { log(`Não consegui ler as transações da carteira: ${e.message}`, true); }
      }
      // Valores exatos: preço do SOL no minuto de cada transação; compras em USDC; moedas recebidas/enviadas
      // (transferência ou ordem limite executada) valem pelo preço de mercado daquele minuto.
      if (api.getPriceAt) {
        let calls = 0;
        const lookup = async (pool, at) => {
          if (calls >= MAX_PRICE_LOOKUPS) return undefined;
          calls++; // 30/11: o espaçamento do GeckoTerminal fica no getJson
          try { return await api.getPriceAt(pool, at); } catch { return undefined; }
        };
        for (const o of [...state.wallet.ops].reverse()) {
          if (calls >= MAX_PRICE_LOOKUPS) break;
          if (!o.px) {
            const v = await lookup(api.SOL_POOL, o.at);
            if (v === undefined) break;
            if (v) { o.solUsd = v; o.px = 1; } else if ((o.tries = (o.tries || 0) + 1) >= 5) o.px = 1;
            if (o.px && o.stable && o.solUsd) { o.sol += o.stable / o.solUsd; delete o.stable; }
          }
          if (o.px && !o.k && o.solUsd) {
            const moved = (o.tokens > 0 && o.sol > -0.00005) || (o.tokens < 0 && o.sol < 0.00005);
            if (!moved) { o.k = 1; continue; }
            const pool = tokens[o.mint]?.pairAddress;
            if (!pool) continue; // ainda sem par conhecido: tenta na próxima rodada
            const p = await lookup(pool, o.at);
            if (p === undefined) break;
            if (p) { o.sol = (-o.tokens * p) / o.solUsd; o.est = 1; o.k = 1; } else if ((o.tries = (o.tries || 0) + 1) >= 5) o.k = 1;
          }
        }
      }
      // 25/11 (Zolana): valor estimado de moeda enviada/recebida fora de qualquer proporção com o preço de compra
      // (par que não é contra SOL/dólar dá preço absurdo) não vale: enviada sem preço confiável conta como zero
      const precoCompra = {};
      for (const o of state.wallet.ops) if (!o.est && o.tokens > 0 && o.sol < 0 && o.solUsd) { const c = (precoCompra[o.mint] = precoCompra[o.mint] || { usd: 0, tok: 0 }); c.usd += -o.sol * o.solUsd; c.tok += o.tokens; }
      for (const o of state.wallet.ops) {
        if (!o.est || o.estFora || !o.solUsd || !o.tokens) continue;
        const c = precoCompra[o.mint]; if (!c?.tok) continue;
        const pc = c.usd / c.tok, pe = Math.abs(o.sol * o.solUsd / o.tokens);
        if (pe > pc * 1000 || pe < pc / 10000) { log(`Carteira: valor estimado absurdo numa transferência de ${tokens[o.mint]?.symbol || o.mint.slice(0, 6)} (${o.sol.toFixed(4)} SOL), conta como zero`); o.sol = 0; o.estFora = 1; }
      }
    } catch (e) {
      log(`Não consegui ler a carteira: ${e.message}`, true);
    }
  }

  const simOpen = new Set([...(state.sim?.open || []), ...(state.simAgr?.open || []), ...(state.simLouco?.open || []), ...(state.simSeg?.open || []), ...(state.simGrupo?.open || [])].map((o) => o.mint));
  const REENTRY_MS = (cfg.compra?.reentradaHoras ?? 3) * 3600000;
  const reentryOpen = (t) => !!(t.reentry && !t.held && now - t.reentry.at < REENTRY_MS);
  const curveOn = (t) => !!(t.curva?.ok && now - t.curva.at < 3600000);
  // Favoritas (até 24h depois de enviadas ao robô): vigiadas mesmo fora do Radar; golpe confirmado tira da lista
  const FAV_MS = 24 * 3600000;
  const favSet = new Set(state.favs && now - (state.favs.at || 0) < FAV_MS ? (state.favs.mints || []).filter((m) => !(state.favsOut || []).includes(m)) : []);
  for (const m of favSet) if (!tokens[m]) tokens[m] = { mint: m, firstSeen: now, status: 'aguardando', source: 'favorita' };
  for (const t of Object.values(tokens)) { if (favSet.has(t.mint)) t.favorita = true; else delete t.favorita; }
  // 30/11 (pedido da Kerah): "Acompanhando" no painel. Mesmo cuidado da favorita (preço, velas, sinal de Fibonacci), sem avisos
  // 10/12: compra do dev no lançamento, da aba Recém-lançadas (só no laboratório, que tem a aba). mint -> { sol, pct }
  const NASC_DEV = new Map(), NASC_INFO = new Map();
  try { const { readFile: rfN } = await import('node:fs/promises');
    const jn = JSON.parse(await rfN((process.env.FARO_PUSH_DIR || '/var/lib/faro') + '/nascimentos.json', 'utf8'));
    for (const m of jn.moedas || []) { NASC_INFO.set(m.mint, m); if (m.compraSol > 0 && m.mcapSol > 0) NASC_DEV.set(m.mint, { sol: m.compraSol, pct: (m.compraSol / m.mcapSol) * 100 }); }
  } catch { /* sem a aba: segue sem essa regra */ }
  for (const t of Object.values(tokens)) if (!NASC_DEV.has(t.mint) && t.devLanc) NASC_DEV.set(t.mint, t.devLanc);
  // 11/12 (pedido da Kerah, casos Jack e cryptoshekel): RETRATO DO RAIO-X de cada moeda do Radar (e da carteira dela) a
  // cada raio-x/rechecagem, para comparar depois as que deram golpe com as que subiram de verdade e achar o padrão
  // ANTES da queda. Guarda por moeda: preço do 1º retrato, máxima e mínima depois, e até 40 retratos
  const rxHist = (state.rxHist = state.rxHist || {});
  const retratoRx = (t, d, onde) => {
    try {
      const h = (rxHist[t.mint] = rxHist[t.mint] || { symbol: t.symbol, primeiro: now, px0: t.priceUsd || null, max: t.priceUsd || null, min: t.priceUsd || null, snaps: [] });
      const r1 = (x) => Math.round((x || 0) * 100) / 100;
      const don = [...(d.donos20 || d.donos || [])].sort((a, b) => b.pct - a.pct).slice(0, 20);
      h.symbol = t.symbol || h.symbol; h.status = t.status; h.held = !!t.held;
      h.snaps.push({ at: now, onde, px: t.priceUsd ?? null, mcap: t.mcapUsd ?? null, liq: t.liquidityUsd ?? null, idadeMin: t.ageMin ?? null, holders: d.holders ?? t.rug?.totalHolders ?? null,
        fatias: don.map((x) => r1(x.pct)), novasH24: don.filter((x) => x.idadeH != null && x.idadeH < 24).length, robo: don.filter((x) => x.ativa).length,
        redes: (d.redes || []).map((x) => [x.n, r1(x.pct)]), insiders: r1(d.insidersPct), comum: (d.comum || []).map((x) => [x.n, r1(x.pct)]),
        devPassou: d.devPassou ? [d.devPassou.carteiras, r1(d.devPassou.pct)] : null, nota: d.nota ?? t.raiox?.nota ?? null, rede: d.rede || t.raiox?.rede || null, vendido: r1(t.raiox?.vendidoPct) });
      if (h.snaps.length > 40) h.snaps.splice(1, h.snaps.length - 40); // mantém o 1º e os mais recentes
    } catch { /* retrato é só para estudo: nunca atrapalha a rodada */ }
  };
  const acompSet = new Set(api.lerAcomp ? (await api.lerAcomp().catch(() => ({ mints: [] }))).mints : []);
  for (const m of acompSet) if (!tokens[m]) {
    // 11/12: recém-lançada que vem da aba Novas já entra com nome, foto e market cap da pump.fun (sem esperar o DexScreener)
    const n = NASC_INFO.get(m);
    tokens[m] = { mint: m, firstSeen: now, status: 'aguardando', source: 'acompanhando', ...(n ? { symbol: n.symbol || undefined, name: n.name || undefined, icon: n.img || undefined, mcapUsd: n.mcap || undefined, priceUsd: n.mcap ? n.mcap / 1e9 : undefined, naCurva: true } : {}) };
  }
  for (const t of Object.values(tokens)) { if (acompSet.has(t.mint)) t.acompanhada = true; else delete t.acompanhada; }
  // 10/12 (pedido da Kerah): moeda que ela manda para o Acompanhando entra na fila da análise de segurança (como o botão
  // Analisar). Ela quer achar padrão nas quedas e nas voltas; a análise guarda nota, raio-x e checagens para comparar
  for (const t of Object.values(tokens)) {
    if (!t.acompanhada || t.acompAnalise) continue;
    t.acompAnalise = now;
    if (['seguida', 'nasc'].includes(t.status) || !t.status) { t.status = 'nova'; log(`ANÁLISE PEDIDA: ${t.symbol || t.mint.slice(0, 6)} (Acompanhando) vai para a análise de segurança`); }
    else if (t.held || t.status === 'carteira' || t.status === 'reprovada') { t._rugAt = 0; log(`ANÁLISE PEDIDA: ${t.symbol || t.mint.slice(0, 6)} (Acompanhando) - checagem de segurança nesta rodada`); }
  }
  // 21/11: moedas que a Kerah reprovou à mão no painel (lista no servidor). Saem do Radar e não voltam a ser avaliadas;
  // "Desfazer" no painel tira da lista e a moeda volta para a análise na rodada seguinte. Moeda na carteira não é mexida
  const manuais = api.lerReprovadas ? await api.lerReprovadas().catch(() => ({})) : {};
  for (const t of Object.values(tokens)) {
    const r = manuais[t.mint];
    if (r && !t.held) {
      if (!t.reprovadaManual) { log(`REPROVADA POR VOCÊ: ${t.symbol || t.mint.slice(0, 6)} saiu do Radar`); t.rejectedAt = now; }
      t.reprovadaManual = r.at; t.status = 'reprovada'; t.reasons = ['Reprovada por você no painel']; delete t.favorita; delete t.sinal; delete t.sinalAgr;
    } else if (t.reprovadaManual && !r) { delete t.reprovadaManual; t.status = 'aguardando'; t.reasons = ['Reprovação desfeita: volta para a análise']; }
  }
  // 19/12 (pedido da Kerah): LISTA NEGRA DE DEVS (scanner/bloqueio.mjs). Portão depois de todas as entradas (fontes
  // normais, carteiras seguidas, Do seu jeito, favoritas, Acompanhando, análises pedidas) e antes de qualquer análise,
  // aviso ou compra. Dev bloqueado ou carteira bloqueada entre os donos: a moeda sai do Faro. Sem creator conhecido: fica
  // de fora (state.esperaCreator) até descobrir. Exceções: moeda na carteira dela e moeda que ela mesma colou/pediu
  // (favorita, Acompanhando, Analisar) continuam aparecendo, marcadas como Bloqueada, sem análise, aviso nem compra
  const BLq = await import('./bloqueio.mjs');
  await BLq.lerBloqueio().catch(() => null);
  const donosBloq = api.getTokenAccounts ? await BLq.mintsDosDonos({ ler: api.getTokenAccounts }).catch(() => null) : null;
  const daKerah = (t) => !!(t.held || t.status === 'carteira' || t.favorita || t.acompanhada || t.analisePedida || t.source === 'pedida no painel');
  const funilDe = (t) => (t.held || t.status === 'carteira' ? 'Sua carteira' : daKerah(t) ? 'Painel (colada por você)' : t.status === 'aprovada' ? 'Radar (aprovada)'
    : t.source === 'Do seu jeito' ? 'Do seu jeito' : t.status === 'seguida' || t.veioSeguida ? 'Radar de carteiras' : 'Radar (entrada)');
  const envA = (t) => (t.envolvido ? [{ id: 'dono-envolvido', level: 'warn', msg: `Um dos donos já participou de golpe antigo${/([\d.]+)%\)/.exec(t.envolvido) ? ` (tem ${/([\d.]+)%\)/.exec(t.envolvido)[1].replace('.', ',')}%)` : ''}. O robô não compra sozinho` }] : []);
  const holdersDe = (t) => [...(t.donosRef?.donos || []), ...(Array.isArray(t.rug?.holders) ? t.rug.holders : [])];
  const soEnv = (m) => /^Envolvido em moeda/.test(m || ''); // 02/01 06:50: na moeda que ela já tem, dono de golpe antigo é só alerta
  const marcarBloqueada = async (t, motivo, funil) => {
    const c = t.rug?.creator || t.criador || null;
    if (daKerah(t)) {
      if (!t.bloqueado) await BLq.registrarBloqueio({ mint: t.mint, symbol: t.symbol || null, creator: c, funil, motivo }, log);
      t.bloqueado = { motivo, creator: c, at: t.bloqueado?.at || now };
      if (!t.held && t.status !== 'carteira') { if (t.status !== 'reprovada') t.rejectedAt = now; t.status = 'reprovada'; t.reasons = [`Bloqueada: ${motivo}`]; delete t.sinal; delete t.sinalAgr; delete t.favorita; }
      return false;
    }
    await BLq.registrarBloqueio({ mint: t.mint, symbol: t.symbol || null, creator: c, funil, motivo }, log);
    state.bloqueadas[t.mint] = now; delete tokens[t.mint];
    return true;
  };
  {
    const BC = cfg.bloqueio || {};
    const fila = Object.values(tokens).filter((t) => !(t.rug?.creator || t.criador)).sort((a, b) => daKerah(b) - daKerah(a) || (b.firstSeen || 0) - (a.firstSeen || 0));
    const maxPump = BC.pumpPorRodada ?? 150, maxChain = BC.blockchainPorRodada ?? 25;
    // 22/12: primeiro o que as Recém-lançadas já sabem; depois a pump.fun (várias por vez) e a blockchain/RugCheck (também
    // várias por vez, começando pelas menos tentadas). Antes eram 25 na blockchain, uma por uma, sempre as mais novas
    if (!api.criadorDe) { await BLq.lerCriadores(); for (const t of fila) { const c = BLq.creatorLembrado(t.mint); if (c) t.criador = c; } }
    const lerDev = (t, op) => (api.criadorDe ? api.criadorDe(t.mint, op) : BLq.resolverCreator(t.mint, op)).catch(() => null);
    const pump = fila.filter((t) => !t.criador).slice(0, maxPump);
    for (let i = 0; i < pump.length; i += 8) await Promise.all(pump.slice(i, i + 8).map(async (t) => { const c = await lerDev(t, { blockchain: false }); if (c) t.criador = c; }));
    const falta = pump.filter((t) => !t.criador).sort((x, y) => daKerah(y) - daKerah(x) || (x.devTent || 0) - (y.devTent || 0)).slice(0, maxChain), fimDev = Date.now() + 25000;
    for (let i = 0; i < falta.length && Date.now() < fimDev; i += 5) await Promise.all(falta.slice(i, i + 5).map(async (t) => { t.devTent = (t.devTent || 0) + 1; const c = await lerDev(t, api.criadorDe ? undefined : { pump: false }); if (c) { t.criador = c; delete t.devTent; } }));
    { const r = BLq.resumoCreators(); if (r) log(`Leitura do dev na rodada: ${r}`); }
    let esperando = 0, expiradas = 0;
    for (const t of Object.values(tokens)) {
      if (state.mortas?.[t.mint] && !daKerah(t)) { delete tokens[t.mint]; continue; } // nasceu e morreu: não volta
      const c = t.rug?.creator || t.criador || null;
      if (c) BLq.lembrarCreator(t.mint, c);
      const mot = BLq.motivoBloqueio({ mint: t.mint, creator: c, holders: holdersDe(t), donosMints: donosBloq, devLanc: NASC_DEV.get(t.mint) || t.devLanc || null }) || (t.criador && t.criador !== c ? BLq.motivoBloqueio({ creator: t.criador }) : null);
      if (mot && !(t.held && soEnv(mot))) { await marcarBloqueada(t, mot, funilDe(t)); continue; }
      { const env = BLq.envolvidoEntre(holdersDe(t)) || await BLq.alertaEnvolvido(t.mint); if (env) { if (!t.envolvido) await BLq.registrarEnvolvido({ mint: t.mint, symbol: t.symbol || null, motivo: env }, log); t.envolvido = env; if (!t.held && BLq.ESCONDE_ENV) { await marcarBloqueada(t, env, funilDe(t)); continue; } } } // 02/01 06:50: some do Faro; só a da carteira dela fica, com o alerta
      if (t.bloqueado) { delete t.bloqueado; if (t.status === 'reprovada' && /^Bloqueada:/.test(t.reasons?.[0] || '')) { t.status = 'aguardando'; t.reasons = ['Saiu da lista negra de devs: volta para a análise']; } }
      if ((c && !BLq.donoPendente(t.mint)) || daKerah(t)) { delete t.esperaDesde; continue; }
      delete tokens[t.mint];
      t.esperaDesde ||= now;
      if (now - t.esperaDesde > (BC.esperaMaxHoras ?? 2) * 3600000) { expiradas++; continue; }
      state.esperaCreator[t.mint] = t; esperando++;
    }
    // 24/12 (Kerah: "aparece no Compraram agora, mas a listagem fica vazia"): o painel esconde moeda de dev sem leitura (pedido
    // dela de 19/12), e moeda que só veio das seguidas não passa pelo RugCheck: ficava sem leitura para sempre, e escondida.
    // Lê a fatia do dev na blockchain, só nas que podem aparecer no painel, e relê a cada 10 min
    if (api.getFatiaDev) {
      const jan = (cfg.seguir?.painelMinutos ?? 15) * 60000, ult = (t) => Math.max(0, ...(t.seguidaEv || []).map((x) => x.at || 0));
      const ler = Object.values(tokens).filter((t) => t.status === 'seguida' && now - ult(t) <= jan && (t.rug?.creator || t.criador) && !(now - (t.devLido?.at || 0) < 10 * 60000))
        .sort((a, b) => (a.devLido ? 1 : 0) - (b.devLido ? 1 : 0) || ult(b) - ult(a)).slice(0, cfg.seguir?.lerDevPorRodada ?? 12);
      let ok = 0;
      for (let i = 0; i < ler.length; i += 4) await Promise.all(ler.slice(i, i + 4).map(async (t) => { const p = await api.getFatiaDev(t.rug?.creator || t.criador, t.mint).catch(() => null); if (p != null) { t.devLido = { pct: p, at: now }; ok++; } }));
      if (ler.length) log(`Dev das moedas das seguidas: ${ok} de ${ler.length} lidos`);
    }
    for (const [m, at] of Object.entries(state.bloqueadas)) if (now - at > 7 * 86400000) delete state.bloqueadas[m];
    state.seguirLog = (state.seguirLog || []).filter((x) => !state.bloqueadas[x.mint]);
    if (esperando || expiradas) log(`Lista negra de devs: ${esperando} moedas esperando o creator (fora do painel)${expiradas ? `, ${expiradas} desistidas depois de ${BC.esperaMaxHoras ?? 2} h sem creator` : ''}`);
  }
  // 29/11: moeda de carteira seguida em análise ("nova"/"aguardando", ex.: pedida pelo botão Analisar) segue o caminho
  // normal da análise. Antes ela caía na vigilância e nunca era analisada (ficava "nova" para sempre)
  const monitored = (t) => t.favorita || t.acompanhada || t.held || (t.seguida && now - (t.seguida.at || 0) < (t.status === 'seguida' ? (cfg.seguir?.vigiarSeguidaMin ?? 60) * 60000 : 6 * 3600000) && t.status !== 'nova' && t.status !== 'aguardando') || simOpen.has(t.mint) || t.status === 'carteira' || reentryOpen(t) || curveOn(t) || (t.status === 'aprovada' && now - (t.approvedAt || now) < trackMs);
  // 30/11 (verificação geral): eram ~1.300 moedas "em análise" consultadas no DexScreener a TODA rodada (uns 45 pedidos).
  // A que está em análise há mais de 2 h é olhada a cada 6 min; há mais de 12 h, a cada 20 min. Se ela voltar a aparecer
  // numa fonte (em alta, boosts...) nesta rodada, é olhada na hora. Radar, carteira e as que você pediu: toda rodada
  const vistaAgora = new Set(candidates.map((c) => c.mint)); try { const DP = await import('./despertar.mjs'); for (const [m, sy] of DP.pedidas(now)) { vistaAgora.add(m); if (!tokens[m] && !state.mortas?.[m]) tokens[m] = { mint: m, firstSeen: now, status: 'aguardando', source: 'Acordou', ...(sy ? { symbol: sy } : {}) }; } DP.gravarFonte(tokens, now); } catch (e) { log(`Despertar: ${e.message}`); } // 01/01 21:25: moeda parada que acordou é analisada já
  // espalha as moedas pelo tempo (cada uma com o seu atraso fixo, pelo endereço): sem isso, todas venciam juntas na mesma
  // rodada (uma rodada levou 38 s só de mercado)
  const sorteio = (m) => { let h = 0; for (let i = 0; i < m.length; i++) h = (h * 31 + m.charCodeAt(i)) >>> 0; return (h % 1000) / 1000; };
  const espera = (t) => { const idade = now - (t.firstSeen || now); const base = idade > 12 * 3600000 ? 20 * 60000 : idade > 2 * 3600000 ? 6 * 60000 : 0; return base ? base * (0.6 + 0.8 * sorteio(t.mint)) : 0; };
  const active = Object.values(tokens).filter((t) => (!t.reprovadaManual || t.held || simOpen.has(t.mint)) && (!t.bloqueado || t.held || t.status === 'carteira') && (monitored(t) || ((t.status === 'nova' || t.status === 'aguardando') && (!busca.pausada || t.analisePedida > (t.analiseAvisada || 0))
    && (t.analisePedida > (t.analiseAvisada || 0) || vistaAgora.has(t.mint) || now - (t.lastChecked || 0) >= espera(t)))));

  try { const AF = await import('./analise-fonte.mjs'); AF.gravar(AF.escolher(tokens, now, { jupiter: cfg.busca?.jupiter?.compraReal === true }), now); } catch (e) { log(`Análise para o perfil Kerah: ${e.message}`); }
  try { (await import('./ranking.mjs')).gravarFonte(tokens, now); } catch (e) { log(`Ranking: ${e.message}`); } // 31/12 18:48: aba Ranking
  T('carteira e seguidas');
  // 3. Dados de mercado de todas de uma vez
  const market = await api.getMarketData(active.map((t) => t.mint), log);

  T('mercado');
  // 4. Filtro rápido, vigilância de mercado e filas do RugCheck
  const rugQueue = [];
  const curveQueue = [];
  const recheckQueue = [];
  const redesAvisos = []; // 04/12: redes sociais novas (avisos mandados depois do mercado)
  const marketNow = new Map();
  let lpFlips = 0;
  let nLiq = 0;
  for (const t of active) {
    let m = summarizeMarket(market.get(t.mint), now);
    t.lastChecked = now;
    if (m && t.entryLiquidityUsd > 0 && m.liquidityUsd < t.entryLiquidityUsd * 0.2 && !t.liqBan) { // 31/12: par errado do DexScreener não pode virar "liquidez sumiu" e ban
      const c = nLiq < 12 ? (nLiq++, await conferirLiquidez(t, m, api.paresDaMoeda || (async () => null), now)) : { m, sumiu: false }; m = c.m; t.liqConf = c.sumiu ? now : null;
      if (c.corrigida) log(`Liquidez conferida: ${m.symbol} tem US$ ${Math.round(m.liquidityUsd)} (o DexScreener tinha mandado um par vazio)`);
    }
    if (!m) {
      if (!monitored(t)) { t.status = 'aguardando'; t.reasons = ['Ainda sem par de negociação no DexScreener']; }
      // 11/12 (Kerah): moeda recém-lançada mandada para o Acompanhando ficava "Esperando o robô" para sempre: o DexScreener
      // ainda não tinha o par dela. Enquanto isso, usa o que a aba Recém-lançadas já sabe (nome, foto, market cap da pump.fun)
      else { const n = NASC_INFO.get(t.mint);
        if (n) { if (!t.symbol && n.symbol) t.symbol = n.symbol; if (!t.name && n.name) t.name = n.name; if (!t.icon && n.img) t.icon = n.img;
          if (n.mcap > 0) { t.mcapUsd = n.mcap; t.fdvUsd = n.mcap; t.priceUsd = n.mcap / 1e9; t.naCurva = true; t.periods = t.periods || { m5: { buys: n.buys5 || 0, sells: n.sells5 || 0 } }; }
          t.reasons = ['Recém-lançada: o DexScreener ainda não tem o par (dados da pump.fun até ele aparecer)']; } }
      continue;
    }
    marketNow.set(t.mint, m);
    Object.assign(t, {
      symbol: m.symbol, name: m.name, priceUsd: m.priceUsd, liquidityUsd: m.liquidityUsd, mcapUsd: m.mcapUsd,
      ageMin: m.ageMin, pairCreatedAt: m.pairCreatedAt, volumeH1: m.volumeH1, volumeH24: m.volumeH24,
      buyRatioH1: m.buyRatioH1, priceChangeH1: m.priceChangeH1, priceChangeH24: m.priceChangeH24,
      pairUrl: m.pairUrl, pairAddress: m.pairAddress, dexId: m.dexId, icon: t.icon || m.icon,
      naCurva: m.naCurva || undefined, priceNative: m.priceNative, fdvUsd: m.fdvUsd, periods: m.periods, quoteSymbol: m.quoteSymbol, boosts: m.boosts,
      links: t.links && t.links.length ? t.links : m.socials,
    });
    // 04/12 (pedido da Kerah): redes sociais que aparecem depois. A moeda costuma ganhar site, X e Discord com o tempo.
    // Os links passam a acompanhar o DexScreener e cada rede nova vira registro (state.redesLog), linha no log e aviso no
    // celular quando a moeda está no Radar, na carteira, nas favoritas ou em Acompanhando
    {
      const novo = redesDe(m.socials), velho = t.redes;
      if (novo.tipos.length && (m.socials || []).length > (t.links || []).length) t.links = m.socials;
      if (velho) {
        const ganhou = novo.tipos.filter((k) => !velho.tipos.includes(k)), virouFun = novo.siteFun && !velho.siteFun;
        if ((ganhou.length || virouFun) && now - (t.firstSeen || now) >= 5 * 60000) {
          const txt = [...ganhou.map((k) => (k === 'Site' ? (novo.siteFun ? 'site .fun' : 'site') : k)), ...(virouFun && !ganhou.includes('Site') ? ['site .fun'] : [])].join(', ');
          t.redesNovas = [...(t.redesNovas || []), { tipos: ganhou, siteFun: novo.siteFun, at: now, px: m.priceUsd }].slice(-10);
          state.redesLog = [{ mint: t.mint, symbol: m.symbol, at: now, ganhou, total: novo.tipos, siteFun: novo.siteFun, px: m.priceUsd, liq: m.liquidityUsd, status: t.status, held: !!t.held }, ...(state.redesLog || [])].filter((x) => now - x.at < 7 * 86400000).slice(0, 300);
          log(`GANHOU REDE: ${m.symbol} (${txt}). Agora tem ${novo.tipos.length}: ${novo.tipos.join(', ')}`);
          // 19/12 01:23 (Kerah, WIBWOB 70% abaixo da máxima): moeda que caiu 70%+ do topo não gera aviso de rede social nova
          const caiuTopo = t.maxPriceUsd && m.priceUsd ? (1 - m.priceUsd / t.maxPriceUsd) * 100 : 0;
          if ((t.status === 'aprovada' || t.held || t.favorita || t.acompanhada) && (m.liquidityUsd || 0) >= 5000 && caiuTopo < (cfg.bloqueio?.redeAvisoQuedaMaxPct ?? 70)) redesAvisos.push({ t, txt, n: novo.tipos.length });
        }
      }
      t.redes = novo;
    }

    // 30/11 (pedido da Kerah): volume de robô (milhares de transações de centavos) reprova na hora e de vez,
    // inclusive quem já estava no Radar. Moeda que você tem só ganha o aviso (o robô não vende por isso)
    // 30/11: uma vez só, as reprovadas por "volume US$ 0" (falha de dado, não robô) voltam para a análise
    if (t.roboVol && /somando só \$0 \(/.test(t.roboVol.msg || '') && t.status === 'reprovada') { t.status = 'aguardando'; t.reasons = []; delete t.roboVol; delete t.rejectedAt; }
    const vr = volumeRobo(m, cfg);
    if (vr && !t.held && ['aprovada', 'aguardando', 'nova'].includes(t.status)) {
      t.status = 'reprovada'; t.rejectedAt = now; t.reasons = [vr]; t.roboVol = { at: now, msg: vr }; delete t.sinal; delete t.sinalAgr;
      log(`VOLUME DE ROBÔ: ${t.symbol} reprovada (${vr})`);
      continue;
    }
    if (monitored(t)) {
      track(t, m, now);
      if (t.held && state.wallet) {
        const myOps = state.wallet.ops.filter((o) => o.mint === t.mint);
        t.position = positionFrom(myOps, t.heldAmount || 0, m.priceNative, m.priceUsd, solRef());
        // Histórico de compras e vendas desta moeda (mais recentes primeiro)
        t.history = myOps.slice(-50).reverse().map((o) => ({ sig: o.sig, at: o.at, tokens: o.tokens, sol: o.sol, ...(o.est ? { est: 1 } : {}) }));
      }
      t.hist = [...(t.hist || []), [now, m.priceUsd]].slice(-288); // ~24h de pontos a cada 5 min
      if (t.status === 'seguida') continue; // 29/11: só preço e gráfico; sem RugCheck nem nota até ela pedir a análise
      t._mktAlerts = marketAlerts(t, m);
      // 10/12: rede de carteiras achada pelo raio-x vira Perigo (na carteira dela: aviso no celular; no Radar: sai)
      // 14/12: com raiox.rede.soAlerta, no Radar a rede vira alerta (amarelo) e a moeda continua; na carteira dela segue Perigo
      // 01/01/2027 13:51 (Kerah: "melhor não vender por ele e deixar os stops"): na carteira dela também é só Atenção com nota acima de 30. Com nota até 30 segue Perigo, e a vigia vende
      const redeAlerta = redeSoAtencao(t, cfg.raiox?.rede);
      const redeA = t.raiox?.rede ? [{ id: 'rede', level: redeAlerta ? 'warn' : 'danger', msg: redeAlerta ? `Rede de carteiras de um mesmo dono: ${t.raiox.rede}. ${t.held ? 'O robô não vende só por isso, seguem valendo os stops' : 'Só alerta: se entrar, valor pequeno e atenção para sair'}` : `Rede de carteiras de um mesmo dono: ${t.raiox.rede}` }] : [];
      // 10/12 (FOREST): dev comprou grande no lançamento (Recém-lançadas) e agora segura quase nada = vendeu ou espalhou
      const lanc = NASC_DEV.get(t.mint), devAgora = t.rug?.devPct ?? t.baseline?.devPct;
      if (lanc) t.devLanc = lanc;
      const devSaiuA = lanc && lanc.pct >= (cfg.filtros?.devLancGrandePct ?? 8) && devAgora != null && devAgora < 1
        ? [{ id: 'dev-saiu', level: 'danger', msg: `Dev comprou ${lanc.sol.toFixed(2)} SOL (≈${lanc.pct.toFixed(0)}% da moeda) no lançamento e agora segura ${devAgora.toFixed(1)}%: vendeu ou espalhou para outras carteiras dele` }] : [];
      t.safety = mergeSafety(t.safety, [...(t._rugAlerts || []), ...envA(t), ...t._mktAlerts, ...redeA, ...devSaiuA], now);
      // Nota atualizada toda rodada com o mercado de agora; perigo zera a nota
      if (t.rug) { t.score = t.safety.level === 'danger' ? 0 : scoreToken(m, t.rug); t.scoreParts = scoreParts(m, t.rug); }
      // Aprovada que virou perigo (rug, despejo...): sai do radar e vai para as reprovadas
      if (!t.held && t.status === 'aprovada' && t.safety.level === 'danger') {
        t.status = 'reprovada'; t.rejectedAt = now;
        t.reasons = [`Virou perigo depois da aprovação: ${t.safety.alerts.filter((a) => a.level === 'danger').map((a) => a.msg).join('; ')}`];
        log(`SAIU DO RADAR: ${t.symbol} (${t.reasons[0]})`);
        continue;
      }
      // Aprovada que levou um despejo (estrutura quebrada + insiders/concentração novos, ou -60% em poucos minutos): sai do radar
      const dump = !t.held && t.status === 'aprovada' ? dumpReason(t, m.priceUsd, now) : null;
      if (dump) {
        t.status = 'reprovada'; t.rejectedAt = now; t.reasons = [dump];
        log(`SAIU DO RADAR: ${t.symbol} (${dump})`);
        continue;
      }
      const every = (t.held ? RECHECK_MIN : RECHECK_APPROVED_MIN) * 60000;
      if (!t._rugAt || now - t._rugAt >= every) recheckQueue.push({ t, m });
      continue;
    }

    // 27/11 (pedido da Kerah): moeda em Análise que despencou 95%+ (rug) vai direto para as reprovadas.
    // Guarda os preços dos últimos 20 min (cada rodada) e usa também a variação de 5 min, 1 h e 6 h da DexScreener
    if (!t.held && m.priceUsd > 0) {
      t.pxWin = [...(t.pxWin || []).filter(([ms]) => now - ms <= 20 * 60000), [now, m.priceUsd]];
      const top10 = Math.max(0, ...t.pxWin.filter(([ms]) => now - ms <= 10 * 60000).map(([, p]) => p));
      const P = m.periods || {}, ch = (k) => Number(P[k]?.chg);
      const why = top10 > 0 && m.priceUsd <= top10 * 0.05 ? `caiu ${((1 - m.priceUsd / top10) * 100).toFixed(0)}% em menos de 10 min`
        : ch('m5') <= -95 ? `caiu ${Math.abs(ch('m5')).toFixed(0)}% em 5 min` : ch('h1') <= -95 ? `caiu ${Math.abs(ch('h1')).toFixed(0)}% na última hora`
        : ch('h6') <= -95 ? `caiu ${Math.abs(ch('h6')).toFixed(0)}% nas últimas 6 h` : null;
      if (why) {
        t.status = 'reprovada'; t.rejectedAt = now; t.reasons = [`Despencou: ${why} (golpe)`]; delete t.pxWin;
        log(`REPROVADA: ${t.symbol} (${t.reasons[0]})`);
        continue;
      }
    }
    if (m.ageMin != null && m.ageMin > maxAgeMin) {
      t.status = 'reprovada';
      t.reasons = [...(t.reasons || []), `Passou de ${cfg.busca.idadeMaximaHoras}h sem ser aprovada`].slice(-4);
      t.rejectedAt = now;
      continue;
    }
    const pre = prefilter(m, cfg);
    // Nota prévia: com o que já se sabe (mercado + RugCheck, se já houver). Ordena a lista "Observando".
    t.score = scoreToken(m, t.rug);
    t.scoreParts = scoreParts(m, t.rug);
    t.pending = pre.length;
    if (pre.length) {
      t.status = 'aguardando'; t.reasons = pre; t.checks = null;
      // Modo curva (só simulação): moeda ainda na curva da pump.fun, perto de migrar e com muita compra
      const CV = cfg.curva || {};
      if (CV.ligado && m.dexId === 'pumpfun' && m.mcapUsd >= (CV.marketCapMinUsd ?? 45000) && (m.ageMin ?? 0) >= (CV.idadeMinMin ?? 15)
        && m.buysH1 >= (CV.comprasHoraMin ?? 100) && m.buyRatioH1 >= (CV.compraPctMin ?? 55)) curveQueue.push({ t, m });
      else if (t.curva && m.dexId !== 'pumpfun') delete t.curva; // migrou: segue pelo caminho normal
      continue;
    }
    rugQueue.push({ t, m });
  }

  let rugCalls = 0;
  let rxNaAprovacao = 0; // 30/11: raio-x feitos na hora da aprovação nesta rodada
  let shapeCalls = 0;
  let paused = false;
  // 28/11: o RugCheck ficou lento (cada consulta caía por tempo esgotado, ~45 s cada) e a rodada passava dos 10 min,
  // era cortada e nada era salvo (7 h sem Radar e sem avisos). Depois de 2 falhas por tempo seguidas, para de
  // consultar nesta rodada; a rodada termina normal e tenta de novo na próxima
  let rugTimeouts = 0, ownCalls = 0;
  const fetchRug = async (t) => {
    if (rugTimeouts >= 2) { const e = new Error('RugCheck fora do ar nesta rodada'); e.rateLimited = true; throw e; }
    rugCalls++;
    let r;
    try { r = await api.getRugReport(t.mint); rugTimeouts = 0; }
    catch (e) { if (/abort|timeout|ETIMEDOUT|ECONNRESET|fetch failed|50[234]/i.test(e.message || '')) { if (++rugTimeouts >= 2) { log('RugCheck não está respondendo: pula as consultas dele nesta rodada', true); e.rateLimited = true; } } throw e; }
    if (api.sleep) await api.sleep(400);
    return slimReport(r);
  };
  // 28/11: RugCheck fora do ar: checagem própria pela blockchain (limite por rodada para não estourar o RPC)
  // 18/12 (pedido da Kerah): também quando o RugCheck responde com o relatório vazio, e só nesses dois casos
  const propriaDe = async (t, motivo) => {
    if (!api.getOwnRugReport || ownCalls >= (cfg.busca.maxChecagemPropriaPorRodada ?? 8)) return null;
    ownCalls++;
    try { const r = slimReport(await api.getOwnRugReport(t.mint, { pairAddress: t.pairAddress, dexId: t.dexId })); r._motivo = motivo; log(`${t.symbol}: checagem própria (${motivo})`); return r; }
    catch (e) { log(`Checagem própria falhou para ${t.symbol || t.mint}: ${e.message}`, true); return null; }
  };

  // 30/11: uma vez só, as aprovadas pela checagem própria no fim de semana que já foram rechecadas antes desta regra
  // (referência de golpe criada depois da aprovação) voltam para a fila do RugCheck com a análise completa
  if (!state.recheckProprio30) {
    let n = 0;
    for (const t of Object.values(tokens)) if (t.status === 'aprovada' && !t.held && t.approvedAt && t.baselineAt > t.approvedAt + 60000) { t.rugProprio = true; t._rugAt = 0; n++; }
    state.recheckProprio30 = now;
    log(`Rechecagem no RugCheck: ${n} aprovadas do fim de semana voltam para a análise completa`);
  }
  for (const { t, txt, n } of redesAvisos.slice(0, 5)) {
    await avisar({ titulo: `🌐 ${t.symbol} ganhou ${txt}`, texto: `Agora tem ${n} rede${n > 1 ? 's' : ''} social${n > 1 ? 'is' : ''}. ${t.held ? 'Está na sua carteira.' : t.status === 'aprovada' ? 'Está no Radar.' : 'Você acompanha essa moeda.'} Preço US$ ${t.priceUsd}.`, mint: t.mint, chave: `redes-${t.mint}-${txt}` });
  }
  T('filtro');
  // 5a. Rechecagem de segurança: primeiro as da carteira, depois as aprovadas
  recheckQueue.sort((a, b) => (b.t.held ? 1 : 0) - (a.t.held ? 1 : 0));
  for (const { t, m } of recheckQueue) {
    if (paused || rugCalls >= cfg.busca.maxRugcheckPorRodada) break;
    try {
      const report = await fetchRug(t);
      const sum = summarizeRug(report);
      if (!sum) continue;
      // 18/12 (Kerah, caso Donut): RugCheck respondeu com o relatório oco (moeda nova que ele ainda não indexou). Antes ele
      // virava a referência da posição (a venda automática ficava cega para liquidez puxada e dev vendendo), apagava o top
      // 10 bom com 0, e a lista de donos vazia virava "lista negra vendendo" / "insider vendendo" e "não dá mais para
      // confirmar a liquidez". Agora é ignorado: fica o que já se sabia, e tenta de novo na próxima rechecagem
      if (sum.vazio) {
        t._rugAt = now; t.rugVazioAt = now;
        // 18/12 (pedido da Kerah): enquanto o RugCheck não tem os dados, a segurança mostrada vem da checagem própria
        // (blockchain + Jupiter), com a origem de cada dado. Ela NÃO vira referência da venda automática por golpe, nem
        // roda lista negra/insiders: isso volta quando o RugCheck tiver a moeda
        const own = await propriaDe(t, MOTIVO_VAZIO), so = own && summarizeRug(own);
        if (so) {
          t.checks = marcarPropria(runChecks(m, so, cfg), MOTIVO_VAZIO); t.rugFonte = { motivo: MOTIVO_VAZIO, at: now };
          const r0 = t.rug || {};
          t.rug = { ...r0, totalHolders: r0.totalHolders ?? so.totalHolders, top10Pct: r0.top10Pct ?? so.top10Pct, lpLockedPct: r0.lpLockedPct ?? so.lpLockedPct, creator: r0.creator ?? so.creator, devPct: r0.devPct ?? so.devPct };
        }
        if (!t.baseline) t._rugAlerts = [{ id: 'rug-vazio', level: 'info', msg: so ? `${RUG_VAZIO_MSG}: a segurança mostrada vem da blockchain e da Jupiter; a venda automática por golpe começa quando o RugCheck tiver os dados` : `${RUG_VAZIO_MSG}: a checagem de golpe pelo RugCheck começa quando ele tiver os dados` }];
        log(`${t.symbol}: ${RUG_VAZIO_MSG}${so ? ', segurança pela checagem própria' : ''} (mantém a última leitura do RugCheck)`);
        continue;
      }
      const eraProprio = t.rugProprio; // 30/11: aprovada só pela checagem própria (RugCheck fora)
      t._rugAt = now; delete t.rugProprio; delete t.rugVazioAt; delete t.rugFonte;
      // 26/11 (DEXDATA): recompra é uma posição nova; a referência dos sinais de golpe passa a ser a de agora.
      // Antes valia a da primeira compra (dev com 3,9%) e o robô via "dev vendeu" de novo e vendia a recompra
      // 27/11 (Zhaki): vale para qualquer compra. A referência passa a ser a última leitura ANTES da compra (até 1 h antes);
      // sem ela, a de agora. Antes ficava a da aprovação (dev com 5,1%) e o robô vendeu por algo de antes da compra
      if (t.held && t.heldSince && t.baselineFor !== t.heldSince) {
        const c = [t.rugLast, t.baseline && { base: t.baseline, at: t.baselineAt || 0 }].filter((x) => x && x.at <= t.heldSince + 60000).sort((a, b) => b.at - a.at)[0];
        if (c && t.heldSince - c.at <= 3600000) { t.baseline = c.base; t.baselineAt = c.at; } else { t.baseline = baselineFrom(sum); t.baselineAt = now; }
        t.baselineFor = t.heldSince; delete t.autoSell; delete t.fatiaNegra; // compra nova: a vigia da primeira fatia recomeça
      }
      if (!t.baseline) { t.baseline = baselineFrom(sum); t.baselineAt = now; }
      t._rugAlerts = rugAlerts(t.baseline, sum, cfg);
      fotoDonos(t, sum);
      // 15/12 (pedido da Kerah): análise de insiders (soma, concentração, comportamento, crescimento). Só alerta. Na moeda da
      // carteira, a primeira fatia de um insider concentrado (2%+) avisa no celular, como a da lista negra
      { const I = insiderAlerts((t.insReg ||= {}), sum, cfg);
        t._rugAlerts.push(...I.alerts);
        if (t.held) for (const ev of I.eventos) {
          const fmt = (x) => x.toFixed(1).replace('.', ',');
          const msg = ev.sumiu ? `Um insider de ${t.symbol} com ${fmt(ev.tinhaPct)}% saiu dos maiores donos: vendeu ou transferiu quase tudo` : `Um insider de ${t.symbol} vendeu a primeira fatia: tinha ${fmt(ev.tinhaPct)}%, agora tem ${fmt(ev.agoraPct)}%`;
          t._rugAlerts.push({ id: 'insider-fatia', level: 'warn', msg }); // 'warn': o aviso urgente sai aqui mesmo, uma vez
          log(`INSIDER VENDENDO: ${t.symbol} (${ev.owner.slice(0, 6)}…)`);
          await avisar({ titulo: `🚨 ${t.symbol}: insider vendendo`, texto: `${msg}. Preço agora US$ ${t.priceUsd}.`, mint: t.mint, chave: `insider-${t.mint}-${ev.owner}`, urgente: true });
        } }
      // 30/11 (USOF): carteiras clonadas tiram do Radar; na carteira viram atenção
      if ((sum.clones || 0) >= (cfg.filtros?.carteirasClonadasMin ?? 8) || (sum.gemeas || 0) >= (cfg.filtros?.carteirasGemeasMin ?? 15)) {
        const why = (sum.clones || 0) >= (cfg.filtros?.carteirasClonadasMin ?? 8) ? `${sum.clones} dos maiores donos com exatamente o mesmo saldo (oferta picada em carteiras iguais)` : `${sum.gemeas} dos 20 maiores donos com fatias quase iguais (compra combinada espalhada)`;
        if (t.status === 'aprovada' && !t.held) { t.status = 'reprovada'; t.rejectedAt = now; t.reasons = [why]; delete t.sinal; delete t.sinalAgr; log(`SAIU DO RADAR: ${t.symbol} (${why})`); continue; }
        t._rugAlerts.push({ id: 'clonadas', level: 'warn', msg: why });
      }
      // 19/12: lista negra de devs com o relatório novo (creator e donos)
      { const bq = BLq.motivoBloqueio({ mint: t.mint, creator: t.criador || null, donosMints: donosBloq }) || BLq.motivoBloqueio({ mint: t.mint, creator: sum.creator || null, holders: sum.holders, donosMints: donosBloq });
        if (bq && !(t.held && soEnv(bq))) { t._bloq = bq; if (!t.held && t.status !== 'carteira') { t.status = 'reprovada'; t.rejectedAt = now; t.reasons = [`Bloqueada: ${bq}`]; delete t.sinal; delete t.sinalAgr; continue; } } }
      // 30/11: lista negra. Moeda do Radar com dev ou donos grandes de golpes anteriores sai; na carteira vira atenção
      { const g = golpeCheck(sum, golpistas, t.mint);
        if (g && t.status === 'aprovada' && !t.held) { t.status = 'reprovada'; t.rejectedAt = now; t.reasons = [g]; delete t.sinal; delete t.sinalAgr; log(`SAIU DO RADAR: ${t.symbol} (${g})`); continue; }
        // 19/12 19:40 (Kerah, carteira de despejo da SHEEP: "quando eu tiver comprado e ela aparecer, me dá um aviso sonoro,
        // ela sempre faz a moeda cair"): na moeda dela vira Perigo + aviso urgente no celular e alarme no painel
        const minha = !!t.held; // 20/12 09:51 (Kerah, Polybear já vendida tocando o alarme): só moeda que ela tem agora
        if (g) t._rugAlerts.push({ id: 'lista-negra', level: soEcho(g) ? 'info' : minha ? 'danger' : 'warn', msg: g });
        if (g && minha && !soEcho(g)) await avisar({ titulo: `🚨 ${t.symbol}: carteira de golpe na sua moeda`, texto: `${g}. Essa carteira costuma derrubar a moeda: veja se é hora de sair. Preço agora US$ ${t.priceUsd}.`, mint: t.mint, chave: `negra-${t.mint}-${(g.match(/\(([^)]*)\)/) || [])[1] || 'x'}`, urgente: true }); }
      // 10/12 (pedido da Kerah, caso NOVA): primeira fatia de carteira da lista negra numa moeda da
      // carteira = alerta urgente na hora. Na NOVA ela zerou 35 min depois da primeira fatia e o Radar
      // só reprovou depois da quarta — este alerta sai na primeira. Só avisa; quem decide sair é ela
      if (t.held && cfg.alertas?.primeiraFatia?.ligado !== false) {
        t.fatiaNegra = t.fatiaNegra || {};
        for (const ev of primeiraFatia(sum, golpistas, t.fatiaNegra, cfg.alertas?.primeiraFatia?.quedaPct ?? 5, t.mint)) {
          const fmt = (x) => x.toFixed(1).replace('.', ',');
          const msg = ev.sumiu
            ? `Carteira da lista negra saiu dos maiores donos de ${t.symbol}: tinha ${fmt(ev.tinhaPct)}% da moeda e vendeu ou transferiu quase tudo. Na NOVA, a primeira fatia foi o começo do despejo total`
            : `Carteira da lista negra vendeu a primeira fatia de ${t.symbol}: tinha ${fmt(ev.tinhaPct)}% da moeda, agora tem ${fmt(ev.agoraPct)}% (−${ev.vendeuPct.toFixed(0)}% do que ela tinha). Na NOVA, 35 min depois da primeira fatia ela zerou e o preço caiu 78% do topo`;
          const quem = (golpistas[ev.owner]?.moedas || []).map((x) => x.sym).filter(Boolean).slice(0, 5), eco = daEcho({ id: 'primeira-fatia', quem });
          t._rugAlerts.push({ id: 'primeira-fatia', level: eco ? 'info' : 'danger', msg, quem });
          log(`PRIMEIRA FATIA: ${t.symbol} — carteira da lista negra mexeu (${ev.owner.slice(0, 6)}…)`);
          if (!eco) await avisar({ titulo: `🚨 ${t.symbol}: lista negra vendendo`, texto: `${msg} Preço agora US$ ${t.priceUsd}.`, mint: t.mint, chave: `fatia-${t.mint}-${ev.owner}`, urgente: true });
        }
      }
      // 27/11: lista "Dev vendeu" no painel. Guarda quando o dev começou a vender e quanto tinha
      if (t.baseline.devPct != null && sum.devPct != null && t.baseline.devPct - sum.devPct >= 1) {
        t.devVendeu = { at: t.devVendeu?.at || now, tinhaPct: t.baseline.devPct, agoraPct: sum.devPct, pxAt: t.devVendeu?.pxAt || t.priceUsd || null };
        if (sum.devPct < 0.1 && !t.devVendeu.zerouAt) t.devVendeu.zerouAt = now;
      }
      // LP "destravada" com a liquidez estável no mercado: provavelmente falha do RugCheck, vira só atenção
      { const ld = t.entryLiquidityUsd > 0 ? (1 - m.liquidityUsd / t.entryLiquidityUsd) * 100 : 0;
        if (ld < 15) t._rugAlerts = t._rugAlerts.map((a) => (a.id === 'lp' ? { ...a, level: 'warn', msg: `${a.msg} (a liquidez no mercado não caiu: pode ser falha do RugCheck)` } : a)); }
      t.checks = runChecks(m, sum, cfg);
      // 10/12 (Kerah, cryptoshekel: "nota 55 com holders e RugCheck 'sem dados', mas a segurança diz 7 de 7"): a checagem
      // de segurança era refeita com o RugCheck novo, mas a NOTA continuava usando o resumo antigo (às vezes o da época
      // da curva, sem risco nem holders). Agora a nota usa os mesmos dados da checagem
      t.rug = { ...(t.rug || {}), scoreNormalised: sum.scoreNormalised ?? t.rug?.scoreNormalised, totalHolders: sum.totalHolders ?? t.rug?.totalHolders,
        top10Pct: sum.top10Pct ?? t.rug?.top10Pct, lpLockedPct: sum.lpLockedPct ?? t.rug?.lpLockedPct, creator: sum.creator ?? t.rug?.creator,
        devPct: sum.devPct ?? t.rug?.devPct, twinCount: sum.twinCount ?? t.rug?.twinCount, twinPct: sum.twinPct ?? t.rug?.twinPct };
      // 30/11 (pedido da Kerah): aprovada pela checagem própria com o RugCheck fora do ar. Agora que ele respondeu, passa
      // pela análise de segurança completa de novo: se ele reprovar (histórico do dev, insiders, risco...), sai do Radar
      if (eraProprio && t.status === 'aprovada' && !t.held) {
        const res2 = analyze(m, report, cfg);
        t.rug = res2.rug; t.checks = res2.checks; t.scoreParts = res2.scoreParts;
        if (res2.status === 'reprovada') {
          t.status = 'reprovada'; t.rejectedAt = now; t.score = res2.score;
          t.reasons = [`Rechecada no RugCheck (tinha sido aprovada só pela checagem própria): ${res2.reasons[0] || 'não passou na segurança'}`, ...res2.reasons.slice(1)];
          log(`RECHECADA NO RUGCHECK: ${t.symbol} saiu do Radar - ${res2.reasons.join(' | ')}`);
          continue;
        }
        log(`RECHECADA NO RUGCHECK: ${t.symbol} segue aprovada${res2.score != null ? ` (nota ${res2.score})` : ''}`);
      }
      t.safety = mergeSafety(t.safety, [...t._rugAlerts, ...envA(t), ...(t._mktAlerts || [])], now);
      t.rugLast = { base: baselineFrom(sum), at: now };
      if (t.held && t.safety.level !== 'ok') avisoVivo(t);
      if (t.safety.level !== 'ok') log(`ALERTA ${t.symbol}: ${t.safety.alerts.map((a) => a.msg).join(' | ')}`);
      // Venda automática de 100% quando o contrato muda para golpe (só com tudo ligado)
      let scam = t.held ? scamSignals(t.baseline, sum, cfg) : [];
      // LP destravada: só vale com a liquidez caindo 15%+ e se não for várias moedas ao mesmo tempo (falha do RugCheck)
      if (scam.some(isLpSignal)) {
        lpFlips++;
        const liqDrop = t.entryLiquidityUsd > 0 ? (1 - m.liquidityUsd / t.entryLiquidityUsd) * 100 : 0;
        if (liqDrop < 15 || lpFlips > 1) { log(`${t.symbol}: RugCheck diz liquidez destravada, mas a liquidez no mercado não caiu (${liqDrop.toFixed(0)}%)${lpFlips > 1 ? ' e aconteceu com várias moedas juntas' : ''}. Ignorado.`); scam = scam.filter((x) => !isLpSignal(x)); }
      }
      // Só vale vender se sobrar pelo menos o valor mínimo (senão as taxas comem tudo)
      const minUsd = cfg.venda?.valorMinimoProtecaoUsd ?? 0.25; // golpe é proteção: vende a partir de US$ 0,25
      // Posição que vale menos que isso: não vende sozinho (a taxa não compensa e ela pode ter um bump)
      const worth = (t.heldAmount || 0) * (m.priceUsd || 0);
      if (scam.length && trader?.canSell && !(t.autoSell?.ok) && worth < minUsd) {
        if (!t.autoSell?.skipped) log(`GOLPE em ${t.symbol}, mas a operação é de só US$ ${worth.toFixed(2)} (mínimo US$ ${minUsd}). Não vendi.`);
        t.autoSell = { ok: false, skipped: true, at: now, why: scam.join('; '), worth };
      }
      // 02/12 (pedido da Kerah): no Segurar, só "dev vendeu" deixa de vender; problema grave no contrato vende igual
      // ("Só manual", alvo 1000, continua sem venda nenhuma do robô)
      const graveR = t.segurar?.alvoPct === 1000 ? [] : scam.filter((x) => !/^dev vendeu/.test(x));
      if (scam.length && t.segurar && !graveR.length) { if (!t.autoSell?.segurando) log(`${t.symbol}: sinal de golpe (${scam.join('; ')}), mas é do perfil Segurar. Não vende.`); t.autoSell = { ok: false, segurando: true, at: now, why: scam.join('; ') }; }
      else if ((t.segurar ? graveR : scam).length && trader?.canSell && !(t.autoSell?.ok) && worth >= minUsd && (t.autoSell?.tries || 0) < 3) {
        const why = (t.segurar ? graveR : scam).join('; ');
        log(`GOLPE em ${t.symbol}: ${why}. Vendendo 100%...`, true);
        try {
          const r = await trader.sellAll(t.mint);
          t.autoSell = { ok: true, at: now, sig: r.sig, outSol: r.outSol, why };
          log(r.nada ? `Nada de ${t.symbol} para vender (já vendida).` : `VENDEU 100% de ${t.symbol} por ${r.outSol.toFixed(4)} SOL (tx ${r.sig.slice(0, 8)}...)`);
        } catch (e) {
          t.autoSell = { ok: false, at: now, tries: (t.autoSell?.tries || 0) + 1, why, erro: e.message };
          log(`Venda automática de ${t.symbol} falhou: ${e.message}`, true);
        }
      }
      if (t.autoSell) {
        const a = t.autoSell;
        // 26/11: no modo Segurar o robô decide NÃO vender; isso aparecia como "venda falhou: undefined" (DEXDATA)
        const alert = a.segurando
          ? { id: 'auto-venda', level: 'info', at: a.at, msg: `Sinal de golpe (${a.why}), mas a moeda está no modo Segurar: o robô não vende por isso` }
          : a.skipped
          ? { id: 'auto-venda', level: 'info', at: a.at, msg: `Golpe no contrato (${a.why}), mas a operação é menor que US$ ${cfg.venda?.valorMinimoProtecaoUsd ?? 0.25}: não compensa vender` }
          : a.ok
          ? { id: 'auto-venda', level: 'danger', at: a.at, msg: `Robô vendeu 100% automaticamente${a.outSol ? ` por ${a.outSol.toFixed(4)} SOL` : ''}. Motivo: ${a.why}`, sig: a.sig }
          : { id: 'auto-venda', level: 'danger', at: a.at, msg: `Tentei vender 100% (${a.why}) e falhou: ${a.erro}. Venda manualmente!` };
        t.safety = mergeSafety(t.safety, [alert, ...t.safety.alerts.filter((x) => x.id !== 'auto-venda')], now);
      }
    } catch (e) {
      log(`Rechecagem de ${t.symbol || t.mint} falhou: ${e.message}`, true);
      if (e.rateLimited) paused = true;
    }
  }

  T('rechecagem');
  // 5b. Novas no RugCheck (priorizando quem tem mais volume)
  // 29/11: análise pedida pelo botão Analisar passa na frente
  rugQueue.sort((a, b) => (b.t.analisePedida > (b.t.analiseAvisada || 0) ? 1 : 0) - (a.t.analisePedida > (a.t.analiseAvisada || 0) ? 1 : 0) || b.m.volumeH1 - a.m.volumeH1);
  const newlyApproved = [];
  for (const { t, m } of rugQueue) {
    // checagem própria guardada vale só enquanto o RugCheck segue fora (quando ele volta, consulta ele)
    let report = t._rug && now - t._rugAt < RUG_CACHE_MIN * 60000 && (!t._rug._proprio || rugTimeouts >= 2) ? t._rug : null;
    if (!report) {
      const propria = (why) => propriaDe(t, why);
      if (rugTimeouts >= 2) report = await propria('RugCheck fora do ar');
      else if (paused || rugCalls >= cfg.busca.maxRugcheckPorRodada) { t.status = 'aguardando'; t.reasons = ['Na fila do RugCheck (próxima rodada)']; continue; }
      else {
        try {
          report = await fetchRug(t);
          // 18/12: RugCheck respondeu sem dados da moeda: checagem própria (blockchain + Jupiter). Sem ela, fica o relatório
          // vazio (aguardando, nunca aprova nem reprova de vez)
          if (rugVazio(report)) report = (await propria(MOTIVO_VAZIO)) || report;
        }
        catch (e) {
          log(`RugCheck falhou para ${t.symbol || t.mint}: ${e.message}`, true);
          if (rugTimeouts >= 2) report = await propria('RugCheck fora do ar');
          else if (e.rateLimited) { paused = true; t.status = 'aguardando'; t.reasons = ['RugCheck pediu uma pausa, tenta na próxima rodada']; continue; }
          else continue;
        }
      }
      if (!report) { t.status = 'aguardando'; t.reasons = ['RugCheck fora do ar, na fila da checagem própria (próxima rodada)']; continue; }
      // 18/12: relatório oco não fica no cache de 30 min: a próxima rodada pergunta de novo
      if (!rugVazio(report)) { t._rug = report; t._rugAt = now; }
    }
    const res = analyze(m, report, cfg);
    // 19/12: lista negra de devs com o creator e os donos do relatório (a entrada só conhecia o creator)
    { const bq = BLq.motivoBloqueio({ mint: t.mint, creator: t.criador || null, donosMints: donosBloq }) || BLq.motivoBloqueio({ mint: t.mint, creator: res.summary?.creator || null, holders: res.summary?.holders, donosMints: donosBloq });
      if (bq && !(t.held && soEnv(bq))) { res.status = 'reprovada'; res.reasons = [`Bloqueada: ${bq}`]; t._bloq = bq; } }
    // 30/11: lista negra (dev ou donos grandes que já fizeram golpe) reprova de vez
    if (res.status === 'aprovada') { const g = golpeCheck(res.summary, golpistas, t.mint); if (g) { res.status = 'reprovada'; res.reasons = [g]; res.checks.push({ id: 'lista-negra', label: 'Lista negra', ok: false, detail: g, permanent: true }); log(`LISTA NEGRA: ${m.symbol || t.mint.slice(0, 6)} reprovada (${g})`); } }
    // 28/11: aprovada pela checagem própria: marca e explica o que ficou de fora (o robô não compra sozinho essas)
    t.rugProprio = !!report._proprio;
    if (report._proprio) { marcarPropria(res.checks, report._motivo); t.rugFonte = { motivo: report._motivo || MOTIVO_FORA, at: now }; }
    else delete t.rugFonte;
    // Passou em tudo: antes de aprovar, olha o desenho do gráfico (morta ou subida reta = fora)
    if (res.status === 'aprovada' && t.pairAddress && api.getCandles) {
      try {
        shapeCalls++; // 30/11: as velas vêm da Jupiter (rápida); o GeckoTerminal, se usado, já é espaçado no getJson
        const c = await (api.getCandlesFor ? api.getCandlesFor(t.mint, t.pairAddress) : api.getCandles(t.pairAddress));
        if (c && c.length) { t.candles = c; t.candlesAt = now; }
      } catch (e) { log(`Velas de ${t.symbol} indisponíveis: ${e.message}`, true); }
      const sh = chartShape(t.candles);
      t.shape = sh;
      const bad = sh.tipo === 'morta' || sh.tipo === 'reta';
      res.checks.push({ id: 'formato', label: 'Formato do gráfico', ok: sh.tipo === 'nova' ? null : !bad, detail: sh.msg, permanent: sh.tipo === 'morta' });
      if (bad) { res.status = sh.tipo === 'morta' ? 'reprovada' : 'aguardando'; res.reasons = [`Formato do gráfico: ${sh.msg}`]; }
    }
    // 30/11 (caso RSI): lançamento em pacote. A curva da RSI completou em 69 s (249 de 250 compras no 1º minuto):
    // as mesmas mãos compraram quase tudo no lançamento, inflaram o volume e despejaram juntas 2 h depois (-98% em 1 min)
    if (res.status === 'aprovada' && api.getLaunch && !t.launch) {
      try {
        const L = await api.getLaunch(t.mint); t.launch = L || { seg: null };
        const lim = cfg.filtros?.curvaRelampagoSeg ?? 180;
        if (L && L.seg >= 0 && L.seg < lim) { res.status = 'reprovada'; res.reasons = [`Lançamento em pacote: a curva da pump.fun completou em ${L.seg} s (compra combinada no lançamento)`]; res.checks.push({ id: 'lancamento', label: 'Lançamento', ok: false, detail: res.reasons[0], permanent: true }); }
      } catch (e) { log(`Lançamento de ${t.symbol} indisponível: ${e.message}`, true); }
    }
    // 30/11 (pedido da Kerah): raio-x dos donos na hora de entrar no Radar (até 2 por rodada; as outras esperam a fila,
    // que roda logo depois). Compra combinada nem chega a aparecer no Radar
    if (res.status === 'aprovada' && api.raioXDados && cfg.raiox?.ligado !== false && rxNaAprovacao < 2 && !t.raiox) {
      rxNaAprovacao++;
      try {
        const d = await api.raioXDados(t.mint, { cache: (state.rxDonos = state.rxDonos || {}) });
        t.raiox = { ...d, ...notaRaioX(d, { ...t, ...m }, cfg.raiox?.rede) }; retratoRx(t, t.raiox, 'aprovação');
        log(`RAIO-X ${m.symbol || t.symbol}: nota ${t.raiox.nota} na entrada do Radar (${t.raiox.motivos.filter((x) => x.pts < 0).map((x) => x.txt).join('; ') || 'nenhum sinal de risco'}) - ${d.calls} consultas`);
        // 14/12 (pedido da Kerah, casos Elves, AUGHHH, ZK256): rede de carteiras no Radar vira ALERTA, não veto (raiox.rede.soAlerta)
        const redeSoAlerta = cfg.raiox?.rede?.soAlerta === true;
        if (t.raiox.rede) (state.sinaisBoa = state.sinaisBoa || []).push({ tipo: 'rede', soAlerta: redeSoAlerta, pxRadar: m.priceUsd || t.priceUsd, at: now, mint: t.mint, symbol: m.symbol || t.symbol, px: m.priceUsd || t.priceUsd, max: m.priceUsd || t.priceUsd, maxAt: now, min: m.priceUsd || t.priceUsd, minAt: now, onde: redeSoAlerta ? 'entrada do Radar (só alerta)' : 'barrada na entrada do Radar', sinal: t.raiox.rede, origem: 'vigia de rede' });
        if (t.raiox.rede && redeSoAlerta && !t.raiox.bundleSemRede) t.safety = mergeSafety(t.safety, [{ id: 'rede', level: 'warn', at: now, msg: `Rede de carteiras: ${t.raiox.rede}. Só alerta: se entrar, valor pequeno` }, ...(t.safety?.alerts || []).filter((x) => x.id !== 'rede')], now);
        if (redeSoAlerta ? t.raiox.bundleSemRede : t.raiox.bundle) { res.status = 'reprovada'; res.reasons = [`Raio-x: ${t.raiox.motivos.find((x) => !/^REDE DE CARTEIRAS/.test(x.txt) || !redeSoAlerta)?.txt || t.raiox.motivos[0].txt}`]; res.checks.push({ id: 'raiox', label: 'Raio-x dos donos', ok: false, detail: res.reasons[0], permanent: true }); }
      } catch (e) { t.raioxErr = now; log(`Raio-x de ${m.symbol || t.symbol} indisponível: ${e.message}`, true); }
    }
    // 30/11: última olhada antes de aprovar: as transações (robô comprando centavos ou repetindo o mesmo valor)
    if (res.status === 'aprovada' && t.pairAddress && api.getTrades) {
      try {
        // 30/11: espaçamento do GeckoTerminal no getJson
        const vr = tradesRobo(await api.getTrades(t.pairAddress), cfg); t.tradesAt = now;
        if (vr) { res.status = 'reprovada'; res.reasons = [vr]; t.roboVol = { at: now, msg: vr }; res.checks.push({ id: 'robo', label: 'Transações de gente de verdade', ok: false, detail: vr, permanent: true }); }
      } catch (e) { log(`Transações de ${t.symbol} indisponíveis: ${e.message}`, true); }
    }
    t.status = res.status;
    t.checks = res.checks;
    t.reasons = res.reasons;
    // 18/12: com o relatório oco, a nota e o resumo de segurança ficam os que já existiam (não troca dado por "sem dado")
    if (res.summary?.vazio) { t.rugVazioAt = now; if (t.rug) { t.score = scoreToken(m, t.rug); t.scoreParts = scoreParts(m, t.rug); } else { t.score = res.score; t.scoreParts = res.scoreParts; } }
    else { delete t.rugVazioAt; t.score = res.score; t.scoreParts = res.scoreParts; t.rug = res.rug; }
    t.pending = res.reasons.length;
    if (res.status === 'reprovada') t.rejectedAt = now;
    if (res.status === 'aprovada') {
      t.approvedAt = now;
      fotoDonos(t, res.summary);
      t.approvalScore = res.score;
      t.entryPriceUsd = m.priceUsd;
      t.entryMcapUsd = m.mcapUsd;
      t.entryLiquidityUsd = m.liquidityUsd;
      t.maxPriceUsd = m.priceUsd;
      t.maxAt = now;
      t.changePct = 0;
      t.maxChangePct = 0;
      // checagem própria: sem referência de golpe (a primeira leitura do RugCheck, quando ele voltar, vira a referência)
      // e rechecagem logo na próxima rodada em que ele responder
      if (report._proprio) { delete t.baseline; delete t.baselineAt; t._rugAt = 0; } else { t.baseline = baselineFrom(res.summary); t.baselineAt = now; }
      t.safety = { level: 'ok', alerts: [], checkedAt: now };
      newlyApproved.push(t);
      log(`APROVADA: ${t.symbol} (nota ${t.score})${report._proprio ? ' pela checagem própria (RugCheck fora do ar)' : ''}`);
    }
  }

  // 13/12: uso do RPC da rodada, para o laço ao vivo mostrar no painel junto com o dele
  try { const { rpcUso } = await import('./api.mjs'); const { writeFile: wf } = await import('node:fs/promises'); await wf((process.env.FARO_PUSH_DIR || '/var/lib/faro') + '/rpc-rodada.json', JSON.stringify({ ...rpcUso(), at: Date.now() })); } catch { /* só informativo */ }
  // 13/12 (unificação): análise diária de carteiras pelo Dexploit (moedas que mais subiram → carteiras recorrentes → seguidas)
  try { const { rodadaDexDiario } = await import('./dexploit-diario.mjs'); rodadaDexDiario({ state, log }); } catch (e) { log(`Dexploit diário: ${e.message}`); }
  T('análise nova');
  // 5a2. 30/11 (pedido da Kerah): moeda do Radar ou da carteira que sofreu despejo (liquidez sumiu / rugada): o dev e os
  // donos grandes da última foto que zeraram a posição vão para a lista negra (até 2 moedas por rodada, só leitura)
  if (api.registrarGolpistas && api.getSaldoMoeda) {
    const golpe = Object.values(tokens).filter((t) => t.donosRef && !t.golpeReg && (t.held || t.approvedAt) && (t.safety?.alerts || []).some((a) => a.level === 'danger' && ['liq-sumiu', 'rugged'].includes(a.id))).slice(0, 2);
    for (const t of golpe) {
      t.golpeReg = now;
      try {
        const novos = t.donosRef.creator ? [{ endereco: t.donosRef.creator, papel: 'dev', mint: t.mint, sym: t.symbol }] : [];
        for (const h of t.donosRef.donos.slice(0, 12)) {
          if (h.owner === t.donosRef.creator) continue;
          const agora = await api.getSaldoMoeda(h.owner, t.mint).catch(() => null);
          if (agora != null && agora <= (h.ui > 0 ? h.ui * 0.05 : 0)) novos.push({ endereco: h.owner, papel: 'despejo', mint: t.mint, sym: t.symbol, pct: h.pct });
          if (api.sleep) await api.sleep(200);
        }
        const n = await api.registrarGolpistas(novos);
        log(`LISTA NEGRA: ${t.symbol} sofreu despejo. ${n} ${n === 1 ? 'carteira entrou' : 'carteiras entraram'} (${novos.filter((x) => x.papel === 'dev').length ? 'dev + ' : ''}${novos.filter((x) => x.papel === 'despejo').length} que venderam tudo)`);
      } catch (e) { log(`Lista negra: falhou para ${t.symbol}: ${e.message}`, true); }
    }
  }

  // 06/12 21:45 (Kerah): golpes das compras automáticas entram na lista negra (dev e maiores vendedores) e moedas do Radar
  // de carteiras com dev na lista negra ficam marcadas (o painel esconde). scanner/golpes-auto.mjs
  if (!process.env.GITHUB_ACTIONS && api.registrarGolpistas && api.lerGolpistas) {
    try { const G = await import('./golpes-auto.mjs'); await G.registrarGolpesAuto({ cfg, log }); await G.marcarSeguidas(tokens, await api.lerGolpistas().catch(() => golpistas), { log }); }
    catch (e) { log(`Lista negra (compra auto): ${e.message}`, true); }
  }
  T('lista negra');
  // 23/12 (Kerah): preço de nascimento de toda moeda ("quanto subiu desde o nascimento")
  { const N = await import('./nascimento.mjs'), v = solRefCache.v; for (const t of Object.values(tokens)) if (!(t.nascPx > 0)) N.marcarNascimento(t, { solUsd: v }); }
  // 5b1. 30/11 (pedido da Kerah): moedas do Radar têm as transações olhadas de novo a cada 10 min (até 3 por rodada).
  // Robô de volume que começou depois da aprovação tira a moeda do Radar
  if (api.getTrades && cfg.filtros?.volumeRobo?.ligado !== false) {
    const fila = Object.values(tokens).filter((t) => t.status === 'aprovada' && !t.held && t.pairAddress && now - (t.tradesAt || 0) >= 10 * 60000)
      .sort((a, b) => (a.tradesAt || 0) - (b.tradesAt || 0)).slice(0, 3);
    for (const t of fila) {
      try {
        // 30/11: moedas que já estavam no Radar também passam pelo filtro de lançamento em pacote (uma vez)
        if (api.getLaunch && !t.launch) {
          const L = await api.getLaunch(t.mint).catch(() => null); t.launch = L || { seg: null };
          if (L && L.seg >= 0 && L.seg < (cfg.filtros?.curvaRelampagoSeg ?? 180)) {
            const why = `Lançamento em pacote: a curva da pump.fun completou em ${L.seg} s (compra combinada no lançamento)`;
            t.status = 'reprovada'; t.rejectedAt = now; t.reasons = [why]; delete t.sinal; delete t.sinalAgr; log(`SAIU DO RADAR: ${t.symbol} (${why})`); continue;
          }
        }
        // 30/11: espaçamento do GeckoTerminal no getJson
        const vr = tradesRobo(await api.getTrades(t.pairAddress), cfg); t.tradesAt = now;
        if (vr) { t.status = 'reprovada'; t.rejectedAt = now; t.reasons = [vr]; t.roboVol = { at: now, msg: vr }; delete t.sinal; delete t.sinalAgr; log(`SAIU DO RADAR: ${t.symbol} (${vr})`); }
      } catch (e) { log(`Transações de ${t.symbol} indisponíveis: ${e.message}`, true); break; }
    }
  }

  T('transações');
  // 5b1b. 30/11 (pedido da Kerah): raio-x dos donos como regra. Radar, carteira e Acompanhando: 1 raio-x completo por
  // rodada (moedas do Radar primeiro) e até 3 checagens leves (os donos estão vendendo?) a cada hora. Compra combinada
  // (3+ donos com SOL da mesma carteira) ou donos grandes saindo (8%+ da moeda) tiram do Radar
  if (api.raioXDados && cfg.raiox?.ligado !== false) {
    // 30/11: refaz uma vez os raio-x que contaram a curva da pump.fun como dono (20%+ em carteira de 1.000+ transações)
    if (!state.rxCurvaFix) { state.rxCurvaFix = now; for (const t of Object.values(tokens)) if (t.raiox?.donos?.some((d) => d.ativa && d.pct >= 20)) delete t.raiox; }
    const alvoRx = (t) => t.status === 'aprovada' || (t.held && (t.position?.valueUsd || 0) >= 0.25) || t.acompanhada;
    const sair = (t, why) => { if (t.status === 'aprovada' && !t.held) { t.status = 'reprovada'; t.rejectedAt = now; t.reasons = [why]; delete t.sinal; delete t.sinalAgr; log(`SAIU DO RADAR: ${t.symbol} (${why})`); } };
    // fila: as que ainda não têm raio-x (Radar primeiro, a mais nova antes). Até 2 por rodada, contando as da aprovação
    const fila = Object.values(tokens).filter((t) => alvoRx(t) && !t.raiox && now - (t.raioxErr || 0) > 30 * 60000)
      .sort((a, b) => (!!b.held - !!a.held) || (b.status === 'aprovada') - (a.status === 'aprovada') || (b.approvedAt || 0) - (a.approvedAt || 0)).slice(0, Math.max(0, 2 - rxNaAprovacao)); // 10/12: as da carteira dela primeiro
    for (const full of fila) {
      try {
        const d = await api.raioXDados(full.mint, { cache: (state.rxDonos = state.rxDonos || {}) });
        full.raiox = { ...d, ...notaRaioX(d, full, cfg.raiox?.rede) }; retratoRx(full, full.raiox, 'fila'); avisoVivo(full);
        log(`RAIO-X ${full.symbol}: nota ${full.raiox.nota} (${full.raiox.motivos.filter((x) => x.pts < 0).map((x) => x.txt).join('; ') || 'nenhum sinal de risco'}) - ${d.calls} consultas`);
        if (cfg.raiox?.rede?.soAlerta === true ? full.raiox.bundleSemRede : full.raiox.bundle) sair(full, `Raio-x: ${full.raiox.motivos.find((x) => !/^REDE DE CARTEIRAS/.test(x.txt) || cfg.raiox?.rede?.soAlerta !== true)?.txt || full.raiox.motivos[0].txt}`);
      } catch (e) { full.raioxErr = now; log(`Raio-x de ${full.symbol} indisponível: ${e.message}`, true); }
    }
    // 10/12 (pedido da Kerah): VIGIA DE REDE. Enquanto a moeda está na carteira dela ou no Radar, refaz o raio-x dos 20
    // maiores donos e das redes do RugCheck a cada rechecarMin minutos (carteira primeiro). Rede nova: no Radar a moeda
    // sai na hora; na carteira vira Perigo (aviso no celular) e a decisão é dela. Os donos guardados da 1ª checagem
    // continuam sendo a base da conta de "quanto os donos já venderam"
    {
      const RD = cfg.raiox?.rede || {}, cada = (RD.rechecarMin ?? 10) * 60000, maxR = RD.maxPorRodada ?? 2;
      const cache = (state.rxDonos = state.rxDonos || {});
      for (const [k, v] of Object.entries(cache)) if (now - (v.at || 0) > 24 * 3600000) delete cache[k];
      const alvoRede = (t) => t.status === 'aprovada' || (t.held && (t.position?.valueUsd || 0) >= 0.25);
      const reF = Object.values(tokens).filter((t) => alvoRede(t) && t.raiox?.donos && now - (t.raiox.redeAt || t.raiox.at || 0) >= cada && now - (t.raioxErr || 0) > 5 * 60000)
        .sort((a, b) => (!!b.held - !!a.held) || (a.raiox.redeAt || a.raiox.at || 0) - (b.raiox.redeAt || b.raiox.at || 0)).slice(0, maxR);
      for (const t of reF) {
        try {
          const d = await api.raioXDados(t.mint, { cache });
          const nova = notaRaioX({ ...d, vendidoPct: t.raiox.vendidoPct }, t, RD);
          const tinha = t.raiox.rede;
          Object.assign(t.raiox, { comum: d.comum, redes: d.redes, insidersPct: d.insidersPct, holders: d.holders, liqUsd: d.liqUsd, soltaUsd: d.soltaUsd,
            donos20: d.donos, redeAt: now, nota: nova.nota, motivos: nova.motivos, bundle: nova.bundle || t.raiox.bundle, rede: nova.rede || null });
          retratoRx(t, { ...d, nota: nova.nota, rede: nova.rede }, t.held ? 'carteira' : 'radar');
          if (nova.rede && !tinha) {
            log(`REDE DE CARTEIRAS em ${t.symbol}${t.held ? ' (na sua carteira)' : ''}: ${nova.rede} - ${d.calls} consultas`);
            // simulação: guarda o momento e o preço, e a rodada acompanha a mínima e a máxima depois (a moeda caiu mesmo?)
            const soAlerta = redeSoAtencao(t, RD);
            (state.sinaisBoa = state.sinaisBoa || []).push({ tipo: 'rede', soAlerta, pxRadar: t.entryPriceUsd ?? null, at: now, mint: t.mint, symbol: t.symbol, px: t.priceUsd, max: t.priceUsd, maxAt: now, min: t.priceUsd, minAt: now, onde: t.held ? 'carteira' : 'radar', sinal: nova.rede, origem: 'vigia de rede' });
            // 14/12: com soAlerta a moeda fica no Radar com alerta (simulação dupla: segurar x sair no alerta, campos px/max/min/pxRadar)
            if (soAlerta) t.safety = mergeSafety(t.safety, [{ id: 'rede', level: 'warn', at: now, msg: `Rede de carteiras apareceu: ${nova.rede}. ${t.held ? 'O robô não vende só por isso, seguem valendo os stops' : 'Sinal para sair ou entrar só com valor pequeno'}` }, ...(t.safety?.alerts || []).filter((x) => x.id !== 'rede')], now);
            else sair(t, `Raio-x: REDE DE CARTEIRAS: ${nova.rede}`);
            if (t.held) await avisar({ titulo: `${soAlerta ? 'Atenção' : 'Perigo'}: ${t.symbol}`, texto: `Rede de carteiras de um mesmo dono: ${nova.rede}. Podem vender tudo junto a qualquer momento.${soAlerta ? ' O robô não vende só por isso, seguem valendo os stops.' : ''}`, mint: t.mint, chave: `perigo-${t.mint}-rede`, urgente: !soAlerta });
          }
        } catch (e) { t.raioxErr = now; log(`Vigia de rede de ${t.symbol} indisponível: ${e.message}`, true); }
      }
    }
    const leves = Object.values(tokens).filter((t) => alvoRx(t) && t.raiox?.donos && now - (t.raiox.leveAt || t.raiox.at) >= 60 * 60000).slice(0, 3);
    for (const t of leves) {
      try {
        t.raiox.vendidoPct = await api.raioXLeve(t.raiox.donos); t.raiox.leveAt = now;
        Object.assign(t.raiox, notaRaioX(t.raiox, t, cfg.raiox?.rede));
        // 02/12 (pedido da Kerah): de 8% a 12% vendido pelos donos só avisa e a moeda segue no Radar só para a simulação
        // (WEIRDCORE e Jellykit saíram com 8,2% e 11% e foram as maiores altas de 01-02/12). 12%+ continua tirando do Radar
        const rxSair = cfg.raiox?.vendaSairPct ?? 12, rxAviso = cfg.raiox?.vendaAvisoPct ?? 8;
        const vp = t.raiox.vendidoPct, vpTxt = vp.toFixed(1).replace('.', ',');
        if (vp >= rxSair) sair(t, `Raio-x: os maiores donos já venderam ${vpTxt}% da moeda`);
        else if (vp >= rxAviso && t.status === 'aprovada') {
          if (!t.raiox.vendaAviso) {
            log(`RAIO-X AVISO ${t.symbol}: os maiores donos já venderam ${vpTxt}% da moeda (segue no Radar só para a simulação)`);
            state.rxAvisoLog = [...(state.rxAvisoLog || []), { mint: t.mint, symbol: t.symbol, pct: +vp.toFixed(1), at: now, priceUsd: t.priceUsd ?? null }].slice(-200);
          }
          t.raiox.vendaAviso = { pct: +vp.toFixed(1), at: t.raiox.vendaAviso?.at || now };
        }
      } catch (e) { log(`Raio-x leve de ${t.symbol}: ${e.message}`, true); break; }
    }
    // moeda que saiu de tudo (reprovada, sem posição, sem acompanhar) não precisa guardar o raio-x
    for (const t of Object.values(tokens)) if (t.raiox && !alvoRx(t) && t.status === 'reprovada' && now - (t.rejectedAt || 0) > 6 * 3600000) delete t.raiox;
  }

  T('raio-x');
  // 5b2. Modo curva (só simulação): segurança sem os itens de liquidez (na curva não existe pool ainda)
  {
    const CV = cfg.curva || {};
    let n = 0;
    for (const { t, m } of curveQueue.sort((a, b) => b.m.mcapUsd - a.m.mcapUsd)) {
      if (paused || n >= (CV.maxRugcheckPorRodada ?? 3) || rugCalls >= cfg.busca.maxRugcheckPorRodada + (CV.maxRugcheckPorRodada ?? 3)) break;
      if (t.curva && now - t.curva.at < 10 * 60000) continue;
      try {
        n++;
        const sum = summarizeRug(await fetchRug(t));
        if (!sum || sum.vazio) continue; // 18/12: relatório oco não libera nem barra o sinal da curva
        const checks = runChecks(m, sum, cfg).filter((c) => ['mint', 'freeze', 'holders', 'dev', 'rugcheck'].includes(c.id));
        const bad = checks.filter((c) => c.ok === false);
        t.rug = t.rug || { creator: sum.creator, totalHolders: sum.totalHolders, top10Pct: sum.top10Pct };
        t.curva = { ok: !bad.length, at: now, mc: m.mcapUsd, reasons: bad.map((c) => `${c.label.replace(/^\d\.\s*/, '')}: ${c.detail}`) };
        if (t.curva.ok) log(`CURVA (simulação): ${t.symbol} ok para o sinal (market cap ${Math.round(m.mcapUsd)})`);
      } catch (e) { if (e.rateLimited) { paused = true; break; } }
    }
  }

  T('curva');
  // 5c. Velas para o mini gráfico (aprovadas e as suas), via GeckoTerminal
  if (api.getCandles) {
    // Moeda da carteira que já não vale nada (resto, morta ou perdida) não gasta consulta de velas: antes ocupava as vagas
    // e o radar ficava sem velas (17/11: AI pediu velas 7x numa hora e a JALU, +1900%, ficou "sem movimento para medir")
    const worthUsd = (t) => (t.heldAmount || 0) * (t.priceUsd || 0);
    const heldLive = (t) => t.held && worthUsd(t) >= 0.25;
    // 20/11: resto sem valor na carteira vai para o fim da fila (antes contava como "aprovada" e passava na frente)
    const rank = (t) => (heldLive(t) ? 3 : t.favorita || t.acompanhada ? 2 : t.held ? -1 : newlyApproved.includes(t) || t.status === 'aprovada' ? 1 : 0);
    const want = Object.values(tokens)
      .filter((t) => t.pairAddress && (monitored(t) || newlyApproved.includes(t) || (t.status === 'aguardando' && (t.score || 0) >= 75)))
      .filter((t) => !t.held || heldLive(t) || !t.candlesAt || now - t.candlesAt >= 60 * 60000)
      .filter((t) => heldLive(t) || t.favorita || t.acompanhada || simOpen.has(t.mint) || !t.candlesAt || now - t.candlesAt >= CANDLE_REFRESH_MIN * 60000)
      // moeda que deu "limite de consultas" espera 30 min (20/11: a ANGSTIPAN, morta, travava as velas de todas as outras)
      .filter((t) => !t.candlesFailAt || now - t.candlesFailAt >= 30 * 60000)
      .sort((a, b) => rank(b) - rank(a) || (a.candlesAt || 0) - (b.candlesAt || 0))
      .slice(0, MAX_CANDLE_CALLS);
    let geckoCalls = 0, geckoBlocked = false;
    for (const t of want) {
      // sem o GeckoTerminal nesta rodada (bloqueado ou no limite), só a Jupiter
      const pair = geckoBlocked || geckoCalls >= MAX_GECKO_CALLS ? null : t.pairAddress;
      let src = null;
      try {
        const c = await (api.getCandlesFor ? api.getCandlesFor(t.mint, pair) : api.getCandles(t.pairAddress));
        src = c?.src || (api.getCandlesFor ? null : 'gecko');
        if (c && c.length) { t.candles = c; t.candlesAt = now; delete t.candlesFromHist; delete t.candlesFailAt; }
      } catch (e) {
        src = 'gecko';
        log(`Velas de ${t.symbol} indisponíveis: ${e.message}`, true);
        if (e.rateLimited) { t.candlesFailAt = now; geckoBlocked = true; } // pula só esta moeda; as outras seguem pela Jupiter
      }
      if (src === 'gecko') geckoCalls++;
      if (api.sleep) await api.sleep(300); // 30/11: o espaçamento do GeckoTerminal agora fica no getJson (2,5 s entre consultas)
    }
  }
  // Par sem velas no GeckoTerminal (ex.: contra uma ação tokenizada): monta velas de 5 min com os preços guardados a cada rodada
  for (const t of Object.values(tokens)) {
    if ((t.candles?.length && !t.candlesFromHist) || !(t.hist?.length >= 12) || !(monitored(t))) continue;
    if (t.candlesAt && now - t.candlesAt < 30 * 60000 && !t.candlesFromHist) continue;
    let prev = t.hist[0][1];
    t.candles = t.hist.slice(-72).map(([ms, px]) => { const c = [ms, prev, Math.max(prev, px), Math.min(prev, px), px, 0]; prev = px; return c; });
    t.candlesFromHist = true;
  }
  // Formato atualizado; aprovada que "morreu" sai do radar
  for (const t of Object.values(tokens)) {
    if (!t.candles || !(t.status === 'aprovada' || t.held)) continue;
    t.shape = chartShape(t.candles);
    if (!t.held && t.status === 'aprovada' && t.shape.tipo === 'morta' && !newlyApproved.includes(t)) {
      t.status = 'reprovada'; t.rejectedAt = now; t.reasons = [`Formato do gráfico: ${t.shape.msg}`];
      log(`SAIU DO RADAR: ${t.symbol} (${t.shape.msg})`);
    }
  }

  T('velas');
  // 5c2. Compras falsas: o alerta fica 30 min depois da última vez que o padrão apareceu (sem piscar Perigo/Segura
  // quando a conta fica em cima do limite de 80%, caso JALU 17/11)
  for (const t of Object.values(tokens)) {
    const f = fakeBuys(t.periods);
    // 20/11: em moeda já sem liquidez a marcação não ajuda (7 de 9 em 19/11). Mínimo em regrasEmTeste.compraFalsa.liquidezMinUsd
    const liqMin = cfg.regrasEmTeste?.compraFalsa?.liquidezMinUsd ?? 0;
    if (f && (t.liquidityUsd || 0) >= liqMin) {
      // registro de cada marcação nova (preço e liquidez da hora) para a análise medir acertos e alarmes falsos
      if (!t.compraFalsa) state.compraFalsaLog = [...(state.compraFalsaLog || []), { mint: t.mint, symbol: t.symbol, at: now, px: t.priceUsd, liq: t.liquidityUsd, status: t.status, held: !!t.held }].filter((x) => now - x.at < 7 * 86400000).slice(-300);
      t.compraFalsa = { at: now, msg: f.msg, desde: t.compraFalsa?.desde || now };
    }
    else if (t.compraFalsa && now - t.compraFalsa.at > 30 * 60000) delete t.compraFalsa;
  }
  T('compras falsas');
  // 5c3. 04/12 (pedido da Kerah, caso SUZY): grupo entrando. Moeda subindo forte nos últimos 5 min tem as transações
  // olhadas (até porRodada por rodada, cada uma no máximo a cada 5 min). Só marca, registra em state.grupoLog e entra
  // na simulação do grupo (simGrupo). Não compra de verdade
  const GE = cfg.regrasEmTeste?.grupoEntrando || {};
  const grupoNovos = [];
  if (GE.ligado && api.getTrades) {
    const fila = Object.values(tokens).filter((t) => t.lastChecked === now && t.pairAddress && (t.liquidityUsd || 0) >= (GE.liquidezMinUsd ?? 10000)
      && Number(t.periods?.m5?.chg) >= (GE.altaM5Pct ?? 15) && (t.periods?.m5?.buys || 0) >= (GE.comprasM5Min ?? 20) && now - (t.grupoAt || 0) >= 5 * 60000)
      .sort((a, b) => Number(b.periods.m5.chg) - Number(a.periods.m5.chg)).slice(0, GE.porRodada ?? 2);
    for (const t of fila) {
      t.grupoAt = now;
      try {
        const g = grupoEntrando(await api.getTrades(t.pairAddress), GE, now);
        if (!g) continue;
        const novo = !t.grupo || now - t.grupo.at > 30 * 60000;
        t.grupo = { ...g, at: now, desde: novo ? now : t.grupo.desde };
        if (novo) {
          state.grupoLog = [{ mint: t.mint, symbol: t.symbol, at: now, px: t.priceUsd, liq: t.liquidityUsd, status: t.status, carteiras: g.carteiras, compras: g.compras, usd: g.usd, lista: g.lista }, ...(state.grupoLog || [])].filter((x) => now - x.at < 7 * 86400000).slice(0, 200);
          log(`GRUPO ENTRANDO: ${t.symbol} (${g.carteiras} carteiras, ${g.compras} compras de ~US$ ${g.usd} em poucos segundos)`);
          grupoNovos.push(t);
        }
      } catch (e) { log(`Grupo entrando: transações de ${t.symbol} indisponíveis (${e.message})`, true); break; }
    }
  }
  if (GE.ligado || state.simGrupo?.open?.length) { try { simGrupo({ state, tokens, cfg, now, log, novos: GE.simulacao === false ? [] : grupoNovos }); } catch (e) { log(`Simulação do grupo falhou: ${e.message}`, true); } }
  T('grupo entrando');
  // 5c4. 04/12 (pedido da Kerah, caso Terrainia): dinheiro saindo nas moedas que ela tem. Até 4 por rodada (as de maior
  // valor), cada uma no máximo a cada 4 min. Duas medidas seguidas (com 4 a 15 min entre elas) com saída forte em dinheiro
  // = aviso no celular (no máximo 1 a cada 30 min por moeda), mesmo que a contagem de compras esteja maior
  if (api.getTrades) {
    const vale = (t) => (t.heldAmount || 0) * (t.priceUsd || 0);
    const fila = Object.values(tokens).filter((t) => t.held && t.pairAddress && vale(t) >= (cfg.venda?.valorMinimoUsd ?? 1) && now - (t.fluxo?.at || 0) >= 4 * 60000)
      .sort((a, b) => vale(b) - vale(a)).slice(0, 4);
    for (const t of fila) {
      try {
        const f = fluxoDinheiro(await api.getTrades(t.pairAddress), now);
        if (!f) continue;
        const ant = t.fluxo; t.fluxo = f;
        const seguidas = ant && now - ant.at <= 15 * 60000 && saidaForte(ant, t.liquidityUsd) && saidaForte(f, t.liquidityUsd);
        if (seguidas && now - (t.fluxoAvisoAt || 0) >= 30 * 60000) {
          t.fluxoAvisoAt = now;
          const m2 = (x) => `US$ ${x.toFixed(x < 10 ? 2 : 0).replace('.', ',')}`;
          log(`DINHEIRO SAINDO: ${t.symbol} (5 min: ${f.nC} compras de ~${m2(f.mediaC)} x ${f.nV} vendas de ~${m2(f.mediaV)}, saíram ${m2(-f.saldoUsd)} a mais)`);
          // 04/12: no perfil Radar, dinheiro saindo também fecha a posição
          if (t.radarPos && trader?.canSell && state.autoVenda?.on !== false && !(SEGURADAS.get(t.mint) > Date.now())) {
            try { const r = await trader.sellAll(t.mint); if (!r.nada) log(`VENDEU 100% de ${t.symbol} por ${r.outSol.toFixed(4)} SOL (perfil Radar: dinheiro saindo, tx ${r.sig.slice(0, 8)}...)`); }
            catch (e) { log(`Venda de ${t.symbol} (dinheiro saindo) falhou: ${e.message}`, true); }
          }
          await avisar({ titulo: `💸 ${t.symbol}: está saindo mais dinheiro do que entrando`, texto: `5 min: ${f.nC} compras de ~${m2(f.mediaC)} x ${f.nV} vendas de ~${m2(f.mediaV)}. Saíram ${m2(-f.saldoUsd)} a mais, pela 2ª medida seguida. Você tem ${m2(vale(t))} nela.`, mint: t.mint, chave: `fluxo-${t.mint}-${Math.floor(now / 1800000)}` });
        }
      } catch (e) { log(`Dinheiro saindo: transações de ${t.symbol} indisponíveis (${e.message})`, true); break; }
    }
  }
  // 5d. Sinais de entrada (radar) e de saída (suas posições), com as lições dos vídeos
  let trailDaVigia = {}; try { trailDaVigia = JSON.parse(await (await import('node:fs/promises')).readFile('/tmp/faro-vigia.json', 'utf8')).trailVivo || {}; } catch { /* vigia sem memória */ }
  const rrMin = cfg.simulacao?.riscoRetornoMin || 2;
  const SG = cfg.sinais || {};
  const opsOf = (mint) => (state.wallet?.ops || []).filter((o) => o.mint === mint && o.tokens).sort((a, b) => a.at - b.at);
  // 11/12: máxima e mínima de cada moeda com retrato do raio-x (por 3 dias), para saber depois se subiu ou deu golpe
  for (const [mint, h] of Object.entries(rxHist)) {
    if (now - (h.primeiro || 0) > 3 * 86400000) { delete rxHist[mint]; continue; }
    const tk = tokens[mint]; if (!tk) continue;
    for (const c of (tk.candles || [])) if (c[0] >= (h.primeiro || 0) - 60000) { if (c[2] > (h.max || 0)) { h.max = c[2]; h.maxAt = c[0]; } if (c[3] > 0 && !(c[3] >= (h.min ?? Infinity))) { h.min = c[3]; h.minAt = c[0]; } }
    if (tk.priceUsd > 0) { h.agora = tk.priceUsd; if (tk.priceUsd > (h.max || 0)) { h.max = tk.priceUsd; h.maxAt = now; } if (!(tk.priceUsd >= (h.min ?? Infinity))) { h.min = tk.priceUsd; h.minAt = now; } }
  }
  // 10/12 (Kerah: "quantos sinais de boa entrada hoje e quanto subiram depois?"): histórico dos avisos "Boa entrada",
  // com o preço no aviso, a máxima depois dele e o preço agora. Vai no sim-dados.json para o relatório.
  // Na primeira vez, começa pelos sinais que as moedas ainda guardam (t.boa, últimas 24 h)
  if (!Array.isArray(state.sinaisBoa)) state.sinaisBoa = Object.values(tokens).filter((t) => t.boa?.at && t.boa.px > 0)
    .map((t) => ({ tipo: 'entrada', at: t.boa.at, mint: t.mint, symbol: t.symbol, px: t.boa.px, max: t.boa.max || t.boa.px, maxAt: null, nota: t.score ?? null, origem: 'guardado na moeda' }));
  for (const e of state.sinaisBoa) {
    const tk = tokens[e.mint]; if (!tk || now - e.at > 48 * 3600000) continue;
    const altas = (tk.candles || []).filter((x) => x[0] >= e.at - 60000);
    for (const c of altas) { if (c[2] > e.max) { e.max = c[2]; e.maxAt = c[0]; } if (c[3] > 0 && !(c[3] >= (e.min ?? Infinity))) { e.min = c[3]; e.minAt = c[0]; } }
    if (tk.priceUsd > e.max) { e.max = tk.priceUsd; e.maxAt = now; }
    if (tk.priceUsd > 0 && !(tk.priceUsd >= (e.min ?? Infinity))) { e.min = tk.priceUsd; e.minAt = now; }
    e.agora = tk.priceUsd ?? e.agora ?? null; e.agoraAt = now; e.status = tk.status || null;
  }
  for (const t of Object.values(tokens)) {
    if (!t.candles?.length) continue;
    const p5 = t.periods?.m5 || {};
    // Último "Boa entrada" da moeda: guarda o preço e a máxima depois dele (para não repetir sinal que não andou)
    if (t.boa && now - t.boa.at >= (SG.repeticaoJanelaHoras ?? 24) * 3600000) delete t.boa;
    if (t.boa) t.boa.max = Math.max(t.boa.max || 0, t.priceUsd || 0, ...t.candles.filter((x) => x[0] >= t.boa.at).map((x) => x[2]));
    const ctx = { px: t.priceUsd, buys5: p5.buys, sells5: p5.sells, safety: t.safety?.level, shape: t.shape?.tipo, rrMin,
      score: t.score, notaMin: SG.notaMinima ?? 0, boaPrev: t.boa, now, repetirSeSubiuPct: SG.naoRepetirSeNaoSubiuPct ?? 10, repetirHoras: SG.repeticaoJanelaHoras ?? 24 };
    const prev = t.sinal;
    { const sp = splitScore(t); if (sp) { t.qualidade = sp.qualidade; t.movimento = sp.movimento; } }
    let sig = null;
    if (t.held && t.position?.known && t.position.avgPriceUsd > 0) {
      // início da posição aberta = primeira compra depois da última vez que zerou
      let net = 0, start = null;
      for (const o of opsOf(t.mint)) { if (net <= 0 && o.tokens > 0) start = o.at; net += o.tokens; if (net <= 0) start = null; }
      const entryAt = start || t.heldSince || now;
      const SM = smDaCompra(cfg.venda, abertasJeito().find((c) => c.mint === t.mint)); // 01/01: nas compras do perfil Kerah liga em +50%
      if (t.trail && SM.kerah && t.trail.liga !== SM.ativarPct) delete t.trail; // linha calculada pela regra antiga
      // 30/11 (PUMPCAT): no Segurar não há stop móvel. Antes ele era calculado e apagado toda rodada, e o log repetia
      // "STOP MÓVEL ligado: garante +40%" com a moeda a -80%
      if (SM?.ligado && !t.segurar) {
        const vivo = trailDaVigia?.[t.mint], mesma = vivo?.stop > 0 && Math.abs(vivo.ent / t.position.avgPriceUsd - 1) < 0.05; // 30/12: o painel mostra o stop que a vigia já subiu
        const prevStop = Math.max(t.trail?.entryAt === entryAt ? t.trail.stop : 0, mesma ? vivo.stop : 0);
        const tr = trailStop(t.candles, { entryPx: t.position.avgPriceUsd, entryAt, peak: Math.max(t.trail?.entryAt === entryAt ? t.trail.peak || 0 : 0, t.priceUsd || 0) }, SM, prevStop);
        if (tr) { if (tr.ativo && !(prevStop > 0)) log(`STOP MÓVEL ligado em ${t.symbol}: garante +${tr.travadoPct.toFixed(0)}%`); t.trail = { ...tr, entryAt, liga: SM.ativarPct }; }
      } else delete t.trail;
      ctx.trail = t.trail;
      // 26/11: posição no modo Segurar não tem sinal de saída (nem "bateu o stop móvel")
      await relerValidadas();
      if (t.segurar && (t.segurar.alvoPct ?? 0) >= 1000) { delete t.trail; const rp = t.segurar.alvoPct > 1000 ? t.segurar.alvoPct - 1000 : 0; sig = { tipo: 'saida', fase: 'segurar', titulo: rp ? `Recuperar: vende em ${rp}% do preço de compra` : 'Só venda manual', msg: rp ? `Modo Recuperar: sem stop. O robô vende quando o preço voltar a ${rp}% do que você pagou.` : 'Modo Só manual: o robô não vende esta moeda por nada. Só você, à mão.', key: 'segurar' }; }
      else if (t.segurar) { delete t.trail; sig = { tipo: 'saida', fase: 'segurar', titulo: (t.segurar.alvoPct ?? 150) === 999 ? 'Segurando sem limite (Infinito)' : `Segurando até +${t.segurar.alvoPct ?? 150}%`, msg: `Modo Segurar: o robô vende quando chegar no alvo ou se cair ${cfg.perfis?.segurar?.segurar?.stopPct ?? 40}% da sua entrada.`, key: 'segurar' }; }
      else if (VAL_MAP.has(t.mint)) { delete t.trail; const PV = cfg.seguir?.compraAuto?.perfilValidado || {}; const RC = PV.recuperar || {}; const MS = PV.modoSoSubida || {}; sig = VAL_MAP.get(t.mint).kerah ? { tipo: 'saida', fase: 'validado', titulo: 'Cópia da 💎: sai junto com ela', msg: `Comprada junto com a carteira 💎 ${(VAL_MAP.get(t.mint).carteiraEnd || '').slice(0, 4)}. Vende quando ela vender ou no stop de -${PV.stopPct ?? 15}%.`, key: 'validado' } : MS.ligado ? { tipo: 'saida', fase: 'validado', titulo: `Cópia validada (modo Só Subida): caiu -${MS.stopPct ?? 5}%, segura até voltar`, msg: `Cópia de carteira (modo Só Subida): caiu ${MS.stopPct ?? 5}% da nossa entrada, NÃO vende — segura até voltar: vende a +${MS.voltaPct ?? 25}% ou no preço de entrada se voltar e cair de novo. Sem stop. Subindo: bateu +${MS.metaPct ?? 100}%, vende tudo; antes disso, na alta só sai se aparecer o Saia (não segue a venda dela). Sem parcial e sem fechamento forçado.`, key: 'validado' } : RC.ligado ? { tipo: 'saida', fase: 'validado', titulo: `Cópia validada: recupera o investido a +${RC.alvoPct ?? 50}%`, msg: `Cópia de carteira (perfil validado): a +${RC.alvoPct ?? 50}% vende ${Math.round((RC.fracao ?? 2 / 3) * 100)}% e recupera a entrada; o resto sai no Saia ou quando ela vender. Sem stop e sem fechamento forçado.`, key: 'validado' } : { tipo: 'saida', fase: 'validado', titulo: `Cópia validada: meta de +${PV.metaPct ?? 25}%`, msg: `Cópia de carteira (perfil validado): sai quando ela vender${PV.metaPct > 0 ? `, na meta de +${PV.metaPct}%` : ''}, em ${PV.fecharMin ?? 15} min ou no stop de -${PV.stopPct ?? 40}%.`, key: 'validado' }; }
      else { const x = exitSignal(t.candles, { entryPx: t.position.avgPriceUsd, entryAt }, ctx); if (x) sig = { tipo: 'saida', ...x }; }
    } else if (t.status === 'aprovada' || (t.status === 'aguardando' && (t.score || 0) >= 75) || reentryOpen(t) || curveOn(t) || t.favorita || t.acompanhada) {
      sig = { tipo: 'entrada', ...entrySignal(t.candles, ctx) };
      // Subida saudável (aula de análise técnica): moeda segura que sobe sem corrigir até a zona. Vale para o Conservador
      // A trava é a QUALIDADE (segurança e holders), não a nota total: o movimento é o próprio gráfico que o sinal lê
      const qual = splitScore(t)?.qualidade ?? 0;
      if (!sig.boa && SG.tendencia?.ligado !== false) {
        const te = trendEntry(t.candles, { ...ctx, score: qual, safety: securityOk(t) && (t.checks || []).every((k) => k.ok !== false) ? 'ok' : 'warn', notaTendencia: SG.tendencia?.qualidadeMinima ?? 70 });
        if (te) sig = { tipo: 'entrada', ...te };
      }
      // Rompimento de base (aula: rompimento com volume explodindo): mesmas travas da subida saudável
      if (!sig.boa && SG.rompimentoBase?.ligado !== false && securityOk(t) && (t.checks || []).every((k) => k.ok !== false)
        && qual >= (SG.rompimentoBase?.qualidadeMinima ?? 70) && !['morta', 'reta'].includes(t.shape?.tipo)) {
        const bb = baseBreakout(t.candles, { ...ctx, safety: 'ok' });
        if (bb) sig = { tipo: 'entrada', ...bb };
      }
      // Rompimento (só simulação): guarda à parte, não mexe no sinal principal nem na compra real
      const br = breakoutSignal(t.candles, ctx);
      if (br) { if (!t.romp || t.romp.key !== br.key) { t.romp = { ...br, at: now }; log(`ROMPIMENTO (simulação): ${t.symbol}`); } }
      else if (t.romp && now - t.romp.at > 15 * 60000) delete t.romp;
      // Sinal do perfil agressivo (só quando o normal não é "boa"): zona com risco/retorno menor, 38,2% em tendência forte,
      // rompimento de base ou rompimento curto. A simulação do agressivo usa sempre; a compra real só com o perfil ligado.
      const rrAgr = cfg.perfis?.agressivo?.simulacao?.riscoRetornoMin ?? 1.5;
      const ctxA = { ...ctx, rrMin: rrAgr, buyRatioH1: t.buyRatioH1 };
      let ag = null;
      if (!sig.boa) {
        const z = entrySignal(t.candles, ctxA);
        // 20/11: entrada rasa (38,2%) e rompimento curto desligáveis (sinais.entradaRasa / sinais.rompimentoCurto). Até 19/11:
        // 38,2% com 5 entradas e 5 perdas, rompimentos com 6 e 6 no Agressivo
        const rasaOn = SG.entradaRasa?.ligado !== false, rompCurtoOn = SG.rompimentoCurto?.ligado !== false;
        ag = z.boa ? z : (rasaOn && shallowEntry(t.candles, ctxA)) || baseBreakout(t.candles, ctxA) || (rompCurtoOn && t.romp && now - t.romp.at <= 10 * 60000 ? t.romp : null);
      }
      // Trava "pico já passou": vale para o sinal, a compra real e a simulação (normal e agressivo)
      const PP = SG.picoPassou;
      if (PP?.ligado && (sig.boa || sig.notaBaixa || ag?.boa)) {
        const top = Math.max(0, ...t.candles.map((x) => x[2]));
        const ti = t.candles.findIndex((x) => x[2] === top);
        if (top > 0 && (!t.ath || top > t.ath.px)) t.ath = { ...(t.ath || {}), px: top, at: t.candles[ti][0] };
        if (!t.ath?.full && api.getPeak) {
          const pk = await api.getPeak(t.mint);
          if (pk && (!t.ath || pk.px > t.ath.px)) t.ath = { px: pk.px, at: pk.at };
          if (t.ath && pk) t.ath.full = true;
        }
        const pp = peakPassed(t.priceUsd, t.ath, now, PP);
        if (pp) {
          if (sig.boa || sig.notaBaixa) { if (t.sinal?.fase !== 'pico-passou') log(`PICO JÁ PASSOU: ${t.symbol} está ${pp.abaixo.toFixed(0)}% abaixo do topo (há ${Math.round(pp.ha)} min). Não compra.`); sig = { ...sig, boa: false, notaBaixa: false, fase: 'pico-passou', titulo: 'Pico já passou', msg: pp.msg }; }
          if (ag?.boa) ag = null;
        }
      }
      if (ag) {
        const pa = t.sinalAgr;
        t.sinalAgr = { tipo: 'entrada', ...ag, at: pa && pa.key === ag.key && pa.fase === ag.fase ? pa.at : now };
        if (t.sinalAgr.at === now) log(`SINAL (agressivo): ${t.symbol} - ${ag.titulo}`);
      } else delete t.sinalAgr;
    }
    if (!sig) { delete t.sinal; continue; }
    // "desde" muda só quando a fase muda (para o painel avisar uma vez)
    sig.at = prev && prev.tipo === sig.tipo && prev.fase === sig.fase && prev.key === sig.key ? prev.at : now;
    t.sinal = sig;
    // 21/11 (pedido da Kerah): favorita chegou na zona de Fibonacci de 50% a 61,8% da subida: avisa no celular,
    // uma vez por correção (a chave do sinal muda quando a moeda faz um topo novo)
    if (t.favorita && !t.held && sig.tipo === 'entrada' && sig.retr >= 0.48 && sig.retr <= 0.64 && t.favZona !== (sig.key || '')) {
      t.favZona = sig.key || '';
      const r = Math.round(sig.retr * 1000) / 10;
      log(`FAVORITA NA ZONA: ${t.symbol} corrigiu ${String(r).replace('.', ',')}% da subida`);
      await avisar({ titulo: `Favorita na zona 50-61,8%: ${t.symbol}`, texto: `Corrigiu ${String(r).replace('.', ',')}% da subida. ${sig.boa ? 'E já deu Boa entrada.' : 'Ainda esperando a reação (vela verde e compras) para a Boa entrada.'}`, mint: t.mint, chave: `favzona-${t.mint}-${sig.key || now}` });
    }
    // 19/11: moeda do Radar na zona (ou travada) sem virar "Boa entrada": anota o motivo quando ele muda
    if (sig.tipo === 'entrada' && !sig.boa && !t.held && t.status === 'aprovada' && ['zona', 'pico-passou', 'repetido'].includes(sig.fase)) {
      const mot = sig.fase === 'pico-passou' ? ['pico já passou'] : sig.fase === 'repetido' ? ['sinal repetido'] : sig.faltou?.length ? sig.faltou : [sig.titulo];
      const k = `${sig.fase}|${mot.map((x) => x.replace(/\(.*\)/, '')).join(',')}`;
      if (t.zonaMot !== k) {
        t.zonaMot = k;
        t.zonaHist = [...(t.zonaHist || []), { at: now, px: t.priceUsd, fase: sig.fase, faltou: mot }].slice(-30);
        log(`NA ZONA SEM ENTRADA: ${t.symbol} - ${mot.join('; ')}`);
      }
    } else if (t.zonaMot && !(sig.tipo === 'entrada' && sig.fase === 'zona')) delete t.zonaMot;
    if (sig.tipo === 'entrada' && (sig.boa || sig.notaBaixa) && sig.at === now) t.boa = { at: now, px: t.priceUsd, max: t.priceUsd, key: sig.key };
    if (t.held && sig.tipo === 'saida' && sig.at === now) avisoVivo({ ...t, sinal: sig });
    if (sig.at === now && (sig.boa || sig.bom || sig.ruim)) log(`SINAL: ${t.symbol} - ${sig.titulo}`);
    // 10/12 (Kerah): guarda também os sinais de SAÍDA (só aparecem com a moeda na carteira), para ver depois se a moeda
    // caiu mesmo depois do aviso (mínima e máxima depois dele) e quanto teria dado vender ali
    if (sig.tipo === 'saida' && sig.at === now && ['sair', 'realizar', 'proteger', 'exaustao'].includes(sig.fase)) {
      const ent = t.position?.avgPriceUsd || null;
      state.sinaisBoa.push({ tipo: 'saida', at: now, mint: t.mint, symbol: t.symbol, fase: sig.fase, sinal: sig.titulo || null, px: t.priceUsd, max: t.priceUsd, maxAt: now, min: t.priceUsd, minAt: now,
        entradaPx: ent, ganhoNoSinalPct: ent > 0 && t.priceUsd > 0 ? Math.round((t.priceUsd / ent - 1) * 1000) / 10 : null, origem: 'aviso' });
      state.sinaisBoa = state.sinaisBoa.slice(-1500);
    }
    if (sig.tipo === 'entrada' && sig.boa && sig.at === now && t.status === 'aprovada' && !t.held)
    { state.sinaisBoa.push({ tipo: 'entrada', at: now, mint: t.mint, symbol: t.symbol, px: t.priceUsd, max: t.priceUsd, maxAt: now, min: t.priceUsd, minAt: now, mcap: t.mcapUsd ?? null, idadeMin: t.ageMin ?? null, qualidade: t.qualidade ?? null, nota: t.score ?? null, sinal: sig.titulo || null, origem: 'aviso' }); state.sinaisBoa = state.sinaisBoa.slice(-1500);
      await avisar({ titulo: `Boa entrada: ${t.symbol}`, texto: [sig.titulo, sig.msg].filter(Boolean).join('. '), mint: t.mint, chave: `boa-${t.mint}-${sig.key || now}` }); }
  }

  T('sinais');
  // 6b. Venda no lucro: posições pequenas (sem ordem limite possível) vendem 100% ao bater o alvo
  if (trader?.canTakeProfit) {
    const L = cfg.venda.lucro;
    // 30/12 17:45 (Kerah, Paidper): as compras do perfil Kerah e das carteiras vendem METADE em +100% pela vigia. Elas não têm
    // "radarPos" aqui na rodada, então a rodada venderia 100% na meta (e o resto, depois da metade)
    const daVigia = new Set([...(await mintsAuto().catch(() => [])), ...(await import('./onda.mjs').then((m) => m.mintsOnda()).catch(() => []))]), perfilRadar = ['radar', 'jeito'].includes(state.perfil?.name);
    for (const t of Object.values(tokens)) {
      const p = t.position;
      if (daVigia.has(t.mint) || (perfilRadar && Math.max(p?.lastBuyAt || 0, t.heldSince || 0) >= (state.perfil?.at || 0))) continue;
      if (!t.held || t.segurar || t.radarPos || !p?.known || t.takeProfit?.ok || (t.takeProfit?.tries || 0) >= 3) continue; // 04/12: perfil Radar vende metade em +100% (vigia)
      if (!(p.costOpenUsd > 0) || !((t.heldAmount || 0) * (t.priceUsd || 0) >= (cfg.venda?.valorMinimoUsd ?? 1)) || p.costOpenUsd >= L.ateUsd || !(p.openPnlPct >= L.alvoPct)) continue;
      log(`LUCRO em ${t.symbol}: +${p.openPnlPct.toFixed(0)}% (investido US$ ${p.costOpenUsd.toFixed(2)}). Vendendo 100%...`);
      try {
        const r = await trader.sellAll(t.mint);
        t.takeProfit = { ok: true, at: now, sig: r.sig, outSol: r.outSol, pct: p.openPnlPct };
        log(r.nada ? `Nada de ${t.symbol} para vender.` : `VENDEU 100% de ${t.symbol} no lucro por ${r.outSol.toFixed(4)} SOL (tx ${r.sig.slice(0, 8)}...)`);
      } catch (e) {
        t.takeProfit = { ok: false, at: now, tries: (t.takeProfit?.tries || 0) + 1, erro: e.message };
        log(`Venda no lucro de ${t.symbol} falhou: ${e.message}`, true);
      }
    }
  }
  for (const t of Object.values(tokens)) {
    const a = t.takeProfit; if (!a || !t.safety) continue;
    const alert = a.ok
      ? { id: 'lucro-auto', level: 'warn', at: a.at, msg: `Robô vendeu 100% no lucro (+${a.pct.toFixed(0)}%)${a.outSol ? ` por ${a.outSol.toFixed(4)} SOL` : ''}`, sig: a.sig }
      : { id: 'lucro-auto', level: 'warn', msg: `Bateu o alvo de lucro, mas a venda falhou: ${a.erro}. Venda manualmente!` };
    if (a.ok) alert.level = 'info';
    t.safety = mergeSafety(t.safety, [alert, ...t.safety.alerts.filter((x) => x.id !== 'lucro-auto')], now);
  }

  T('venda no lucro');
  // 6c. O que a vigia rápida fez entre as rodadas
  let vig = null;
  try { vig = JSON.parse(await (await import('node:fs/promises')).readFile('/tmp/faro-vigia.json', 'utf8')); } catch {}
  // 20/11: simulação da entrada rápida (vigia de entrada, só simulação) vai para os dados do painel
  try {
    const er = JSON.parse(await (await import('node:fs/promises')).readFile('/tmp/faro-entrada.json', 'utf8'));
    if (er && Array.isArray(er.closed)) state.simRapida = { open: er.open || [], closed: (er.closed || []).slice(0, 300), stats: er.stats, startedAt: er.startedAt, updatedAt: er.updatedAt };
    // 30/11: scalp (só simulação)
    if (er?.scalp && Array.isArray(er.scalp.closed)) state.simScalp = { open: er.scalp.open || [], closed: er.scalp.closed.slice(0, 300), stats: er.scalp.stats, startedAt: er.scalp.startedAt, updatedAt: er.updatedAt };
  } catch {}
  for (const [mint, a] of Object.entries(vig?.sold || {})) {
    const t = tokens[mint]; if (!t || !a || t.watchSell?.at === a.at) continue;
    t.watchSell = a;
    // Saiu no stop (perda, móvel ou queda forte): a moeda segue vigiada para uma possível reentrada no fundo
    if (a.ok && ['stop-perda', 'stop-movel', 'vigia'].includes(a.kind)) t.reentry = { at: a.at, kind: a.kind, exitPx: t.priceUsd || null };
    if (a.ok) log(`Vigia vendeu 100% de ${t.symbol}: ${a.why}${a.outSol ? ` (${a.outSol.toFixed(4)} SOL)` : ''}`);
  }
  // Vendas parciais da escada de realização (+30% / +50% / +80%)
  for (const a of vig?.partial || []) {
    const t = tokens[a.mint]; if (!t || (t.partials || []).some((x) => x.sig === a.sig)) continue;
    t.partials = [...(t.partials || []), a].slice(-10);
    log(`Vigia vendeu ${a.frac}% de ${t.symbol}: ${a.why}${a.outSol ? ` (${a.outSol.toFixed(4)} SOL)` : ''}`);
    t.safety = mergeSafety(t.safety, [{ id: 'parcial-' + a.sig.slice(0, 8), level: 'info', at: a.at, msg: `Robô realizou lucro: vendeu ${a.frac}% do que sobrou por ${a.outSol?.toFixed(4)} SOL. Motivo: ${a.why}. O resto segue com o stop móvel.`, sig: a.sig }]);
  }
  for (const t of Object.values(tokens)) {
    const a = t.watchSell; if (!a || !t.safety || a.dust) continue; // resto sem valor: sem aviso
    const msg = a.nada ? `A vigia ia vender (${a.why}), mas a moeda já tinha saído da carteira (venda feita antes, fora do robô)`
      : a.skipped ? `${a.kind === 'golpe' ? 'Golpe' : 'Sinal de venda'} (${a.why}), mas a operação é menor que US$ ${cfg.venda?.valorMinimoProtecaoUsd ?? 0.25}: não compensa vender`
      : a.ok ? `Robô vendeu 100%${a.outSol ? ` por ${a.outSol.toFixed(4)} SOL` : ''}. Motivo: ${a.why}`
      : `Vigia rápida tentou vender (${a.why}) e falhou: ${a.erro}. Venda manualmente!`;
    // Golpe no contrato = perigo; queda de liquidez = atenção; queda de preço ou lucro = só aviso (a moeda pode seguir viva)
    let lvl = a.kind === 'golpe' ? 'danger' : /liquidez/.test(a.why || '') ? 'warn' : 'info';
    // "LP destravada" com a liquidez ainda de pé no mercado: foi alarme falso do RugCheck, a moeda não fica marcada como perigo
    const falso = lpFalseAlarm(t, a);
    if (falso) lvl = 'info';
    t.safety = mergeSafety(t.safety, [{ id: 'vigia', level: a.skipped || a.nada ? 'info' : lvl, at: a.at, msg: falso ? `${msg} (depois se viu que foi alarme falso: a liquidez seguiu no mercado)` : msg, ...(a.sig ? { sig: a.sig } : {}) }, ...t.safety.alerts.filter((x) => x.id !== 'vigia')], now);
  }

  // 6c2. Valor por operação conforme a banca: SOL na carteira + valor das moedas abertas, em dólar
  {
    const solUsd = solRef() || 0; // 30/11: par contra PUMP (não SOL) dava SOL a US$ 0,003
    const held = Object.values(tokens).filter((t) => t.held).reduce((a, t) => a + (t.heldAmount || 0) * (t.priceUsd || 0), 0);
    const bancaUsd = state.wallet?.solBalance != null && solUsd ? state.wallet.solBalance * solUsd + held : null;
    const faixas = [...(cfg.compra?.faixas || [])].sort((a, b) => b.bancaMinUsd - a.bancaMinUsd);
    const faixa = bancaUsd != null ? faixas.find((f) => bancaUsd >= f.bancaMinUsd) : null;
    if (faixa && solUsd) cfg.compra.solPorCompra = +(faixa.usd / solUsd).toFixed(4);
    state.banca = { usd: bancaUsd, faixaUsd: faixa?.usd ?? null, solPorCompra: cfg.compra?.solPorCompra, at: now };
  }

  // 6c3. Recupera o SOL parado em contas de moeda zeradas (o aluguel que a compra pagou e a venda não devolveu)
  if (trader?.canClean && trader.closeEmpty) {
    state.contas = state.contas || { fechadas: 0, sol: 0, naoFecham: [] };
    try {
      const r = await trader.closeEmpty(cfg.venda?.contasPorRodada ?? 10, new Set(state.contas.naoFecham));
      if (r.closed) {
        state.contas.fechadas += r.closed; state.contas.sol = +(state.contas.sol + r.sol).toFixed(9); state.contas.at = now;
        log(`Recuperou ${r.sol.toFixed(4)} SOL fechando ${r.closed} conta(s) de moeda vazia${r.left > 0 ? ` (faltam ${r.left})` : ''}`);
      }
      if (r.bad?.length) state.contas.naoFecham = [...new Set([...state.contas.naoFecham, ...r.bad])].slice(-50);
    } catch (e) { log(`Não consegui fechar as contas vazias: ${e.message}`, true); }
  }

  T('vigia e banca');
  // 6d. Compra no sinal de boa entrada: interruptor (memo assinado pela sua carteira), simulação e compra real
  if (wallet && api.getMemos && api.txSigner) {
    try {
      const sw = await readSwitch(await api.getMemos(wallet), async (sig) => (await api.txSigner(sig)) === wallet);
      if (sw && (!state.autoCompra || state.autoCompra.sig !== sw.sig)) log(`Compra automática ${sw.on ? 'LIGADA' : 'DESLIGADA'} pelo painel`);
      if (sw) state.autoCompra = sw;
    } catch (e) { log(`Não consegui ler o interruptor da compra automática: ${e.message}`, true); }
    // 06/12 15:55 (Kerah): o mesmo interruptor "Compra auto" do painel liga/desliga a compra automática das carteiras
    // (laço ao vivo). Fica num arquivo pequeno que o laço lê a cada volta
    if (!process.env.GITHUB_ACTIONS && state.autoCompra) {
      try { const { mkdir: mk, writeFile: wf } = await import('node:fs/promises'); const dir = process.env.FARO_PUSH_DIR || '/var/lib/faro'; await mk(dir, { recursive: true }); await wf(`${dir}/compra-auto.json`, JSON.stringify({ on: state.autoCompra.on !== false, at: Date.now() })); } catch { /* sem arquivo: o laço segue o config */ }
    }
  }
  // Perfil de operação (Conservador ou Agressivo), trocado pelo painel com um memo assinado pela carteira
  if (wallet && api.getMemos && api.txSigner) {
    try {
      const pf = await readProfile(await api.getMemos(wallet), async (sig) => (await api.txSigner(sig)) === wallet);
      if (pf && (!state.perfil || state.perfil.sig !== pf.sig)) log(`Perfil de operação: ${pf.name.toUpperCase()} (trocado pelo painel)`);
      if (pf) state.perfil = pf;
    } catch (e) { log(`Não consegui ler o perfil de operação: ${e.message}`, true); }
    // 13/12 (modo Cópia): o laço ao vivo só compra a cópia com o perfil Cópia ligado; ele lê o perfil deste arquivo
    if (!process.env.GITHUB_ACTIONS && state.perfil?.name) {
      try { const { mkdir: mk, writeFile: wf } = await import('node:fs/promises'); const dir = process.env.FARO_PUSH_DIR || '/var/lib/faro'; await mk(dir, { recursive: true }); await wf(`${dir}/perfil.json`, JSON.stringify({ name: state.perfil.name, at: Date.now(), desde: state.perfil.at || null })); } catch { /* sem arquivo: a cópia não compra */ }
    }
  }
  // Favoritas enviadas pelo painel (memo assinado). Desde 28/11 só vale se ainda não existe a lista salva no servidor
  const favArq = api.lerFavs ? await api.lerFavs().catch(() => ({ at: 0 })) : { at: 0 };
  if (!(favArq.at > 0) && wallet && api.getMemos && api.txSigner) {
    try {
      const fv = await readFavs(await api.getMemos(wallet), async (sig) => (await api.txSigner(sig)) === wallet);
      if (fv && (!state.favs || state.favs.sig !== fv.sig)) { log(`Favoritas recebidas do painel: ${fv.mints.length}`); state.favsOut = []; }
      if (fv) state.favs = fv;
    } catch (e) { log(`Não consegui ler as favoritas: ${e.message}`, true); }
  }
  // 28/11: favoritas salvas no servidor pelo painel valem mais que o memo e não vencem em 24 h (ficam até ela tirar)
  {
    try {
      const ff = favArq;
      if (ff.at > 0) {
        if (!state.favs || state.favs.sig !== `painel-${ff.at}`) { log(`Favoritas do painel: ${ff.mints.length}`); state.favsOut = []; }
        state.favs = { mints: ff.mints, at: now, sig: `painel-${ff.at}`, painel: true };
      }
    } catch (e) { log(`Não consegui ler as favoritas do painel: ${e.message}`, true); }
  }
  // Favorita com golpe confirmado no contrato (mint/freeze/liquidez sumindo) sai da lista sozinha
  for (const t of Object.values(tokens)) if (t.favorita && (t.safety?.alerts || []).some((a) => a.level === 'danger' && ['rugged', 'mint', 'freeze', 'liq-sumiu'].includes(a.id))) {
    state.favsOut = [...new Set([...(state.favsOut || []), t.mint])]; delete t.favorita; log(`Favorita ${t.symbol} saiu da lista: golpe no contrato`);
  }
  const perfil = ['agressivo', 'segurar', 'radar', 'copia', 'jeito'].includes(state.perfil?.name) ? state.perfil.name : 'conservador';
  const cfgAgr = profileCfg(cfg, 'agressivo');
  // 21/11 (pedido da Kerah): perfil Segurar. Entra nos mesmos sinais do Conservador e segura até +alvoPct (150%):
  // sem stop, sem stop móvel, sem venda parcelada, sem venda por golpe. Só vale para as compras do robô feitas com ele
  const cfgSeg = profileCfg(cfg, 'segurar');
  const agrList = entryCandidates(tokens, cfgAgr, now, { agr: true });
  const buyList = entryCandidates(tokens, cfg, now);
  // Moedas que só vieram pelos rankings da Jupiter: por enquanto só Radar e simulação (config busca.jupiter.compraReal)
  // 02/12: moeda com aviso de venda dos donos (Raio-x de 8% a 12%) fica só na simulação, sem compra real
  // 04/12 (pedido da Kerah): perfil Radar. Compra a moeda assim que ela é aprovada no Radar (até aprovadaHaMaxMin min
  // depois), sem esperar sinal de entrada. Valor fixo por entrada (usdPorEntrada) e no máximo maxAbertas abertas
  const cfgRad = profileCfg(cfg, 'radar'), RAD = cfgRad.radar || cfg.perfis?.radar?.radar || {};
  const radarList = Object.values(tokens).filter((t) => t.status === 'aprovada' && !t.held && t.approvedAt && now - t.approvedAt <= (RAD.aprovadaHaMaxMin ?? 20) * 60000
    && t.safety?.level !== 'danger' && !t.raiox?.vendaAviso && (!t.soJupiter || cfg.busca?.jupiter?.compraReal === true) && t.pairAddress && t.dexId !== 'pumpfun') // curva da pump.fun: nunca compra
    .filter((t) => {
      // 04/12 (pedido da Kerah, caso qCAT): só entra se a moeda estiver SEGURANDO depois da aprovação. A que já caiu fica de fora
      const px = t.priceUsd, ap = t.entryPriceUsd, pk = Math.max(t.maxPriceUsd || 0, ap || 0), m5 = Number(t.periods?.m5?.chg);
      let why = null;
      const org = t.jup?.organicMax ?? t.jup?.organic;
      if (!(org >= (RAD.organicMin ?? 60))) why = org == null ? 'sem organic score da Jupiter' : `organic ${Math.round(org)} (mínimo ${RAD.organicMin ?? 60})`;
      else if (!(px > 0) || !(ap > 0)) why = 'sem preço da aprovação';
      else if (px < ap * (1 - (RAD.abaixoAprovacaoMaxPct ?? 10) / 100)) why = `${((1 - px / ap) * 100).toFixed(0)}% abaixo do preço da aprovação`;
      else if (pk > 0 && px < pk * (1 - (RAD.abaixoPicoMaxPct ?? 20) / 100)) why = `${((1 - px / pk) * 100).toFixed(0)}% abaixo do maior preço desde a aprovação`;
      else if (Number.isFinite(m5) && m5 <= -(RAD.queda5mMaxPct ?? 10)) why = `caiu ${Math.abs(m5).toFixed(0)}% em 5 min`;
      else if (t.fluxo && now - t.fluxo.at <= 10 * 60000 && saidaForte(t.fluxo, t.liquidityUsd)) why = 'dinheiro saindo';
      if (why && perfil === 'radar' && t.radarPulo !== why) { t.radarPulo = why; log(`${t.symbol}: perfil Radar não entra (${why}).`); }
      return !why;
    })
    .sort((a, b) => b.approvedAt - a.approvedAt);
  // 13/12 (modo Cópia, pedido da Kerah): no perfil Cópia o robô NÃO compra pelos próprios sinais; só a cópia das
  // carteiras ⭐ compra (laço ao vivo, scanner/seguir-auto.mjs). As simulações continuam rodando
  const realList = perfil === 'copia' || perfil === 'jeito' ? [] : (perfil === 'radar' ? radarList : (perfil === 'agressivo' ? agrList : buyList)).filter((t) => (!t.soJupiter || cfg.busca?.jupiter?.compraReal === true) && !t.raiox?.vendaAviso && !t.bloqueado);
  const realCfg = perfil === 'agressivo' ? cfgAgr : perfil === 'segurar' ? cfgSeg : perfil === 'radar' ? cfgRad : cfg;
  // 04/12: as 4 saídas do perfil Radar na simulação (sempre rodando, com ou sem o perfil ligado)
  try { simRadarVariantes({ state, tokens, cfg, now, log, candidatos: radarList, solUsd: solRef() || 0 }); } catch (e) { log(`Simulação das variantes do Radar falhou: ${e.message}`, true); }
  // Valor da entrada no perfil Radar: fixo em dólar (a compra usa cfg.compra.solPorCompra) e sem passar da reserva de SOL
  let radarSemSaldo = false;
  if (perfil === 'radar') {
    // 04/12 (Jeff): preço do SOL direto do par SOL/USDC (1 consulta por rodada); a referência pelas moedas é o plano B
    let solUsd = 0; try { solUsd = (api.getSolUsd && radarList.length ? await api.getSolUsd() : 0) || 0; } catch {}
    if (!solUsd) solUsd = solRef() || 0;
    if (solUsd) cfg.compra.solPorCompra = +((RAD.usdPorEntrada ?? 3) / solUsd).toFixed(4);
    const saldo = state.wallet?.solBalance;
    radarSemSaldo = saldo != null && saldo - cfg.compra.solPorCompra < (RAD.reservaSol ?? 0.02);
    if (radarSemSaldo && radarList.length && now - (state.radarSemSaldoLog || 0) > 30 * 60000) { state.radarSemSaldoLog = now; log(`Perfil Radar: sem saldo para nova entrada (${saldo.toFixed(4)} SOL, guarda ${RAD.reservaSol ?? 0.02} SOL para as vendas)`); }
  }
  // Teste (só simulação): nota da aprovação em vez da de agora, para sinais que a correção derrubou abaixo de 70
  const notaList = cfg.simulacao?.notaAprovacao?.ligado === false ? [] : entryCandidates(tokens, cfg, now, { byApproval: true }).filter((t) => !buyList.includes(t)).map((t) => ({ ...t, _notaAprov: true }));
  // Simulação: os mesmos sinais da compra real + (modo curva) moedas na curva da pump.fun com boa entrada
  const curveList = Object.values(tokens).filter((t) => curveOn(t) && !t.held && t.sinal?.tipo === 'entrada' && t.sinal.boa && now - (t.sinal.at || 0) <= 10 * 60000).map((t) => Object.assign(t, { _simCurva: true }));
  // rompimentos frescos (até 10 min) em moedas do radar, com as mesmas travas de segurança da lista de compra
  const rompList = Object.values(tokens).filter((t) => t.romp && now - t.romp.at <= 10 * 60000 && !t.held && t.status === 'aprovada' && t.safety?.level !== 'danger' && t.dexId !== 'pumpfun' && !buyList.includes(t));
  try { simStep({ state, tokens, candidates: [...buyList, ...curveList.filter((t) => !buyList.includes(t)), ...notaList], rompidas: rompList, cfg, now, log }); } catch (e) { log(`Simulação falhou: ${e.message}`, true); }
  // Maré do mercado (regra em teste): a maioria das moedas do Radar caindo no dia
  { const prevM = state.mare?.vermelha; state.mare = marketTide(tokens, now, cfg.regrasEmTeste?.mare);
    if (state.mare.vermelha !== !!prevM) log(`Maré do mercado: ${state.mare.vermelha ? 'VERMELHA' : 'normal'} (${state.mare.red} de ${state.mare.n} moedas do Radar caindo no dia)`); }
  // Perfil Crazy (só simulação): primeira correção depois do Radar, US$ 3, giro rápido
  try {
    const solUsdNow = solRef() || 0;
    simCrazy({ state, tokens, cfg, now, log, solUsd: solUsdNow });
  } catch (e) { log(`Simulação enlouquecida falhou: ${e.message}`, true); }
  // Simulação do perfil agressivo, sempre rodando ao lado (para comparar antes e depois de trocar)
  try { simStep({ state, key: 'simAgr', label: 'SIMULAÇÃO AGRESSIVO', tokens, candidates: agrList, rompidas: [], cfg: cfgAgr, now, log }); } catch (e) { log(`Simulação agressiva falhou: ${e.message}`, true); }
  // Simulação do perfil Segurar, sempre rodando ao lado (mesmas entradas do Conservador, sai só em +150%)
  if (cfgSeg.segurar?.ligado) { try { simStep({ state, key: 'simSeg', label: 'SIMULAÇÃO SEGURAR', tokens, candidates: buyList, rompidas: [], cfg: cfgSeg, now, log }); } catch (e) { log(`Simulação Segurar falhou: ${e.message}`, true); } }
  // 13/12 (unificação, do laboratório): compra real de sinais/Radar desligável por chave própria (compra.radarReal: false),
  // sem desligar a cópia das carteiras. Sem a chave, vale ligada (comportamento de sempre)
  if (trader?.canBuy && state.autoCompra?.on && realList.length && cfg.compra?.radarReal === false && now - (state.radarRealLog || 0) > 30 * 60000) { state.radarRealLog = now; log('Compra real de sinais/Radar DESLIGADA neste laboratório (compra.radarReal: false no config): a carteira fica só para a cópia das carteiras'); }
  if (trader?.canBuy && cfg.compra?.radarReal !== false && state.autoCompra?.on && realList.length && !radarSemSaldo) {
    try {
      const limits = buyLimits(state, tokens, realCfg, now);
      // 20/11 (GTE): RugCheck novo, sem cache, nas primeiras candidatas, antes de gastar SOL
      let okList = realList;
      if (api.getRugReport && limits.room > 0 && !limits.stopped) {
        okList = [];
        for (const t of realList.filter((x) => !limits.bought.has(x.mint) || limits.reentryOk?.has(x.mint)).slice(0, limits.room + 2)) {
          let r = null;
          try { r = await api.getRugReport(t.mint); } catch (e) { log(`RugCheck antes da compra falhou em ${t.symbol}: ${e.message}`, true); }
          // 19/12: lista negra de devs com o relatório novo; sem creator conhecido também não compra
          const crB = r?.creator || t.rug?.creator || t.criador || null;
          const why = BLq.motivoBloqueio({ mint: t.mint, creator: t.criador || null, donosMints: donosBloq }) || BLq.motivoBloqueio({ mint: t.mint, creator: crB, holders: Array.isArray(r?.topHolders) ? r.topHolders : null, donosMints: donosBloq, compra: true }) || await BLq.alertaEnvolvido(t.mint) || (crB && !BLq.donoPendente(t.mint) ? null : 'creator desconhecido (lista negra de devs)') || preBuyBlock(r, realCfg);
          if (why) {
            log(`COMPRA CANCELADA: ${t.symbol} - ${why}`);
            const tt = tokens[t.mint] || t; // a lista do agressivo é de cópias
            tt.safety = tt.safety || { level: 'ok', alerts: [] };
            tt.safety.alerts = [...(tt.safety.alerts || []).filter((a) => a.id !== 'pre-compra'), { id: 'pre-compra', level: 'danger', at: now, msg: `Compra automática cancelada: ${why}` }];
            tt.safety.level = 'danger';
          } else okList.push(t);
          if (okList.length >= limits.room) break;
        }
      }
      const trades = okList.length ? await trader.maybeBuy(okList, state, realCfg, log, limits) : [];
      state.trades.push(...trades);
      for (const x of trades.filter((y) => y.ok && y.sig)) await avisar({ titulo: `Robô comprou: ${x.symbol}`, texto: `Compra automática de ${(x.sol || 0).toFixed(4)} SOL no sinal de boa entrada. A vigia e os stops já estão protegendo.`, mint: x.mint, chave: `compra-${x.sig}` });
      // Compra feita agora: já entra na carteira desta rodada, com entrada e posição (antes só aparecia na rodada seguinte, 5 min depois)
      const okBuys = trades.filter((x) => x.ok && x.sig);
      // 26/11 (pedido da Kerah): de madrugada (horário de Brasília) a compra do Segurar entra no Normal; acordada, ela muda à mão
      const M = cfgSeg.segurar?.madrugada || {};
      const horaBR = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Sao_Paulo', hour: 'numeric', hourCycle: 'h23' }).format(new Date(now)));
      const madrugada = M.ligado !== false && horaBR >= (M.de ?? 0) && horaBR < (M.ate ?? 6);
      if (perfil === 'segurar' && madrugada) for (const b of okBuys) log(`${b.symbol}: comprada de madrugada (${horaBR}h) no perfil Segurar. Entra no Normal; dá para mudar o alvo no painel.`);
      if (perfil === 'segurar' && !madrugada) for (const b of okBuys) if (tokens[b.mint] && !tokens[b.mint].segurar) tokens[b.mint].segurar = { desde: now, alvoPct: cfgSeg.segurar?.alvoPct ?? 150, sig: b.sig };
      if (perfil === 'radar') for (const b of okBuys) if (tokens[b.mint]) { tokens[b.mint].radarPos = { desde: now, robo: true, sig: b.sig }; log(`${b.symbol}: comprada no perfil RADAR (US$ ${RAD.usdPorEntrada ?? 3}). Stop -${RAD.stopPct ?? 25}%, metade em +${RAD.metadeEmPct ?? 100}%, o resto sai com a saída do Radar ou -${RAD.quedaDoPicoPct ?? 35}% do pico.`); }
      if (okBuys.length && wallet && state.wallet && api.getRecentOps) {
        try {
          if (api.sleep) await api.sleep(2500);
          const recent = await api.getRecentOps(wallet, 8);
          let solUsdNow = null; try { solUsdNow = api.getSolUsd ? await api.getSolUsd() : null; } catch {}
          for (const b of okBuys) {
            if (perfil === 'segurar' && !madrugada && tokens[b.mint]) { tokens[b.mint].segurar = { desde: now, alvoPct: cfgSeg.segurar?.alvoPct ?? 150, sig: b.sig }; log(`${b.symbol}: comprada no perfil SEGURAR. Só vende em +${tokens[b.mint].segurar.alvoPct}%.`); }
            const op = recent.find((o) => o.sig === b.sig && o.mint === b.mint); const t = tokens[b.mint];
            if (!op || !t) continue;
            if (solUsdNow && !op.solUsd) op.solUsd = solUsdNow;
            if (!state.wallet.ops.some((o) => o.sig === op.sig && o.mint === op.mint)) state.wallet.ops.push(op);
            if (!t.held) t.heldSince = now;
            t.held = true; t.closedOp = false; t.heldAmount = (t.heldAmount || 0) + op.tokens; t.status = t.status === 'nova' || t.status === 'seguida' ? 'carteira' : t.status;
            const myOps = state.wallet.ops.filter((o) => o.mint === t.mint);
            t.position = positionFrom(myOps, t.heldAmount, t.priceNative, t.priceUsd, solRef());
            t.history = myOps.slice(-50).reverse().map((o) => ({ sig: o.sig, at: o.at, tokens: o.tokens, sol: o.sol }));
          }
        } catch (e) { log(`Não consegui registrar a compra na hora: ${e.message}`, true); }
      }
    } catch (e) { log(`Módulo de compra falhou: ${e.message}`, true); }
  }

  // 21/11: a reprovação manual vale mesmo se alguma etapa acima mexeu no status (ex.: simulação aberta nela)
  for (const t of Object.values(tokens)) if (t.reprovadaManual && !t.held && t.status !== 'reprovada') { t.status = 'reprovada'; t.reasons = ['Reprovada por você no painel']; delete t.sinal; delete t.sinalAgr; }

  // 21/11: alvo do Segurar escolhido moeda por moeda no painel (vale para as compras dela e do robô)
  // 03/12 (pedido da Kerah): a escolha e a marca do Segurar só saem quando a moeda some da carteira de verdade
  // (30 min seguidos sem saldo). Antes bastava UMA leitura da carteira falhar 10 min depois da escolha: a escolha
  // era apagada e, na volta do saldo, a moeda entrava de novo no +150% do perfil
  const SEM_SALDO_MIN = 30 * 60000;
  for (const t of Object.values(tokens)) { if (t.held) delete t.semSaldoDesde; else if (t.segurar && !t.semSaldoDesde) t.semSaldoDesde = now; }
  const fechadaDeVerdade = (t) => !t || (!t.held && t.semSaldoDesde && now - t.semSaldoDesde > SEM_SALDO_MIN);
  if (api.lerSegurar) {
    const esc = await api.lerSegurar().catch(() => ({}));
    for (const [mint] of Object.entries(esc)) { const t = tokens[mint]; if (t && !t.held && !t.semSaldoDesde) t.semSaldoDesde = now; }
    for (const [mint, e] of Object.entries(esc)) {
      const t = tokens[mint];
      // 03/12 (pedido da Kerah): moeda que o robô ainda não conhece (comprada agora, antes da rodada ler a carteira)
      // NÃO perde a escolha. Antes a escolha era apagada na hora e a compra entrava no +150% do perfil
      if (!t || !t.held) { if (now - e.at > 10 * 60000 && (t ? fechadaDeVerdade(t) : now - e.at > 24 * 3600000)) { await api.definirSegurar(mint, null).catch(() => {}); if (t) delete t.segurar; } continue; } // posição fechada: a escolha sai depois de 30 min sem saldo
      const antes = t.segurar?.alvoPct || 0;
      if (e.alvoPct > 0) t.segurar = { ...(t.segurar || { desde: e.at }), alvoPct: e.alvoPct, manual: true };
      else delete t.segurar;
      if (antes !== (e.alvoPct || 0)) log(`${t.symbol}: ${e.alvoPct > 0 ? `modo ${e.alvoPct >= 1000 ? (e.alvoPct === 1000 ? 'Só manual' : `Recuperar ${e.alvoPct - 1000}%`) : `Segurar ${e.alvoPct === 999 ? 'Infinito' : `até +${e.alvoPct}%`}`} (escolhido no painel)` : 'saiu do modo Segurar, volta às regras normais (escolhido no painel)'}`);
    }
  }
  // 29/11 (Spud, pedido da Kerah): com o perfil Segurar ligado, a compra que VOCÊ faz à mão também entra no Segurar
  // (antes só as compras do robô). Escolha "Normal" na moeda continua valendo
  if (perfil === 'segurar') {
    const escS = api.lerSegurar ? await api.lerSegurar().catch(() => ({})) : {};
    for (const t of Object.values(tokens)) {
      if (!t.held || t.segurar || escS[t.mint]?.alvoPct === 0) continue;
      const compra = Math.max(t.position?.lastBuyAt || 0, t.heldSince || 0);
      if (!compra || compra < (state.perfil?.at || 0)) continue; // comprada antes de ligar o Segurar: segue como estava
      t.segurar = { desde: now, alvoPct: cfgSeg.segurar?.alvoPct ?? 150, perfil: true };
      log(`${t.symbol}: compra feita com o perfil SEGURAR ligado. Só vende em +${t.segurar.alvoPct}%.`);
    }
  }
  // 04/12 (pedido da Kerah): com o perfil Radar ligado, a compra que ela faz à mão também ganha as saídas do Radar
  // (stop -25%, metade em +100%, queda do pico). Escolha de Segurar/Só manual na moeda continua valendo
  if (perfil === 'radar') {
    const escR = api.lerSegurar ? await api.lerSegurar().catch(() => ({})) : {};
    for (const t of Object.values(tokens)) {
      if (!t.held || t.radarPos || t.segurar || escR[t.mint]?.alvoPct > 0) continue;
      const compra = Math.max(t.position?.lastBuyAt || 0, t.heldSince || 0);
      if (!compra || compra < (state.perfil?.at || 0)) continue; // comprada antes de ligar o perfil: segue como estava
      t.radarPos = { desde: now, robo: false };
      log(`${t.symbol}: compra feita com o perfil RADAR ligado. Stop -${RAD.stopPct ?? 25}%, metade em +${RAD.metadeEmPct ?? 100}%, queda de ${RAD.quedaDoPicoPct ?? 35}% do pico.`);
    }
  }
  // Perfil Radar: a moeda saiu do Radar (reprovada) depois da compra = vende o que sobrou
  if (trader?.canSell && state.autoVenda?.on !== false) {
    for (const t of Object.values(tokens)) {
      const R = t.radarPos; if (!R || !t.held || R.saiu || SEGURADAS.get(t.mint) > Date.now()) continue;
      if (!(t.status === 'reprovada' && (t.rejectedAt || 0) > R.desde)) continue;
      if ((t.heldAmount || 0) * (t.priceUsd || 0) < (cfg.venda?.valorMinimoProtecaoUsd ?? 0.25)) continue;
      R.saiu = now;
      log(`${t.symbol}: saiu do Radar (${(t.reasons || [])[0] || 'reprovada'}). Perfil Radar: vendendo o que sobrou...`);
      try {
        const r = await trader.sellAll(t.mint);
        if (!r.nada) { log(`VENDEU 100% de ${t.symbol} por ${r.outSol.toFixed(4)} SOL (saiu do Radar, tx ${r.sig.slice(0, 8)}...)`); await avisar({ titulo: `Robô vendeu: ${t.symbol}`, texto: `Saiu do Radar (${(t.reasons || [])[0] || 'reprovada'}). Vendeu o que sobrou por ${r.outSol.toFixed(4)} SOL.`, mint: t.mint, chave: `radar-saiu-${r.sig}` }); }
      } catch (e) { delete R.saiu; log(`Venda de ${t.symbol} (saiu do Radar) falhou: ${e.message}`, true); }
    }
  }
  for (const t of Object.values(tokens)) if (t.radarPos && !t.held && now - (t.radarPos.desde || 0) > 10 * 60000 && fechadaDeVerdade(t)) delete t.radarPos;
  // Posição do Segurar fechada (vendeu tudo): a marca sai, e uma compra futura segue o perfil da hora
  for (const t of Object.values(tokens)) if (t.segurar && !t.held && now - (t.segurar.desde || 0) > 10 * 60000 && fechadaDeVerdade(t)) delete t.segurar;

  // 21/11: servidor do painel pega código novo sozinho
  // 30/11: as investigações de uma vez só (RSI, PUMPCAT, raio-x das moedas dela) já rodaram e saíram do código; o
  // raio-x agora é regra (5b1b) e as conclusões estão em claude/golpes/ no projeto
  if (api.atualizarPainel) await api.atualizarPainel(log).catch(() => {});

  // Aviso das compras (e, desde 29/11, das vendas) das carteiras seguidas (agora a moeda já tem nome e mercado).
  // 29/11 (pedido da Kerah): antes de avisar, uma checagem leve sem a análise completa: liquidez travada e não zerada.
  // Moeda que falhar fica no Radar de carteiras marcada, mas não avisa (nem a compra nem as vendas depois)
  for (const x of state.seguirLog.slice(0, 60)) if (!x.symbol && tokens[x.mint]?.symbol) x.symbol = tokens[x.mint].symbol;
  const SGc = cfg.seguir || {}, liqMin = SGc.liquidezMinUsd ?? 1000, lpMin = SGc.lpTravadaMinPct ?? cfg.filtros?.lpTravadaMinPct ?? 90;
  const usdTxt = (v) => `US$ ${Math.round(v || 0).toLocaleString('pt-BR')}`;
  let lpConsultas = 0;
  const checarLiquidez = async (t) => {
    if (t.seguidaCheck?.ok != null) return t.seguidaCheck;
    if (!(t.priceUsd > 0)) return null; // ainda sem par no DexScreener: tenta na próxima rodada
    if (t.dexId === 'pumpfun' || t.naCurva) return { ok: true, motivo: 'Na curva da pump.fun (sem liquidez para tirar)' };
    const liq = t.liquidityUsd || 0;
    if (liq < liqMin) return { ok: false, motivo: `Liquidez zerada ou quase (${usdTxt(liq)})` };
    let lp = t.dexId === 'pumpswap' ? 100 : t.rug?.lpLockedPct ?? null;
    if (lp == null && api.getRugReport && lpConsultas < (SGc.rugcheckPorRodada ?? 5)) {
      lpConsultas++;
      try { lp = summarizeRug(await api.getRugReport(t.mint)).lpLockedPct; } catch { /* RugCheck fora: tenta na próxima rodada */ }
    }
    if (lp == null) return null;
    if (lp < lpMin) return { ok: false, motivo: `Liquidez só ${Math.round(lp)}% travada (${usdTxt(liq)})` };
    return { ok: true, motivo: `Liquidez de ${usdTxt(liq)}, ${Math.round(lp)}% travada` };
  };
  for (const t of Object.values(tokens)) if (saiuDaCurva(t)) { const at = t.seguidaCheck.at; t.seguidaCheck = null; const c = await checarLiquidez(t); t.seguidaCheck = c ? { ...c, at: now } : { ok: true, motivo: 'Saiu da curva da pump.fun', at }; } // 01/01/2027 (Kerah, LM): a frase ficava "na curva" para sempre
  const pendentes = state.seguirLog.filter((x) => x.aviso === 'pendente').reverse(); // mais antigas primeiro
  for (const x of pendentes) {
    const t = tokens[x.mint], ev = t?.seguidaEv?.find((e) => e.sig === x.sig && e.carteira === x.carteira);
    const marcar = (aviso, motivo) => { x.aviso = aviso; if (motivo) x.motivo = motivo; if (ev) { ev.aviso = aviso; if (motivo) ev.motivo = motivo; } };
    const velho = now - (x.at || now) > 15 * 60000;
    if (!t && state.esperaCreator?.[x.mint] && !velho) continue; // 19/12: esperando o creator (lista negra de devs)
    if (!t) { marcar('silencio', 'Moeda saiu do Faro'); continue; }
    let c = t.seguidaCheck?.ok != null ? t.seguidaCheck : x.tipo === 'compra' ? await checarLiquidez(t) : null;
    if (c && t.seguidaCheck?.ok == null) t.seguidaCheck = { ...c, at: now };
    if (!c) { if (velho) marcar('silencio', 'Não deu para conferir a liquidez'); continue; }
    if (!c.ok) { marcar('silencio', c.motivo); log(`CARTEIRA SEGUIDA com liquidez ruim: ${x.apelido} ${x.tipo === 'venda' ? 'vendeu' : 'comprou'} ${t.symbol || x.mint.slice(0, 6)} - ${c.motivo}`); continue; }
    // 29/11 (pedido da Kerah): compra e venda de carteira seguida não vai para o celular (eram avisos demais), só na aba
    // Carteiras e no gráfico. Exceção: carteira com o sino ligado no painel avisa a 1ª compra dela em cada moeda
    marcar('ok', c.motivo);
    const w = listaSeguir.find((y) => y.endereco === x.carteira);
    // 13/12 (pedido da Kerah): seguir.avisarCompras = false silencia também as carteiras com o sino (ela comprava lixo
    // de lançamento pelo aviso); o aviso que vale passa a ser o "Força depois dos 15 min" (scanner/forca.mjs)
    if (x.tipo !== 'compra' || !w?.avisar || SGc.avisarCompras === false) continue;
    if ((t.seguidaEv || []).some((e) => e.carteira === x.carteira && e.tipo === 'compra' && e.sig !== x.sig && (e.at || 0) <= (x.at || 0))) continue;
    x.notificado = true; if (ev) ev.notificado = true;
    const atraso = Math.round((now - (x.at || now)) / 60000);
    await avisar({ titulo: `🕵️ ${x.apelido} comprou ${t.symbol || 'uma moeda nova'}`, texto: `${x.sol.toFixed(3)} SOL${atraso >= 3 ? ` (há ${atraso} min)` : ''}. ${c.motivo}.${t.status === 'seguida' ? ' Ainda não analisada pelo Faro.' : t.status === 'aprovada' ? ' Já está no Radar.' : ''}`, mint: x.mint, chave: `seguida-${x.sig}-${x.mint}` });
  }

  // 14/12 (pedido da Kerah, caso TWENIGHT: reprovada por dev em série e subiu ~10x): "📈 Reprovada que subiu". A cada
  // 10 min confere o preço das moedas reprovadas nas últimas 12 h; se multiplicou desde a reprovação, avisa uma vez com
  // os motivos da reprovação (para aprender o que as regras deixam passar). Fica registrado em state.reprovadasSubiram
  if (cfg.avisos?.reprovadaSubiu?.ligado !== false && now - (state.reprovSubiuLido || 0) >= 10 * 60000) {
    state.reprovSubiuLido = now;
    const vezes = cfg.avisos?.reprovadaSubiu?.vezes ?? 3;
    const reps = Object.values(tokens).filter((t) => t.status === 'reprovada' && !t.reprovadaManual && !t.bloqueado && t.rejectedAt && now - t.rejectedAt < 12 * 3600000 && !t.reprovSubiuAvisado).slice(0, 300);
    for (const t of reps) if (!(t.pxReprov > 0) && t.priceUsd > 0) t.pxReprov = t.priceUsd;
    const alvo = reps.filter((t) => t.pxReprov > 0);
    if (alvo.length) {
      try {
        const mk = await api.getMarketData(alvo.map((t) => t.mint), log);
        for (const t of alvo) {
          const ps = (mk.get(t.mint) || []).sort((a, b) => (b?.liquidity?.usd || 0) - (a?.liquidity?.usd || 0));
          const px = Number(ps[0]?.priceUsd) || 0; if (!(px > 0)) continue;
          // 14/12 (Kerah): não é para avisar toda reprovada que subiu, só a que mostra consistência agora: transações em 5 min
          // acima de minTxnsM5, mais compras que vendas e preço subindo na última hora
          const RS = cfg.avisos?.reprovadaSubiu || {}, tx5 = ps[0]?.txns?.m5 || {}, b5 = Number(tx5.buys) || 0, s5 = Number(tx5.sells) || 0, h1 = Number(ps[0]?.priceChange?.h1) || 0;
          const consistente = b5 + s5 >= (RS.minTxnsM5 ?? 100) && b5 > s5 && h1 > 0;
          if (px >= t.pxReprov * vezes && consistente) {
            t.reprovSubiuAvisado = now;
            // 15/12 (Kerah, caso Global Trust): liquidez destravada não avisa. Fora da pump.fun, confere no RugCheck na hora
            if ((t.reasons || []).some((r) => /liquidez destravada/i.test(String(r)))) continue;
            const dex = String(ps[0]?.dexId || t.dexId || '');
            if (!/pump/i.test(dex)) {
              let lp = t.rug?.lpLockedPct;
              if (!Number.isFinite(lp)) { try { lp = summarizeRug(await api.getRugReport(t.mint)).lpLockedPct; } catch { lp = null; } }
              if (!Number.isFinite(lp) || lp < (cfg.filtros?.lpTravadaMinPct ?? 90)) { log(`Reprovada que subiu: ${t.symbol} sem aviso (liquidez ${Number.isFinite(lp) ? `${lp.toFixed(0)}% travada` : 'sem confirmação de trava'})`); continue; }
            }
            // 14/12 (Kerah): quais carteiras seguidas ainda estão compradas nela (pelas compras e vendas que o Faro viu):
            // comprou e não vendeu, ou a última operação foi compra. ⭐ e 🧪 primeiro (as boas), depois as outras
            const porW = {};
            for (const ev of t.seguidaEv || []) { const w = (porW[ev.carteira] ||= { ap: ev.apelido || ev.carteira?.slice(0, 4), c: 0, v: 0, ult: null }); if (ev.tipo === 'compra') w.c++; else if (ev.tipo === 'venda') w.v++; if (!w.ult || ev.at >= w.ult.at) w.ult = ev; }
            const dentro = Object.values(porW).filter((w) => w.c > 0 && (w.v === 0 || w.ult?.tipo === 'compra')).map((w) => String(w.ap || '').trim());
            const boas = dentro.filter((a) => /^(💎|⭐|🧪)/u.test(a)), outras = dentro.filter((a) => !/^(💎|⭐|🧪)/u.test(a));
            const quem = dentro.length ? ` Seguidas ainda compradas: ${[...boas, ...outras].slice(0, 6).join(', ')}${dentro.length > 6 ? ` e mais ${dentro.length - 6}` : ''}${boas.length ? ` (${boas.length} boa(s))` : ''}.` : ' Nenhuma seguida comprada nela agora.';
            const pctS = Math.round((px / t.pxReprov - 1) * 100), mot = (t.reasons || []).slice(0, 3).join('; ') || 'sem motivo registrado';
            state.reprovadasSubiram = [{ mint: t.mint, symbol: t.symbol, at: now, rejectedAt: t.rejectedAt, pxReprov: t.pxReprov, px, pct: pctS, motivos: (t.reasons || []).slice(0, 5), seguidasDentro: dentro.slice(0, 12) }, ...(state.reprovadasSubiram || [])].slice(0, 200);
            log(`Reprovada que subiu: ${t.symbol} +${pctS}% desde a reprovação (${mot})`);
            await avisar({ titulo: `📈 Reprovada que subiu: ${t.symbol} +${pctS}%`, texto: `O Faro reprovou às ${new Date(t.rejectedAt - 3 * 3600000).toISOString().slice(11, 16)} por: ${mot}. Depois disso ela subiu ${pctS}% e segue com força: ${b5} compras x ${s5} vendas em 5 min, ${h1 >= 0 ? '+' : ''}${Math.round(h1)}% na última hora.${quem} Fica registrado para revisar as regras.`, mint: t.mint, chave: `reprov-subiu-${t.mint}` }).catch(() => {});
          }
        }
      } catch (e) { log(`Reprovadas que subiram: erro ${e.message}`, true); }
    }
  }

  // 29/11: resultado da análise de uma moeda das carteiras seguidas. Pedida pelo botão Analisar: avisa qualquer
  // resultado. Analisada pelo Faro sozinho (achou pelas fontes normais): avisa quando entra no Radar
  for (const t of Object.values(tokens)) {
    // 29/11: quem recebeu só "Já está na sua carteira" (sem o resultado da segurança) recebe de novo, agora com as checagens
    if (t.analiseRes?.txt === 'Já está na sua carteira' && !t.analiseRefeita) { t.analiseRefeita = now; t.analiseAvisada = 0; t._rugAt = 0; continue; }
    const manual = t.analisePedida > 0, auto = !manual && t.veioSeguida;
    if ((!manual && !auto) || t.analiseAvisada >= (t.analisePedida || 1) || t.status === 'nova' || t.status === 'seguida') continue;
    if (auto && t.status !== 'aprovada') continue;
    if (t.status === 'aguardando' && !(t.reasons || []).length) continue;
    // 14/12 (pedido da Kerah): "Em análise: muito nova, aguardando 30 min" não é resultado. Espera o veredito (aprovada ou
    // reprovada) e só avisa a espera se passar de 1 h sem decisão
    if (t.status === 'aguardando' && now - (t.analisePedida || now) < 60 * 60000) continue;
    t.analiseAvisada = now;
    let r = t.status === 'aprovada' ? `Aprovada, entrou no Radar${t.score != null ? ` (nota ${Math.round(t.score)})` : ''}`
      : t.status === 'reprovada' ? `Reprovada: ${(t.reasons || [])[0] || 'não passou na segurança'}`
      : t.status === 'carteira' || t.held ? null
      : `Ainda sem decisão depois de 1 h: ${(t.reasons || [])[0] || 'faltam critérios'}`;
    // Na sua carteira: espera a checagem de segurança da vigilância e manda o resultado dela
    if (r == null) {
      t.analiseAvisada = 0;
      let ck = t.checks, proprio = false;
      if (!(t._rugAt > 0) || t._rugAt < (t.analisePedida || 0) || !t.checks?.length) {
        // 29/11: RugCheck fora do ar. Depois de 4 min esperando, usa a checagem própria pela blockchain
        const mk = marketNow.get(t.mint);
        if (now - (t.analisePedida || now) < 4 * 60000 || !api.getOwnRugReport || !mk) continue;
        try {
          const sum = summarizeRug(slimReport(await api.getOwnRugReport(t.mint, { pairAddress: t.pairAddress, dexId: t.dexId })));
          if (!sum) continue;
          ck = marcarPropria(runChecks(mk, sum, cfg), MOTIVO_FORA); proprio = true;
        } catch (e) { log(`ANÁLISE PEDIDA: ${t.symbol || t.mint.slice(0, 6)} - checagem própria falhou (${e.message}), tenta na próxima rodada`); continue; }
      }
      t.analiseAvisada = now;
      const ok = ck.filter((c) => c.ok === true).length, ruins = ck.filter((c) => c.ok === false).map((c) => String(c.label || '').replace(/^\d+\.\s*/, ''));
      const na = ck.filter((c) => c.ok == null).length;
      r = `Na sua carteira. Segurança: ${ok} de ${ck.length - na} ok${ruins.length ? ` (não passou: ${ruins.join(', ')})` : ''}${na ? ` - ${na} não se aplica${na > 1 ? 'm' : ''} (${t.naCurva ? 'na curva da pump.fun' : 'sem dado'})` : ''}${t.score != null ? `. Nota ${Math.round(t.score)}` : ''}${t.safety?.level === 'danger' ? '. PERIGO: ' + (t.safety.alerts || []).filter((a) => a.level === 'danger').map((a) => a.msg).join('; ') : ''}${proprio ? '. Checagem própria (RugCheck fora do ar)' : ''}`;
    }
    t.analiseRes = { at: now, txt: r, manual };
    log(`ANÁLISE ${manual ? 'PEDIDA' : 'DO FARO'}: ${t.symbol || t.mint.slice(0, 6)} - ${r}`);
    await avisar({ titulo: `🕵️ Análise de ${t.symbol || 'moeda'}`, texto: `${r}.${manual ? '' : ' O Faro analisou sozinho: ela apareceu também nas fontes normais.'}`, mint: t.mint, chave: `analise-${t.mint}-${t.analisePedida || 'auto'}${t.analiseRefeita ? '-seg' : ''}` });
  }

  T('compra e simulação');
  // 30/12 (Kerah, compra mais rápida): esta simulação leva uns 36 s e não decide compra nenhuma; rodava antes e segurava a fila. Agora vem depois
  // 06/12 22:13 (Kerah): simulação completa (vida das moedas das carteiras seguidas, entradas x saídas x filtros e caçador
  // de carteiras). Não compra nada. scanner/sim-vida.mjs; vai para o painel em state.simVida
  if (!process.env.GITHUB_ACTIONS && api.lerGolpistas) {
    try { const { rodadaSimVida } = await import('./sim-vida.mjs'); const sv = await rodadaSimVida({ tokens, state, cfg, log, solUsd: solRefCache.v, golpistas: await api.lerGolpistas().catch(() => golpistas) }); if (sv) state.simVida = sv; }
    catch (e) { log(`Simulação completa: erro ${e.message}`, true); }
    T('simulação completa');
  }
  // 7. Limpeza
  const rejected = Object.values(tokens).filter((t) => t.status === 'reprovada').sort((a, b) => (b.rejectedAt || 0) - (a.rejectedAt || 0));
  const simNow = new Set([...(state.sim?.open || []), ...(state.simAgr?.open || []), ...(state.simLouco?.open || []), ...(state.simSeg?.open || [])].map((o) => o.mint));
  // 29/11: moeda com compra de carteira seguida nas últimas 48 h fica (para ver a venda dela e marcar no gráfico)
  // 29/11 (robô mais rápido): moeda que só chegou pela carteira seguida e você não pediu análise fica 12 h (eram 1.750 em um dia)
  // 30/11: moedas das carteiras com o sino ligado (as que você copia) ficam 48 h, para dar para olhar o dia anterior
  const sinoLigado = new Set(listaSeguir.filter((w) => w.avisar).map((w) => w.endereco));
  const seguidaViva = (t) => (t.seguidaEv || []).some((x) => now - (x.at || 0) < (t.status === 'seguida' && !t.analisePedida && !sinoLigado.has(x.carteira) ? (cfg.seguir?.guardarSeguidaHoras ?? 12) : 48) * 3600000);
  for (const t of rejected.slice(MAX_REJECTED_KEPT)) if (!simNow.has(t.mint) && !t.acompanhada && !seguidaViva(t)) delete tokens[t.mint];
  for (const t of Object.values(tokens)) {
    if (t.held || t.favorita || t.acompanhada || simNow.has(t.mint) || seguidaViva(t)) { delete t._rug; continue; }
    if (t.status === 'seguida') { delete tokens[t.mint]; continue; } // 29/11: passou do tempo de guardar (seguidaViva)
    if (t.status === 'carteira' && now - (t.soldAt || t.firstSeen || now) > 86400000) delete tokens[t.mint];
    else if (t.status === 'aprovada' && now - (t.approvedAt || now) > trackMs * 3) delete tokens[t.mint];
    else if (!['aprovada', 'carteira'].includes(t.status) && now - (t.firstSeen || now) > 3 * 86400000) delete tokens[t.mint];
    else if (t.status === 'reprovada' || t.status === 'aprovada') delete t._rug;
    if (!monitored(t)) { delete t.candles; delete t.hist; }
  }
  state.trades = state.trades.slice(-200);

  // Avisos no celular (push, só no servidor): moeda nova no Radar e perigo numa moeda que você tem
  // 10/12 (pedido da Kerah): MOEDA BOA. Avisa quando uma moeda que ela não tem chega a Qualidade alta (holders, liquidez,
  // segurança, distribuição, redes), sem olhar o movimento: a nota geral só fica alta depois da arrancada, e a ideia é
  // ela abrir a moeda ANTES e esperar o "Boa entrada". Sem perigo, sem rede de carteiras e sem raio-x ruim. 1 por moeda por dia
  {
    const AQ = cfg.avisos?.moedaBoa || {}, qMin = AQ.qualidadeMin ?? 70, maxR = AQ.maxPorRodada ?? 3;
    if (AQ.ligado !== false) {
      const dia = new Date(now - 3 * 3600000).toISOString().slice(0, 10);
      const boas = Object.values(tokens).filter((t) => !t.held && !t.bloqueado && ['aprovada', 'aguardando'].includes(t.status) && (t.qualidade ?? -1) >= qMin
        && t.safety?.level !== 'danger' && !t.raiox?.rede && !t.raiox?.bundle && (t.raiox?.nota == null || t.raiox.nota >= (AQ.raioxNotaMin ?? 60))
        // 10/12 (Kerah: chegou "Moeda boa" de moeda com 14 a 422 carteiras ligadas): só moeda que passa em TODA a análise de
        // segurança (holders, insiders, dev, liquidez, RugCheck...) e sem aviso de segurança
        && Array.isArray(t.checks) && t.checks.length && t.checks.every((k) => k.ok !== false) && securityOk(t) && !((t.rug?.insiders || 0) > (cfg.filtros?.insidersMax ?? 5))
        && t.moedaBoaDia !== dia).sort((a, b) => (b.status === 'aprovada') - (a.status === 'aprovada') || (b.qualidade || 0) - (a.qualidade || 0));
      // teto por hora para não virar enxurrada de avisos (Radar primeiro, depois a maior qualidade)
      state.moedaBoaAt = (state.moedaBoaAt || []).filter((x) => now - x < 3600000);
      boas.splice(Math.max(0, Math.min(maxR, (AQ.maxPorHora ?? 6) - state.moedaBoaAt.length)));
      for (const t of boas) {
        t.moedaBoaDia = dia; state.moedaBoaAt.push(now);
        (state.sinaisBoa = state.sinaisBoa || []).push({ tipo: 'moedaboa', at: now, mint: t.mint, symbol: t.symbol, px: t.priceUsd, max: t.priceUsd, maxAt: now, min: t.priceUsd, minAt: now, mcap: t.mcapUsd ?? null, idadeMin: t.ageMin ?? null, qualidade: t.qualidade, origem: 'aviso Moeda boa' }); // 12/12: histórico para o estudo
        log(`MOEDA BOA: ${t.symbol} com qualidade ${t.qualidade} (movimento ${t.movimento ?? '-'}, nota ${t.score ?? '-'})`);
        // 13/12 (pedido da Kerah): o único aviso de moeda é o "Moeda com potencial" (scanner/forca.mjs); este segue registrado
        if (AQ.avisarCelular !== false) await avisar({ titulo: `Moeda boa: ${t.symbol}`, texto: `Qualidade ${t.qualidade} (holders, liquidez, segurança, distribuição e redes)${t.raiox?.nota != null ? `, raio-x ${t.raiox.nota}` : ''}. Movimento ${t.movimento ?? '-'} agora. Deixe aberta e espere o "Boa entrada".`, mint: t.mint, chave: `moedaboa-${t.mint}-${dia}` });
      }
    }
  }
  for (const t of newlyApproved) { await avisar({ titulo: `Nova no Radar: ${t.symbol}`, texto: `Aprovada com nota ${t.score ?? '-'}${t.nascPx > 0 && t.priceUsd > 0 ? `, ${t.priceUsd >= t.nascPx ? '+' : ''}${Math.round((t.priceUsd / t.nascPx - 1) * 100).toLocaleString('pt-BR')}% desde o nascimento` : ''}. Espere a correção: o Faro avisa a boa entrada.`, mint: t.mint, chave: `nova-${t.mint}` }); t.avisouRadar = now; delete t.avisouSaida; }
  // 14/12 (pedido da Kerah): moeda que chegou no celular como "Nova no Radar" e depois saiu do Radar também avisa, com o
  // motivo. Antes ela via a notificação de entrada, abria a aba e a moeda não estava lá
  for (const t of Object.values(tokens)) {
    if (!t.avisouRadar || t.avisouSaida || t.status !== 'reprovada' || now - t.avisouRadar > 24 * 3600000) continue;
    t.avisouSaida = now;
    const why = String((t.reasons || [])[0] || 'motivo não registrado').replace(/^Raio-x:\s*/, '');
    const varia = t.entryPriceUsd > 0 && t.priceUsd > 0 ? ` Desde a entrada no Radar: ${(t.priceUsd / t.entryPriceUsd - 1) * 100 >= 0 ? '+' : ''}${((t.priceUsd / t.entryPriceUsd - 1) * 100).toFixed(0)}%.` : '';
    await avisar({ titulo: `Saiu do Radar: ${t.symbol}`, texto: `${why}.${varia}`, mint: t.mint, chave: `saiu-${t.mint}-${t.avisouRadar}` });
  }
  for (const t of Object.values(tokens)) {
    if (!t.held || (t.heldAmount || 0) * (t.priceUsd || 0) < 0.25) continue;
    for (const a of (t.safety?.alerts || []).filter((x) => x.level === 'danger' && !['vigia', 'auto-venda'].includes(x.id) && now - (x.at || 0) < 15 * 60000))
      await avisar({ titulo: `Perigo: ${t.symbol}`, texto: a.msg, mint: t.mint, chave: `perigo-${t.mint}-${a.id}`, urgente: true });
  }

  // 19/12 (lista negra de devs): barrada durante a rodada (RugCheck mostrou creator ou dono bloqueado) sai do Faro.
  // E MOEDA QUE NASCEU E MORREU (Kerah): caiu 80%+ do topo e ficou 15 min sem negócios (ou caiu 90%+, ou 80%+ em até 5 min) sai da exibição; se a queda veio
  // antes de 1 h de vida, o dev e os maiores vendedores entram na lista negra
  {
    for (const t of Object.values(tokens)) if (t._bloq) { const b = t._bloq; delete t._bloq; await marcarBloqueada(t, b, funilDe(t)); }
    state.mortas = state.mortas || {};
    const foraBan = new Set([...listaSeguir.map((w) => w.endereco), wallet].filter(Boolean));
    let bans = 0;
    // 19/12 01:01 (Kerah, AGI: rede de 7 carteiras com 77%, "é golpe, não mostra moeda assim, ban"): rede de insiders com
    // redeBanPct% (30) ou mais = ban do dev, das carteiras insiders e de quem despejou; dev que passou moeda para outras
    // carteiras = some (sem ban). 19/12 01:02 (Kerah: "dev com compra grande não aparece em nada, nem nas Reprovadas"):
    // dev segurando mais que devMaxPct% (5, o selo "dev grande") = some, sem ban. Moeda dela fica, marcada como Bloqueada
    for (const t of Object.values(tokens)) {
      const redePct = Math.max(0, ...((t.raiox?.redes || []).map((x) => Number(x?.pct) || 0)));
      const devPct = t.rug && !t.rug.vazio && t.rug.devPct != null ? Number(t.rug.devPct) : null;
      // 19/12 01:12 (Kerah, Dzsv: "moeda com aviso de risco de rug? se eu tiver comprada me avisa pra sair; se não, tira e
      // olha o dev pra ver se é ban"): RugCheck marcou rugada ou "Creator history of rugged tokens" = some e bane o dev
      let rugNome = t.rug?.rugged ? 'RugCheck marcou como rugada' : ((t.rug?.dangerRisks || []).map((x) => x?.name || '').find((n) => /rug/i.test(n))
        || ((t.safety?.alerts || []).find((x) => x.id === 'rugged' || (x.id === 'risco-novo' && /rug/i.test(x.msg || '')))?.msg) || null);
      // 19/12 01:39 (Kerah): dev em série ou com moedas anteriores mortas também (ban só do dev: a moeda ainda não despejou)
      const soDevH = !rugNome; if (!rugNome && t.rug && !t.rug.vazio) { const dh = BLq.devHistoricoRuim(t.rug, cfg.filtros || {}); if (dh) rugNome = `dev com histórico: ${dh}`; }
      // 19/12 01:26 (Kerah: "dev com histórico? ban!"): o dev vai para o ban mesmo se ela tem a moeda (a moeda dela segue com o aviso)
      if (rugNome && (t.held || t.status === 'carteira') && !t.rugBan && bans < 6) { t.rugBan = now; bans++; await BLq.banirMorta({ mint: t.mint, symbol: t.symbol || null, creator: t.rug?.creator || t.criador || null, nascida: marketNow.get(t.mint)?.pairCreatedAt || null, fora: foraBan, funil: `${funilDe(t)} (${soDevH ? 'dev com histórico' : 'risco de rug'})`, log, soDev: soDevH }).catch((e) => log(`ban: ${e.message}`)); }
      if (rugNome && !t.held && t.status !== 'carteira') {
        if (!t.rugBan && bans < 6) { t.rugBan = now; bans++; await BLq.banirMorta({ mint: t.mint, symbol: t.symbol || null, creator: t.rug?.creator || t.criador || null, nascida: marketNow.get(t.mint)?.pairCreatedAt || null, fora: foraBan, funil: `${funilDe(t)} (${soDevH ? 'dev com histórico' : 'risco de rug'})`, log, soDev: soDevH }).catch((e) => log(`ban: ${e.message}`)); }
        if (daKerah(t)) { if (!t.bloqueado) await marcarBloqueada(t, `risco de rug: ${rugNome}`, funilDe(t)); continue; }
        log(`FORA: ${t.symbol || t.mint.slice(0, 6)}: risco de rug (${rugNome})`); state.mortas[t.mint] = now; delete tokens[t.mint]; continue;
      }
      const motivo = redePct >= (cfg.bloqueio?.redeBanPct ?? 30) ? `rede de insiders segura ${redePct.toFixed(1)}%`
        : t.raiox?.devPassou?.carteiras >= 3 ? `dev passou moeda para ${t.raiox.devPassou.carteiras} carteiras`
        : devPct != null && devPct > (cfg.bloqueio?.devMaxPct ?? 5) ? `dev grande (segura ${devPct.toFixed(1)}%)` : null;
      if (!motivo) continue;
      if (/^rede/.test(motivo) && !t.redeBan && bans < 6) {
        t.redeBan = now; bans++;
        await BLq.banirMorta({ mint: t.mint, symbol: t.symbol || null, creator: t.rug?.creator || t.criador || null, nascida: marketNow.get(t.mint)?.pairCreatedAt || null, fora: foraBan, funil: `${funilDe(t)} (rede de insiders)`, log, extras: (t.rug?.insiderDonos || []).map((x) => x.owner) }).catch((e) => log(`ban: ${e.message}`));
      }
      if (daKerah(t)) { if (!t.bloqueado) await marcarBloqueada(t, motivo, funilDe(t)); continue; }
      log(`FORA: ${t.symbol || t.mint.slice(0, 6)}: ${motivo}`);
      state.mortas[t.mint] = now; delete tokens[t.mint];
    }
    // 19/12 06:21 (Kerah, Just a Chill Reindeer: "todas que tiverem 'perdeu a estrutura' já sabe... ban!"): devolveu mais de
    // 78,6% da alta = some de tudo e bane o dev e quem despejou. Comprada por ela: fica (com o aviso de venda), mas o dev vai
    // para o ban. Acompanhando ou colada: fica só para ela, marcada como Bloqueada
    for (const t of Object.values(tokens)) {
      if (t.sinal?.fase !== 'quebrou' || t.estruturaBan) continue;
      if (bans < 6) { bans++; t.estruturaBan = now; await BLq.banirMorta({ mint: t.mint, symbol: t.symbol || null, creator: t.rug?.creator || t.criador || null, nascida: marketNow.get(t.mint)?.pairCreatedAt || null, fora: foraBan, funil: `${funilDe(t)} (perdeu a estrutura)`, log }).catch((e) => log(`ban: ${e.message}`)); }
      else continue; // ban na próxima rodada
      if (t.held || t.status === 'carteira') continue;
      if (daKerah(t)) { if (!t.bloqueado) await marcarBloqueada(t, 'Perdeu a estrutura (devolveu mais de 78,6% da alta)', funilDe(t)); continue; }
      log(`PERDEU A ESTRUTURA: ${t.symbol || t.mint.slice(0, 6)} devolveu mais de 78,6% da alta: saiu do Faro (ban)`);
      state.mortas[t.mint] = now; state.bloqueadas[t.mint] = now; delete tokens[t.mint];
    }
    // 19/12 06:28 (Kerah, Roblox Town Method e Santa Peanut nas Carteiras: "já mostra a queda abaixo de 60% e negociações
    // paradas, é ban! É queda sem movimentação"): 60%+ abaixo do topo e 0 compras / 0 vendas em 5 min = some e ban. Vale
    // também para moeda das Carteiras que o robô já não atualiza (usa o último preço e as negociações que ficaram nela)
    for (const t of Object.values(tokens)) {
      if (t.held || t.status === 'carteira' || t.paradaBan) continue;
      const m5 = (marketNow.get(t.mint)?.periods || t.periods)?.m5; if (!m5 || (Number(m5.buys) || 0) + (Number(m5.sells) || 0) > 0) continue;
      const hiC = Math.max(0, ...(t.candles || []).map((c) => Number(c[2]) || 0));
      const topo = Math.max(Number(t.morte?.topo) || 0, Number(t.ath?.px) || 0, hiC), px = Number(t.priceUsd) || 0;
      if (!(topo > 0) || !(px > 0) || px > topo * (1 - (cfg.bloqueio?.paradaQuedaPct ?? 60) / 100)) continue;
      if (bans < 6) { bans++; t.paradaBan = now; await BLq.banirMorta({ mint: t.mint, symbol: t.symbol || null, creator: t.rug?.creator || t.criador || null, nascida: t.pairCreatedAt || null, fora: foraBan, funil: `${funilDe(t)} (queda sem movimentação)`, log }).catch((e) => log(`ban: ${e.message}`)); }
      else continue;
      const q = Math.round((1 - px / topo) * 100);
      if (daKerah(t)) { if (!t.bloqueado) await marcarBloqueada(t, `Queda de ${q}% do topo sem negociações`, funilDe(t)); continue; }
      log(`QUEDA PARADA: ${t.symbol || t.mint.slice(0, 6)} ${q}% abaixo do topo e 0 negócios em 5 min: saiu do Faro (ban)`);
      state.mortas[t.mint] = now; state.bloqueadas[t.mint] = now; delete tokens[t.mint];
    }
    // 19/12 00:57 (Kerah, SANTAHAT: "BAN COM FORÇA"): liquidez sumiu 90%+ (rug) = ban do dev e de quem despejou na hora,
    // sem esperar regra de queda. Moeda dela (carteira, Acompanhando, colada) fica só para ela, marcada como Bloqueada
    for (const t of Object.values(tokens)) {
      const a = (t.safety?.alerts || []).find((x) => x.id === 'liq-sumiu'); if (!a || t.liqBan || t.liqConf !== now) continue; // 31/12: só bane com a queda conferida em todos os pares
      const pct = Number((/-(\d+)%/.exec(a.msg || '') || [])[1] || 0); if (pct < 90) continue;
      t.liqBan = now;
      log(`RUG (liquidez sumiu ${pct}%): ${t.symbol || t.mint.slice(0, 6)}: ban do dev e de quem despejou`);
      if (bans < 6) { bans++; await BLq.banirMorta({ mint: t.mint, symbol: t.symbol || null, creator: t.rug?.creator || t.criador || null, nascida: marketNow.get(t.mint)?.pairCreatedAt || null, fora: foraBan, funil: `${funilDe(t)} (liquidez sumiu)`, log }).catch((e) => log(`ban: ${e.message}`)); }
      if (daKerah(t)) await marcarBloqueada(t, `Liquidez sumiu (-${pct}%): rug`, funilDe(t));
      else { state.mortas[t.mint] = now; state.bloqueadas[t.mint] = now; delete tokens[t.mint]; }
    }
    for (const t of Object.values(tokens)) {
      const m = marketNow.get(t.mint); if (!m || daKerah(t)) continue;
      // 19/12 00:31 (Kerah, gambul: saiu da curva da pump.fun e ficou com liquidez < US$ 1): sem liquidez fora da curva
      // sai do Faro direto (não fica na Análise ocupando espaço). Sem ban
      // 19/12 00:45 (Kerah, pumpmas: par em PUMP, a Dex diz "insufficient funds"): moeda sem par em SOL/USDC não dá para
      // comprar com SOL: sai do Faro direto, sem ban
      if (m.quoteSymbol && !['SOL', 'WSOL', 'USDC', 'USDT'].includes(String(m.quoteSymbol).toUpperCase())) {
        log(`PAR SEM SOL: ${t.symbol || t.mint.slice(0, 6)} só negocia contra ${m.quoteSymbol}: saiu do Faro`);
        state.mortas[t.mint] = now; delete tokens[t.mint]; continue;
      }
      // 19/12 00:46 (Kerah: "se migrou e tá com liquidez destravada ou sem liquidez nem deve aparecer"): fora da curva, liquidez
      // travada/queimada abaixo de lpTravadaMinPct (RugCheck com dados) sai direto, sem ban. PumpSwap queima a liquidez (100%)
      { const lp = t.rug && !t.rug.vazio ? t.rug.lpLockedPct : null;
        if (!m.naCurva && m.dexId && m.dexId !== 'pumpswap' && lp != null && lp < (cfg.filtros?.lpTravadaMinPct ?? 90)) {
          log(`LIQUIDEZ DESTRAVADA: ${t.symbol || t.mint.slice(0, 6)} (${m.dexId}, só ${Math.round(lp)}% travada): saiu do Faro (ban)`);
          // 19/12 01:26 (Kerah: "liquidez destravada depois da curva? ban!")
          if (bans < 6) { bans++; await BLq.banirMorta({ mint: t.mint, symbol: t.symbol || null, creator: t.rug?.creator || t.criador || null, nascida: m.pairCreatedAt || null, fora: foraBan, funil: `${funilDe(t)} (liquidez destravada)`, log }).catch((e) => log(`ban: ${e.message}`)); }
          state.mortas[t.mint] = now; state.bloqueadas[t.mint] = now; delete tokens[t.mint]; continue;
        } }
      if (!m.naCurva && m.dexId && (Number(m.liquidityUsd) || 0) < (cfg.bloqueio?.semLiquidezUsd ?? 100)) {
        log(`SEM LIQUIDEZ: ${t.symbol || t.mint.slice(0, 6)} (${m.dexId}, US$ ${Math.round(Number(m.liquidityUsd) || 0)} de liquidez): saiu do Faro (ban)`);
        // 19/12 01:26 (Kerah: "liquidez baixa depois da curva? ban!")
        if (bans < 6) { bans++; await BLq.banirMorta({ mint: t.mint, symbol: t.symbol || null, creator: t.rug?.creator || t.criador || null, nascida: m.pairCreatedAt || null, fora: foraBan, funil: `${funilDe(t)} (sem liquidez)`, log }).catch((e) => log(`ban: ${e.message}`)); }
        state.mortas[t.mint] = now; state.bloqueadas[t.mint] = now; delete tokens[t.mint]; continue;
      }
      const neg = m.periods?.m5 ? (Number(m.periods.m5.buys) || 0) + (Number(m.periods.m5.sells) || 0) : null;
      const nascida = m.pairCreatedAt || (m.ageMin != null ? now - m.ageMin * 60000 : null);
      const vm = BLq.vigiarMorte((t.morte ||= {}), { preco: m.priceUsd, negocios5m: neg, nascida, agora: now });
      if (!vm.morta && m.periods?.m5 && BLq.fiboMorta(t.morte, { preco: m.priceUsd, compras5m: Number(m.periods.m5.buys) || 0, agora: now })) {
        log(`MORREU (fibo): ${t.symbol || t.mint.slice(0, 6)} abaixo da fibo 61,8% sem compras em 5 min: saiu do Faro (ban)`);
        state.mortas[t.mint] = now; state.bloqueadas[t.mint] = now; delete tokens[t.mint];
        if (bans < 6) { bans++; await BLq.banirMorta({ mint: t.mint, symbol: t.symbol || null, creator: t.rug?.creator || t.criador || null, nascida, fora: foraBan, funil: `${funilDe(t)} (fibo sem compras)`, log }).catch((e) => log(`ban: ${e.message}`)); }
        continue;
      }
      if (!vm.morta) continue;
      log(`MORREU: ${t.symbol || t.mint.slice(0, 6)} caiu ${vm.quedaPct}% do topo (${t.morte.despencouEm ? 'em até 5 min' : t.morte.quedaRapidaEm ? 'queda de 90%+' : t.morte.vigiaEm ? 'caiu 60%+ e não recuperou' : 'e ficou 15 min sem negócios'}): saiu do Faro${vm.banir ? ' (morreu antes de 1 h: ban)' : ''}`);
      state.mortas[t.mint] = now; state.bloqueadas[t.mint] = now; delete tokens[t.mint];
      if (vm.banir && bans < 3) { bans++; await BLq.banirMorta({ mint: t.mint, symbol: t.symbol || null, creator: t.rug?.creator || t.criador || null, nascida, fora: foraBan, funil: funilDe(t), log }).catch((e) => log(`ban: ${e.message}`)); }
    }
    // 19/12 03:29 (Kerah, SEYONG de 367 h): moeda que o Faro não viu nascer tem a primeira hora conferida nas velas
    // (bloqueio.mjs nasceuMortaHist). Despencou no lançamento = sai e bane. Uma consulta por moeda, poucas por rodada
    let hist = 0; const HIST = cfg.bloqueio?.lancamentoPorRodada ?? 15; const histR = { ok: 0, morta: 0, semDados: 0, falhou: 0 };
    for (const t of Object.values(tokens)) {
      if (hist >= HIST) break;
      if ((t.lancOk && now - t.lancOk < 30 * 60000) || daKerah(t)) continue; // 19/12 01:49: reconfere a cada 30 min (queda do topo)
      const m = marketNow.get(t.mint); if (!m?.pairAddress || !m.pairCreatedAt || now - m.pairCreatedAt < 65 * 60000) continue;
      if (t.morte?.topoEm && t.morte.topoEm - m.pairCreatedAt < 5 * 60000) { // vigiada desde o nascimento: o topo já é conhecido
        const qv = t.morte.topo > 0 && Number(m.priceUsd) > 0 ? (1 - Number(m.priceUsd) / t.morte.topo) * 100 : 0;
        if (qv >= (BLq.MORTA.quedaVelhaPct ?? 80)) { log(`EM QUEDA: ${t.symbol || t.mint.slice(0, 6)} está ${Math.round(qv)}% abaixo do topo: saiu do Faro (sem ban)`); state.mortas[t.mint] = now; state.bloqueadas[t.mint] = now; delete tokens[t.mint]; continue; }
        t.lancOk = now; continue;
      }
      const r = await (api.nasceuMortaHist || BLq.nasceuMortaHist)(t.mint, { pair: m.pairAddress, criada: m.pairCreatedAt }).catch(() => null);
      if (r?.px0 > 0) (await import('./nascimento.mjs')).marcarNascimento(t, { px0: r.px0, at: r.px0At, solUsd: solRefCache.v });
      // 19/12 01:30: resultado guardado não gasta vaga (antes as mesmas 15 "sem velas" ocupavam a rodada inteira);
      // GeckoTerminal sem resposta = para por esta rodada, sem gastar mais consultas
      if (r?.cache && r.semDados) continue;
      if (!r?.cache) hist++;
      histR[!r ? 'falhou' : r.semDados ? 'semDados' : r.morta ? 'morta' : 'ok']++;
      if (!r) break;
      if (!r.morta) { if (!r.semDados) t.lancOk = now; continue; }
      log(`MORREU (histórico nas velas): ${t.symbol || t.mint.slice(0, 6)} caiu ${r.quedaPct}% do topo (${r.regra || 'despencou'}${r.minDoTopo != null ? `, ${r.minDoTopo} min depois do topo` : ''}): saiu do Faro${r.banir === false ? '' : ' (ban)'}`);
      state.mortas[t.mint] = now; state.bloqueadas[t.mint] = now; delete tokens[t.mint];
      if (r.banir !== false && bans < 6) { bans++; await BLq.banirMorta({ mint: t.mint, symbol: t.symbol || null, creator: t.rug?.creator || t.criador || null, nascida: m.pairCreatedAt, fora: foraBan, funil: `${funilDe(t)} (lançamento)`, log }).catch((e) => log(`ban: ${e.message}`)); }
    }
    if (hist) log(`Histórico nas velas: ${hist} moedas conferidas (${histR.ok} ok, ${histR.morta} mortas, ${histR.semDados} sem velas, ${histR.falhou} sem resposta)`);
    // 19/12 01:09 (Kerah): primeira vela vermelha = some de todas as listas, sem ban
    let pvN = 0;
    for (const t of Object.values(tokens)) {
      if (pvN >= (cfg.bloqueio?.primeiraVelaPorRodada ?? 10)) break;
      if (t.pvOk || daKerah(t)) continue;
      const m = marketNow.get(t.mint); if (!m?.pairAddress || !m.pairCreatedAt) continue;
      pvN++;
      const r = await (api.primeiraVermelha || BLq.primeiraVermelha)(t.mint, { pair: m.pairAddress, criada: m.pairCreatedAt }).catch(() => null);
      if (r === false) { t.pvOk = true; continue; }
      if (r == null && now - m.pairCreatedAt > 5 * 60000) break; // GeckoTerminal sem resposta: para por esta rodada (não gasta vaga à toa)
      if (r !== true) continue;
      // 19/12 01:30 (Kerah, 3koXuW: "primeiro candle vermelho some da lista, investiga o dev e, se for golpista e a moeda
      // depois cair, ban"): some na hora e fica vigiada escondida por 2 h. Dev com histórico de golpe no RugCheck = ban na
      // hora; moeda que morre depois (regras de queda da MORTA) = ban do dev e de quem despejou
      const golpe = t.rug?.rugged || (t.rug?.dangerRisks || []).some((x) => /rug/i.test(x?.name || ''));
      log(`PRIMEIRA VELA VERMELHA: ${t.symbol || t.mint.slice(0, 6)}: saiu do Faro${golpe ? ' (dev com histórico de golpe: ban)' : ' (vigiada por 2 h: se morrer, ban)'}`);
      if (golpe && bans < 6) { bans++; await BLq.banirMorta({ mint: t.mint, symbol: t.symbol || null, creator: t.rug?.creator || t.criador || null, nascida: m.pairCreatedAt, fora: foraBan, funil: `${funilDe(t)} (primeira vela vermelha, dev golpista)`, log }).catch((e) => log(`ban: ${e.message}`)); }
      else (state.vigiaVermelhas ||= {})[t.mint] = { sym: t.symbol || null, creator: t.rug?.creator || t.criador || null, nascida: m.pairCreatedAt, at: now, reg: { ...(t.morte || {}) }, funil: funilDe(t) };
      state.mortas[t.mint] = now; state.bloqueadas[t.mint] = now; delete tokens[t.mint];
    }
    { const vv = state.vigiaVermelhas || {};
      for (const [mm, v] of Object.entries(vv)) if (now - v.at > 2 * 3600000) delete vv[mm];
      const ms = Object.keys(vv).slice(0, 60);
      const mk = ms.length ? await api.getMarketData(ms, log).catch(() => null) : null;
      for (const mm of ms) {
        const m = mk?.get?.(mm), v = vv[mm]; if (!m?.priceUsd) continue;
        const neg = m.periods?.m5 ? (Number(m.periods.m5.buys) || 0) + (Number(m.periods.m5.sells) || 0) : null;
        const r = BLq.vigiarMorte(v.reg, { preco: Number(m.priceUsd), negocios5m: neg, nascida: v.nascida, agora: now });
        if (!r.morta || bans >= 6) continue;
        bans++; delete vv[mm];
        log(`MORREU depois da primeira vela vermelha: ${v.sym || mm.slice(0, 6)} caiu ${r.quedaPct}% do topo: ban do dev e de quem despejou`);
        await BLq.banirMorta({ mint: mm, symbol: v.sym, creator: v.creator, nascida: v.nascida, fora: foraBan, funil: `${v.funil} (primeira vela vermelha e morreu)`, log }).catch((e) => log(`ban: ${e.message}`));
      }
    }
    for (const [mm, at] of Object.entries(state.mortas)) if (now - at > 7 * 86400000) delete state.mortas[mm];
    // 19/12 03:09 (Kerah): moedas que ela mandou banir (moedasParaBanir no arquivo da lista): dev e envolvidos, até 5 por rodada
    for (const mm of (await BLq.moedasParaBanir().catch(() => [])).slice(0, 5)) {
      const n = await BLq.banirMorta({ mint: mm, symbol: tokens[mm]?.symbol || null, creator: tokens[mm]?.rug?.creator || tokens[mm]?.criador || null, fora: foraBan, funil: 'Pedido da Kerah', log, extras: (tokens[mm]?.rug?.insiderDonos || []).map((x) => x.owner) }).catch(() => 0);
      if (!n) await BLq.anotarTentativa(mm);
    }
    state.seguirLog = (state.seguirLog || []).filter((x) => !state.bloqueadas[x.mint]);
    // 19/12 03:27 (Kerah): restinhos que ela mandou vender (listas/vender-agora.json): 100% do saldo, uma vez por pedido
    state.vendasPedidas = state.vendasPedidas || {};
    for (const pv of (await BLq.vendasPedidas().catch(() => [])).slice(0, 5)) {
      const feito = state.vendasPedidas[pv.mint];
      if (!traderPedido?.sellAll || (feito && feito.pedidoEm === pv.pedidoEm && (feito.ok || (feito.tries || 0) >= 3))) continue;
      const tk = tokens[pv.mint], nome = tk?.symbol || pv.mint.slice(0, 6);
      try {
        const r = await traderPedido.sellAll(pv.mint, 1, { urgente: true });
        state.vendasPedidas[pv.mint] = { pedidoEm: pv.pedidoEm, ok: true, at: now, sig: r.sig || null };
        log(r.nada ? `VENDA PEDIDA: ${nome} já não está na carteira (nada para vender)` : `VENDA PEDIDA: vendeu 100% de ${nome} por ${r.outSol.toFixed(4)} SOL (tx ${r.sig.slice(0, 8)}...)`, true);
        if (tk && !r.nada) tk.autoSell = { ok: true, at: now, sig: r.sig, outSol: r.outSol, why: 'pedido dela' };
      } catch (e) {
        state.vendasPedidas[pv.mint] = { pedidoEm: pv.pedidoEm, ok: false, at: now, tries: (feito?.pedidoEm === pv.pedidoEm ? feito.tries || 0 : 0) + 1, erro: e.message };
        log(`VENDA PEDIDA de ${nome} falhou: ${e.message}`, true);
      }
    }
  }

  T('limpeza');
  { const partes = tempos.map(([n, at]) => { const d = at - tPrev; tPrev = at; return [n, d]; }).filter(([, d]) => d >= 1500).sort((a, b) => b[1] - a[1]);
    log(`Tempo da rodada: ${Math.round((Date.now() - t0) / 1000)} s (${partes.map(([n, d]) => `${n} ${Math.round(d / 1000)} s`).join(', ') || 'tudo rápido'})`); }
  const counts = Object.values(tokens).reduce((a, t) => ((a[t.status] = (a[t.status] || 0) + 1), a), {});
  state.updatedAt = now;
  state.sinoCarteiras = listaSeguir.filter((w) => w.avisar).map((w) => w.endereco); // 30/11: o painel guarda mais tempo as moedas dessas
  if (!wallet) delete state.wallet;
  // Quais transações foram do robô (compra automática, vigia, venda por golpe, lucro, escada). O resto é manual (você)
  {
    const R = new Set(state.roboSigs || []);
    for (const x of state.trades || []) if (x.ok && x.sig) R.add(x.sig);
    for (const t of Object.values(tokens)) {
      for (const a of [t.watchSell, t.autoSell, t.takeProfit, ...(t.partials || [])]) if (a?.ok !== false && a?.sig) R.add(a.sig);
    }
    for (const a of Object.values(vig?.sold || {})) if (a?.ok && a.sig) R.add(a.sig);
    for (const a of vig?.partial || []) if (a?.sig) R.add(a.sig);
    state.roboSigs = [...R].slice(-800);
  }
  // 06/12 16:24 (Kerah): resumo da simulação de tempo de entrada da nnnL (3/5/10 min), para o painel (aba Carteiras)
  let simTempo = null;
  try {
    const { readFile: rf } = await import('node:fs/promises');
    const sa = JSON.parse(await rf(`${process.env.FARO_PUSH_DIR || '/var/lib/faro'}/seguir-auto.json`, 'utf8'));
    const res = sa.simRes || [];
    const resumo = (v) => ({ n: v.length, media: v.length ? +(v.reduce((a, b) => a + b, 0) / v.length).toFixed(1) : null, acerto: v.length ? Math.round((v.filter((x) => x > 0).length / v.length) * 100) : null, soma: +v.reduce((a, b) => a + b, 0).toFixed(0) });
    if (res.length) simTempo = { n: res.length, at: now, tempos: [3, 5, 10].map((m) => {
      const seg = res.map((r) => r[`m${m}`]?.fim).filter((x) => x != null), nor = res.map((r) => r[`n${m}`]?.fim).filter((x) => x != null);
      const subiuDepois = res.filter((r) => r[`n${m}`]?.por === 'stop -15%' && (r[`n${m}`]?.depoisMax ?? -99) >= 50).length;
      return { min: m, ...resumo(seg), nor: { ...resumo(nor), stops: res.filter((r) => r[`n${m}`]?.por === 'stop -15%').length, subiuDepois } };
    }) };
  } catch { /* sem simulação ainda */ }
  state.lastRun = {
    solUsd: solRef() || null, // 30/12: o painel usa este preço do SOL quando a Jupiter não responde no celular
    at: now,
    simTempo,
    durationMs: Date.now() - started,
    candidates: candidates.length,
    analyzed: rugQueue.length,
    rechecked: recheckQueue.length,
    rugcheckCalls: rugCalls,
    newApproved: newlyApproved.map((t) => t.symbol),
    counts,
    autoBuy: !!trader?.canBuy,
    autoCompra: state.autoCompra ? { on: state.autoCompra.on, at: state.autoCompra.at } : null,
    perfil: { name: ['agressivo', 'segurar', 'radar', 'copia', 'jeito'].includes(state.perfil?.name) ? state.perfil.name : 'conservador', at: state.perfil?.at || null },
    autoSell: !!trader?.canSell,
    autoVenda: state.autoVenda ? { on: state.autoVenda.on, at: state.autoVenda.at } : null,
    watch: trader?.canWatch ? { quedaDoPicoPct: cfg.venda.vigia.quedaDoPicoPct, quedaLiquidezPct: cfg.venda.vigia.quedaLiquidezPct } : null,
    takeProfit: trader?.canTakeProfit ? { alvoPct: cfg.venda.lucro.alvoPct, ateUsd: cfg.venda.lucro.ateUsd } : null,
    wallet: wallet ? `${wallet.slice(0, 4)}...${wallet.slice(-4)}` : null,
    logs: logs.slice(-30),
  };
  return state;
}

// Acompanha o preço desde a referência (alerta de aprovação ou quando apareceu na carteira)
function track(t, m, now) {
  if (!t.entryPriceUsd) {
    t.entryPriceUsd = m.priceUsd;
    t.entryLiquidityUsd = m.liquidityUsd;
    t.entryAt = now;
  }
  // 04/12 (pedido da Kerah): guarda a hora do pico, para o painel mostrar "Do Radar ao pico"
  if (m.priceUsd > (t.maxPriceUsd || 0)) t.maxAt = now;
  t.maxPriceUsd = Math.max(t.maxPriceUsd || 0, m.priceUsd);
  t.changePct = ((m.priceUsd - t.entryPriceUsd) / t.entryPriceUsd) * 100;
  t.maxChangePct = ((t.maxPriceUsd - t.entryPriceUsd) / t.entryPriceUsd) * 100;
}

// Guarda só os campos do relatório que a análise usa (o relatório completo é enorme)
// 18/12: motivo da checagem própria (aparece no rótulo e no painel)
const MOTIVO_FORA = 'RugCheck fora do ar', MOTIVO_VAZIO = 'RugCheck sem dados da moeda';
// Rótulos da checagem própria: o que ela não vê e de onde veio cada dado (c.fonte, marcado em runChecks)
function marcarPropria(checks, motivo = MOTIVO_FORA) {
  const rc = checks.find((c) => c.id === 'rugcheck'); if (rc) { rc.label = `Checagem própria (${motivo})`; if (rc.ok) rc.detail = 'Sem taxa escondida. Não vê insiders, histórico completo do dev nem nota de risco: confira no GMGN'; }
  const lp = checks.find((c) => c.id === 'lp'); if (lp && lp.ok) lp.detail = `${lp.detail.replace(/ travada \(mínimo/, ' do LP queimado (mínimo')}: conferido na pool da PumpSwap`;
  const hd = checks.find((c) => c.id === 'holders'); if (hd && hd.ok) hd.detail += ' (insiders: não verificado)';
  for (const c of checks) if (c.fonte) c.fonteMotivo = motivo;
  return checks;
}

function slimReport(r) {
  if (!r) return r;
  return {
    mintAuthority: r.mintAuthority, freezeAuthority: r.freezeAuthority,
    token: r.token ? { mintAuthority: r.token.mintAuthority, freezeAuthority: r.token.freezeAuthority } : undefined,
    topHolders: (r.topHolders || []).slice(0, 20).map((h) => ({ address: h.address, owner: h.owner, pct: h.pct, uiAmount: h.uiAmount, insider: h.insider })),
    markets: (r.markets || []).map((mk) => ({
      pubkey: mk.pubkey, liquidityAAccount: mk.liquidityAAccount, liquidityBAccount: mk.liquidityBAccount,
      lp: mk.lp ? { lpLockedPct: mk.lp.lpLockedPct } : undefined,
    })),
    knownAccounts: r.knownAccounts, creator: r.creator, creatorTokens: r.creatorTokens,
    graphInsidersDetected: r.graphInsidersDetected, totalHolders: r.totalHolders,
    score_normalised: r.score_normalised, transferFee: r.transferFee,
    tokenMeta: r.tokenMeta ? { mutable: r.tokenMeta.mutable } : undefined,
    rugged: r.rugged, risks: r.risks, lpLockedPct: r.lpLockedPct, _proprio: r._proprio,
    _fontes: r._fontes, _devPct: r._devPct, _devMints: r._devMints, _curva: r._curva, // 18/12: dados de fora do RugCheck e a origem de cada um
  };
}

// Venda por "liquidez destravada" em que a liquidez continuou no mercado (80%+ da referência): falha do RugCheck
export function lpFalseAlarm(t, a) {
  return !!(a && a.kind === 'golpe' && /destravada/.test(a.why || '') && t.entryLiquidityUsd > 0 && t.liquidityUsd >= t.entryLiquidityUsd * 0.8);
}

// Despejo depois da aprovação. hist = [[ms, preço], ...] a cada rodada (~5 min)
export function dumpReason(t, px, now) {
  if (!(px > 0)) return null;
  const recent = (t.hist || []).filter(([ms]) => now - ms <= 20 * 60000).map(([, p]) => p).filter((p) => p > 0);
  const top = Math.max(...recent, 0);
  if (top > 0 && px <= top * 0.4) return `Despejo: caiu ${((1 - px / top) * 100).toFixed(0)}% em menos de 20 minutos`;
  const holders = (t.safety?.alerts || []).filter((a) => ['insiders', 'concentracao'].includes(a.id) && (!t.approvedAt || a.at >= t.approvedAt));
  if (t.sinal?.fase === 'quebrou' && holders.length) return `Perdeu a estrutura (abaixo de 78,6%) e ${holders.map((a) => a.msg.charAt(0).toLowerCase() + a.msg.slice(1)).join('; ')}`;
  return null;
}
